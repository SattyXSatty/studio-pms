import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Creative approval of a shared version by Client Owner or Named Backup (PRD §8.6, M7).
 * - Charges ZERO revision rounds.
 * - Marks linked deliverable `creative_approved = true` and milestone `done`.
 * - Moves project to `delivered` when all contracted deliverables are creatively approved.
 * - Emits deduplicated `invoice.trigger_reached` outbox event (never unlocks paid-gated masters!).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: versionId } = await context.params;
  const now = getStudioNow();
  const todayStudio = getStudioDateString(now);
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const vRes = await client.query(
      `SELECT id, project_id, milestone_id, deliverable_id, number, visibility, approved_at
       FROM versions WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [versionId, ctx.studioId]
    );
    const v = vRes.rows[0];
    if (!v || v.visibility !== "shared") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // P1 #12: Only the latest shared version of a milestone may be approved
    const latestSharedRes = await client.query(
      `SELECT id FROM versions
       WHERE milestone_id = $1 AND visibility = 'shared'
       ORDER BY number DESC LIMIT 1`,
      [v.milestone_id]
    );
    if (latestSharedRes.rows[0]?.id !== versionId) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only the latest shared version of a milestone can be approved." },
        { status: 409 }
      );
    }

    const pmRes = await client.query(
      `SELECT role, is_backup_approver FROM project_members
       WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
      [v.project_id, ctx.userId]
    );
    const pm = pmRes.rows[0];
    if (!pm) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (
      !can(ctx, "project.approve_creative", {
        projectId: v.project_id,
        memberRole: pm.role,
        isBackupApprover: Boolean(pm.is_backup_approver),
        isActiveMember: true,
      })
    ) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only Client Owner or named backup may approve creative work" },
        { status: 403 }
      );
    }

    // P1 #12: Idempotent approve — already approved returns 200 without writing a duplicate event
    if (v.approved_at) {
      const pStageRes = await client.query(`SELECT stage FROM projects WHERE id = $1`, [v.project_id]);
      await client.query("COMMIT");
      return NextResponse.json({
        ok: true,
        deduplicated: true,
        versionId,
        deliverableId: v.deliverable_id,
        roundsCharged: 0,
        projectStage: pStageRes.rows[0]?.stage ?? "in_production",
      });
    }

    await client.query(
      `UPDATE versions SET approved_at = $1, approved_by = $2 WHERE id = $3`,
      [now.toISOString(), ctx.userId, versionId]
    );

    await client.query(
      `UPDATE milestones SET status = 'done', actual_end = $1 WHERE id = $2`,
      [todayStudio, v.milestone_id]
    );

    if (v.deliverable_id) {
      await client.query(
        `UPDATE deliverables SET creative_approved = true WHERE id = $1`,
        [v.deliverable_id]
      );
    }

    // Check if ALL contracted deliverables on this project are now creatively approved
    const unapprovedRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM deliverables WHERE project_id = $1 AND creative_approved = false`,
      [v.project_id]
    );
    const allDeliverablesApproved = (unapprovedRes.rows[0]?.cnt ?? 0) === 0;

    // Derive project stage from milestone state too: never mark a project "delivered"
    // while non-archived milestones remain unfinished (unless the approved milestone itself is the final delivery milestone).
    const msCheckRes = await client.query(
      `SELECT
         COUNT(*) FILTER (WHERE archived_at IS NULL AND status <> 'done')::int AS unfinished_milestones,
         COALESCE(BOOL_OR(id = $2 AND kind = 'delivery'), false) AS is_delivery_milestone
       FROM milestones
       WHERE project_id = $1`,
      [v.project_id, v.milestone_id]
    );
    const unfinishedMilestones = msCheckRes.rows[0]?.unfinished_milestones ?? 0;
    const isDeliveryMilestone = Boolean(msCheckRes.rows[0]?.is_delivery_milestone);

    let projectStage = "in_production";
    if (allDeliverablesApproved && (unfinishedMilestones === 0 || isDeliveryMilestone)) {
      await client.query(`UPDATE projects SET stage = 'delivered' WHERE id = $1`, [v.project_id]);
      projectStage = "delivered";

      // Deduplicated invoice trigger for final delivery
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId: v.project_id,
        actorId: ctx.userId,
        verb: "invoice.trigger_reached",
        objectType: "project",
        objectId: v.project_id,
        visibilityScope: "studio_finance",
        eventId: `evt_inv_trigger_delivery_${v.project_id}`,
        data: { trigger: "on_delivery", versionId },
      });
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "version.approved",
      objectType: "version",
      objectId: versionId,
      visibilityScope: "client_safe",
      eventId: `evt_version_approved_${versionId}`,
      data: { deliverableId: v.deliverable_id, allDeliverablesApproved, roundsCharged: 0 },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      versionId,
      deliverableId: v.deliverable_id,
      roundsCharged: 0,
      allDeliverablesApproved,
      projectStage,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Approval failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
