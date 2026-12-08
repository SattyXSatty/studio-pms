import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";
import { evaluateAdvanceGate } from "@/lib/finance/advance-gate";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const decideSchema = z.object({
  decision: z.enum(["approve", "decline"]),
  note: z.string().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

/**
 * Shared approval primitive (`POST /api/approvals/[id]/decide`, PRD §8.7, M3).
 * Uses FOR UPDATE row lock so concurrent replays start the delivery clock ONCE,
 * write ONE immutable brief_snapshots record, and emit ONE `brief.locked` outbox event.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview cannot decide approvals" }, { status: 403 });

  const { id: approvalId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = decideSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid decision payload" }, { status: 400 });
  }

  const now = getStudioNow();
  const nowIso = now.toISOString();
  const todayStudio = getStudioDateString(now);

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Serialize concurrent decisions on the same approval row
    const aRes = await client.query(
      `SELECT * FROM approvals WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [approvalId, ctx.studioId]
    );
    const approval = aRes.rows[0];
    if (!approval) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // Verify caller's active project membership
    const pmRes = await client.query(
      `SELECT role, is_backup_approver FROM project_members
       WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
      [approval.project_id, ctx.userId]
    );
    const pm = pmRes.rows[0];
    if (!pm) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const resource = {
      projectId: approval.project_id,
      memberRole: pm.role,
      isBackupApprover: Boolean(pm.is_backup_approver),
      isActiveMember: true,
    };

    if (approval.type === "brief_lock" && !can(ctx, "project.confirm_brief", resource)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only the active Client Owner may confirm brief lock and contract terms" },
        { status: 403 }
      );
    }

    // Idempotent replay / concurrent race resolution: already decided -> return current immutable state without side effects
    if (approval.status !== "pending") {
      const snapRes = await client.query(
        `SELECT id, accepted_on::text, contract_days FROM brief_snapshots WHERE approval_id = $1 LIMIT 1`,
        [approvalId]
      );
      const projRes = await client.query(
        `SELECT stage, brief_locked_at::text, original_due_date::text, current_due_date::text FROM projects WHERE id = $1`,
        [approval.project_id]
      );
      await client.query("COMMIT");
      return NextResponse.json(
        {
          ok: true,
          deduplicated: true,
          approvalStatus: approval.status,
          snapshot: snapRes.rows[0] ?? null,
          project: projRes.rows[0] ?? null,
        },
        { status: 200 }
      );
    }

    if (parsed.data.decision === "decline") {
      await client.query(
        `UPDATE approvals SET status = 'declined', decided_by = $1, decided_at = $2, decision_note = $3 WHERE id = $4`,
        [ctx.userId, nowIso, parsed.data.note ?? null, approvalId]
      );
      await client.query("COMMIT");
      return NextResponse.json({ ok: true, deduplicated: false, approvalStatus: "declined" }, { status: 200 });
    }

    // --- APPROVE BRIEF_LOCK ---
    // 1. Check mandatory brief checklist items
    const incompleteRes = await client.query(
      `SELECT item_key, label FROM brief_checklist_items
       WHERE project_id = $1 AND required = true AND completed = false`,
      [approval.project_id]
    );
    if ((incompleteRes.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Required brief checklist items are incomplete", missingItems: incompleteRes.rows },
        { status: 409 }
      );
    }

    // 2. Check advance payment gate (settled advance obligation OR audited advance override)
    const pRes = await client.query(
      `SELECT id, stage, advance_required, finals_locked_until_paid, contract_days, included_rounds,
              response_window_hours, calendar_version
       FROM projects WHERE id = $1 FOR UPDATE`,
      [approval.project_id]
    );
    const project = pRes.rows[0];

    const obRes = await client.query(
      `SELECT status FROM obligations WHERE project_id = $1 AND trigger IN ('won', 'on_won', 'on_brief_lock') ORDER BY id ASC LIMIT 1`,
      [approval.project_id]
    );
    const ovRes = await client.query(
      `SELECT 1 FROM advance_overrides WHERE project_id = $1 LIMIT 1`,
      [approval.project_id]
    );

    const gate = evaluateAdvanceGate({
      advanceRequired: Boolean(project.advance_required),
      advanceObligationStatus: obRes.rows[0]?.status ?? null,
      hasAuditedAdvanceOverride: (ovRes.rowCount ?? 0) > 0,
    });
    if (!gate.allowed) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Advance payment is required before brief lock (or an audited Sales/Admin advance override)", gateReason: gate.reason },
        { status: 409 }
      );
    }

    // 3. Freeze studio calendar & compute baseline original_due_date (lock date = Day 0)
    const studioRes = await client.query(
      `SELECT working_days, holidays, calendar_version FROM studios WHERE id = $1`,
      [ctx.studioId]
    );
    const studio = studioRes.rows[0];
    const workingDays: string[] = studio.working_days;
    const holidays: string[] = (studio.holidays || []).map((d: Date | string) =>
      typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)
    );
    const originalDueDate = addWorkingDays(todayStudio, Number(project.contract_days), workingDays, holidays);

    // 4. Mark approval approved
    await client.query(
      `UPDATE approvals SET status = 'approved', decided_by = $1, decided_at = $2, decision_note = $3, idempotency_key = $4
       WHERE id = $5`,
      [ctx.userId, nowIso, parsed.data.note ?? null, parsed.data.idempotencyKey ?? null, approvalId]
    );

    // 5. Write immutable brief_snapshots row (including the accepted custom milestone plan!)
    const delRes = await client.query(`SELECT id FROM deliverables WHERE project_id = $1 ORDER BY created_at ASC`, [
      approval.project_id,
    ]);
    const msPlanRes = await client.query(
      `SELECT ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind
       FROM milestones WHERE project_id = $1 AND archived_at IS NULL ORDER BY ordinal ASC`,
      [approval.project_id]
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
    const snapshotId = `bsnp_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO brief_snapshots (
        id, studio_id, project_id, revision, calendar_version, working_days, holidays,
        contract_days, response_minutes, included_rounds, round_policy, deliverable_ids,
        milestone_plan, payment_terms, accepted_on, owner_user_id, studio_ready_by, approval_id, created_at
      ) VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,'project',$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17)`,
      [
        snapshotId,
        ctx.studioId,
        approval.project_id,
        studio.calendar_version,
        workingDays,
        holidays,
        project.contract_days,
        Number(project.response_window_hours) * 60,
        project.included_rounds,
        delRes.rows.map((r) => r.id),
        JSON.stringify(milestonePlan),
        JSON.stringify({
          advanceRequired: Boolean(project.advance_required),
          finalsLockedUntilPaid: Boolean(project.finals_locked_until_paid),
          advanceGateReason: gate.reason,
        }),
        todayStudio,
        ctx.userId,
        approval.requested_by,
        approvalId,
        nowIso,
      ]
    );

    // 6. Transition project kickoff -> in_production, set brief_locked_at & baseline due date, complete milestone 1
    await client.query(
      `UPDATE projects
       SET stage = 'in_production', brief_locked_at = $1, original_due_date = $2, current_due_date = $2, projected_finish = $2
       WHERE id = $3`,
      [todayStudio, originalDueDate, approval.project_id]
    );
    await client.query(
      `UPDATE milestones SET status = 'done', actual_end = $1 WHERE project_id = $2 AND ordinal = 1`,
      [todayStudio, approval.project_id]
    );
    await client.query(
      `UPDATE milestones SET status = 'in_progress', actual_start = $1 WHERE project_id = $2 AND ordinal = 2 AND status = 'not_started'`,
      [todayStudio, approval.project_id]
    );

    // 7. Emit brief.locked outbox event ONCE
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: approval.project_id,
      actorId: ctx.userId,
      verb: "brief.locked",
      objectType: "brief_snapshot",
      objectId: snapshotId,
      visibilityScope: "client_safe",
      eventId: `evt_brief_locked_${approval.project_id}_rev1`,
      data: {
        acceptedOn: todayStudio,
        originalDueDate,
        contractDays: project.contract_days,
        advanceGateReason: gate.reason,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        deduplicated: false,
        approvalStatus: "approved",
        snapshot: { id: snapshotId, acceptedOn: todayStudio, originalDueDate, advanceGateReason: gate.reason },
        project: {
          stage: "in_production",
          briefLockedAt: todayStudio,
          originalDueDate,
          currentDueDate: originalDueDate,
        },
      },
      { status: 200 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Approval decision failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
