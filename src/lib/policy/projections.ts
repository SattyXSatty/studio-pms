import type { AuthContext } from "@/db";
import { hasStudioRole, isFinanceRole } from "@/lib/policy/roles";

export const PROJECT_PAYMENT_STATUS_SQL = `
  (
    SELECT CASE
      WHEN COUNT(*) FILTER (WHERE i.status <> 'void') = 0 THEN NULL
      WHEN COUNT(*) FILTER (WHERE i.status = 'overdue') > 0 THEN 'Overdue'
      WHEN COUNT(*) FILTER (WHERE i.status = 'paid') = COUNT(*) FILTER (WHERE i.status <> 'void') THEN 'Paid'
      WHEN COUNT(*) FILTER (WHERE i.status = 'partly_paid') > 0 THEN 'Partly paid'
      WHEN COUNT(*) FILTER (WHERE i.status = 'paid') > 0 THEN 'Advance received'
      ELSE 'Invoiced'
    END
    FROM invoices i
    WHERE i.project_id = p.id
  ) AS payment_status_label
`;

export const PROJECT_ADVANCE_STATUS_SQL = `
  (
    SELECT CASE
      WHEN EXISTS (
        SELECT 1 FROM invoices i
        LEFT JOIN obligations ob ON ob.id = i.obligation_id
        WHERE i.project_id = p.id
          AND i.status = 'paid'
          AND (ob.trigger = 'on_won' OR lower(i.label) LIKE '%advance%')
      ) THEN 'paid'
      WHEN EXISTS (
        SELECT 1 FROM invoices i
        LEFT JOIN obligations ob ON ob.id = i.obligation_id
        WHERE i.project_id = p.id
          AND i.status <> 'void'
          AND (ob.trigger = 'on_won' OR lower(i.label) LIKE '%advance%')
      ) THEN 'invoiced'
      WHEN EXISTS (
        SELECT 1 FROM invoices i
        WHERE i.project_id = p.id AND i.status = 'paid'
      ) THEN 'paid'
      WHEN EXISTS (
        SELECT 1 FROM invoices i
        WHERE i.project_id = p.id AND i.status <> 'void'
      ) THEN 'invoiced'
      ELSE 'not raised'
    END
  ) AS advance_status
`;

export interface RawProjectRow {
  id: string;
  code: string;
  name: string;
  client_company_id: string;
  client_name: string;
  billing_contact_email?: string;
  stage: string;
  campaign_key: string | null;
  value_minor: string | number;
  currency: string;
  schedule_label: string | null;
  included_rounds: number;
  extra_rounds_granted?: number | string | null;
  rounds_used?: number | string | null;
  milestones_done?: number | string | null;
  milestones_total?: number | string | null;
  contract_days: number;
  proof_on_file: boolean;
  po_number: string | null;
  quote_sent_at?: string | null;
  won_at?: string | null;
  sales_owner_name?: string | null;
  advance_status?: string | null;
  brief_locked_at: string | null;
  original_due_date: string | null;
  current_due_date: string | null;
  projected_finish: string | null;
  member_role?: string | null;
  is_backup_approver?: boolean | null;
  payment_status_label?: string;
  plan_exceeds_contract_days?: boolean | null;
  milestone_template_id?: string | null;
  project_type?: string | null;
  approved_extension_days?: number | string | null;
}

/**
 * Role-specific project projection (PRD §10.6: "Fields removed, not hidden").
 * Guarantees Artist never receives value_minor, billing_contact_email, po_number, or payment_status.
 * Guarantees Design Head never receives value_minor or po_number, only payment_status and proof_on_file.
 * Guarantees Client Reviewer never receives amounts.
 */
export function projectProjectRow(ctx: AuthContext, row: RawProjectRow): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: row.id,
    code: row.code,
    name: row.name,
    clientName: row.client_name,
    stage: row.stage,
    campaignKey: row.campaign_key,
    includedRounds: row.included_rounds,
    extraRoundsGranted:
      row.extra_rounds_granted !== undefined && row.extra_rounds_granted !== null
        ? Number(row.extra_rounds_granted)
        : 0,
    roundsUsed: row.rounds_used !== undefined && row.rounds_used !== null ? Number(row.rounds_used) : 0,
    milestonesDone: row.milestones_done !== undefined && row.milestones_done !== null ? Number(row.milestones_done) : undefined,
    milestonesTotal: row.milestones_total !== undefined && row.milestones_total !== null ? Number(row.milestones_total) : undefined,
    contractDays: row.contract_days,
    projectType: row.project_type || "video",
    briefLockedAt: row.brief_locked_at,
    originalDueDate: row.original_due_date,
    currentDueDate: row.current_due_date,
    approvedExtensionDays:
      row.approved_extension_days !== undefined && row.approved_extension_days !== null
        ? Number(row.approved_extension_days)
        : 0,
  };

  if (isFinanceRole(ctx)) {
    base.clientCompanyId = row.client_company_id;
    base.valueMinor = Number(row.value_minor);
    base.currency = row.currency;
    base.scheduleLabel = row.schedule_label;
    base.proofOnFile = row.proof_on_file;
    base.poNumber = row.po_number;
    base.billingContactEmail = row.billing_contact_email;
    base.projectedFinish = row.projected_finish;
    base.quoteSentAt = row.quote_sent_at ?? null;
    base.wonAt = row.won_at ?? null;
    base.salesOwnerName = row.sales_owner_name ?? null;
    base.advanceStatus = row.advance_status ?? "not raised";
    base.paymentStatus = row.payment_status_label ?? null;
    base.planExceedsContractDays = Boolean(row.plan_exceeds_contract_days);
    base.milestoneTemplateId = row.milestone_template_id ?? null;
  } else if (hasStudioRole(ctx, "design_head")) {
    base.clientCompanyId = row.client_company_id;
    base.proofOnFile = row.proof_on_file;
    base.projectedFinish = row.projected_finish;
    base.quoteSentAt = row.quote_sent_at ?? null;
    base.wonAt = row.won_at ?? null;
    base.salesOwnerName = row.sales_owner_name ?? null;
    base.advanceStatus = row.advance_status ?? "not raised";
    base.paymentStatus = row.payment_status_label ?? null;
    base.planExceedsContractDays = Boolean(row.plan_exceeds_contract_days);
    base.milestoneTemplateId = row.milestone_template_id ?? null;
  } else if (ctx.side === "client") {
    base.memberRole = row.member_role ?? null;
    base.isBackupApprover = Boolean(row.is_backup_approver);
    if (row.member_role === "client_owner") {
      base.paymentStatus = row.payment_status_label ?? null;
    }
  }
  // Artist gets strictly `base` — zero finance, zero client contact, zero proof/PO fields.
  return base;
}

export interface RawChangeRequestRow {
  id: string;
  project_id: string;
  type: string;
  description: string;
  amount_minor: string | number | null;
  currency: string | null;
  days_impact: number;
  status: string;
}

export function projectChangeRequest(
  ctx: AuthContext,
  row: RawChangeRequestRow,
  memberRole?: string | null
): Record<string, unknown> {
  const canSeePrice =
    isFinanceRole(ctx) || (ctx.side === "client" && memberRole === "client_owner");

  const projected: Record<string, unknown> = {
    id: row.id,
    projectId: row.project_id,
    type: row.type,
    description: row.description,
    daysImpact: row.days_impact,
    status: row.status,
  };

  if (canSeePrice) {
    projected.amountMinor = row.amount_minor !== null ? Number(row.amount_minor) : null;
    projected.currency = row.currency;
  }

  return projected;
}
