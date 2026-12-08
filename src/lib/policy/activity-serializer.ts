import type { AuthContext } from "@/db";
import { hasStudioRole, isFinanceRole } from "@/lib/policy/roles";

export interface RawActivityRow {
  id: string;
  verb: string;
  object_type: string;
  object_id: string;
  visibility_scope: string;
  data: Record<string, unknown> | null;
  created_at: string;
  actor_name: string | null;
}

const SENSITIVE_FINANCE_KEY_RE = /advance|payment|amount|invoice|price|obligation/i;

/**
 * Per-verb whitelisted `data` keys visible to CLIENT roles.
 * Never includes advance-gate, payment-terms, internal studio reasons, or studio notes.
 */
const CLIENT_DATA_WHITELIST: Record<string, readonly string[]> = {
  "brief.lock_requested": [
    "calendarVersion",
    "contractDays",
    "responseMinutes",
    "includedRounds",
    "roundPolicy",
    "deliverableIds",
    "milestonePlan",
  ],
  "brief.locked": ["acceptedOn", "originalDueDate", "contractDays"],
  "client.invited": ["invitedCount"],
  "version.shared": ["milestoneId", "label"],
  "version.approved": ["versionId"],
  "round.submitted": ["versionId", "roundNumber", "ordinal"],
  "milestone.completed": ["milestoneName", "status"],
  "change_request.created": ["type", "daysImpact"],
  "change_request.decided": ["decision", "extraRoundGranted", "newDueDate"],
  "file.uploaded": ["filename", "category"],
  "message.posted": ["threadKind"],
  "project.held": ["reason"],
  "project.resumed": ["netCriticalDelayMinutes", "currentDueDate"],
  "comment.resolved": ["commentId", "resolved"],
  "comment.replied": ["commentId"],
  "finals.released": ["deliverableId"],
};

/**
 * Verbs completely dropped from client activity feeds (even if ever mis-scoped).
 */
const CLIENT_BLOCKED_VERBS = new Set<string>([
  "comment.studio_added",
  "milestone.created",
  "milestone.deleted",
  "milestone.reordered",
  "milestone.dates_updated",
  "milestone.owner_changed",
  "milestone.updated",
  "deal.created",
  "deal.won",
  "deal.lost",
  "deal.note_added",
  "prospect.updated",
  "invoice.recorded",
  "invoice.created",
  "invoice.updated",
  "invoice.overdue",
  "invoice.voided",
  "payment.recorded",
  "payment.reversed",
  "brief.override_used",
  "version.uploaded",
  "version.removed",
]);

/**
 * Per-verb whitelisted `data` keys visible to ARTIST (and non-finance studio) roles.
 * Studio-internal reasons & production details are allowed; ZERO money/advance/payment/invoice keys.
 */
const ARTIST_DATA_WHITELIST: Record<string, readonly string[]> = {
  ...CLIENT_DATA_WHITELIST,
  "project.accepted": ["artistCount", "bookingCount", "milestoneCount", "totalPlannedDays"],
  "version.uploaded": ["milestoneId", "filename", "assetCount", "deliverableKind", "sizeBytes", "note"],
  "version.removed": ["milestoneId", "filename"],
  "comment.studio_added": ["versionId", "assetId", "frame"],
  "milestone.created": ["milestoneName", "plannedDays", "deliverableKind", "reason"],
  "milestone.deleted": ["milestoneName", "reason"],
  "milestone.reordered": ["orderedIds", "reason"],
  "milestone.dates_updated": [
    "milestoneName",
    "reason",
    "beforePlannedEnd",
    "afterPlannedEnd",
    "plannedEnd",
    "projectedEnd",
  ],
  "milestone.owner_changed": ["milestoneName", "beforeOwnerId", "afterOwnerId", "ownerId"],
  "milestone.updated": [
    "milestoneName",
    "beforeName",
    "afterName",
    "beforeStatus",
    "afterStatus",
    "status",
    "reason",
  ],
  "milestone.completed": ["milestoneName", "beforeStatus", "afterStatus", "status"],
};

const ARTIST_BLOCKED_VERBS = new Set<string>([
  "invoice.recorded",
  "invoice.created",
  "invoice.updated",
  "invoice.overdue",
  "invoice.voided",
  "payment.recorded",
  "payment.reversed",
  "brief.override_used",
  "deal.note_added",
  "change_request.priced",
]);

function stripSensitiveKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripSensitiveKeysDeep);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FINANCE_KEY_RE.test(k)) continue;
      out[k] = stripSensitiveKeysDeep(v);
    }
    return out;
  }
  return value;
}

function pickWhitelistedData(
  data: Record<string, unknown> | null | undefined,
  allowedKeys: readonly string[] | undefined
): Record<string, unknown> {
  if (!data || typeof data !== "object" || !allowedKeys || allowedKeys.length === 0) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
      if (SENSITIVE_FINANCE_KEY_RE.test(key)) continue;
      out[key] = stripSensitiveKeysDeep(data[key]);
    }
  }
  return out;
}

/**
 * Role-aware activity feed serializer with explicit per-event & per-role whitelists.
 * - Sales / Admin: full event data.
 * - Clients: only `client_safe` events, no studio notes/reasons, no advance-gate or payment-terms data.
 * - Artists / Design Head: studio production events & reasons allowed, zero money/advance/payment/invoice keys.
 */
export function serializeActivityEvents(
  ctx: AuthContext,
  rows: RawActivityRow[]
): Array<Record<string, unknown>> {
  if (isFinanceRole(ctx)) {
    return rows.map((r) => ({
      id: r.id,
      verb: r.verb,
      object_type: r.object_type,
      object_id: r.object_id,
      visibility_scope: r.visibility_scope,
      data: r.data ?? {},
      created_at: r.created_at,
      actor_name: r.actor_name,
    }));
  }

  if (ctx.side === "client") {
    const out: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      if (r.visibility_scope !== "client_safe") continue;
      if (CLIENT_BLOCKED_VERBS.has(r.verb)) continue;
      out.push({
        id: r.id,
        verb: r.verb,
        object_type: r.object_type,
        object_id: r.object_id,
        visibility_scope: r.visibility_scope,
        data: pickWhitelistedData(r.data, CLIENT_DATA_WHITELIST[r.verb]),
        created_at: r.created_at,
        actor_name: r.actor_name,
      });
    }
    return out;
  }

  // Non-finance studio roles (Artist, Design Head)
  const isArtist = hasStudioRole(ctx, "artist");
  const out: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    if (r.visibility_scope === "studio_finance" || r.visibility_scope === "studio_admin") continue;
    if (ARTIST_BLOCKED_VERBS.has(r.verb)) continue;
    if (isArtist && (r.verb.startsWith("deal.") || r.verb === "prospect.updated")) continue;

    const whitelist = ARTIST_DATA_WHITELIST[r.verb];
    const safeData = whitelist
      ? pickWhitelistedData(r.data, whitelist)
      : (stripSensitiveKeysDeep(r.data ?? {}) as Record<string, unknown>);

    out.push({
      id: r.id,
      verb: r.verb,
      object_type: r.object_type,
      object_id: r.object_id,
      visibility_scope: r.visibility_scope,
      data: safeData,
      created_at: r.created_at,
      actor_name: r.actor_name,
    });
  }
  return out;
}
