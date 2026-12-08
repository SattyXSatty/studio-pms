import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024; // 20 GiB = 21,474,836,480 bytes
export const PART_SIGN_TTL_SECONDS = 15 * 60; // 15 minutes max (PRD §13)

export function getStorageRoot(): string {
  const dir = path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR || ".local/storage");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function signPartUrl(uploadId: string, partNumber: number, expiresAtEpochSec: number): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  const sig = crypto
    .createHmac("sha256", `${secret}:part`)
    .update(`${uploadId}:${partNumber}:${expiresAtEpochSec}`)
    .digest("hex");
  return `/api/uploads/${encodeURIComponent(uploadId)}/parts?partNumber=${partNumber}&exp=${expiresAtEpochSec}&sig=${sig}`;
}

export function verifyPartSignature(
  uploadId: string,
  partNumber: number,
  expiresAtEpochSec: number,
  sig: string,
  nowEpochSec: number
): boolean {
  if (expiresAtEpochSec < nowEpochSec) return false;
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  const expected = crypto
    .createHmac("sha256", `${secret}:part`)
    .update(`${uploadId}:${partNumber}:${expiresAtEpochSec}`)
    .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function getPartFilePath(uploadId: string, partNumber: number): string {
  const dir = path.join(getStorageRoot(), "multipart", uploadId);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `part-${String(partNumber).padStart(6, "0")}`);
}

export function writeUploadPart(
  uploadId: string,
  partNumber: number,
  data: Buffer
): { sizeBytes: number; checksum: string; etag: string } {
  const filePath = getPartFilePath(uploadId, partNumber);
  fs.writeFileSync(filePath, data);
  const checksum = crypto.createHash("sha256").update(data).digest("hex");
  const etag = crypto.createHash("md5").update(data).digest("hex");
  return { sizeBytes: data.byteLength, checksum, etag };
}

export function assembleMultipartObject(
  uploadId: string,
  partNumbers: number[],
  targetStorageKey: string
): { totalBytes: number; sha256: string } {
  const outPath = path.join(getStorageRoot(), targetStorageKey);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(outPath, "w");
  let totalBytes = 0;

  try {
    for (const partNum of [...partNumbers].sort((a, b) => a - b)) {
      const partPath = getPartFilePath(uploadId, partNum);
      const buf = fs.readFileSync(partPath);
      fs.writeSync(fd, buf);
      hash.update(buf);
      totalBytes += buf.byteLength;
    }
  } finally {
    fs.closeSync(fd);
  }

  return { totalBytes, sha256: hash.digest("hex") };
}

export function cleanupMultipartParts(uploadId: string): void {
  const dir = path.join(getStorageRoot(), "multipart", uploadId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
