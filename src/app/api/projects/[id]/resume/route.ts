import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import {
  computeAdjustedContractualDueDate,
  unionEligibleDelayMinutes,
  type DelayInterval,
} from "@/lib/scheduler/engine";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const resumeSchema = z.object({
  endOffsetMinutes: z.number().int().min(0).optional(),
});

/**
 * Resumes a held project, closes the open hold interval, and recomputes adjusted contractual due date
 * using unioned working minutes (never double-counting overlapping waits/holds).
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
  const raw = await request.json().catch(() => ({}));
  const parsed = resumeSchema.safeParse(raw);
  const nowIso = getStudioNow().toISOString();

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pRes = await client.query(
      `SELECT id, stage, original_due_date::text AS original_due_date FROM projects WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [projectId, ctx.studioId]
    );
    const project = pRes.rows[0];
    if (!project) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await client.query(
      `UPDATE wait_intervals
       SET ended_at = $1, end_offset_minutes = COALESCE($2, end_offset_minutes)
       WHERE project_id = $3 AND kind = 'hold' AND ended_at IS NULL`,
      [nowIso, parsed.success ? parsed.data.endOffsetMinutes ?? null : null, projectId]
    );

    const waitRes = await client.query(
      `SELECT kind, start_offset_minutes, end_offset_minutes FROM wait_intervals
       WHERE project_id = $1 AND start_offset_minutes IS NOT NULL AND end_offset_minutes IS NOT NULL`,
      [projectId]
    );
    const intervals: DelayInterval[] = waitRes.rows.map((r) => ({
      kind: r.kind,
      startMinute: Number(r.start_offset_minutes),
      endMinute: Number(r.end_offset_minutes),
    }));
    const netMinutes = unionEligibleDelayMinutes(intervals);
    const adjustedDue = project.original_due_date
      ? computeAdjustedContractualDueDate({
          baselineDueDate: project.original_due_date,
          netEligibleDelayMinutes: netMinutes,
        })
      : null;

    await client.query(
      `UPDATE projects
       SET stage = 'in_production', on_hold_since = NULL, hold_reason = NULL,
           current_due_date = COALESCE($1, current_due_date)
       WHERE id = $2`,
      [adjustedDue, projectId]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "project.resumed",
      objectType: "project",
      objectId: projectId,
      visibilityScope: "client_safe",
      data: { netCriticalDelayMinutes: netMinutes, adjustedDueDate: adjustedDue },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      stage: "in_production",
      netCriticalDelayMinutes: netMinutes,
      currentDueDate: adjustedDue,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Could not resume project";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
