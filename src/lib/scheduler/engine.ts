/**
 * UI- and provider-independent production scheduling & working-minute engine (PRD §5.5).
 * Matches docs/test-vectors.json: parallel_groups_days, review_window, and delay_case.
 */

import { addWorkingDays, isWorkingDay } from "@/lib/calendar/working-days";

export interface StudioCalendarConfig {
  workingDays: readonly string[]; // e.g. ['mon','tue','wed','thu','fri','sat']
  holidays: readonly string[]; // YYYY-MM-DD
  workStartHour: number; // 9
  workEndHour: number; // 17
  workingMinutesPerDay: number; // 480
}

export const DEFAULT_STUDIO_CALENDAR: StudioCalendarConfig = {
  workingDays: ["mon", "tue", "wed", "thu", "fri", "sat"],
  holidays: [],
  workStartHour: 9,
  workEndHour: 17,
  workingMinutesPerDay: 480,
};

export interface MilestoneGroupItem {
  id: string;
  plannedDays: number;
  parallelWithPrev: boolean;
  status: string;
}

/**
 * Groups sequential milestones where `parallelWithPrev = true` shares a group with its predecessor.
 * Returns the critical-path elapsed working days: SUM(MAX(group)) (CLOCK-01).
 */
export function computeParallelGroupDays(groups: number[][]): number {
  return groups.reduce((total, grp) => {
    if (grp.length === 0) return total;
    return total + Math.max(...grp);
  }, 0);
}

export function groupMilestonesByParallelism(items: MilestoneGroupItem[]): MilestoneGroupItem[][] {
  const groups: MilestoneGroupItem[][] = [];
  for (const item of items) {
    if (item.parallelWithPrev && groups.length > 0) {
      groups[groups.length - 1].push(item);
    } else {
      groups.push([item]);
    }
  }
  return groups;
}

export interface DelayInterval {
  kind: "critical_wait" | "noncritical" | "hold" | "studio";
  startMinute: number;
  endMinute: number;
}

/**
 * Unions overlapping eligible intervals (`critical_wait` and `hold`) at working-minute granularity.
 * Never double-counts overlapping waits/holds, and excludes `noncritical` slack and `studio` delays (CLOCK-02).
 */
export function unionEligibleDelayMinutes(intervals: DelayInterval[]): number {
  const eligible = intervals
    .filter((iv) => (iv.kind === "critical_wait" || iv.kind === "hold") && iv.endMinute > iv.startMinute)
    .map((iv) => ({ start: iv.startMinute, end: iv.endMinute }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  if (eligible.length === 0) return 0;

  let total = 0;
  let curStart = eligible[0].start;
  let curEnd = eligible[0].end;

  for (let i = 1; i < eligible.length; i++) {
    const next = eligible[i];
    if (next.start <= curEnd) {
      curEnd = Math.max(curEnd, next.end);
    } else {
      total += curEnd - curStart;
      curStart = next.start;
      curEnd = next.end;
    }
  }
  total += curEnd - curStart;
  return total;
}

/**
 * Computes the adjusted contractual due date from the locked baseline date,
 * net eligible delay minutes (aggregated before ceiling to whole working days),
 * and any client-approved scope days (PRD §5.5, CLOCK-02).
 */
export function computeAdjustedContractualDueDate(input: {
  baselineDueDate: string;
  netEligibleDelayMinutes: number;
  approvedScopeDays?: number;
  calendar?: StudioCalendarConfig;
}): string {
  const cal = input.calendar ?? DEFAULT_STUDIO_CALENDAR;
  const delayDays =
    input.netEligibleDelayMinutes > 0
      ? Math.ceil(input.netEligibleDelayMinutes / cal.workingMinutesPerDay)
      : 0;
  const totalShiftDays = delayDays + (input.approvedScopeDays ?? 0);
  if (totalShiftDays <= 0) return input.baselineDueDate;
  return addWorkingDays(input.baselineDueDate, totalShiftDays, cal.workingDays, cal.holidays);
}

/**
 * Computes the exact studio-local end timestamp (`YYYY-MM-DDTHH:MM`) of a client review window
 * (e.g., 480 working minutes = 8 working hours), skipping non-working days, studio holidays,
 * and any paused hold windows (CLOCK-03).
 */
export function computeReviewWindowEnd(input: {
  startLocalIso: string; // YYYY-MM-DDTHH:MM in studio local time
  workingMinutes: number;
  calendar?: StudioCalendarConfig;
  holdRanges?: Array<{ startLocalIso: string; endLocalIso: string }>;
}): string {
  const cal = input.calendar ?? DEFAULT_STUDIO_CALENDAR;
  const [datePart, timePart] = input.startLocalIso.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);

  // Use UTC Date purely as a wall-clock arithmetic container for studio-local time
  const cursor = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));

  const parsedHolds = (input.holdRanges ?? []).map((h) => {
    const [sd, st] = h.startLocalIso.split("T");
    const [sy, sm, sday] = sd.split("-").map(Number);
    const [sh, smin] = st.split(":").map(Number);
    const [ed, et] = h.endLocalIso.split("T");
    const [ey, em, eday] = ed.split("-").map(Number);
    const [eh, emin] = et.split(":").map(Number);
    return {
      startMs: Date.UTC(sy, sm - 1, sday, sh, smin, 0),
      endMs: Date.UTC(ey, em - 1, eday, eh, emin, 0),
    };
  });

  let remaining = input.workingMinutes;
  while (remaining > 0) {
    const isoDate = cursor.toISOString().slice(0, 10);
    const hour = cursor.getUTCHours();
    const ms = cursor.getTime();
    const inHold = parsedHolds.some((h) => ms >= h.startMs && ms < h.endMs);

    if (
      !inHold &&
      isWorkingDay(isoDate, cal.workingDays, cal.holidays) &&
      hour >= cal.workStartHour &&
      hour < cal.workEndHour
    ) {
      remaining -= 1;
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }

  return cursor.toISOString().slice(0, 16);
}

/**
 * Counts working days late: forecast vs currentDueDate.
 * <= 0 -> on_track; 1 -> at_risk; > 1 -> delayed (PRD §5.5).
 */
export function deriveProjectHealth(
  projectedFinish: string | null,
  currentDueDate: string | null,
  calendar: StudioCalendarConfig = DEFAULT_STUDIO_CALENDAR
): "on_track" | "at_risk" | "delayed" {
  if (!projectedFinish || !currentDueDate || projectedFinish <= currentDueDate) {
    return "on_track";
  }
  const oneWorkdayLate = addWorkingDays(currentDueDate, 1, calendar.workingDays, calendar.holidays);
  if (projectedFinish <= oneWorkdayLate) {
    return "at_risk";
  }
  return "delayed";
}
