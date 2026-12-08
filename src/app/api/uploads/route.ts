import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { MAX_UPLOAD_BYTES, PART_SIGN_TTL_SECONDS, signPartUrl } from "@/lib/providers/storage";

const createUploadSchema = z.object({
  projectId: z.string().min(1),
  filename: z.string().min(1),
  mime: z.string().default("application/octet-stream"),
  totalSizeBytes: z.number().int().positive(),
  partSizeBytes: z.number().int().min(1024).max(100 * 1024 * 1024).default(10 * 1024 * 1024),
  expectedChecksum: z.string().optional(),
});

export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const body = await request.json().catch(() => null);
  const parsed = createUploadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid upload payload" }, { status: 400 });
  }

  // Enforce 20 GiB hard limit (MEDIA-01: 20 GB accepted, 20 GB + 1 byte rejected)
  if (parsed.data.totalSizeBytes > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: "File exceeds maximum allowed size of 20 GiB", maxBytes: MAX_UPLOAD_BYTES },
      { status: 413 }
    );
  }

  // Verify caller can access project via RLS
  const canAccessProject = await withAuthContext(ctx, async (client) => {
    const r = await client.query(`SELECT id FROM projects WHERE id = $1`, [parsed.data.projectId]);
    return (r.rowCount ?? 0) > 0;
  });
  if (!canAccessProject) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const now = getStudioNow();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // 7-day resume window
  const uploadId = `upl_${crypto.randomUUID()}`;
  const storageKey = `uploads/${parsed.data.projectId}/${uploadId}/${parsed.data.filename}`;

  const pool = getAdminPool();
  await pool.query(
    `INSERT INTO upload_sessions (id, studio_id, project_id, user_id, filename, mime, total_size_bytes, part_size_bytes, expected_checksum, status, storage_key, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11,$12)`,
    [
      uploadId,
      ctx.studioId,
      parsed.data.projectId,
      ctx.userId,
      parsed.data.filename,
      parsed.data.mime,
      parsed.data.totalSizeBytes,
      parsed.data.partSizeBytes,
      parsed.data.expectedChecksum ?? null,
      storageKey,
      expiresAt.toISOString(),
      now.toISOString(),
    ]
  );

  const partSignExp = Math.floor(now.getTime() / 1000) + PART_SIGN_TTL_SECONDS;
  return NextResponse.json(
    {
      uploadId,
      storageKey,
      expiresAt: expiresAt.toISOString(),
      partSignExpiresAtEpochSec: partSignExp,
      sampleSignedPartUrl: signPartUrl(uploadId, 1, partSignExp),
    },
    { status: 201 }
  );
}
