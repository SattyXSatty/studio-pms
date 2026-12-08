import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import {
  PART_SIGN_TTL_SECONDS,
  signPartUrl,
  verifyPartSignature,
  writeUploadPart,
} from "@/lib/providers/storage";

/**
 * GET: Returns completed parts and freshly renewed <=15-minute signed URLs for resume (MEDIA-01).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: uploadId } = await context.params;
  const pool = getAdminPool();
  const sRes = await pool.query(
    `SELECT * FROM upload_sessions WHERE id = $1 AND user_id = $2`,
    [uploadId, ctx.userId]
  );
  const session = sRes.rows[0];
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const now = getStudioNow();
  if (new Date(session.expires_at).getTime() <= now.getTime()) {
    await pool.query(`UPDATE upload_sessions SET status = 'expired' WHERE id = $1`, [uploadId]);
    return NextResponse.json({ error: "Upload session expired; start a new upload" }, { status: 410 });
  }

  const partsRes = await pool.query(
    `SELECT part_number, size_bytes, etag, checksum FROM upload_parts WHERE upload_session_id = $1 ORDER BY part_number ASC`,
    [uploadId]
  );

  const partSignExp = Math.floor(now.getTime() / 1000) + PART_SIGN_TTL_SECONDS;
  const nextPartNumber = (partsRes.rows[partsRes.rows.length - 1]?.part_number ?? 0) + 1;

  return NextResponse.json({
    uploadId,
    status: session.status,
    totalSizeBytes: Number(session.total_size_bytes),
    completedParts: partsRes.rows,
    renewedNextPartUrl: signPartUrl(uploadId, nextPartNumber, partSignExp),
    partSignExpiresAtEpochSec: partSignExp,
  });
}

/**
 * PUT: Uploads one part after verifying short-lived signature (<=15 min) and active session.
 */
export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: uploadId } = await context.params;
  const url = new URL(request.url);
  const partNumber = Number(url.searchParams.get("partNumber"));
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") || "";

  const now = getStudioNow();
  const nowEpochSec = Math.floor(now.getTime() / 1000);
  if (!partNumber || !exp || !sig || !verifyPartSignature(uploadId, partNumber, exp, sig, nowEpochSec)) {
    return NextResponse.json({ error: "Invalid or expired part signature" }, { status: 403 });
  }

  const pool = getAdminPool();
  const sRes = await pool.query(
    `SELECT * FROM upload_sessions WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [uploadId, ctx.userId]
  );
  const session = sRes.rows[0];
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (new Date(session.expires_at).getTime() <= now.getTime()) {
    return NextResponse.json({ error: "Upload session expired" }, { status: 410 });
  }

  const arrayBuf = await request.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  const written = writeUploadPart(uploadId, partNumber, buf);

  await pool.query(
    `INSERT INTO upload_parts (upload_session_id, part_number, size_bytes, etag, checksum, uploaded_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (upload_session_id, part_number)
     DO UPDATE SET size_bytes = EXCLUDED.size_bytes, etag = EXCLUDED.etag, checksum = EXCLUDED.checksum, uploaded_at = EXCLUDED.uploaded_at`,
    [uploadId, partNumber, written.sizeBytes, written.etag, written.checksum, now.toISOString()]
  );

  return NextResponse.json({ ok: true, partNumber, ...written });
}
