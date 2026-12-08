import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const waiveSchema = z.object({
  reason: z.string().min(3),
});

/**
 * Waives a counted round due to studio error (PRD §6.3).
 * Sets `counted = false`, records `waived_reason` & `round_adjustments` audit row, keeps `ordinal`.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id: roundId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = waiveSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Waive reason required" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upd = await client.query(
      `UPDATE rounds SET counted = false, waived_reason = $1
       WHERE id = $2 AND studio_id = $3
       RETURNING id, project_id, ordinal`,
      [parsed.data.reason.trim(), roundId, ctx.studioId]
    );
    const r = upd.rows[0];
    if (!r) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await client.query(
      `INSERT INTO round_adjustments (id, studio_id, project_id, round_id, delta, reason, actor_id, created_at)
       VALUES ($1,$2,$3,$4,-1,$5,$6,$7)`,
      [`radj_${crypto.randomUUID().slice(0, 8)}`, ctx.studioId, r.project_id, roundId, parsed.data.reason.trim(), ctx.userId, nowIso]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: r.project_id,
      actorId: ctx.userId,
      verb: "round.waived",
      objectType: "round",
      objectId: roundId,
      visibilityScope: "client_safe",
      data: { ordinal: r.ordinal, reason: parsed.data.reason.trim() },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, roundId, ordinal: r.ordinal, counted: false });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Waive failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
