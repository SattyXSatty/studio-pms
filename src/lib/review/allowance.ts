/**
 * Pure review round allowance & fairness evaluator (PRD §6.3–6.4, REVIEW-02, free_reopen_case).
 */

export interface RoundSubmissionEvaluationInput {
  includedRounds: number;
  grantedExtraRounds: number;
  usedBefore: number;
  reopenCount: number;
  newCount: number;
  hasFlaggedConflict: boolean;
}

export interface RoundSubmissionEvaluation {
  allowSubmission: boolean;
  counted: boolean;
  usedAfter: number;
  code:
    | "allowed_counted"
    | "allowed_free_reopen"
    | "blocked_conflict"
    | "blocked_empty"
    | "blocked_allowance_exhausted_mixed"
    | "blocked_allowance_exhausted";
  offerFreeReopenOnly?: boolean;
}

export function evaluateRoundSubmission(
  input: RoundSubmissionEvaluationInput
): RoundSubmissionEvaluation {
  if (input.hasFlaggedConflict) {
    return {
      allowSubmission: false,
      counted: false,
      usedAfter: input.usedBefore,
      code: "blocked_conflict",
    };
  }
  if (input.reopenCount === 0 && input.newCount === 0) {
    return {
      allowSubmission: false,
      counted: false,
      usedAfter: input.usedBefore,
      code: "blocked_empty",
    };
  }
  // Exclusively reopened items NEVER consume a round, even at exhausted allowance (free_reopen_case)
  if (input.newCount === 0 && input.reopenCount > 0) {
    return {
      allowSubmission: true,
      counted: false,
      usedAfter: input.usedBefore,
      code: "allowed_free_reopen",
    };
  }

  const totalAllowance = input.includedRounds + input.grantedExtraRounds;
  if (input.usedBefore >= totalAllowance) {
    if (input.reopenCount > 0) {
      return {
        allowSubmission: false,
        counted: false,
        usedAfter: input.usedBefore,
        code: "blocked_allowance_exhausted_mixed",
        offerFreeReopenOnly: true,
      };
    }
    return {
      allowSubmission: false,
      counted: false,
      usedAfter: input.usedBefore,
      code: "blocked_allowance_exhausted",
    };
  }

  return {
    allowSubmission: true,
    counted: true,
    usedAfter: input.usedBefore + 1,
    code: "allowed_counted",
  };
}
