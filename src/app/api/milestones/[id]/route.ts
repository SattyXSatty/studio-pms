import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { recomputeProjectSchedule } from "@/lib/milestones/recompute-schedule";

const patchMilestoneSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  plannedDays: z.number().int().min(0).max(60).optional(),
  parallelWithPrev: z.boolean().optional(),
  completionRule: z.enum(["client", "studio", "both"]).optional(),
  deliverableKind: z.enum(["video", "stills", "3d"]).optional(),
  status: z.enum(["not_started", "in_progress", "internal_check", "with_client", "changes_requested", "blocked_client", "done"]).optional(),
  plannedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  projectedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reason: z.string().trim().min(2).max(500).optional(),
  ownerId: z.string().min(1).optional(),
});

/**
 * Design Head / Admin updates milestone name, duration, parallel grouping, deliverable kind,
 * dates (with reason), owner assignment, or studio-signed completion (PRD §5.4, CLOCK-01, Part B).
 * - Done milestones cannot be edited (409).
 * - Client-signed milestones (`completion_rule = 'client'`) CANNOT be marked `done` by studio.
 * - Date edits (`plannedEnd` / `projectedEnd`) and post-brief-lock renames require a `reason`.
 * - Edit reasons are ALWAYS stored in `studio_production` activity (NEVER shown to clients).
 * - NEVER silently alters signed `original_due_date` or `current_due_date`; creates a pending
 *   'timeline' change request when post-brief-lock edits push finish past `current_due_date`.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: milestoneId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = patchMilestoneSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid milestone update" }, { status: 400 });
  }

  const input = parsed.data;
  if ((input.plannedEnd || input.projectedEnd) && !input.reason?.trim()) {
    return NextResponse.json(
      { error: "Please provide a reason when changing milestone dates." },
      { status: 400 }
    );
  }

  const todayStudio = getStudioDateString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    if (input.ownerId) {
      const ownerCheck = await client.query(
        `SELECT u.id, u.name
         FROM users u
         JOIN studio_memberships sm ON sm.user_id = u.id
         WHERE u.id = $1 AND u.studio_id = $2 AND u.side = 'studio' AND u.status = 'active' AND sm.status = 'active'
           AND ('artist' = ANY(sm.roles) OR 'design_head' = ANY(sm.roles))`,
        [input.ownerId, ctx.studioId]
      );
      if (ownerCheck.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Owner must be an active Artist or Design Head." }, { status: 400 });
      }
    }

    const mRes = await client.query(
      `SELECT m.id, m.project_id, m.name, m.ordinal, m.kind, m.status, m.completion_rule,
              m.deliverable_kind, m.planned_days, m.parallel_with_prev,
              m.planned_end::text AS planned_end, m.projected_end::text AS projected_end, m.owner_id,
              p.brief_locked_at::text AS brief_locked_at
       FROM milestones m
       JOIN projects p ON p.id = m.project_id
       WHERE m.id = $1 AND m.studio_id = $2 AND m.archived_at IS NULL FOR UPDATE`,
      [milestoneId, ctx.studioId]
    );
    const ms = mRes.rows[0];
    if (!ms) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (ms.status === "done") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Completed milestones cannot be edited." }, { status: 409 });
    }

    // After brief lock, renaming a milestone requires a reason
    if (ms.brief_locked_at && input.name && input.name !== ms.name && !input.reason?.trim()) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Please provide a reason when renaming a milestone after brief lock." },
        { status: 400 }
      );
    }

    // Round 10 #3: Strict milestone completion rules
    if (input.status === "done") {
      if (ms.kind === "client_input" || String(ms.name).toLowerCase().startsWith("brief")) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Brief and assets locked completes only through client brief lock confirmation." },
          { status: 400 }
        );
      }
      if (!ms.brief_locked_at) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "Milestones cannot be marked done before the brief is locked." },
          { status: 400 }
        );
      }
      if (ms.completion_rule !== "studio") {
        await client.query("ROLLBACK");
        return NextResponse.json(
          {
            error:
              ms.completion_rule === "both"
                ? "Milestones signed off by Both require client confirmation or approval."
                : "Client-signed milestones complete when the client approves the latest shared version.",
          },
          { status: 400 }
        );
      }
    }

    const nextName = input.name ?? ms.name;
    const nextDays = input.plannedDays ?? Number(ms.planned_days);
    const nextParallel = ms.ordinal === 1 ? false : (input.parallelWithPrev ?? Boolean(ms.parallel_with_prev));
    const nextCompletionRule = input.completionRule ?? ms.completion_rule;
    const nextDeliverableKind = input.deliverableKind ?? (ms.deliverable_kind || "video");
    const nextStatus = input.status ?? ms.status;
    const nextPlannedEnd = input.plannedEnd ?? ms.planned_end;
    const nextProjectedEnd = input.projectedEnd ?? ms.projected_end;
    const nextOwnerId = input.ownerId ?? ms.owner_id;
    const nextActualEnd = input.status === "done" ? todayStudio : null;

    await client.query(
      `UPDATE milestones
       SET name = $1,
           planned_days = $2,
           parallel_with_prev = $3,
           completion_rule = $4,
           deliverable_kind = $5,
           status = $6,
           planned_end = $7::date,
           projected_end = $8::date,
           actual_end = COALESCE($9::date, actual_end),
           owner_id = $10::text,
           owner_ids = CASE WHEN $10::text IS NOT NULL THEN ARRAY[$10::text] ELSE owner_ids END
       WHERE id = $11`,
      [
        nextName,
        nextDays,
        nextParallel,
        nextCompletionRule,
        nextDeliverableKind,
        nextStatus,
        nextPlannedEnd,
        nextProjectedEnd,
        nextActualEnd,
        nextOwnerId,
        milestoneId,
      ]
    );

    // Ensure reassigned owner is an active member on the project so they can access it
    if (input.ownerId && input.ownerId !== ms.owner_id) {
      await client.query(
        `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
         VALUES ($1,$2,$3,$4,'artist',false,'active',now())
         ON CONFLICT (studio_id, project_id, user_id) DO UPDATE SET status = 'active'`,
        [`pm_${ms.project_id}_${input.ownerId}`, ctx.studioId, ms.project_id, input.ownerId]
      );
    }

    const daysIncreased = input.plannedDays !== undefined && input.plannedDays > Number(ms.planned_days);
    const schedule = await recomputeProjectSchedule(client, {
      studioId: ctx.studioId,
      projectId: ms.project_id,
      actorId: ctx.userId,
      // Auto-raise pending timeline CR if brief is locked and days were increased with a reason
      createTimelineCrIfOverrun: Boolean(ms.brief_locked_at && daysIncreased && input.reason?.trim()),
    });

    // If caller explicitly passed plannedEnd/projectedEnd, preserve those exact overrides on this milestone
    if (input.plannedEnd || input.projectedEnd) {
      await client.query(
        `UPDATE milestones SET planned_end = COALESCE($1::date, planned_end), projected_end = COALESCE($2::date, projected_end) WHERE id = $3`,
        [input.plannedEnd ?? null, input.projectedEnd ?? null, milestoneId]
      );
    }

    const verb =
      input.status === "done"
        ? "milestone.completed"
        : input.plannedEnd || input.projectedEnd
          ? "milestone.dates_updated"
          : input.ownerId
            ? "milestone.owner_changed"
            : "milestone.updated";

    // NEVER leak internal studio edit reasons to client-visible activity!
    const hasStudioReason = Boolean(input.reason?.trim());
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: ms.project_id,
      actorId: ctx.userId,
      verb,
      objectType: "milestone",
      objectId: milestoneId,
      visibilityScope: verb === "milestone.completed" && !hasStudioReason ? "client_safe" : "studio_production",
      data: {
        milestoneName: nextName,
        beforeName: ms.name !== nextName ? ms.name : undefined,
        afterName: ms.name !== nextName ? nextName : undefined,
        beforeStatus: ms.status,
        afterStatus: nextStatus,
        status: nextStatus,
        reason: input.reason ?? undefined,
        beforePlannedEnd: ms.planned_end,
        afterPlannedEnd: nextPlannedEnd,
        plannedEnd: nextPlannedEnd,
        projectedEnd: nextProjectedEnd,
        beforeOwnerId: ms.owner_id,
        afterOwnerId: nextOwnerId,
        ownerId: nextOwnerId,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      milestone: {
        id: milestoneId,
        name: nextName,
        plannedDays: nextDays,
        parallelWithPrev: nextParallel,
        completionRule: nextCompletionRule,
        deliverableKind: nextDeliverableKind,
        status: nextStatus,
        plannedEnd: nextPlannedEnd,
        projectedEnd: nextProjectedEnd,
        ownerId: nextOwnerId,
      },
      remainingWorkdays: schedule.remainingWorkdays,
      dates: schedule.dates,
      timelineChangeRequest: schedule.timelineChangeRequest,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update milestone" }, { status: 400 });
  } finally {
    client.release();
  }
}

/**
 * DELETE /api/milestones/[id] — Delete (archive) a milestone.
 * - Admin & Design Head only (404 for Artist, Sales, Client).
 * - "Brief and assets locked" (client_input), "Final delivery" (delivery), and `done` milestones
 *   CANNOT be deleted (400 / 409).
 * - After brief lock, `reason` is required (in JSON body or `?reason=` query param) and logged internally only.
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: milestoneId } = await context.params;
  const url = new URL(request.url);
  const body = await request.json().catch(() => ({}));
  const reason =
    (typeof body?.reason === "string" && body.reason.trim()) ||
    url.searchParams.get("reason")?.trim() ||
    "";

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const mRes = await client.query(
      `SELECT m.id, m.project_id, m.name, m.ordinal, m.kind, m.status,
              p.brief_locked_at::text AS brief_locked_at
       FROM milestones m
       JOIN projects p ON p.id = m.project_id
       WHERE m.id = $1 AND m.studio_id = $2 AND m.archived_at IS NULL FOR UPDATE`,
      [milestoneId, ctx.studioId]
    );
    const ms = mRes.rows[0];
    if (!ms) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (ms.kind === "client_input" || Number(ms.ordinal) === 1) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: '"Brief and assets locked" cannot be deleted.' }, { status: 400 });
    }
    if (ms.kind === "delivery") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: '"Final delivery" cannot be deleted.' }, { status: 400 });
    }
    if (ms.status === "done") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Completed milestones cannot be deleted." }, { status: 409 });
    }
    if (ms.brief_locked_at && !reason) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Please provide a reason when removing a milestone after brief lock." },
        { status: 400 }
      );
    }

    // Soft-archive the milestone (keeps any historical references intact while removing from active plan)
    await client.query(`UPDATE milestones SET archived_at = now() WHERE id = $1`, [milestoneId]);

    // Re-sequence remaining active milestones 1..N
    const remaining = (
      await client.query(
        `SELECT id FROM milestones WHERE project_id = $1 AND archived_at IS NULL ORDER BY ordinal ASC`,
        [ms.project_id]
      )
    ).rows;
    for (let i = 0; i < remaining.length; i++) {
      await client.query(`UPDATE milestones SET ordinal = $1 WHERE id = $2`, [i + 1, remaining[i].id]);
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: ms.project_id,
      actorId: ctx.userId,
      verb: "milestone.deleted",
      objectType: "milestone",
      objectId: milestoneId,
      visibilityScope: "studio_production",
      data: {
        milestoneName: ms.name,
        reason: reason || undefined,
      },
    });

    const schedule = await recomputeProjectSchedule(client, {
      studioId: ctx.studioId,
      projectId: ms.project_id,
      actorId: ctx.userId,
      createTimelineCrIfOverrun: false,
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, deletedId: milestoneId, ...schedule });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not delete milestone" }, { status: 400 });
  } finally {
    client.release();
  }
}
