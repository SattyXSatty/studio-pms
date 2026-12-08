import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { hasStudioRole } from "@/lib/policy/roles";
import { getStudioNow } from "@/lib/clock";
import { evaluateAdvanceGate } from "@/lib/finance/advance-gate";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: projectId } = await context.params;
  const data = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id, stage, advance_required, finals_locked_until_paid, included_rounds, contract_days,
              response_window_hours, brief_locked_at::text, original_due_date::text
       FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    const project = pRes.rows[0];
    if (!project) return null;
    const pid = project.id;

    const checklist = (
      await client.query(
        `SELECT id, item_key, label, required, completed, completed_at
         FROM brief_checklist_items WHERE project_id = $1 ORDER BY item_key ASC`,
        [pid]
      )
    ).rows;

    const approvals = (
      await client.query(
        `SELECT id, type, status, requested_by, decided_by, decided_at, terms_snapshot, created_at
         FROM approvals WHERE project_id = $1 AND type = 'brief_lock' ORDER BY created_at DESC`,
        [pid]
      )
    ).rows;

    const snapshots = (
      await client.query(
        `SELECT id, revision, calendar_version, contract_days, response_minutes, included_rounds,
                deliverable_ids, milestone_plan, accepted_on::text, owner_user_id, studio_ready_by
         FROM brief_snapshots WHERE project_id = $1 ORDER BY revision DESC`,
        [pid]
      )
    ).rows;

    const deliverables = (
      await client.query(
        `SELECT id, description, kind, aspect_ratio, formats, quantity
         FROM deliverables WHERE project_id = $1 ORDER BY created_at ASC`,
        [pid]
      )
    ).rows;

    // Never send advance-gate, payment terms, or override details to clients or artists
    if (ctx.side === "client" || hasStudioRole(ctx, "artist")) {
      const safeProject = {
        id: project.id,
        stage: project.stage,
        included_rounds: project.included_rounds,
        contract_days: project.contract_days,
        response_window_hours: project.response_window_hours,
        brief_locked_at: project.brief_locked_at,
        original_due_date: project.original_due_date,
      };
      const safeApprovals = approvals.map((a) => {
        if (!a.terms_snapshot || typeof a.terms_snapshot !== "object") return a;
        const { paymentTerms: _pt, ...restTerms } = a.terms_snapshot as Record<string, unknown>;
        void _pt;
        return { ...a, terms_snapshot: restTerms };
      });
      return { project: safeProject, checklist, approvals: safeApprovals, snapshots, deliverables };
    }

    // Safe advance gate status for studio roles (boolean/reason only — never exposes money amounts!)
    const adminPool = getAdminPool();
    const obRes = await adminPool.query(
      `SELECT status FROM obligations WHERE project_id = $1 AND trigger IN ('won', 'on_won', 'on_brief_lock') ORDER BY id ASC LIMIT 1`,
      [pid]
    );
    const ovRes = await adminPool.query(
      `SELECT 1 FROM advance_overrides WHERE project_id = $1 LIMIT 1`,
      [pid]
    );
    const advanceGate = evaluateAdvanceGate({
      advanceRequired: Boolean(project.advance_required),
      advanceObligationStatus: obRes.rows[0]?.status ?? null,
      hasAuditedAdvanceOverride: (ovRes.rowCount ?? 0) > 0,
    });

    return { project, checklist, approvals, snapshots, deliverables, advanceGate };
  });

  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(data);
}

const toggleChecklistSchema = z.object({
  itemKey: z.string().min(1),
  completed: z.boolean(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = toggleChecklistSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const updated = await withAuthContext(ctx, async (client) => {
    const pLookup = await client.query(
      `SELECT id FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    const pid = pLookup.rows[0]?.id;
    if (!pid) return null;
    const res = await client.query(
      `UPDATE brief_checklist_items
       SET completed = $1, completed_by = $2, completed_at = CASE WHEN $1 THEN $3::timestamptz ELSE NULL END
       WHERE project_id = $4 AND item_key = $5
       RETURNING id, item_key, completed`,
      [parsed.data.completed, ctx.userId, nowIso, pid, parsed.data.itemKey]
    );
    return res.rows[0] ?? null;
  });

  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, item: updated });
}

/**
 * Design Head or Admin marks brief "Studio Ready" and raises a `brief_lock` approval card
 * with the restated terms snapshot for Client Owner confirmation (PRD §5.3, §8.7).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: projectId } = await context.params;
  const nowIso = getStudioNow().toISOString();

  const result = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id, stage, included_rounds, contract_days, response_window_hours,
              calendar_version, advance_required, finals_locked_until_paid
       FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    const project = pRes.rows[0];
    if (!project) return { status: 404 as const, body: { error: "Not found" } };
    const pid: string = project.id;
    if (project.stage !== "kickoff") {
      return { status: 409 as const, body: { error: `Brief lock can only be raised in kickoff stage (current: ${project.stage})` } };
    }

    // Return existing pending brief_lock approval if already raised
    const existing = await client.query(
      `SELECT id, status, terms_snapshot FROM approvals WHERE project_id = $1 AND type = 'brief_lock' AND status = 'pending' LIMIT 1`,
      [pid]
    );
    if ((existing.rowCount ?? 0) > 0) {
      return { status: 200 as const, body: { ok: true, deduplicated: true, approval: existing.rows[0] } };
    }

    const delRes = await client.query(
      `SELECT id FROM deliverables WHERE project_id = $1 ORDER BY created_at ASC`,
      [pid]
    );
    const msPlanRes = await client.query(
      `SELECT ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind
       FROM milestones WHERE project_id = $1 AND archived_at IS NULL ORDER BY ordinal ASC`,
      [pid]
    );
    const milestonePlan = msPlanRes.rows.map((m) => ({
      ordinal: Number(m.ordinal),
      name: m.name,
      kind: m.kind,
      plannedDays: Number(m.planned_days),
      completionRule: m.completion_rule,
      parallelWithPrev: Boolean(m.parallel_with_prev),
      deliverableKind: m.deliverable_kind || "video",
    }));

    const termsSnapshot = {
      calendarVersion: project.calendar_version,
      contractDays: project.contract_days,
      responseMinutes: Number(project.response_window_hours) * 60,
      includedRounds: project.included_rounds,
      roundPolicy: "project",
      deliverableIds: delRes.rows.map((r) => r.id),
      milestonePlan,
      paymentTerms: {
        advanceRequired: Boolean(project.advance_required),
        finalsLockedUntilPaid: Boolean(project.finals_locked_until_paid),
      },
    };

    const approvalId = `apr_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO approvals (id, studio_id, project_id, type, status, requested_by, terms_snapshot, created_at)
       VALUES ($1,$2,$3,'brief_lock','pending',$4,$5::jsonb,$6)`,
      [approvalId, ctx.studioId, pid, ctx.userId, JSON.stringify(termsSnapshot), nowIso]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: pid,
      actorId: ctx.userId,
      verb: "brief.lock_requested",
      objectType: "approval",
      objectId: approvalId,
      visibilityScope: "client_safe",
      data: termsSnapshot,
    });

    return {
      status: 201 as const,
      body: { ok: true, deduplicated: false, approval: { id: approvalId, status: "pending", termsSnapshot } },
    };
  });

  return NextResponse.json(result.body, { status: result.status });
}
