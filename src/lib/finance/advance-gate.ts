/**
 * Pure advance-gate evaluator (PRD §8.6, FIN-04).
 * Brief lock requires the advance obligation to be settled when `advanceRequired` is true,
 * UNLESS an explicit, audited `advance_override` is recorded for the project.
 * An advance override NEVER settles the obligation and NEVER permits client master release.
 */

export interface AdvanceGateInput {
  advanceRequired: boolean;
  advanceObligationStatus: "unbilled" | "invoiced" | "settled" | "credited" | null;
  hasAuditedAdvanceOverride: boolean;
}

export interface AdvanceGateResult {
  allowed: boolean;
  reason: "not_required" | "advance_settled" | "audited_override" | "advance_unpaid";
}

export function evaluateAdvanceGate(input: AdvanceGateInput): AdvanceGateResult {
  if (!input.advanceRequired) {
    return { allowed: true, reason: "not_required" };
  }
  if (input.advanceObligationStatus === "settled" || input.advanceObligationStatus === "credited") {
    return { allowed: true, reason: "advance_settled" };
  }
  if (input.hasAuditedAdvanceOverride) {
    return { allowed: true, reason: "audited_override" };
  }
  return { allowed: false, reason: "advance_unpaid" };
}
