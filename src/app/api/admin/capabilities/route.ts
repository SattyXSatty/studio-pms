import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const patchSchema = z
  .object({
    role: z.enum(["design_head", "artist"]),
    capability: z.enum(["prospects.view_without_amounts", "finals.download", "team_load.view_all_artists"]),
    enabled: z.boolean(),
  })
  .strict();

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.capabilities.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT role, capability, enabled, changed_by, changed_at FROM capability_settings WHERE studio_id = $1`,
    [ctx.studioId]
  );
  return NextResponse.json({ capabilities: res.rows });
}

export async function PATCH(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.capabilities.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid capability setting" }, { status: 400 });
  }

  const pool = getAdminPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const prevRes = await client.query(
      `SELECT enabled FROM capability_settings WHERE studio_id = $1 AND role = $2 AND capability = $3`,
      [ctx.studioId, parsed.data.role, parsed.data.capability]
    );
    const beforeEnabled = Boolean(prevRes.rows[0]?.enabled ?? false);

    await client.query(
      `INSERT INTO capability_settings (studio_id, role, capability, enabled, changed_by, changed_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (studio_id, role, capability)
       DO UPDATE SET enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, changed_at = now()`,
      [ctx.studioId, parsed.data.role, parsed.data.capability, parsed.data.enabled, ctx.userId]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "capability.updated",
      objectType: "capability",
      objectId: `${parsed.data.role}:${parsed.data.capability}`,
      visibilityScope: "studio_admin",
      data: {
        role: parsed.data.role,
        capability: parsed.data.capability,
        beforeEnabled,
        afterEnabled: parsed.data.enabled,
        enabled: parsed.data.enabled,
      },
    });
    await client.query("COMMIT");
    return NextResponse.json({ ok: true, ...parsed.data });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Capability update rejected";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
