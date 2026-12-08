import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import {
  ADMIN_BACKUP_COOKIE_NAME,
  createSession,
  extractCookieValue,
  getRequestAuthContext,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";

/**
 * Starts an audited, strictly read-only 30-minute Admin preview session.
 * Keeps the preview token server-side ONLY in an httpOnly cookie — NEVER returned in JSON.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ userId: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.preview_as")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { userId: targetUserId } = await context.params;
  const pool = getAdminPool();
  const targetRes = await pool.query(
    `SELECT id, name FROM users WHERE id = $1 AND studio_id = $2`,
    [targetUserId, ctx.studioId]
  );
  if (targetRes.rowCount === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const logId = `prv_${crypto.randomUUID()}`;
  const now = getStudioNow().toISOString();
  await pool.query(
    `INSERT INTO admin_preview_logs (id, studio_id, admin_user_id, target_user_id, reason, started_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [logId, ctx.studioId, ctx.userId, targetUserId, "Admin read-only preview", now]
  );

  // Preserve Admin's current session token in a separate httpOnly cookie so Exit restores it cleanly
  const currentAdminToken =
    extractCookieValue(request, SESSION_COOKIE_NAME) ||
    (request.headers.get("authorization")?.startsWith("Bearer ")
      ? request.headers.get("authorization")!.slice(7).trim()
      : null);

  const previewSession = await createSession(ctx.studioId, ctx.userId, targetUserId);
  const response = NextResponse.json({
    ok: true,
    previewLogId: logId,
    expiresAt: previewSession.expiresAt.toISOString(),
    targetUser: targetRes.rows[0],
  });
  response.cookies.set(SESSION_COOKIE_NAME, previewSession.token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: previewSession.expiresAt,
  });
  if (currentAdminToken) {
    response.cookies.set(ADMIN_BACKUP_COOKIE_NAME, currentAdminToken, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      expires: previewSession.expiresAt,
    });
  }
  return response;
}
