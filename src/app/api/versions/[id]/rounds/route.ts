import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { evaluateRoundSubmission } from "@/lib/review/allowance";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const submitRoundSchema = z.object({
  idempotencyKey: z.string().min(1).optional(),
  reviewCycleKey: z.string().min(1).optional(),
  expectedDraftRevisionSum: z.number().int().min(0).optional(),
  submitReopensOnly: z.boolean().default(false),
});

/**
 * Concurrency-safe immutable round submission (PRD §6.4, REVIEW-01, REVIEW-02).
 * - Locks project & version rows `FOR UPDATE` so Owner + Backup concurrent submits commit ONCE.
 * - Same `idempotencyKey` returns first committed result.
 * - Competing command on same review cycle receives 409 with current committed state.
 * - Stale draft revision sum receives 409 requesting fresh confirmation.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: versionId } = await context.params;
  const raw = await request.json().catch(() => ({}));
  const parsed = submitRoundSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid round submission payload" }, { status: 400 });
  }

  const input = parsed.data;
  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Lock version & project rows to serialize concurrent submissions & allowance checks
    const vRes = await client.query(
      `SELECT v.id, v.project_id, v.milestone_id, v.visibility, v.approved_at, p.included_rounds
       FROM versions v
       JOIN projects p ON p.id = v.project_id
       WHERE v.id = $1 AND v.studio_id = $2
       FOR UPDATE OF v, p`,
      [versionId, ctx.studioId]
    );
    const v = vRes.rows[0];
    if (!v || v.visibility !== "shared") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (v.approved_at) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "This version is already approved. New rounds are locked." },
        { status: 409 }
      );
    }

    // 2. Verify active Client Owner or named backup approver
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
      !can(ctx, "project.submit_round", {
        projectId: v.project_id,
        memberRole: pm.role,
        isBackupApprover: Boolean(pm.is_backup_approver),
        isActiveMember: true,
      })
    ) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Only Client Owner or named backup may submit a round" }, { status: 403 });
    }

    // 3. Idempotent retry with same idempotencyKey -> return original committed round
    if (input.idempotencyKey) {
      const existing = await client.query(
        `SELECT id, number, ordinal, counted, frozen_comment_revisions, submitted_by
         FROM rounds WHERE idempotency_key = $1`,
        [input.idempotencyKey]
      );
      if ((existing.rowCount ?? 0) > 0) {
        await client.query("COMMIT");
        return NextResponse.json({ ok: true, deduplicated: true, round: existing.rows[0] }, { status: 200 });
      }
    }

    // 4. Competing command on the same reviewCycleKey -> return 409 with current committed state
    if (input.reviewCycleKey) {
      const cycleRes = await client.query(
        `SELECT id, number, ordinal, counted, submitted_by, submitted_at
         FROM rounds WHERE studio_id = $1 AND version_id = $2 AND review_cycle_key = $3`,
        [ctx.studioId, versionId, input.reviewCycleKey]
      );
      if ((cycleRes.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Review cycle already decided", currentState: cycleRes.rows[0] },
          { status: 409 }
        );
      }
    }

    // 5. Load current client drafts on this version (never include studio notes)
    const draftsRes = await client.query(
      `SELECT id, author_id, asset_id, anchor_type, frame, fps, x_pct, y_pct, body, revision, conflict_flagged, is_reopen
       FROM comments
       WHERE version_id = $1 AND status = 'draft' AND audience = 'client'
       ORDER BY created_at ASC`,
      [versionId]
    );
    const allDrafts = draftsRes.rows;

    // Detect stale drafts if caller passed expectedDraftRevisionSum
    const actualRevisionSum = allDrafts.reduce((sum, d) => sum + Number(d.revision), 0);
    if (
      input.expectedDraftRevisionSum !== undefined &&
      input.expectedDraftRevisionSum !== actualRevisionSum
    ) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: "Drafts changed since you loaded the page; review changes and confirm again.",
          requiresFreshConfirmation: true,
          actualRevisionSum,
          draftCount: allDrafts.length,
        },
        { status: 409 }
      );
    }

    const selectedDrafts = input.submitReopensOnly
      ? allDrafts.filter((d) => Boolean(d.is_reopen))
      : allDrafts;

    const reopenCount = selectedDrafts.filter((d) => Boolean(d.is_reopen)).length;
    const newCount = selectedDrafts.length - reopenCount;
    const hasFlaggedConflict = selectedDrafts.some((d) => Boolean(d.conflict_flagged));

    // Compute current used rounds and granted extra rounds
    const usedRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM rounds WHERE project_id = $1 AND counted = true`,
      [v.project_id]
    );
    const extraRes = await client.query(
      `SELECT COALESCE(SUM(delta), 0)::int AS extra FROM round_adjustments WHERE project_id = $1 AND delta > 0`,
      [v.project_id]
    );
    const usedBefore = usedRes.rows[0]?.cnt ?? 0;
    const grantedExtraRounds = extraRes.rows[0]?.extra ?? 0;

    const evalResult = evaluateRoundSubmission({
      includedRounds: Number(v.included_rounds),
      grantedExtraRounds,
      usedBefore,
      reopenCount,
      newCount,
      hasFlaggedConflict,
    });

    if (!evalResult.allowSubmission) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: `Submission blocked: ${evalResult.code}`,
          code: evalResult.code,
          offerFreeReopenOnly: Boolean(evalResult.offerFreeReopenOnly),
          usedRounds: usedBefore,
          totalAllowance: Number(v.included_rounds) + grantedExtraRounds,
        },
        { status: 409 }
      );
    }

    // 6. Freeze immutable round record & transition selected drafts -> open
    const ordRes = await client.query(
      `SELECT COALESCE(MAX(ordinal), 0)::int AS max_ord FROM rounds WHERE project_id = $1`,
      [v.project_id]
    );
    const nextOrdinal = (ordRes.rows[0]?.max_ord ?? 0) + 1;
    const roundId = `rnd_${crypto.randomUUID().slice(0, 10)}`;

    const frozenRevisions = selectedDrafts.map((d) => ({
      commentId: d.id,
      revision: Number(d.revision),
      assetId: d.asset_id,
      frame: d.frame,
      xPct: d.x_pct,
      yPct: d.y_pct,
      isReopen: Boolean(d.is_reopen),
    }));

    await client.query(
      `INSERT INTO rounds (id, studio_id, project_id, milestone_id, version_id, number, ordinal, submitted_by, submitted_at, counted, idempotency_key, review_cycle_key, frozen_comment_revisions)
       VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
      [
        roundId,
        ctx.studioId,
        v.project_id,
        v.milestone_id,
        versionId,
        nextOrdinal,
        ctx.userId,
        nowIso,
        evalResult.counted,
        input.idempotencyKey ?? null,
        input.reviewCycleKey ?? null,
        JSON.stringify(frozenRevisions),
      ]
    );

    const selectedIds = selectedDrafts.map((d) => d.id);
    await client.query(
      `UPDATE comments SET status = 'open', round_id = $1 WHERE id = ANY($2::text[])`,
      [roundId, selectedIds]
    );
    await client.query(
      `UPDATE milestones SET status = 'changes_requested' WHERE id = $1 AND status <> 'done'`,
      [v.milestone_id]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "round.submitted",
      objectType: "round",
      objectId: roundId,
      visibilityScope: "client_safe",
      data: {
        versionId,
        ordinal: nextOrdinal,
        counted: evalResult.counted,
        commentCount: selectedIds.length,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        deduplicated: false,
        round: {
          id: roundId,
          ordinal: nextOrdinal,
          counted: evalResult.counted,
          usedAfter: evalResult.usedAfter,
          frozenCommentRevisions: frozenRevisions,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Round submission failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
