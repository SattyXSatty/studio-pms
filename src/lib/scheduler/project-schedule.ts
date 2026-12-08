import { addWorkingDays, countWorkingDaysBetween, isWorkingDay } from "@/lib/calendar/working-days";
import { computeParallelGroupDays, groupMilestonesByParallelism } from "@/lib/scheduler/engine";

export interface ScheduleMilestoneInput {
  id: string;
  plannedDays: number;
  parallelWithPrev: boolean;
  status: string;
  plannedStart: string | null;
  plannedEnd: string | null;
  actualEnd: string | null;
  projectedEnd: string | null;
}

export interface ProjectedMilestoneDates {
  id: string;
  plannedDays: number;
  plannedStart: string | null;
  plannedEnd: string | null;
  actualEnd: string | null;
  projectedEnd: string | null;
}

export interface ProjectScheduleProjection {
  milestones: ProjectedMilestoneDates[];
  totalPlannedDays: number;
  remainingWorkdays: number;
  finalDeliveryDate: string | null;
  projectedFinish: string | null;
}

/**
 * Single source of truth for projecting milestone dates and project `projectedFinish`.
 * Used identically by:
 *   - `recomputeProjectSchedule()` (persisting milestone dates, `projects.projected_finish`, and auto timeline CRs)
 *   - `GET /api/projects/[id]/timeline` (timeline graph, health badge, and header chip)
 *
 * Guarantees the header chip, timeline graph, Final-delivery milestone date, `projects.projected_finish`,
 * and auto-raised timeline change requests always agree to the exact day.
 */
