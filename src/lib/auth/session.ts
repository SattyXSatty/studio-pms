import crypto from "node:crypto";
import { cookies } from "next/headers";
import { getAdminPool, type AuthContext, type StudioRole } from "@/db";
import { getStudioDateString, getStudioNow } from "@/lib/clock";

export const SESSION_COOKIE_NAME = "pipeline_session";
export const ADMIN_BACKUP_COOKIE_NAME = "pipeline_admin_session";
export const PREVIEW_TTL_MINUTES = 30;

function hashToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", secret).update(raw).digest("hex");
}

export async function createSession(
  studioId: string,
  userId: string,
  previewAsUserId: string | null = null
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const pool = getAdminPool();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(rawToken);
  const sessionId = `ses_${crypto.randomUUID()}`;
  const now = getStudioNow();
  // Preview sessions auto-expire after 30 minutes; regular sessions last 30 days
  const ttlMs = previewAsUserId
    ? PREVIEW_TTL_MINUTES * 60 * 1000
    : Number(process.env.SESSION_TTL_DAYS || "30") * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(now.getTime() + ttlMs);

  await pool.query(
    `INSERT INTO sessions (id, studio_id, user_id, token_hash, preview_as_user_id, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [sessionId, studioId, userId, tokenHash, previewAsUserId, expiresAt.toISOString(), now.toISOString()]
  );

  return { token: rawToken, sessionId, expiresAt };
}

export async function revokeSessionByToken(rawToken: string | null | undefined): Promise<void> {
  if (!rawToken) return;
  const pool = getAdminPool();
  const tokenHash = hashToken(rawToken);
  await pool.query(
    `UPDATE sessions SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL`,
    [getStudioNow().toISOString(), tokenHash]
  );
}

export async function revokeUserSessions(userId: string): Promise<void> {
  const pool = getAdminPool();
  const now = getStudioNow().toISOString();
  await pool.query(
    `UPDATE sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
    [now, userId]
  );
}

export function extractCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

export async function resolveAuthContextFromToken(rawToken: string | null | undefined): Promise<AuthContext | null> {
  if (!rawToken) return null;
  const pool = getAdminPool();
  const tokenHash = hashToken(rawToken);
  const now = getStudioNow();
  const nowDate = getStudioDateString(now);

  const res = await pool.query(
    `SELECT
       s.id AS session_id,
       s.studio_id,
       s.user_id,
       s.preview_as_user_id,
       s.expires_at,
       s.revoked_at,
       u.key AS user_key,
       u.name AS user_name,
       u.email,
       u.side,
       u.client_company_id,
       u.status AS user_status,
       sm.roles AS studio_roles,
       sm.is_freelance,
       sm.access_ends_on::text AS access_ends_on,
       sm.status AS membership_status
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN studio_memberships sm ON sm.user_id = u.id
     WHERE s.token_hash = $1`,
    [tokenHash]
  );

  const row = res.rows[0];
  if (!row) return null;
  if (row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
  if (row.user_status !== "active") return null;

  if (row.side === "studio") {
    if (row.membership_status !== "active") return null;
    if (row.access_ends_on && row.access_ends_on < nowDate) return null;
  }

  // If this is an audited read-only Admin preview session, resolve target user's context with isPreview=true
  if (row.preview_as_user_id) {
    const isActorAdmin =
      row.side === "studio" && Array.isArray(row.studio_roles) && row.studio_roles.includes("admin");
    if (!isActorAdmin) return null;

    const targetRes = await pool.query(
      `SELECT
         u.id, u.studio_id, u.key, u.name, u.email, u.side, u.client_company_id, u.status,
         sm.roles AS studio_roles, sm.is_freelance, sm.access_ends_on::text AS access_ends_on
       FROM users u
       LEFT JOIN studio_memberships sm ON sm.user_id = u.id
       WHERE u.id = $1 AND u.studio_id = $2`,
      [row.preview_as_user_id, row.studio_id]
    );
    const t = targetRes.rows[0];
    if (!t) return null;

    return {
      studioId: t.studio_id,
      userId: t.id,
      userKey: t.key,
      userName: t.name,
      email: t.email,
      side: t.side,
      studioRoles: (t.studio_roles ?? []) as StudioRole[],
      clientCompanyId: t.client_company_id,
      isFreelance: Boolean(t.is_freelance),
      accessEndsOn: t.access_ends_on ?? null,
      isPreview: true,
      previewActorId: row.user_id,
    };
  }

  return {
    studioId: row.studio_id,
    userId: row.user_id,
    userKey: row.user_key,
    userName: row.user_name,
    email: row.email,
    side: row.side,
    studioRoles: (row.studio_roles ?? []) as StudioRole[],
    clientCompanyId: row.client_company_id,
    isFreelance: Boolean(row.is_freelance),
    accessEndsOn: row.access_ends_on ?? null,
    isPreview: false,
    previewActorId: null,
  };
}

export async function getRequestAuthContext(request?: Request): Promise<AuthContext | null> {
  if (request) {
    const authHeader = request.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      return resolveAuthContextFromToken(authHeader.slice(7).trim());
    }
    const cookieToken = extractCookieValue(request, SESSION_COOKIE_NAME);
    if (cookieToken) {
      return resolveAuthContextFromToken(cookieToken);
    }
  }

  try {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE_NAME)?.value;
    return resolveAuthContextFromToken(token);
  } catch {
    return null;
  }
}
