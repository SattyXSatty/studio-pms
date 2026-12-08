import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import {
  computeOverrunWorkingDays,
  computeProjectScheduleProjection,
} from "@/lib/scheduler/project-schedule";

export interface RecomputeScheduleResult {
  totalPlannedDays: number;
  remainingWorkdays: number;
  projectedFinish: string | null;
  planExceedsContractDays: boolean;
  dates: {
    original_due_date: string | null;
    current_due_date: string | null;
    projected_finish: string | null;
  };
  timelineChangeRequest: {
    id: string;
    type: "timeline";
    daysImpact: number;
    status: string;
    description: string;
  } | null;
}

/**
 * Recomputes milestone planned & projected dates, project operational `projected_finish`,
 * and `plan_exceeds_contract_days` using the single shared `computeProjectScheduleProjection()` function.
 *
 * When `createTimelineCrIfOverrun` is true and the project has a locked brief (`brief_locked_at` set),
 * raises a pending `'timeline'` change request with `days_impact = working days between current_due_date
 * and the plan's Final-delivery date` (0 if slack remains).
 * NEVER alters signed `original_due_date` or `current_due_date` — only Client Owner approval does that.
 * NEVER copies internal studio edit reasons into the client-visible CR description.
 */
export async function recomputeProjectSchedule(
  adminClient: PoolClient,
  opts: {
    studioId: string;
    projectId: string;
    actorId: string;
    createTimelineCrIfOverrun: boolean;
  }
): Promise<RecomputeScheduleResult> {
  const now = getStudioNow();
  const nowIso = now.toISOString();
  const todayStudio = getStudioDateString(now);

  const studioRes = await adminClient.query(
    `SELECT working_days, holidays FROM studios WHERE id = $1`,
    [opts.studioId]
  );
  const workingDays: string[] = studioRes.rows[0]?.working_days ?? ["mon", "tue", "wed", "thu", "fri", "sat"];
  const holidays: string[] = (studioRes.rows[0]?.holidays || []).map((d: Date | string) =>
    typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)
  );

  const projRes = await adminClient.query(
    `SELECT id, contract_days, brief_locked_at::text, original_due_date::text, current_due_date::text
     FROM projects WHERE id = $1 FOR UPDATE`,
    [opts.projectId]
  );
  const project = projRes.rows[0];

  const msRows = (
    await adminClient.query(
      `SELECT id, ordinal, planned_days, parallel_with_prev, status,
              planned_start::text, planned_end::text, actual_end::text, projected_end::text
       FROM milestones
       WHERE project_id = $1 AND archived_at IS NULL
       ORDER BY ordinal ASC`,
      [opts.projectId]
    )
  ).rows;

  const projection = computeProjectScheduleProjection({
    milestones: msRows.map((r) => ({
      id: r.id,
      plannedDays: Number(r.planned_days),
      parallelWithPrev: Boolean(r.parallel_with_prev),
      status: r.status,
      plannedStart: r.planned_start,
      plannedEnd: r.planned_end,
      actualEnd: r.actual_end,
      projectedEnd: r.projected_end,
    })),
    briefLockedAt: project.brief_locked_at,
    todayStudio,
    workingDays,
    holidays,
    recomputePlannedDates: true,
  });

  // Persist recomputed planned_start / planned_end / projected_end on every unfinished milestone
  for (let i = 0; i < msRows.length; i++) {
    if (msRows[i].status !== "done") {
      const pm = projection.milestones[i];
      await adminClient.query(
        `UPDATE milestones
         SET planned_start = $1::date,
             planned_end = $2::date,
             projected_end = $3::date
         WHERE id = $4`,
        [pm.plannedStart, pm.plannedEnd, pm.projectedEnd, pm.id]
      );
    }
  }

  const newProjectedFinish = projection.projectedFinish;
  const currentDue = project.current_due_date ? String(project.current_due_date).slice(0, 10) : null;
  const overrunDays = computeOverrunWorkingDays(currentDue, newProjectedFinish, workingDays, holidays);
  const planExceedsContractDays = project.brief_locked_at
    ? overrunDays > 0
    : projection.totalPlannedDays > Number(project.contract_days);

  const updProj = await adminClient.query(
    `UPDATE projects
     SET projected_finish = $1::date,
         plan_exceeds_contract_days = $2
     WHERE id = $3
     RETURNING original_due_date::text, current_due_date::text, projected_finish::text`,
    [newProjectedFinish, planExceedsContractDays, opts.projectId]
  );

  let timelineChangeRequest: RecomputeScheduleResult["timelineChangeRequest"] = null;

  if (opts.createTimelineCrIfOverrun && project.brief_locked_at && overrunDays > 0) {
    const description = `Timeline adjustment (+${overrunDays} working ${overrunDays === 1 ? "day" : "days"}) due to updated milestone schedule`;
    const crId = `cr_tl_${crypto.randomUUID().slice(0, 8)}`;
    await adminClient.query(
      `INSERT INTO change_requests (id, studio_id, project_id, type, description, amount_minor, currency, days_impact, status, created_at)
       VALUES ($1,$2,$3,'timeline',$4,NULL,NULL,$5,'pending_approval',$6)`,
      [crId, opts.studioId, opts.projectId, description, overrunDays, nowIso]
    );
    await recordActivityAndOutbox(adminClient, {
      studioId: opts.studioId,
      projectId: opts.projectId,
      actorId: opts.actorId,
      verb: "change_request.created",
      objectType: "change_request",
      objectId: crId,
      visibilityScope: "client_safe",
      data: { type: "timeline", daysImpact: overrunDays },
    });
    timelineChangeRequest = {
      id: crId,
      type: "timeline",
      daysImpact: overrunDays,
      status: "pending_approval",
      description,
    };
  }

  return {
    totalPlannedDays: projection.totalPlannedDays,
    remainingWorkdays: projection.remainingWorkdays,
    projectedFinish: newProjectedFinish,
    planExceedsContractDays,
    dates: updProj.rows[0],
    timelineChangeRequest,
  };
}
