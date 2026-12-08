/**
 * Deterministic Studio Clock (Asia/Kolkata by default).
 * In local demo and automated tests, set CLOCK_FIXED_ISO (e.g. 2026-11-24T10:18:00+05:30).
 * Tests can also override the clock in-process via setClockOverride() without mutating DB state.
 */

let inProcessOverride: Date | null = null;

export function setClockOverride(iso: string | Date | null): void {
  if (iso === null) {
    inProcessOverride = null;
  } else {
    inProcessOverride = typeof iso === "string" ? new Date(iso) : iso;
  }
}

export function getStudioNow(): Date {
  if (inProcessOverride) {
    return new Date(inProcessOverride.getTime());
  }
  const fixed = process.env.CLOCK_FIXED_ISO;
  if (fixed) {
    return new Date(fixed);
  }
  return new Date();
}

/**
 * Returns YYYY-MM-DD in studio timezone (Asia/Kolkata).
 */
export function getStudioDateString(date: Date = getStudioNow()): string {
  const tz = process.env.STUDIO_TIMEZONE || "Asia/Kolkata";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "11";
  const d = parts.find((p) => p.type === "day")?.value ?? "24";
  return `${y}-${m}-${d}`;
}
