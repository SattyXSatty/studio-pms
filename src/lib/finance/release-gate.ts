/**
 * Pure obligation-based master release gate (PRD §8.6, FIN-02, FIN-04).
 * Matches all 13 `release_cases` in docs/test-vectors.json.
 */

export type ObligationReleaseState =
  | "settled"
  | "credited"
  | "unbilled"
  | "open"
  | "invoiced"
  | "post_release_unpaid";

export interface MasterReleaseInput {
  isActiveMember: boolean;
  creativeApproved: boolean;
  financialGateEnabled: boolean;
  obligations: ObligationReleaseState[];
  hasReleaseOverrideForRequestedDeliverable?: boolean;
  // Advance override NEVER unlocks master release (FIN-04)
  hasAdvanceOverrideOnly?: boolean;
}

export interface MasterReleaseDecision {
  allow: boolean;
  reason:
    | "allowed"
    | "missing_membership"
    | "creative_pending"
    | "no_signed_schedule"
    | "obligations_unsettled";
}

export function evaluateMasterRelease(input: MasterReleaseInput): MasterReleaseDecision {
  // Membership & creative approval are ALWAYS required, regardless of any financial override
  if (!input.isActiveMember) {
    return { allow: false, reason: "missing_membership" };
  }
  if (!input.creativeApproved) {
    return { allow: false, reason: "creative_pending" };
  }
  if (!input.financialGateEnabled) {
    return { allow: true, reason: "allowed" };
  }
  if (input.hasReleaseOverrideForRequestedDeliverable) {
    return { allow: true, reason: "allowed" };
  }
  // Empty schedule fails the locked financial gate even when no invoice is unpaid (PRD §8.4)
  if (input.obligations.length === 0) {
    return { allow: false, reason: "no_signed_schedule" };
  }

  const allReleaseObligationsSatisfied = input.obligations.every(
    (st) => st === "settled" || st === "credited" || st === "post_release_unpaid"
  );
  if (!allReleaseObligationsSatisfied) {
    return { allow: false, reason: "obligations_unsettled" };
  }

  return { allow: true, reason: "allowed" };
}
