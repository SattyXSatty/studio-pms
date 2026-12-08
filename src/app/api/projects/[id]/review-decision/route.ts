import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { getStudioNow } from "@/lib/clock";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_draft"),
    versionId: z.string().min(1),
    assetId: z.string().min(1).optional(),
    body: z.string().min(1),
    frame: z.number().int().min(0).optional(),
    fps: z.number().positive().optional(),
    xPct: z.number().min(0).max(100).optional(),
    yPct: z.number().min(0).max(100).optional(),
  }),
  z.object({
    action: z.literal("submit_round"),
    versionId: z.string().min(1),
    idempotencyKey: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal("approve_creative"),
    versionId: z.string().min(1),
  }),
  z.object({
    action: z.literal("confirm_brief"),
  }),
  z.object({
    action: z.literal("approve_change_request"),
    changeRequestId: z.string().min(1),
  }),
]);

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview session cannot perform writes" }, { status: 403 });
  }

  const { id: rawProjectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
  }

  try {
    const outcome = await withAuthContext(ctx, async (client) => {
      const pRes = await client.query(
        `SELECT id FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
        [rawProjectId]
      );
      const projectId: string | undefined = pRes.rows[0]?.id;
      if (!projectId) return { status: 404 as const, body: { error: "Not found" } };

      const pmRes = await client.query(
        `SELECT role, is_backup_approver, status FROM project_members
         WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
        [projectId, ctx.userId]
      );
      const pm = pmRes.rows[0];
      if (!pm) return { status: 404 as const, body: { error: "Not found" } };

      const resource = {
        projectId,
        memberRole: pm.role,
        isBackupApprover: Boolean(pm.is_backup_approver),
        isActiveMember: true,
      };

      const payload = parsed.data;
      const now = getStudioNow().toISOString();

      // Verify target version is visible within this project & role scope (prevents 500 on hidden/unknown versions)
      if (
        payload.action === "save_draft" ||
        payload.action === "submit_round" ||
        payload.action === "approve_creative"
      ) {
        const vCheck = await client.query(
          `SELECT id, milestone_id, visibility, approved_at FROM versions
           WHERE id = $1 AND project_id = $2
             ${ctx.side === "client" ? "AND visibility = 'shared'" : ""}`,
          [payload.versionId, projectId]
        );
        if (vCheck.rowCount === 0) {
          return { status: 404 as const, body: { error: "Not found" } };
        }
        if (
          (payload.action === "save_draft" || payload.action === "submit_round") &&
          vCheck.rows[0].approved_at
        ) {
          return {
            status: 409 as const,
            body: { error: "This version is already approved. Drafts and new rounds are locked." },
          };
        }
      }

      if (payload.action === "save_draft") {
      if (!can(ctx, "project.drafts.write", resource)) {
        return { status: 403 as const, body: { error: "Forbidden" } };
      }
      const commentId = `cmt_${crypto.randomUUID()}`;
      const anchorType = payload.xPct !== undefined ? "pin" : payload.frame !== undefined ? "frame" : "general";
      await client.query(
        `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, asset_id, anchor_type, frame, fps, x_pct, y_pct, body, status, created_at)
         VALUES ($1,$2,$3,$4,$5,'client',$6,$7,$8,$9,$10,$11,$12,'draft',$13)`,
        [
          commentId,
          ctx.studioId,
          projectId,
          payload.versionId,
          ctx.userId,
          payload.assetId ?? null,
          anchorType,
          payload.frame ?? null,
          payload.fps ?? (payload.frame !== undefined ? 25 : null),
          payload.xPct ?? null,
          payload.yPct ?? null,
          payload.body,
          now,
        ]
      );
      // Private draft activity is strictly client_private_draft and emits NO studio outbox event (AUTH-05)
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId,
        actorId: ctx.userId,
        verb: "comment.draft_saved",
        objectType: "comment",
        objectId: commentId,
        visibilityScope: "client_private_draft",
        data: { versionId: payload.versionId },
      });
      return { status: 201 as const, body: { ok: true, commentId, status: "draft" } };
    }

    if (payload.action === "submit_round") {
      if (!can(ctx, "project.submit_round", resource)) {
        return { status: 403 as const, body: { error: "Only Client Owner or named backup may submit a round" } };
      }
      const vRes = await client.query(
        `SELECT id, milestone_id FROM versions WHERE id = $1 AND project_id = $2`,
        [payload.versionId, projectId]
      );
      const version = vRes.rows[0];
      if (!version) return { status: 404 as const, body: { error: "Not found" } };

      const roundId = `rnd_${crypto.randomUUID()}`;
      const countRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM rounds WHERE project_id = $1`,
        [projectId]
      );
      const nextNum = (countRes.rows[0]?.cnt ?? 0) + 1;
      await client.query(
        `INSERT INTO rounds (id, studio_id, project_id, milestone_id, version_id, number, submitted_by, submitted_at, counted, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9)`,
        [roundId, ctx.studioId, projectId, version.milestone_id, version.id, nextNum, ctx.userId, now, payload.idempotencyKey ?? null]
      );
      await client.query(
        `UPDATE comments SET status = 'open', round_id = $1 WHERE version_id = $2 AND status = 'draft' AND audience = 'client'`,
        [roundId, version.id]
      );
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId,
        actorId: ctx.userId,
        verb: "round.submitted",
        objectType: "round",
        objectId: roundId,
        visibilityScope: "client_safe",
        data: { versionId: version.id, roundNumber: nextNum },
      });
      return { status: 201 as const, body: { ok: true, roundId, roundNumber: nextNum } };
    }

    if (payload.action === "approve_creative") {
      if (!can(ctx, "project.approve_creative", resource)) {
        return { status: 403 as const, body: { error: "Only Client Owner or named backup may approve creative work" } };
      }
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId,
        actorId: ctx.userId,
        verb: "version.approved",
        objectType: "version",
        objectId: payload.versionId,
        visibilityScope: "client_safe",
        data: { versionId: payload.versionId },
      });
      return { status: 200 as const, body: { ok: true, approvedVersionId: payload.versionId } };
    }

    if (payload.action === "confirm_brief") {
      if (!can(ctx, "project.confirm_brief", resource)) {
        return { status: 403 as const, body: { error: "Only the active Client Owner may confirm brief terms" } };
      }
      const pRes = await client.query(
        `SELECT brief_locked_at FROM projects WHERE id = $1`,
        [projectId]
      );
      if (pRes.rowCount === 0) {
        return { status: 404 as const, body: { error: "Not found" } };
      }
      if (pRes.rows[0].brief_locked_at) {
        return { status: 409 as const, body: { error: "Brief already locked" } };
      }
      const lockUpd = await getAdminPool().query(
        `UPDATE projects
         SET brief_locked_at = $1, stage = CASE WHEN stage = 'kickoff' THEN 'in_production' ELSE stage END
         WHERE id = $2 AND brief_locked_at IS NULL`,
        [now, projectId]
      );
      if ((lockUpd.rowCount ?? 0) === 0) {
        return { status: 409 as const, body: { error: "Brief already locked" } };
      }
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId,
        actorId: ctx.userId,
        verb: "brief.locked",
        objectType: "project",
        objectId: projectId,
        visibilityScope: "client_safe",
        eventId: `evt_brief_locked_${projectId}`,
      });
      return { status: 200 as const, body: { ok: true, briefConfirmed: true } };
    }

    // approve_change_request — Client Owner ONLY (backup is denied per AUTH-03)
    if (!can(ctx, "project.approve_change_request", resource)) {
      return { status: 403 as const, body: { error: "Only the active Client Owner may approve priced or timeline changes" } };
    }
    const upd = await client.query(
      `UPDATE change_requests SET status = 'approved', decided_by = $1, decided_at = $2
       WHERE id = $3 AND project_id = $4 RETURNING id, status`,
      [ctx.userId, now, payload.changeRequestId, projectId]
    );
    if (upd.rowCount === 0) return { status: 404 as const, body: { error: "Not found" } };

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "change_request.decided",
      objectType: "change_request",
      objectId: payload.changeRequestId,
      visibilityScope: "client_safe",
      data: { decision: "approved" },
    });
    return { status: 200 as const, body: { ok: true, changeRequest: upd.rows[0] } };
    });

    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
