import crypto from "node:crypto";
import { getAdminPool } from "@/db";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { sanitizeReturnRoute } from "@/lib/auth/return-route";
import { createSession } from "@/lib/auth/session";
import { sendEmail } from "@/lib/providers/email";

function hashMagicToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:magic`).update(raw).digest("hex");
}

export async function requestMagicLink(
  email: string,
  returnToRaw?: string
): Promise<{ sent: boolean; devVerifyUrl?: string; reason?: string }> {
  const pool = getAdminPool();
  const normalized = email.trim().toLowerCase();
  const now = getStudioNow();
  const nowDate = getStudioDateString(now);
  const returnTo = sanitizeReturnRoute(returnToRaw);

  // Rate limit: max 5 magic-link requests per email in 15 minutes
  const windowStart = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const rateRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM magic_link_tokens WHERE lower(email) = $1 AND created_at >= $2`,
    [normalized, windowStart]
  );
  if ((rateRes.rows[0]?.cnt ?? 0) >= 5) {
    return { sent: false, reason: "rate_limited" };
  }

  const userRes = await pool.query(
    `SELECT u.id, u.studio_id, u.name, u.email, u.side, u.status,
            sm.access_ends_on::text AS access_ends_on, sm.status AS membership_status
     FROM users u
     LEFT JOIN studio_memberships sm ON sm.user_id = u.id
     WHERE lower(u.email) = $1`,
    [normalized]
  );

  const user = userRes.rows[0];
  // Never reveal whether an email exists; email sign-in links are for active client users ONLY (P1 #9)
  if (!user || user.status !== "active" || user.side !== "client") {
    return { sent: true };
  }

  // Invalidate any older unused sign-in links for this user before issuing a new one (P1 #13)
  await pool.query(
    `UPDATE magic_link_tokens SET used_at = $1 WHERE user_id = $2 AND used_at IS NULL`,
    [now.toISOString(), user.id]
  );

  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashMagicToken(rawToken);
  const ttlMinutes = Number(process.env.MAGIC_LINK_TTL_MINUTES || "15");
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);

  await pool.query(
    `INSERT INTO magic_link_tokens (id, studio_id, user_id, email, token_hash, return_to, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      `mlt_${crypto.randomUUID()}`,
      user.studio_id,
      user.id,
      user.email,
      tokenHash,
      returnTo,
      expiresAt.toISOString(),
      now.toISOString(),
    ]
  );

  const appUrl = process.env.APP_URL || "http://localhost:3000";
  // Points to safe GET confirmation page that POSTs to /api/auth/verify so email scanners cannot burn tokens
  const verifyUrl = `${appUrl}/auth/verify?token=${encodeURIComponent(rawToken)}`;

  await sendEmail({
    to: user.email,
    subject: "Sign in to Pipeline by Xperienz",
    text: `Hi ${user.name},\n\nUse this single-use sign-in link (valid for ${ttlMinutes} minutes):\n${verifyUrl}\n\nDestination: ${returnTo}`,
    metadata: { returnTo, userId: user.id, verifyUrl },
  });

  return {
    sent: true,
    devVerifyUrl: process.env.EMAIL_PROVIDER === "local-capture" ? verifyUrl : undefined,
  };
}

export async function verifyMagicLinkToken(
  rawToken: string
): Promise<{ ok: true; sessionToken: string; returnTo: string; expiresAt: Date } | { ok: false; reason: string }> {
  const pool = getAdminPool();
  const tokenHash = hashMagicToken(rawToken);
  const now = getStudioNow();
  const nowDate = getStudioDateString(now);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const res = await client.query(
      `SELECT t.*, u.side, u.status AS user_status,
              sm.status AS membership_status, sm.access_ends_on::text AS access_ends_on
       FROM magic_link_tokens t
       JOIN users u ON u.id = t.user_id
       LEFT JOIN studio_memberships sm ON sm.user_id = u.id
       WHERE t.token_hash = $1
       FOR UPDATE OF t`,
      [tokenHash]
    );
    const row = res.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "invalid_token" };
    }
    if (row.used_at) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "already_used" };
    }
    if (new Date(row.expires_at).getTime() <= now.getTime()) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "expired" };
    }
    if (row.user_status !== "active") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "user_inactive" };
    }
    if (row.side === "studio" && (row.membership_status !== "active" || (row.access_ends_on && row.access_ends_on < nowDate))) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "access_expired" };
    }

    await client.query(`UPDATE magic_link_tokens SET used_at = $1 WHERE id = $2`, [
      now.toISOString(),
      row.id,
    ]);
    await client.query("COMMIT");

    const session = await createSession(row.studio_id, row.user_id);
    return {
      ok: true,
      sessionToken: session.token,
      returnTo: sanitizeReturnRoute(row.return_to),
      expiresAt: session.expiresAt,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
