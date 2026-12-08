import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const decideCrSchema = z.object({
  decision: z.enum(["approve", "decline"]),
  note: z.string().optional(),
});

/**
 * Client Owner ONLY decides a priced or timeline change request (PRD §8.5, M7).
 * - Declined: NEVER alters obligations, round allowance, or contractual due date.
 * - Approved (idempotent under concurrency/double-approve):
 *   - extra_round: grants +1 allowance ONCE (unique change_request_id on round_adjustments)
 *   - amount_minor > 0: creates ONE billable obligation (`release_required = true`)
 *   - days_impact > 0: adds agreed days ONCE to `approved_date_adjustments` & `current_due_date`
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: crId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = decideCrSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid decision payload" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const crRes = await client.query(
      `SELECT * FROM change_requests WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [crId, ctx.studioId]
    );
    const cr = crRes.rows[0];
    if (!cr) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const pmRes = await client.query(
      `SELECT role, is_backup_approver FROM project_members
       WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
      [cr.project_id, ctx.userId]
    );
    const pm = pmRes.rows[0];
    if (!pm) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (
      !can(ctx, "project.approve_change_request", {
        projectId: cr.project_id,
        memberRole: pm.role,
        isBackupApprover: Boolean(pm.is_backup_approver),
        isActiveMember: true,
      })
    ) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only the active Client Owner may approve or decline change requests" },
        { status: 403 }
      );
    }

    // Idempotent replay: already decided -> return without duplicating allowance, obligation, or date shift
    if (cr.status === "approved" || cr.status === "declined") {
      await client.query("COMMIT");
      return NextResponse.json(
        { ok: true, deduplicated: true, changeRequestId: cr.id, status: cr.status },
        { status: 200 }
      );
    }

    if (parsed.data.decision === "decline") {
      await client.query(
        `UPDATE change_requests SET status = 'declined', decided_by = $1, decided_at = $2 WHERE id = $3`,
        [ctx.userId, nowIso, crId]
      );
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId: cr.project_id,
        actorId: ctx.userId,
        verb: "change_request.decided",
        objectType: "change_request",
        objectId: crId,
        visibilityScope: "client_safe",
        data: { decision: "declined" },
      });
      await client.query("COMMIT");
      return NextResponse.json({ ok: true, deduplicated: false, changeRequestId: crId, status: "declined" });
    }

    // APPROVE
    await client.query(
      `UPDATE change_requests SET status = 'approved', decided_by = $1, decided_at = $2 WHERE id = $3`,
      [ctx.userId, nowIso, crId]
    );

    let extraRoundGranted = false;
    if (cr.type === "extra_round") {
      const ins = await client.query(
        `INSERT INTO round_adjustments (id, studio_id, project_id, delta, reason, change_request_id, actor_id, created_at)
         VALUES ($1,$2,$3,1,'Approved extra round change request',$4,$5,$6)
         ON CONFLICT (studio_id, change_request_id) WHERE change_request_id IS NOT NULL DO NOTHING`,
        [`radj_${crypto.randomUUID().slice(0, 8)}`, ctx.studioId, cr.project_id, crId, ctx.userId, nowIso]
      );
      extraRoundGranted = (ins.rowCount ?? 0) > 0;
    }

    let obligationId: string | null = null;
    if (cr.amount_minor !== null && Number(cr.amount_minor) > 0) {
      obligationId = `ob_cr_${crId}`;
      await client.query(
        `INSERT INTO obligations (id, studio_id, project_id, label, percent, principal_minor, currency, trigger, release_required, status)
         VALUES ($1,$2,$3,$4,100,$5,$6,'on_delivery',true,'unbilled')
         ON CONFLICT (id) DO NOTHING`,
        [obligationId, ctx.studioId, cr.project_id, `Approved CR: ${cr.description}`, Number(cr.amount_minor), cr.currency || "INR"]
      );
    }

    let newDueDate: string | null = null;
    if (Number(cr.days_impact) > 0) {
      const pRes = await client.query(
        `SELECT p.current_due_date::text AS current_due_date, s.working_days, s.holidays
         FROM projects p
         JOIN studios s ON s.id = p.studio_id
         WHERE p.id = $1 FOR UPDATE OF p`,
        [cr.project_id]
      );
      const curDue = pRes.rows[0]?.current_due_date;
      const workingDays: string[] = pRes.rows[0]?.working_days ?? ["mon", "tue", "wed", "thu", "fri", "sat"];
      const holidays: string[] = (pRes.rows[0]?.holidays || []).map((d: Date | string) =>
        typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)
      );
      if (curDue) {
        newDueDate = addWorkingDays(curDue, Number(cr.days_impact), workingDays, holidays);
        await client.query(
          `UPDATE projects
           SET current_due_date = $1::date,
               plan_exceeds_contract_days = CASE
                 WHEN projected_finish IS NOT NULL AND projected_finish <= $1::date THEN false
                 ELSE plan_exceeds_contract_days
               END
           WHERE id = $2`,
          [newDueDate, cr.project_id]
        );
      }
      await client.query(
        `INSERT INTO approved_date_adjustments (id, studio_id, project_id, change_request_id, days_added, reason, approved_by, approved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [`ada_${crypto.randomUUID().slice(0, 8)}`, ctx.studioId, cr.project_id, crId, Number(cr.days_impact), cr.description, ctx.userId, nowIso]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: cr.project_id,
      actorId: ctx.userId,
      verb: "change_request.decided",
      objectType: "change_request",
      objectId: crId,
      visibilityScope: "client_safe",
      eventId: `evt_cr_approved_${crId}`,
      data: { decision: "approved", extraRoundGranted, obligationId, newDueDate },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      deduplicated: false,
      changeRequestId: crId,
      status: "approved",
      extraRoundGranted,
      obligationId,
      newDueDate,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Decision failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
