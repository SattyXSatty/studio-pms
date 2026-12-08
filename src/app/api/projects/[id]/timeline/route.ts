import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioDateString } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";
import {
  computeAdjustedContractualDueDate,
  deriveProjectHealth,
  unionEligibleDelayMinutes,
  type DelayInterval,
} from "@/lib/scheduler/engine";
import { computeProjectScheduleProjection } from "@/lib/scheduler/project-schedule";

/**
 * PRD §7.5 Timeline data contract:
 * Returns distinct originalDueDate, currentDueDate (adjusted contractual), projectedFinish (forecast),
 * netCriticalDelayMinutes, milestones (with role-redacted owners), clientWaitSegments, holdSegments,
 * and approvedDateAdjustments.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: projectId } = await context.params;
  const todayStudio = getStudioDateString();

  const payload = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT p.id, p.code, p.name, p.stage, p.contract_days, p.calendar_version,
              p.brief_locked_at::text, p.original_due_date::text, p.current_due_date::text,
              p.projected_finish::text, p.on_hold_since, p.hold_reason,
              s.working_days, s.holidays, s.working_minutes_per_day
       FROM projects p
       JOIN studios s ON s.id = p.studio_id
       WHERE p.id = $1 OR p.code = $1 OR p.previous_code = $1
       LIMIT 1`,
      [projectId]
    );
    const project = pRes.rows[0];
    if (!project) return null;
    const pid = project.id;

    const msRes = await client.query(
      `SELECT m.id, m.name, m.ordinal, m.kind, m.planned_days, m.parallel_with_prev, m.completion_rule,
              m.deliverable_kind, m.status, m.planned_start::text, m.planned_end::text, m.actual_start::text,
              m.actual_end::text, m.projected_end::text, m.owner_id, m.owner_ids, u.name AS owner_name
       FROM milestones m
       LEFT JOIN users u ON u.id = m.owner_id
       WHERE m.project_id = $1 AND m.archived_at IS NULL
       ORDER BY m.ordinal ASC`,
      [pid]
    );

    const waitRes = await client.query(
      `SELECT id, milestone_id, kind, reason, start_offset_minutes, end_offset_minutes,
              started_at, ended_at
       FROM wait_intervals
       WHERE project_id = $1
       ORDER BY created_at ASC`,
      [pid]
    );

    const adjRes = await client.query(
      `SELECT id, days_added, reason, approved_at
       FROM approved_date_adjustments
       WHERE project_id = $1
       ORDER BY approved_at ASC`,
      [pid]
    );

    // Derive net critical delay minutes from wait_intervals without double-counting overlaps
    const delayIntervals: DelayInterval[] = waitRes.rows
      .filter((w) => w.start_offset_minutes !== null && w.end_offset_minutes !== null)
      .map((w) => ({
        kind: w.kind,
        startMinute: Number(w.start_offset_minutes),
        endMinute: Number(w.end_offset_minutes),
      }));

    const netCriticalDelayMinutes = unionEligibleDelayMinutes(delayIntervals);
    const approvedScopeDays = adjRes.rows.reduce((sum, r) => sum + Number(r.days_added), 0);

    const holidays: string[] = (project.holidays || []).map((d: Date | string) =>
      typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)
    );
    const calendar = {
      workingDays: project.working_days as string[],
      holidays,
      workStartHour: 9,
      workEndHour: 17,
      workingMinutesPerDay: Number(project.working_minutes_per_day || 480),
    };

    const originalDueDate: string | null = project.original_due_date ?? null;
    const computedAdjustedDue = originalDueDate
      ? computeAdjustedContractualDueDate({
          baselineDueDate: originalDueDate,
          netEligibleDelayMinutes: netCriticalDelayMinutes,
          approvedScopeDays,
          calendar,
        })
      : null;

    const currentDueDate =
      computedAdjustedDue && (!project.current_due_date || computedAdjustedDue > project.current_due_date)
        ? computedAdjustedDue
        : project.current_due_date ?? computedAdjustedDue;

    // Use the single shared projection function for milestone dates & projectedFinish
    const projection = computeProjectScheduleProjection({
      milestones: msRes.rows.map((m) => ({
        id: m.id,
        plannedDays: Number(m.planned_days),
        parallelWithPrev: Boolean(m.parallel_with_prev),
        status: m.status,
        plannedStart: m.planned_start,
        plannedEnd: m.planned_end,
        actualEnd: m.actual_end,
        projectedEnd: m.projected_end,
      })),
      briefLockedAt: project.brief_locked_at,
      todayStudio,
      workingDays: calendar.workingDays,
      holidays,
      recomputePlannedDates: false,
    });

    const computedMilestones = msRes.rows.map((m, idx) => {
      const pm = projection.milestones[idx];
      return {
        ...m,
        planned_days: pm.plannedDays,
        planned_start: pm.plannedStart,
        planned_end: pm.plannedEnd,
        actual_end: pm.actualEnd,
        projected_end: pm.projectedEnd,
      };
    });

    const remainingWorkdays = projection.remainingWorkdays;
    const projectedFinish =
      projection.projectedFinish ??
      project.projected_finish ??
      (project.brief_locked_at ? addWorkingDays(todayStudio, remainingWorkdays, calendar.workingDays, holidays) : null);

    const health = deriveProjectHealth(projectedFinish, currentDueDate, calendar);
    const ballInCourt =
      project.stage === "on_hold"
        ? "on_hold"
        : computedMilestones.some((m) => m.status === "with_client" || m.status === "blocked_client")
          ? "client"
          : "studio";

    // Redact internal artist IDs for client viewers (PRD §7.5 & §10.2)
    const milestones = computedMilestones.map((m) => ({
      id: m.id,
      name: m.name,
      ordinal: m.ordinal,
      kind: m.kind,
      status: m.status,
      plannedDays: Number(m.planned_days),
      parallelWithPrev: Boolean(m.parallel_with_prev),
      completionRule: m.completion_rule,
      deliverableKind: m.deliverable_kind || "video",
      plannedStart: m.planned_start,
      plannedEnd: m.planned_end,
      actualStart: m.actual_start,
      actualEnd: m.actual_end,
      projectedEnd: m.projected_end,
      ...(ctx.side === "studio" ? { ownerId: m.owner_id, ownerName: m.owner_name ?? null, ownerIds: m.owner_ids } : {}),
    }));

    return {
      projectId: project.id,
      code: project.code,
      stage: project.stage,
      today: todayStudio,
      briefLockedAt: project.brief_locked_at,
      originalDueDate,
      currentDueDate,
      projectedFinish,
      health,
      ballInCourt,
      contractedDays: Number(project.contract_days),
      calendarVersion: project.calendar_version,
      workingCalendar: calendar,
      netCriticalDelayMinutes,
      clientDelayDays: Math.ceil(netCriticalDelayMinutes / Number(project.working_minutes_per_day || 480)),
      approvedExtensionDays: approvedScopeDays,
      remainingWorkdays,
      milestones,
      clientWaitSegments: waitRes.rows.filter((w) => w.kind === "critical_wait" || w.kind === "noncritical"),
      holdSegments: waitRes.rows.filter((w) => w.kind === "hold"),
      approvedDateAdjustments: adjRes.rows,
    };
  });

  if (!payload) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(payload);
}
