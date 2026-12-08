import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { getStorageRoot } from "@/lib/providers/storage";
import { transcodeWatermarkedProxy, transcodeWatermarkedStill } from "@/lib/providers/media";

const USER_FRIENDLY_VIDEO_ERROR =
  "This file couldn't be processed — upload an MP4 or MOV (H.264)";
const USER_FRIENDLY_STILLS_ERROR =
  "This image set couldn't be processed — upload JPG, PNG, or TIFF images";

/**
 * Executes or retries a rendition job (MEDIA-03, Round 11 #1 & #2, Part B stills/3D).
 * - Never publishes a partial rendition on failure.
 * - Never returns raw ffmpeg output or server paths to the client (logs server-side only).
 * - Assigns sequential version number ONLY once the proxy/previews are ready.
 * - For `stills` milestones: generates watermarked JPEG previews for EVERY image in the version.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id: jobId } = await context.params;
  const body = await request.json().catch(() => ({}));
  const forceFail = Boolean(body?.forceFail) && process.env.NODE_ENV !== "production";

  const pool = getAdminPool();
  const jobRes = await pool.query(
    `SELECT rj.*, v.project_id, v.milestone_id, v.number AS version_number,
            m.deliverable_kind,
            p.code AS project_code, fa.storage_key AS asset_storage_key, fa.filename AS asset_filename
     FROM rendition_jobs rj
     JOIN versions v ON v.id = rj.version_id
     JOIN milestones m ON m.id = v.milestone_id
     JOIN projects p ON p.id = v.project_id
     LEFT JOIN file_assets fa ON fa.id = rj.file_asset_id
     WHERE rj.id = $1 AND rj.studio_id = $2`,
    [jobId, ctx.studioId]
  );
  const job = jobRes.rows[0];
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (job.status === "ready") {
    return NextResponse.json({
      ok: true,
      deduplicated: true,
      jobId,
      status: "ready",
      versionNumber: job.version_number,
      outputStorageKey: job.output_storage_key,
    });
  }

  const deliverableKind: string = job.deliverable_kind || "video";
  const friendlyError =
    deliverableKind === "stills" ? USER_FRIENDLY_STILLS_ERROR : USER_FRIENDLY_VIDEO_ERROR;
  const nowIso = getStudioNow().toISOString();

  await pool.query(
    `UPDATE rendition_jobs SET status = 'processing', attempts = attempts + 1, started_at = $1, error_message = NULL WHERE id = $2`,
    [nowIso, jobId]
  );
  await pool.query(`UPDATE versions SET proxy_status = 'processing' WHERE id = $1`, [job.version_id]);

  const watermarkText = `${job.project_code} | Confidential review copy | Client`;
  const tempPathsToClean: string[] = [];
  const finalPathsToClean: string[] = [];

  try {
    if (forceFail) {
      throw new Error("Simulated ffmpeg proxy failure (MEDIA-03)");
    }

    let primaryOutputRelKey = "";
    let totalOutputBytes = 0;
    let durationSeconds: number | null = null;
    let gopSize = 12;
    const processedAssetUpdates: Array<{ versionAssetId: string; previewStorageKey: string }> = [];

    if (deliverableKind === "stills") {
      // Process EVERY image in version_assets into a watermarked JPEG preview
      const vaRes = await pool.query(
        `SELECT va.id, va.ordinal, fa.storage_key
         FROM version_assets va
         JOIN file_assets fa ON fa.id = va.file_asset_id
         WHERE va.version_id = $1
         ORDER BY va.ordinal ASC`,
        [job.version_id]
      );
      if (vaRes.rowCount === 0) {
        throw new Error("No image assets attached to stills version");
      }

      for (const row of vaRes.rows) {
        const srcKey = String(row.storage_key || "");
        let sourcePath = path.resolve(process.cwd(), "public/media/kv-sample-1.png");
        if (srcKey.startsWith("public/")) {
          const pubPath = path.resolve(process.cwd(), srcKey);
          if (fs.existsSync(pubPath)) sourcePath = pubPath;
        } else if (srcKey) {
          const uploadedAbs = path.join(getStorageRoot(), srcKey);
          if (fs.existsSync(uploadedAbs)) sourcePath = uploadedAbs;
          else throw new Error("Missing uploaded image source");
        }

        const relKey = `proxies/${job.project_id}/${job.version_id}-img-${row.ordinal}.jpg`;
        const absOut = path.join(getStorageRoot(), relKey);
        const absTemp = absOut.replace(/\.jpg$/, ".partial.jpg");
        tempPathsToClean.push(absTemp);
        finalPathsToClean.push(absOut);

        const stillRes = await transcodeWatermarkedStill({
          sourcePath,
          outputPath: absTemp,
          watermarkText,
        });
        fs.renameSync(absTemp, absOut);
        totalOutputBytes += stillRes.sizeBytes;
        processedAssetUpdates.push({ versionAssetId: row.id, previewStorageKey: relKey });
        if (!primaryOutputRelKey) primaryOutputRelKey = relKey;
      }
      gopSize = 0;
    } else if (
      deliverableKind === "3d" &&
      job.asset_filename &&
      /\.(glb|gltf)$/i.test(String(job.asset_filename))
    ) {
      // Optional GLB/GLTF model upload — store directly without ffmpeg video transcode
      primaryOutputRelKey = String(job.asset_storage_key || "public/media/frame-reference.mp4");
      gopSize = 0;
    } else {
      // Video or 3D turntable MP4/MOV
      const outputRelKey = `proxies/${job.project_id}/${job.version_id}-proxy.mp4`;
      const outputAbsPath = path.join(getStorageRoot(), outputRelKey);
      const tempPath = outputAbsPath.replace(/\.mp4$/, ".partial.mp4");
      tempPathsToClean.push(tempPath);
      finalPathsToClean.push(outputAbsPath);

      let sourcePath = path.resolve(process.cwd(), "public/media/frame-reference.mp4");
      if (job.asset_storage_key && !String(job.asset_storage_key).startsWith("public/")) {
        const uploadedAbs = path.join(getStorageRoot(), String(job.asset_storage_key));
        if (fs.existsSync(uploadedAbs)) {
          sourcePath = uploadedAbs;
        }
      }

      const result = await transcodeWatermarkedProxy({
        sourcePath,
        outputPath: tempPath,
        watermarkText,
      });
      fs.renameSync(tempPath, outputAbsPath);
      primaryOutputRelKey = outputRelKey;
      totalOutputBytes = result.sizeBytes;
      durationSeconds = result.durationSeconds;
      gopSize = result.gopSize;
    }

    // Assign sequential version number atomically ONLY now that rendition is ready
    const dbClient = await pool.connect();
    let assignedNumber: number;
    try {
      await dbClient.query("BEGIN");
      await dbClient.query(`SELECT id FROM milestones WHERE id = $1 FOR UPDATE`, [job.milestone_id]);
      const vNow = (
        await dbClient.query(`SELECT number FROM versions WHERE id = $1 FOR UPDATE`, [job.version_id])
      ).rows[0];
      if (vNow?.number !== null && vNow?.number !== undefined) {
        assignedNumber = Number(vNow.number);
      } else {
        const maxRes = await dbClient.query(
          `SELECT COALESCE(MAX(number), 0)::int AS max_num
           FROM versions WHERE milestone_id = $1 AND number IS NOT NULL`,
          [job.milestone_id]
        );
        assignedNumber = (maxRes.rows[0]?.max_num ?? 0) + 1;
      }

      for (const upd of processedAssetUpdates) {
        await dbClient.query(
          `UPDATE version_assets SET preview_storage_key = $1 WHERE id = $2`,
          [upd.previewStorageKey, upd.versionAssetId]
        );
      }

      await dbClient.query(
        `UPDATE rendition_jobs
         SET status = 'ready', output_storage_key = $1, watermark_applied = true, completed_at = $2, error_message = NULL
         WHERE id = $3`,
        [primaryOutputRelKey, getStudioNow().toISOString(), jobId]
      );
      await dbClient.query(
        `UPDATE versions SET proxy_status = 'ready', proxy_storage_key = $1, number = $2, duration_seconds = $3 WHERE id = $4`,
        [primaryOutputRelKey, assignedNumber, durationSeconds, job.version_id]
      );
      await dbClient.query("COMMIT");
    } catch (txErr) {
      await dbClient.query("ROLLBACK").catch(() => undefined);
      throw txErr;
    } finally {
      dbClient.release();
    }

    return NextResponse.json({
      ok: true,
      deduplicated: false,
      jobId,
      status: "ready",
      versionNumber: assignedNumber,
      outputStorageKey: primaryOutputRelKey,
      assetCount: processedAssetUpdates.length || 1,
      sizeBytes: totalOutputBytes,
      durationSeconds,
      gopSize,
    });
  } catch (err) {
    for (const p of [...tempPathsToClean, ...finalPathsToClean]) {
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    }

    console.error("[rendition:process] Processing failed for job", jobId, err);

    await pool.query(
      `UPDATE rendition_jobs SET status = 'failed', error_message = $1 WHERE id = $2`,
      [friendlyError, jobId]
    );
    await pool.query(
      `UPDATE versions SET proxy_status = 'failed', proxy_storage_key = NULL WHERE id = $1`,
      [job.version_id]
    );

    return NextResponse.json(
      { ok: false, jobId, status: "failed", error: friendlyError },
      { status: forceFail ? 500 : 422 }
    );
  }
}
