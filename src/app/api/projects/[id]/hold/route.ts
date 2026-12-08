import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const holdSchema = z.object({
  reason: z.string().min(3),
  startOffsetMinutes: z.number().int().min(0).optional(),
  endOffsetMinutes: z.number().int().min(0).optional(),
});

/**
 * Places a project on hold, pausing the delivery clock and recording a hold interval (PRD §5.5).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = holdSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Hold reason is required" }, { status: 400 });
  }

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pRes = await client.query(
      `SELECT id, stage FROM projects WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [projectId, ctx.studioId]
    );
    if (pRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await client.query(
      `UPDATE projects SET stage = 'on_hold', on_hold_since = $1, hold_reason = $2 WHERE id = $3`,
      [nowIso, parsed.data.reason.trim(), projectId]
    );

    const intervalId = `wi_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO wait_intervals (id, studio_id, project_id, kind, reason, start_offset_minutes, end_offset_minutes, started_at, actor_id)
       VALUES ($1,$2,$3,'hold',$4,$5,$6,$7,$8)`,
      [
        intervalId,
        ctx.studioId,
        projectId,
        parsed.data.reason.trim(),
        parsed.data.startOffsetMinutes ?? null,
        parsed.data.endOffsetMinutes ?? null,
        nowIso,
        ctx.userId,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "project.held",
      objectType: "project",
      objectId: projectId,
      visibilityScope: "client_safe",
      data: { reason: parsed.data.reason.trim(), intervalId },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, stage: "on_hold", intervalId, onHoldSince: nowIso });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Could not place project on hold";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
