import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { createWatermarkPngBuffer } from "@/lib/providers/watermark-png";

const execFileAsync = promisify(execFile);

export interface TranscodeResult {
  outputPath: string;
  sizeBytes: number;
  durationMs: number;
  durationSeconds: number | null;
  gopSize: number;
  watermarkText: string;
}

/**
 * Probes exact media duration in seconds using ffprobe.
 * Returns null if duration cannot be read (never falls back to a fake 15s default).
 */
export async function probeMediaDurationSeconds(filePath: string): Promise<number | null> {
  if (!fs.existsSync(filePath)) return null;
  const ffprobeBin = fs.existsSync("/opt/homebrew/bin/ffprobe") ? "/opt/homebrew/bin/ffprobe" : "ffprobe";
  try {
    const { stdout } = await execFileAsync(ffprobeBin, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const val = Number.parseFloat(stdout.trim());
    if (Number.isFinite(val) && val > 0) {
      return Math.round(val * 1000) / 1000;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Local ffmpeg worker adapter producing an H.264 proxy with short GOP (keyframe every 12 frames)
 * and a burned-in visible text watermark PNG overlay (works reliably on every ffmpeg build,
 * with or without libfreetype/drawtext).
 */
export async function transcodeWatermarkedProxy(input: {
  sourcePath: string;
  outputPath: string;
  watermarkText: string;
}): Promise<TranscodeResult> {
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
  const safeWatermark = input.watermarkText.replace(/[:'\\]/g, " ").trim();
  const start = Date.now();

  const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
  const watermarkPngPath = `${input.outputPath}.watermark.png`;

  try {
    // Generate crisp transparent PNG watermark with visible text (project code, confidential notice, side)
    const pngBuf = createWatermarkPngBuffer(safeWatermark);
    fs.writeFileSync(watermarkPngPath, pngBuf);

    // Scale single-line watermark strictly from video height (~2.6% of frame height)
    // preserving its exact aspect ratio (oh*mdar) and capping width to 55% of frame width,
    // placed bottom-right with a proportional 2.5% margin (consistent from 720p to 4K).
    await execFileAsync(ffmpegBin, [
      "-y",
      "-i",
      input.sourcePath,
      "-i",
      watermarkPngPath,
      "-filter_complex",
      "[1:v][0:v]scale2ref=h=max(14\\,round(min(ih*0.026\\,iw*0.85/mdar))):w=round(max(14\\,round(min(ih*0.026\\,iw*0.85/mdar)))*mdar)[wm][base];[base][wm]overlay=W-w-round(H*0.025):H-h-round(H*0.025)",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "12",
      "-keyint_min",
      "12",
      "-sc_threshold",
      "0",
      "-movflags",
      "+faststart",
      "-metadata",
      `comment=watermark:${safeWatermark}`,
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      input.outputPath,
    ]);

    const stat = fs.statSync(input.outputPath);
    const durationSeconds = await probeMediaDurationSeconds(input.outputPath);
    return {
      outputPath: input.outputPath,
      sizeBytes: stat.size,
      durationMs: Date.now() - start,
      durationSeconds,
      gopSize: 12,
      watermarkText: safeWatermark,
    };
  } finally {
    if (fs.existsSync(watermarkPngPath)) {
      fs.rmSync(watermarkPngPath, { force: true });
    }
  }
}

/**
 * Generates a watermarked JPEG preview for stills milestones (JPG, PNG, TIFF).
 * Uses the same proportional bottom-right PNG text watermark as video proxies.
 */
export async function transcodeWatermarkedStill(input: {
  sourcePath: string;
  outputPath: string;
  watermarkText: string;
}): Promise<{ outputPath: string; sizeBytes: number; durationMs: number; watermarkText: string }> {
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
  const safeWatermark = input.watermarkText.replace(/[:'\\]/g, " ").trim();
  const start = Date.now();

  const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
  const watermarkPngPath = `${input.outputPath}.watermark.png`;

  try {
    const pngBuf = createWatermarkPngBuffer(safeWatermark);
    fs.writeFileSync(watermarkPngPath, pngBuf);

    await execFileAsync(ffmpegBin, [
      "-y",
      "-i",
      input.sourcePath,
      "-i",
      watermarkPngPath,
      "-filter_complex",
      "[1:v][0:v]scale2ref=h=max(14\\,round(min(ih*0.026\\,iw*0.85/mdar))):w=round(max(14\\,round(min(ih*0.026\\,iw*0.85/mdar)))*mdar)[wm][base];[base][wm]overlay=W-w-round(H*0.025):H-h-round(H*0.025)",
      "-frames:v",
      "1",
      "-update",
      "1",
      "-q:v",
      "3",
      input.outputPath,
    ]);

    const stat = fs.statSync(input.outputPath);
    return {
      outputPath: input.outputPath,
      sizeBytes: stat.size,
      durationMs: Date.now() - start,
      watermarkText: safeWatermark,
    };
  } finally {
    if (fs.existsSync(watermarkPngPath)) {
      fs.rmSync(watermarkPngPath, { force: true });
    }
  }
}
