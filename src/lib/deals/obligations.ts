/**
 * Pure integer minor-unit obligation schedule splitter (PRD §8.2, §8.4).
 * Schedule percentages must total exactly 100%; any rounding remainder is allocated
 * to the final installment so SUM(principalMinor) === valueMinor exactly.
 */

export type ObligationTrigger =
  | "on_won"
  | "on_brief_lock"
  | "on_milestone"
  | "on_delivery"
  | "days_after_delivery";

export interface ScheduleInputItem {
  label: string;
  percent: number;
  trigger: ObligationTrigger;
  releaseRequired?: boolean;
}

export interface ComputedObligation {
  label: string;
  percent: number;
  principalMinor: number;
  currency: "INR" | "USD";
  trigger: ObligationTrigger;
  releaseRequired: boolean;
}

export const SCHEDULE_PRESETS: Record<string, ScheduleInputItem[]> = {
  "50/50": [
    { label: "Advance 50%", percent: 50, trigger: "on_won", releaseRequired: true },
    { label: "Final 50%", percent: 50, trigger: "on_delivery", releaseRequired: true },
  ],
  "100%": [
    { label: "Full Advance 100%", percent: 100, trigger: "on_won", releaseRequired: true },
  ],
  "40/40/20": [
    { label: "Advance 40%", percent: 40, trigger: "on_won", releaseRequired: true },
    { label: "Mid-project 40%", percent: 40, trigger: "on_milestone", releaseRequired: true },
    { label: "Final 20%", percent: 20, trigger: "on_delivery", releaseRequired: true },
  ],
};

export function splitObligations(
  valueMinor: number,
  currency: "INR" | "USD",
  items: ScheduleInputItem[]
): ComputedObligation[] {
  if (!Number.isInteger(valueMinor) || valueMinor < 0) {
    throw new Error("valueMinor must be a non-negative integer");
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("At least one payment schedule item is required");
  }

  const totalPct = items.reduce((acc, item) => acc + item.percent, 0);
  if (totalPct !== 100) {
    throw new Error(`Payment schedule percentages must sum to 100 (got ${totalPct})`);
  }

  let allocated = 0;
  return items.map((item, idx) => {
    const isLast = idx === items.length - 1;
    const principalMinor = isLast
      ? valueMinor - allocated
      : Math.floor((valueMinor * item.percent) / 100);
    allocated += principalMinor;
    return {
      label: item.label,
      percent: item.percent,
      principalMinor,
      currency,
      trigger: item.trigger,
      releaseRequired: item.releaseRequired ?? true,
    };
  });
}
