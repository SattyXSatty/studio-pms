import type { AuthContext } from "@/db";
import { hasStudioRole, isFinanceRole } from "@/lib/policy/roles";

export type PolicyAction =
  | "deal.create"
  | "project.accept"
  | "revenue.view"
  | "revenue.export"
  | "finance.record_payment"
  | "finance.void_invoice"
  | "finance.price_change_request"
  | "finance.early_release_override"
  | "team_load.view"
  | "admin.users.manage"
  | "admin.capabilities.manage"
  | "admin.audit.view"
  | "admin.preview_as"
  | "project.view_deal_notes"
  | "project.view_commercial_docs"
  | "project.view_internal_thread"
  | "project.view_internal_versions"
  | "project.view_payment_status"
  | "project.view_amounts"
  | "project.submit_round"
  | "project.approve_creative"
  | "project.confirm_brief"
  | "project.approve_change_request"
  | "project.drafts.read"
  | "project.drafts.write"
  | "project.master.download"
  | "clients.view"
  | "clients.manage"
  | "clients.view_billing"
  | "clients.add_contact"
  | "templates.manage";

export interface PolicyResource {
  projectId?: string;
  projectStage?: string;
  memberRole?: "design_head" | "artist" | "client_owner" | "client_reviewer" | null;
  isBackupApprover?: boolean;
  isActiveMember?: boolean;
  artistFinalsDownloadEnabled?: boolean;
  deliverableReleased?: boolean;
}

/**
 * Single policy module: `can(user, action, resource)` (PRD §10.6).
 * In read-only Admin `preview-as` mode, all write/mutating actions are denied.
 */
const MUTATING_ACTIONS = new Set<PolicyAction>([
  "deal.create",
  "project.accept",
  "finance.record_payment",
  "finance.void_invoice",
  "finance.price_change_request",
  "finance.early_release_override",
  "admin.users.manage",
  "admin.capabilities.manage",
  "project.submit_round",
  "project.approve_creative",
  "project.confirm_brief",
  "project.approve_change_request",
  "project.drafts.write",
  "clients.manage",
  "clients.add_contact",
  "templates.manage",
]);

export function can(
  ctx: AuthContext,
  action: PolicyAction,
  resource: PolicyResource = {}
): boolean {
  // Admin preview-as is strictly read-only (AUTH-04, PRD §10.5)
  if (ctx.isPreview && MUTATING_ACTIONS.has(action)) {
    return false;
  }

  switch (action) {
    case "deal.create":
    case "revenue.view":
    case "revenue.export":
    case "finance.record_payment":
    case "finance.void_invoice":
    case "finance.price_change_request":
    case "finance.early_release_override":
    case "project.view_commercial_docs":
    case "clients.manage":
    case "clients.view_billing":
      return isFinanceRole(ctx);

    case "clients.view":
    case "clients.add_contact":
      return isFinanceRole(ctx) || hasStudioRole(ctx, "design_head");

    case "project.accept":
    case "team_load.view":
    case "templates.manage":
      return hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "design_head");

    case "admin.users.manage":
    case "admin.capabilities.manage":
    case "admin.audit.view":
    case "admin.preview_as":
      return hasStudioRole(ctx, "admin") && !ctx.isPreview;

    case "project.view_deal_notes":
      return isFinanceRole(ctx);

    case "project.view_internal_thread":
    case "project.view_internal_versions":
      if (ctx.side !== "studio") return false;
      if (hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "sales") || hasStudioRole(ctx, "design_head")) {
        return true;
      }
      return hasStudioRole(ctx, "artist") && Boolean(resource.isActiveMember);

    case "project.view_payment_status":
      return (
        isFinanceRole(ctx) ||
        hasStudioRole(ctx, "design_head") ||
        (ctx.side === "client" && Boolean(resource.isActiveMember) && resource.memberRole === "client_owner")
      );

    case "project.view_amounts":
      return (
        isFinanceRole(ctx) ||
        (ctx.side === "client" && Boolean(resource.isActiveMember) && resource.memberRole === "client_owner")
      );

    case "project.submit_round":
    case "project.approve_creative":
      return (
        ctx.side === "client" &&
        Boolean(resource.isActiveMember) &&
        (resource.memberRole === "client_owner" || Boolean(resource.isBackupApprover))
      );

    case "project.confirm_brief":
    case "project.approve_change_request":
      // Owner ONLY — named backup cannot sign terms, brief lock, or priced/timeline changes (AUTH-03)
      return (
        ctx.side === "client" &&
        Boolean(resource.isActiveMember) &&
        resource.memberRole === "client_owner"
      );

    case "project.drafts.read":
    case "project.drafts.write":
      // Private client drafts NEVER reach any studio role, not even Admin (AUTH-05)
      return ctx.side === "client" && Boolean(resource.isActiveMember);

    case "project.master.download":
      if (ctx.side === "studio") {
        if (hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "sales") || hasStudioRole(ctx, "design_head")) {
          return true;
        }
        return (
          hasStudioRole(ctx, "artist") &&
          Boolean(resource.isActiveMember) &&
          (resource.artistFinalsDownloadEnabled ?? true)
        );
      }
      return Boolean(resource.isActiveMember) && Boolean(resource.deliverableReleased);

    default:
      return false;
  }
}
