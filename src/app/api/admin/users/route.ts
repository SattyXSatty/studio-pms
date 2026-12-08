import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { isValidStudioRoleCombination } from "@/lib/policy/roles";

const createUserSchema = z
  .object({
    name: z.string().min(1),
    email: z.string().email(),
    side: z.enum(["studio", "client"]),
    roles: z.array(z.string()).optional(),
    clientCompanyId: z.string().nullable().optional(),
    isFreelance: z.boolean().optional(),
    accessEndsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .strict();

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT u.id, u.key, u.name, u.email, u.side,
            CASE
              WHEN u.status = 'invited' AND inv.id IS NULL THEN 'not_invited'
              ELSE u.status
            END AS status,
            u.client_company_id,
            cc.name AS client_company_name,
            sm.roles AS studio_roles, sm.is_freelance, sm.access_ends_on::text AS access_ends_on,
            inv.id AS pending_invite_id
     FROM users u
     LEFT JOIN client_companies cc ON cc.id = u.client_company_id
     LEFT JOIN studio_memberships sm ON sm.user_id = u.id
     LEFT JOIN LATERAL (
       SELECT i.id
       FROM invitations i
       WHERE i.studio_id = u.studio_id
         AND lower(i.email) = lower(u.email)
         AND i.accepted_at IS NULL
         AND i.revoked_at IS NULL
       ORDER BY i.created_at DESC
       LIMIT 1
     ) inv ON true
     WHERE u.studio_id = $1
     ORDER BY u.side DESC, u.name ASC`,
    [ctx.studioId]
  );

  return NextResponse.json({ users: res.rows });
}

export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const { name, email, side, roles, clientCompanyId, isFreelance, accessEndsOn } = parsed.data;

  // Reject mixed studio/client identity atomically (AUTH-03)
  if (side === "studio" && clientCompanyId) {
    return NextResponse.json({ error: "Cannot mix studio and client identity" }, { status: 400 });
  }
  if (side === "client" && (roles && roles.length > 0)) {
    return NextResponse.json({ error: "Client users cannot hold studio roles" }, { status: 400 });
  }
  if (side === "client" && !clientCompanyId) {
    return NextResponse.json({ error: "Client user requires clientCompanyId" }, { status: 400 });
  }
  if (side === "studio") {
    if (!roles || !isValidStudioRoleCombination(roles)) {
      return NextResponse.json(
        { error: "Invalid studio role combination. Allowed: single role or Admin + Sales only." },
        { status: 400 }
      );
    }
  }

  const pool = getAdminPool();
  const client = await pool.connect();
  const uid = `usr_${crypto.randomUUID().slice(0, 8)}`;
  const key = email.split("@")[0].toLowerCase().replace(/[^a-z0-9]/g, "") + "_" + uid.slice(-4);

  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO users (id, studio_id, key, name, email, side, client_company_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'active')`,
      [uid, ctx.studioId, key, name, email.toLowerCase(), side, side === "client" ? clientCompanyId : null]
    );
    if (side === "studio" && roles) {
      await client.query(
        `INSERT INTO studio_memberships (user_id, studio_id, roles, sign_in_method, is_freelance, access_ends_on, status)
         VALUES ($1,$2,$3,$4,$5,$6,'active')`,
        [uid, ctx.studioId, roles, isFreelance ? "email_link" : "google", Boolean(isFreelance), accessEndsOn ?? null]
      );
    }
    await client.query("COMMIT");
    return NextResponse.json({ user: { id: uid, key, name, email, side, roles: roles ?? [] } }, { status: 201 });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