export function computeProjectScheduleProjection(input: {
  milestones: ScheduleMilestoneInput[];
  briefLockedAt: string | null;
  todayStudio: string;
  workingDays: readonly string[];
  holidays: readonly string[];
  recomputePlannedDates?: boolean;
}): ProjectScheduleProjection {
  const { milestones, briefLockedAt, todayStudio, workingDays, holidays, recomputePlannedDates = false } = input;

  const allMapped = milestones.map((m) => ({
    id: m.id,
    plannedDays: Number(m.plannedDays),
    parallelWithPrev: Boolean(m.parallelWithPrev),
    status: m.status,
  }));
  const allGroups = groupMilestonesByParallelism(allMapped);
  const totalPlannedDays = computeParallelGroupDays(allGroups.map((g) => g.map((x) => x.plannedDays)));

  const remainingMapped = allMapped.filter((m) => m.status !== "done");
  const remGroups = groupMilestonesByParallelism(remainingMapped);
  const remainingWorkdays = computeParallelGroupDays(remGroups.map((g) => g.map((x) => x.plannedDays)));

  const minForecastDate = isWorkingDay(todayStudio, workingDays, holidays)
    ? todayStudio
    : addWorkingDays(todayStudio, 1, workingDays, holidays);

  const anchorStart = briefLockedAt ? String(briefLockedAt).slice(0, 10) : recomputePlannedDates ? todayStudio : null;

  let plannedCursor: string | null = anchorStart;
  let prevPlannedGroupStart: string | null = anchorStart;
  let prevPlannedGroupMaxEnd: string | null = anchorStart;

  let forecastCursor: string | null = null;
  let prevUnfinishedGroupStart: string | null = null;
  let seenUnfinished = false;

  const projected: ProjectedMilestoneDates[] = milestones.map((m, idx) => {
    const plannedDays = Number(m.plannedDays);
    const isParallel = idx > 0 && Boolean(m.parallelWithPrev);

    let plannedStart: string | null = m.plannedStart;
    let plannedEnd: string | null = m.plannedEnd;

    if (recomputePlannedDates && plannedCursor) {
      if (m.status === "done") {
        const doneEnd = m.actualEnd ?? m.plannedEnd ?? plannedCursor;
        plannedStart = m.plannedStart ?? plannedCursor;
        plannedEnd = m.plannedEnd ?? doneEnd;
        prevPlannedGroupStart = plannedStart;
        prevPlannedGroupMaxEnd = doneEnd;
        plannedCursor = doneEnd;
      } else if (isParallel && prevPlannedGroupStart) {
        plannedStart = prevPlannedGroupStart;
        plannedEnd = plannedDays > 0 ? addWorkingDays(plannedStart, plannedDays, workingDays, holidays) : plannedStart;
        if (!prevPlannedGroupMaxEnd || plannedEnd > prevPlannedGroupMaxEnd) {
          prevPlannedGroupMaxEnd = plannedEnd;
        }
        plannedCursor = prevPlannedGroupMaxEnd;
      } else {
        plannedStart = plannedCursor;
        plannedEnd = plannedDays > 0 ? addWorkingDays(plannedStart, plannedDays, workingDays, holidays) : plannedStart;
        prevPlannedGroupStart = plannedStart;
        prevPlannedGroupMaxEnd = plannedEnd;
        plannedCursor = plannedEnd;
      }
    } else {
      if (!plannedEnd && plannedCursor) {
        if (isParallel && prevPlannedGroupStart) {
          plannedStart = plannedStart ?? prevPlannedGroupStart;
          plannedEnd = plannedDays > 0 ? addWorkingDays(plannedStart, plannedDays, workingDays, holidays) : plannedStart;
        } else {
          plannedStart = plannedStart ?? plannedCursor;
          plannedEnd = plannedDays > 0 ? addWorkingDays(plannedCursor, plannedDays, workingDays, holidays) : plannedCursor;
        }
      }
      if (plannedEnd) {
        if (isParallel) {
          if (!prevPlannedGroupMaxEnd || plannedEnd > prevPlannedGroupMaxEnd) {
            prevPlannedGroupMaxEnd = plannedEnd;
          }
          plannedCursor = prevPlannedGroupMaxEnd;
        } else {
          prevPlannedGroupStart = plannedStart ?? plannedCursor;
          prevPlannedGroupMaxEnd = plannedEnd;
          plannedCursor = plannedEnd;
        }
      }
    }

    const actualEnd: string | null = m.actualEnd ?? (m.status === "done" ? plannedEnd : null);
    let projectedEnd: string | null = recomputePlannedDates ? null : m.projectedEnd;

    if (m.status === "done") {
      const doneDate = actualEnd ?? plannedEnd;
      if (doneDate) forecastCursor = doneDate;
    } else if (!seenUnfinished) {
      // First unfinished milestone: use its plannedEnd (or stored projectedEnd when reading) clamped >= minForecastDate
      const candidate = projectedEnd || plannedEnd || minForecastDate;
      projectedEnd = candidate < minForecastDate ? minForecastDate : candidate;
      prevUnfinishedGroupStart = plannedStart ?? forecastCursor ?? minForecastDate;
      forecastCursor = projectedEnd;
      seenUnfinished = true;
    } else if (isParallel) {
      const anchor = prevUnfinishedGroupStart ?? minForecastDate;
      const rolled = plannedDays > 0 ? addWorkingDays(anchor, plannedDays, workingDays, holidays) : anchor;
      const candidate = projectedEnd && projectedEnd > rolled ? projectedEnd : rolled;
      projectedEnd = candidate < minForecastDate ? minForecastDate : candidate;
      if (!forecastCursor || projectedEnd > forecastCursor) {
        forecastCursor = projectedEnd;
      }
    } else {
      const anchor = forecastCursor ?? minForecastDate;
      const rolled = plannedDays > 0 ? addWorkingDays(anchor, plannedDays, workingDays, holidays) : anchor;
      const candidate = projectedEnd && projectedEnd > rolled ? projectedEnd : rolled;
      projectedEnd = candidate < minForecastDate ? minForecastDate : candidate;
      prevUnfinishedGroupStart = anchor;
      forecastCursor = projectedEnd;
    }

    return {
      id: m.id,
      plannedDays,
      plannedStart,
      plannedEnd,
      actualEnd,
      projectedEnd,
    };
  });

  const unfinishedEnds = projected
    .filter((_, idx) => milestones[idx].status !== "done")
    .map((m) => m.projectedEnd)
    .filter((d): d is string => Boolean(d))
    .sort();

  const doneEnds = projected
    .map((m) => m.actualEnd ?? m.plannedEnd)
    .filter((d): d is string => Boolean(d))
    .sort();

  const finalDeliveryDate = unfinishedEnds.pop() ?? doneEnds.pop() ?? null;

  return {
    milestones: projected,
    totalPlannedDays,
    remainingWorkdays,
    finalDeliveryDate,
    projectedFinish: finalDeliveryDate,
  };
}

/**
 * Working days between the project's current contractual due date and the plan's Final-delivery date.
 * Returns 0 when the projected Final-delivery date is on or before the current due date (slack remains).
 */
export function computeOverrunWorkingDays(
  currentDueDate: string | null,
  finalDeliveryDate: string | null,
  workingDays: readonly string[] = ["mon", "tue", "wed", "thu", "fri", "sat"],
  holidays: readonly string[] = []
): number {
  if (!currentDueDate || !finalDeliveryDate || finalDeliveryDate <= currentDueDate) return 0;
  return countWorkingDaysBetween(currentDueDate, finalDeliveryDate, workingDays, holidays);
}
