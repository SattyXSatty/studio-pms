import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { assembleMultipartObject, cleanupMultipartParts } from "@/lib/providers/storage";

export async function POST(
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

  if (session.status === "completed") {
    return NextResponse.json({ ok: true, uploadId, status: "completed", deduplicated: true });
  }

  const partsRes = await pool.query(
    `SELECT part_number FROM upload_parts WHERE upload_session_id = $1 ORDER BY part_number ASC`,
    [uploadId]
  );
  const partNumbers = partsRes.rows.map((r) => Number(r.part_number));
  if (partNumbers.length === 0) {
    return NextResponse.json({ error: "No uploaded parts found" }, { status: 400 });
  }

  const assembled = assembleMultipartObject(uploadId, partNumbers, session.storage_key);
  if (session.expected_checksum && assembled.sha256 !== session.expected_checksum) {
    return NextResponse.json(
      { error: "Checksum mismatch", expected: session.expected_checksum, actual: assembled.sha256 },
      { status: 422 }
    );
  }

  cleanupMultipartParts(uploadId);

  const now = getStudioNow().toISOString();
  await pool.query(
    `UPDATE upload_sessions SET status = 'completed', completed_at = $1 WHERE id = $2`,
    [now, uploadId]
  );

  return NextResponse.json({
    ok: true,
    uploadId,
    status: "completed",
    totalBytes: assembled.totalBytes,
    sha256: assembled.sha256,
    storageKey: session.storage_key,
  });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: uploadId } = await context.params;
  const pool = getAdminPool();
  const res = await pool.query(
    `UPDATE upload_sessions SET status = 'aborted' WHERE id = $1 AND user_id = $2 RETURNING id`,
    [uploadId, ctx.userId]
  );
  if (res.rowCount === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });

  cleanupMultipartParts(uploadId);
  return NextResponse.json({ ok: true, uploadId, status: "aborted" });
}
