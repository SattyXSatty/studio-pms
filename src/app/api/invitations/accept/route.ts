import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getStudioNow } from "@/lib/clock";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";

const acceptSchema = z.object({
  token: z.string().min(1),
});

function hashInviteToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:invite`).update(raw).digest("hex");
}

/**
 * Accepts a project-scoped client invitation, activating user & project_members.status = 'active'.
 * Before this endpoint succeeds, the invited client receives 404 on the project.
 */
export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = acceptSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Missing invitation token" }, { status: 400 });
  }

  const tokenHash = hashInviteToken(parsed.data.token);
  const now = getStudioNow();
  const nowIso = now.toISOString();

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const invRes = await client.query(
      `SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE`,
      [tokenHash]
    );
    const inv = invRes.rows[0];
    if (!inv || inv.revoked_at) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invitation invalid or revoked" }, { status: 404 });
    }
    if (inv.accepted_at) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });
    }
    if (new Date(inv.expires_at).getTime() <= now.getTime()) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invitation expired" }, { status: 410 });
    }

    const userRes = await client.query(
      `UPDATE users SET status = 'active'
       WHERE studio_id = $1 AND lower(email) = lower($2)
       RETURNING id, name, email`,
      [inv.studio_id, inv.email]
    );
    const user = userRes.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invited user record missing" }, { status: 404 });
    }

    if (inv.project_id) {
      await client.query(
        `UPDATE project_members
         SET status = 'active', accepted_at = $1
         WHERE studio_id = $2 AND project_id = $3 AND user_id = $4`,
        [nowIso, inv.studio_id, inv.project_id, user.id]
      );
    }

    // Link accepted client portal user to their client_contacts directory record
    await client.query(
      `UPDATE client_contacts
       SET user_id = $1, updated_at = now()
       WHERE studio_id = $2 AND lower(email) = lower($3) AND user_id IS NULL`,
      [user.id, inv.studio_id, inv.email]
    );

    await client.query(`UPDATE invitations SET accepted_at = $1 WHERE id = $2`, [nowIso, inv.id]);
    await client.query("COMMIT");

    const session = await createSession(inv.studio_id, user.id);
    const response = NextResponse.json({
      ok: true,
      userId: user.id,
      projectId: inv.project_id,
      sessionToken: session.token,
    });
    response.cookies.set(SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      expires: session.expiresAt,
    });
    return response;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Could not accept invitation";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
