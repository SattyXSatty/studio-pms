/**
 * Pure per-currency financial reconciliation engine (PRD §8.4, FIN-01, FIN-03).
 * Never mixes INR and USD; keeps cash, TDS, write-offs, credits, and reversals separate.
 */

export interface ReconciliationProject {
  currency: "INR" | "USD";
  valueMinor: number;
  wonDate: string | null; // YYYY-MM-DD
}

export interface ReconciliationPayment {
  receivedOn: string;
  amountMinor: number;
  tdsMinor: number;
}

export interface ReconciliationAdjustment {
  effectiveOn: string;
  kind: "write_off" | "credit" | "payment_reversal";
  amountMinor: number;
}

export interface ReconciliationInvoice {
  currency: "INR" | "USD";
  issueDate: string | null;
  dueDate: string | null;
  totalMinor: number;
  status: string;
  payments: ReconciliationPayment[];
  adjustments: ReconciliationAdjustment[];
}

export interface CurrencyPeriodSummary {
  booked_minor: number;
  invoiced_minor: number;
  cash_minor: number;
  tds_minor: number;
  settled_minor: number;
  outstanding_minor: number;
  overdue_minor: number;
}

export function computeInvoiceDueMinor(
  totalMinor: number,
  payments: ReconciliationPayment[],
  adjustments: ReconciliationAdjustment[],
  asOfDate?: string
): number {
  let settled = 0;
  for (const p of payments) {
    if (!asOfDate || p.receivedOn <= asOfDate) {
      settled += p.amountMinor + p.tdsMinor;
    }
  }
  for (const adj of adjustments) {
    if (!asOfDate || adj.effectiveOn <= asOfDate) {
      if (adj.kind === "write_off" || adj.kind === "credit") {
        settled += adj.amountMinor;
      } else if (adj.kind === "payment_reversal") {
        settled -= adj.amountMinor;
      }
    }
  }
  return Math.max(0, totalMinor - settled);
}

export function reconcilePeriodByCurrency(input: {
  periodStart: string;
  asOf: string;
  projects: ReconciliationProject[];
  invoices: ReconciliationInvoice[];
}): Record<"INR" | "USD", CurrencyPeriodSummary> {
  const result: Record<"INR" | "USD", CurrencyPeriodSummary> = {
    INR: {
      booked_minor: 0,
      invoiced_minor: 0,
      cash_minor: 0,
      tds_minor: 0,
      settled_minor: 0,
      outstanding_minor: 0,
      overdue_minor: 0,
    },
    USD: {
      booked_minor: 0,
      invoiced_minor: 0,
      cash_minor: 0,
      tds_minor: 0,
      settled_minor: 0,
      outstanding_minor: 0,
      overdue_minor: 0,
    },
  };

  for (const p of input.projects) {
    if (p.wonDate && p.wonDate >= input.periodStart && p.wonDate <= input.asOf) {
      result[p.currency].booked_minor += p.valueMinor;
    }
  }

  for (const inv of input.invoices) {
    if (inv.status === "void" || inv.status === "draft") continue;
    if (!inv.issueDate || inv.issueDate > input.asOf) continue;

    const bucket = result[inv.currency];
    if (inv.issueDate >= input.periodStart) {
      bucket.invoiced_minor += inv.totalMinor;
    }

    for (const pay of inv.payments) {
      if (pay.receivedOn >= input.periodStart && pay.receivedOn <= input.asOf) {
        bucket.cash_minor += pay.amountMinor;
        bucket.tds_minor += pay.tdsMinor;
      }
    }
    for (const adj of inv.adjustments) {
      if (adj.effectiveOn >= input.periodStart && adj.effectiveOn <= input.asOf) {
        if (adj.kind === "payment_reversal") {
          bucket.cash_minor -= adj.amountMinor;
        }
      }
    }

    const due = computeInvoiceDueMinor(inv.totalMinor, inv.payments, inv.adjustments, input.asOf);
    bucket.outstanding_minor += due;
    if (inv.dueDate && inv.dueDate < input.asOf) {
      bucket.overdue_minor += due;
    }
  }

  for (const curr of ["INR", "USD"] as const) {
    result[curr].settled_minor = result[curr].cash_minor + result[curr].tds_minor;
  }

  return result;
}
