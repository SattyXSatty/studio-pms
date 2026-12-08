import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { isValidStudioRoleCombination } from "@/lib/policy/roles";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { sendEmail } from "@/lib/providers/email";

const createInviteSchema = z
  .object({
    email: z.string().email(),
    name: z.string().min(1).optional(),
    side: z.enum(["studio", "client"]),
    roles: z.array(z.string().min(1)).min(1),
    projectId: z.string().min(1).nullable().optional(),
    clientCompanyId: z.string().min(1).nullable().optional(),
    isBackupApprover: z.boolean().optional(),
    isFreelance: z.boolean().optional(),
    accessEndsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .strict();

function hashInviteToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:invite`).update(raw).digest("hex");
}

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT i.id, i.email, i.side, i.roles, i.project_id, i.client_company_id,
            i.is_backup_approver, i.is_freelance, i.access_ends_on::text AS access_ends_on,
            i.expires_at, i.accepted_at, i.revoked_at, i.created_at,
            u.name AS invited_by_name
     FROM invitations i
     LEFT JOIN users u ON u.id = i.invited_by
     WHERE i.studio_id = $1
     ORDER BY i.created_at DESC
     LIMIT 100`,
    [ctx.studioId]
  );

  return NextResponse.json({ invitations: res.rows });
}

export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = createInviteSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid invitation payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const input = parsed.data;
  const emailNorm = input.email.trim().toLowerCase();

  if (input.side === "studio") {
    if (!isValidStudioRoleCombination(input.roles)) {
      return NextResponse.json(
        { error: "Invalid studio role combination. Allowed: single role or Admin + Sales only." },
        { status: 400 }
      );
    }
    if (input.clientCompanyId) {
      return NextResponse.json({ error: "Studio invitations cannot attach a client company" }, { status: 400 });
    }
    if (input.isFreelance && (input.roles.length !== 1 || input.roles[0] !== "artist")) {
      return NextResponse.json({ error: "Freelancers can only have the Artist role." }, { status: 400 });
    }
    if (input.isFreelance && !input.accessEndsOn) {
      return NextResponse.json({ error: "Freelance studio invitations require an access end date" }, { status: 400 });
    }
    if (input.isFreelance && input.accessEndsOn && input.accessEndsOn < getStudioDateString()) {
      return NextResponse.json({ error: "Freelance access end date cannot be in the past" }, { status: 400 });
    }
  } else {
    if (!input.projectId) {
      return NextResponse.json({ error: "Client invitations must be scoped to a projectId" }, { status: 400 });
    }
    const validClientRole = input.roles.length === 1 && ["client_owner", "client_reviewer"].includes(input.roles[0]);
    if (!validClientRole) {
      return NextResponse.json({ error: "Client invitations must specify client_owner or client_reviewer" }, { status: 400 });
    }
  }

  const now = getStudioNow();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const rawToken = crypto.randomBytes(24).toString("base64url");
  const tokenHash = hashInviteToken(rawToken);
  const inviteId = `inv_${crypto.randomUUID().slice(0, 10)}`;

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Reject inviting an email that already belongs to an existing active or deactivated user
    const existingMember = await client.query(
      `SELECT u.id, u.side, u.status, cc.name AS client_company_name
       FROM users u
       LEFT JOIN client_companies cc ON cc.id = u.client_company_id
       WHERE u.studio_id = $1 AND lower(u.email) = $2 AND u.status IN ('active', 'deactivated')`,
      [ctx.studioId, emailNorm]
    );
    if ((existingMember.rowCount ?? 0) > 0) {
      const existing = existingMember.rows[0];
      await client.query("ROLLBACK");
      if (existing.side !== input.side) {
        const msg =
          existing.side === "client"
            ? `This email belongs to a ${existing.client_company_name || "client"} client user`
            : "This email belongs to a studio user";
        return NextResponse.json({ error: msg }, { status: 409 });
      }
      return NextResponse.json(
        { error: "Already a member — use Change role" },
        { status: 409 }
      );
    }

    // Reject a second pending invitation to the same email — direct callers to Resend
    const existingPending = await client.query(
      `SELECT id FROM invitations
       WHERE studio_id = $1 AND lower(email) = $2 AND accepted_at IS NULL AND revoked_at IS NULL
       FOR UPDATE`,
      [ctx.studioId, emailNorm]
    );
    if ((existingPending.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: "A pending invitation already exists for this email. Use Resend instead.",
          existingInviteId: existingPending.rows[0].id,
        },
        { status: 409 }
      );
    }

    let resolvedCompanyId = input.clientCompanyId ?? null;
    if (input.side === "client" && input.projectId && !resolvedCompanyId) {
      const pRes = await client.query(
        `SELECT client_company_id FROM projects WHERE id = $1 AND studio_id = $2`,
        [input.projectId, ctx.studioId]
      );
      if (pRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Project not found" }, { status: 404 });
      }
      resolvedCompanyId = pRes.rows[0].client_company_id;
    }

    await client.query(
      `INSERT INTO invitations (id, studio_id, email, side, roles, client_company_id, project_id, invited_by, expires_at, token_hash, is_backup_approver, is_freelance, access_ends_on, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        inviteId,
        ctx.studioId,
        emailNorm,
        input.side,
        input.roles,
        resolvedCompanyId,
        input.projectId ?? null,
        ctx.userId,
        expiresAt,
        tokenHash,
        Boolean(input.isBackupApprover && input.roles[0] === "client_reviewer"),
        Boolean(input.side === "studio" && input.isFreelance),
        input.side === "studio" && input.isFreelance ? input.accessEndsOn ?? null : null,
        now.toISOString(),
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: input.projectId ?? null,
      actorId: ctx.userId,
      verb: "invitation.created",
      objectType: "invitation",
      objectId: inviteId,
      visibilityScope: "studio_admin",
      data: { email: emailNorm, side: input.side, roles: input.roles, projectId: input.projectId ?? null },
    });

    await client.query("COMMIT");

    const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    const inviteUrl = `${appUrl}/invite?token=${encodeURIComponent(rawToken)}`;
    await sendEmail({
      to: emailNorm,
      subject: "You are invited to Pipeline by Xperienz",
      text: `Hi ${input.name || emailNorm},\n\nAccept your invitation to Pipeline:\n${inviteUrl}\n\nThis link expires in 7 days.`,
      metadata: { inviteId, inviteUrl, side: input.side, roles: input.roles },
    });

    return NextResponse.json(
      {
        ok: true,
        invitation: {
          id: inviteId,
          email: emailNorm,
          side: input.side,
          roles: input.roles,
          projectId: input.projectId ?? null,
          isFreelance: Boolean(input.side === "studio" && input.isFreelance),
          accessEndsOn: input.side === "studio" && input.isFreelance ? input.accessEndsOn ?? null : null,
          expiresAt,
        },
        ...(process.env.EMAIL_PROVIDER === "local-capture" ? { devInviteUrl: inviteUrl } : {}),
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create invitation" },
      { status: 400 }
    );
  } finally {
    client.release();
  }
}
