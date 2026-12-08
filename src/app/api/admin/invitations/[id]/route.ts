import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { sendEmail } from "@/lib/providers/email";

const actionSchema = z
  .object({
    action: z.enum(["revoke", "resend"]),
  })
  .strict();

function hashInviteToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:invite`).update(raw).digest("hex");
}

/**
 * Admin-only Revoke or Resend for pending invitations (PRD §10.4).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  }

  const { id: inviteId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action. Expected revoke or resend." }, { status: 400 });
  }

  const pool = getAdminPool();
  const client = await pool.connect();
  const now = getStudioNow();
  const nowIso = now.toISOString();

  try {
    await client.query("BEGIN");
    const invRes = await client.query(
      `SELECT id, email, side, roles, project_id, accepted_at, revoked_at
       FROM invitations WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [inviteId, ctx.studioId]
    );
    const inv = invRes.rows[0];
    if (!inv) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (inv.accepted_at) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invitation has already been accepted" }, { status: 409 });
    }

    if (parsed.data.action === "revoke") {
      await client.query(
        `UPDATE invitations SET revoked_at = $1 WHERE id = $2`,
        [nowIso, inviteId]
      );
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId: inv.project_id ?? null,
        actorId: ctx.userId,
        verb: "invitation.revoked",
        objectType: "invitation",
        objectId: inviteId,
        visibilityScope: "studio_admin",
        data: { email: inv.email },
      });
      await client.query("COMMIT");
      return NextResponse.json({ ok: true, id: inviteId, status: "revoked", revokedAt: nowIso });
    }

    // Resend: rotate token, clear revoked_at if needed, extend expiry by 7 days
    const rawToken = crypto.randomBytes(24).toString("base64url");
    const tokenHash = hashInviteToken(rawToken);
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await client.query(
      `UPDATE invitations SET token_hash = $1, expires_at = $2, revoked_at = NULL WHERE id = $3`,
      [tokenHash, expiresAt, inviteId]
    );
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: inv.project_id ?? null,
      actorId: ctx.userId,
      verb: "invitation.resent",
      objectType: "invitation",
      objectId: inviteId,
      visibilityScope: "studio_admin",
      data: { email: inv.email, expiresAt },
    });
    await client.query("COMMIT");

    const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    const inviteUrl = `${appUrl}/invite?token=${encodeURIComponent(rawToken)}`;
    await sendEmail({
      to: inv.email,
      subject: "Reminder: You are invited to Pipeline by Xperienz",
      text: `Accept your invitation to Pipeline:\n${inviteUrl}\n\nThis link expires in 7 days.`,
      metadata: { inviteId, inviteUrl, resent: true },
    });

    return NextResponse.json({
      ok: true,
      id: inviteId,
      status: "pending",
      expiresAt,
      ...(process.env.EMAIL_PROVIDER === "local-capture" ? { devInviteUrl: inviteUrl } : {}),
    });
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: "Could not update invitation" }, { status: 400 });
  } finally {
    client.release();
  }
}
