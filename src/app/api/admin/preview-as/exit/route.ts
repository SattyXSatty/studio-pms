import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import {
  ADMIN_BACKUP_COOKIE_NAME,
  extractCookieValue,
  getRequestAuthContext,
  revokeSessionByToken,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";

/**
 * Exits an active read-only Admin preview session, revokes the preview token,
 * marks `admin_preview_logs.ended_at`, and restores the Admin's original session cookie.
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx || !ctx.isPreview || !ctx.previewActorId) {
    return NextResponse.json({ error: "Not in a preview session" }, { status: 400 });
  }

  const previewToken =
    extractCookieValue(request, SESSION_COOKIE_NAME) ||
    (request.headers.get("authorization")?.startsWith("Bearer ")
      ? request.headers.get("authorization")!.slice(7).trim()
      : null);
  const adminBackupToken = extractCookieValue(request, ADMIN_BACKUP_COOKIE_NAME);

  await revokeSessionByToken(previewToken);

  const pool = getAdminPool();
  await pool.query(
    `UPDATE admin_preview_logs
     SET ended_at = $1
     WHERE studio_id = $2 AND admin_user_id = $3 AND target_user_id = $4 AND ended_at IS NULL`,
    [getStudioNow().toISOString(), ctx.studioId, ctx.previewActorId, ctx.userId]
  );

  const response = NextResponse.json({ ok: true, exitedPreview: true });
  if (adminBackupToken) {
    response.cookies.set(SESSION_COOKIE_NAME, adminBackupToken, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
  } else {
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  }
  response.cookies.set(ADMIN_BACKUP_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
