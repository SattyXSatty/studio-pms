/**
 * Pure studio working-day calculator (PRD §5.5, DECISIONS.md).
 * Default calendar: Mon–Sat working days (Sunday off), plus recorded studio holidays.
 * Lock date is Day 0; contracted workdays start counting on the next eligible working date.
 */

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function isWorkingDay(
  isoDate: string,
  workingDays: readonly string[] = ["mon", "tue", "wed", "thu", "fri", "sat"],
  holidays: readonly string[] = []
): boolean {
  if (holidays.includes(isoDate)) return false;
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayName = DAY_NAMES[utc.getUTCDay()];
  return workingDays.includes(dayName);
}

/**
 * Adds `workdays` eligible studio working days after `startDateIso` (Day 0).
 * Example (CLOCK-01): addWorkingDays("2026-11-12", 12) => "2026-11-26".
 */
export function addWorkingDays(
  startDateIso: string,
  workdays: number,
  workingDays: readonly string[] = ["mon", "tue", "wed", "thu", "fri", "sat"],
  holidays: readonly string[] = []
): string {
  if (!Number.isInteger(workdays) || workdays < 0) {
    throw new Error("workdays must be a non-negative integer");
  }
  const [y, m, d] = startDateIso.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d));
  let remaining = workdays;

  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const iso = cursor.toISOString().slice(0, 10);
    if (isWorkingDay(iso, workingDays, holidays)) {
      remaining -= 1;
    }
  }

  return cursor.toISOString().slice(0, 10);
}

/**
 * Counts how many studio working days lie strictly after `fromIso` up to and including `toIso`.
 * Returns 0 if `toIso <= fromIso`.
 */
export function countWorkingDaysBetween(
  fromIso: string,
  toIso: string,
  workingDays: readonly string[] = ["mon", "tue", "wed", "thu", "fri", "sat"],
  holidays: readonly string[] = []
): number {
  if (toIso <= fromIso) return 0;
  const [y, m, d] = fromIso.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d));
  let count = 0;
  for (let guard = 0; guard < 1000; guard++) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const iso = cursor.toISOString().slice(0, 10);
    if (isWorkingDay(iso, workingDays, holidays)) {
      count += 1;
    }
    if (iso >= toIso) break;
  }
  return count;
}
