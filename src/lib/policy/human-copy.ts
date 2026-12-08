/**
 * Plain-English labels for internal machine codes, statuses, and activity verbs (P2).
 * Keeps raw snake_case / dot.case identifiers out of user-facing UI.
 */

const INTERNAL_REASON_LABELS: Record<string, string> = {
  blocked_empty: "Add at least one draft comment before submitting a feedback round.",
  blocked_allowance_exhausted: "All included feedback rounds have been used. Request an extra round to continue.",
  advance_unpaid: "Advance invoice has not been paid yet.",
  audited_override: "Brief lock allowed with an audited finance override.",
  advance_paid: "Advance payment received.",
  not_required: "Advance payment is not required to lock the brief.",
  version_approved: "This version is already approved and locked for further changes.",
  not_latest_shared: "Only the latest shared version of this milestone can be approved.",
  no_shared_version: "There is no shared version to approve yet.",
};

export function humanizeCode(code: string | null | undefined, fallback?: string): string {
  if (!code) return fallback ?? "";
  const key = code.trim().toLowerCase();
  if (INTERNAL_REASON_LABELS[key]) return INTERNAL_REASON_LABELS[key];
  // Clean up any remaining snake_case / dot.case nicely
  const cleaned = code.replace(/[._-]+/g, " ").trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : fallback ?? "";
}

const ACTIVITY_VERB_LABELS: Record<string, string> = {
  "deal.created": "Logged deal",
  "deal.lead_created": "Logged lead",
  "deal.quoted": "Sent quote",
  "deal.won": "Deal confirmed",
  "deal.confirmed": "Deal confirmed",
  "deal.updated": "Updated deal details",
  "deal.lost": "Marked prospect lost",
  "deal.note_added": "Added a deal note",
  "project.accepted": "Accepted project and assigned team",
  "project.kicked_off": "Completed project kickoff",
  "brief.lock_requested": "Requested brief lock confirmation",
  "brief.locked": "Locked brief and started delivery clock",
  "brief.override_used": "Authorized brief lock finance override",
  "milestone.updated": "Updated milestone",
  "milestone.created": "Added milestone",
  "milestone.deleted": "Removed milestone",
  "milestone.reordered": "Reordered milestones",
  "milestone.completed": "Completed milestone",
  "milestone.dates_updated": "Updated milestone dates",
  "milestone.owner_changed": "Reassigned milestone owner",
  "milestone.done": "Marked milestone complete",
  "milestone.reassigned": "Reassigned milestone owner",
  "client_company.created": "Created client company",
  "client_company.updated": "Updated client company",
  "client_contact.created": "Added client contact",
  "client_contact.updated": "Updated client contact",
  "milestone_template.created": "Created milestone template",
  "milestone_template.updated": "Updated milestone template",
  "milestone_template.deleted": "Deleted milestone template",
  "version.uploaded": "Uploaded a new version",
  "version.removed": "Removed failed upload",
  "version.shared": "Shared version with client",
  "version.ready": "Finished processing version preview",
  "version.approved": "Approved version",
  "round.submitted": "Submitted feedback round",
  "comment.created": "Added a review note",
  "comment.studio_added": "Added internal studio note",
  "comment.resolved": "Resolved review comment",
  "comment.reopened": "Reopened review comment",
  "comment.replied": "Replied to review comment",
  "file.uploaded": "Uploaded project file",
  "message.posted": "Posted a message",
  "invoice.recorded": "Recorded invoice",
  "invoice.created": "Recorded invoice",
  "invoice.overdue": "Marked invoice overdue",
  "invoice.updated": "Updated invoice status",
  "payment.recorded": "Recorded payment",
  "change_request.created": "Raised change request",
  "change_request.priced": "Priced change request",
  "change_request.decided": "Decided change request",
  "change_request.approved": "Approved change request",
  "change_request.declined": "Declined change request",
  "finals.released": "Released final master files",
  "user.role_updated": "Changed team member role",
  "user.deactivated": "Deactivated user account",
  "user.updated": "Updated user profile",
  "invitation.created": "Sent invitation",
  "invitation.accepted": "Accepted invitation",
  "invitation.revoked": "Revoked invitation",
  "invitation.resent": "Resent invitation",
  "capability.updated": "Updated studio capability",
};

export function humanizeActivityVerb(verb: string): string {
  const mapped = ACTIVITY_VERB_LABELS[verb];
  if (mapped) return mapped;
  const cleaned = verb.replace(/[._-]+/g, " ").trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : "Updated workspace";
}

const OBJECT_TYPE_LABELS: Record<string, string> = {
  project: "project",
  milestone: "milestone",
  version: "version",
  comment: "comment",
  file_asset: "file",
  approval: "approval",
  invoice: "invoice",
  payment: "payment",
  change_request: "change request",
  invitation: "invitation",
  user: "team member",
  thread_message: "message",
  capability: "capability",
};

export function humanizeObjectType(objectType: string): string {
  return OBJECT_TYPE_LABELS[objectType] || objectType.replace(/[._-]+/g, " ");
}

const STAGE_LABELS: Record<string, string> = {
  lead: "Lead",
  quoted: "Quoted",
  won: "Won",
  kickoff: "Kickoff",
  in_production: "In production",
  delivered: "Delivered",
  closed: "Closed",
  lost: "Lost",
};

export function humanizeStage(stage: string): string {
  return STAGE_LABELS[stage] || stage.replace(/_/g, " ");
}

export function humanizeMilestoneStatus(status: string): string {
  const map: Record<string, string> = {
    not_started: "Not started",
    in_progress: "In progress",
    with_client: "With client",
    changes_requested: "Changes requested",
    blocked_client: "Waiting on client",
    done: "Done",
  };
  return map[status] || status.replace(/_/g, " ");
}

export function formatMinorMoney(minor: number | null | undefined, currency: string = "INR"): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return "—";
  const major = minor / 100;
  if (currency === "INR") {
    return `₹${major.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  }
  if (currency === "USD") {
    return `$${major.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  return `${currency} ${major.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}
