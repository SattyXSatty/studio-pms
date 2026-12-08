import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { cleanupMultipartParts } from "@/lib/providers/storage";

/**
 * Cleans up expired (>7 days) abandoned multipart upload sessions and removes orphaned part files (MEDIA-01).
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const expired = await pool.query(
    `UPDATE upload_sessions
     SET status = 'expired'
     WHERE studio_id = $1 AND status = 'active' AND expires_at <= $2
     RETURNING id`,
    [ctx.studioId, nowIso]
  );

  for (const row of expired.rows) {
    cleanupMultipartParts(row.id);
  }

  return NextResponse.json({
    ok: true,
    cleanedCount: expired.rowCount ?? 0,
    cleanedUploadIds: expired.rows.map((r) => r.id),
  });
}
