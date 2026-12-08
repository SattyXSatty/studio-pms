import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { recomputeProjectSchedule } from "@/lib/milestones/recompute-schedule";

const createMilestoneSchema = z
  .object({
    name: z.string().trim().min(1, "Milestone name is required").max(160),
    kind: z.enum(["client_review", "internal"]).default("client_review"),
    plannedDays: z.number().int().min(0).max(60).default(2),
    completionRule: z.enum(["client", "studio", "both"]).default("client"),
    parallelWithPrev: z.boolean().default(false),
    deliverableKind: z.enum(["video", "stills", "3d"]).default("video"),
    ownerId: z.string().min(1).nullable().optional(),
    insertBeforeId: z.string().min(1).optional(),
    reason: z.string().trim().min(2).max(500).optional(),
  })
  .strict();

/**
 * POST /api/projects/[id]/milestones — Add a milestone to a project after kickoff.
 * - Admin & Design Head only (404 for Artist, Sales, Client).
 * - Before brief lock: no reason required.
 * - After brief lock: `reason` is REQUIRED (logged in studio-only activity, never shown to client).
 * - Always inserted strictly between Brief anchor (first) and Final delivery anchor (last).
 * - After brief lock, if the added milestone pushes projected_finish past current_due_date,
 *   automatically raises a pending 'timeline' change request without changing current_due_date.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: rawProjectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = createMilestoneSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid milestone payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pRes = await client.query(
      `SELECT id, stage, brief_locked_at::text FROM projects
       WHERE (id = $1 OR code = $1 OR previous_code = $1) AND studio_id = $2 FOR UPDATE`,
      [rawProjectId, ctx.studioId]
    );
    const proj = pRes.rows[0];
    if (!proj) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const projectId: string = proj.id;

    if (proj.brief_locked_at && !input.reason?.trim()) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "A reason is required when adding a milestone after the brief is locked." },
        { status: 400 }
      );
    }

    const existingRes = await client.query(
      `SELECT id, ordinal, kind, status FROM milestones
       WHERE project_id = $1 AND archived_at IS NULL
       ORDER BY ordinal ASC FOR UPDATE`,
      [projectId]
    );
    const existing = existingRes.rows;
    if (existing.length < 2) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Project must be kicked off before adding milestones." }, { status: 409 });
    }

    // Determine insertion index: strictly after index 0 (Brief) and before last index (Final delivery)
    let insertIdx = existing.length - 1;
    if (input.insertBeforeId) {
      const idx = existing.findIndex((m) => m.id === input.insertBeforeId);
      if (idx >= 1 && idx <= existing.length - 1) {
        insertIdx = idx;
      }
    }

    // Resolve ownerId (must be active Artist or Design Head if provided; default to ctx.userId)
    let ownerId = ctx.userId;
    if (input.ownerId) {
      const oCheck = await client.query(
        `SELECT u.id FROM users u
         JOIN studio_memberships sm ON sm.user_id = u.id
         WHERE u.id = $1 AND u.studio_id = $2 AND u.side = 'studio' AND u.status = 'active' AND sm.status = 'active'
           AND ('artist' = ANY(sm.roles) OR 'design_head' = ANY(sm.roles))`,
        [input.ownerId, ctx.studioId]
      );
      if (oCheck.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Owner must be an active Artist or Design Head." }, { status: 400 });
      }
      ownerId = input.ownerId;
      await client.query(
        `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
         VALUES ($1,$2,$3,$4,'artist',false,'active',now())
         ON CONFLICT (studio_id, project_id, user_id) DO UPDATE SET status = 'active'`,
        [`pm_${projectId}_${ownerId}`, ctx.studioId, projectId, ownerId]
      );
    }

    // Shift ordinals of milestones at or after insertIdx
    for (let i = existing.length - 1; i >= insertIdx; i--) {
      await client.query(`UPDATE milestones SET ordinal = $1 WHERE id = $2`, [i + 2, existing[i].id]);
    }

    const newOrdinal = insertIdx + 1;
    const newId = `${projectId}-m-${crypto.randomUUID().slice(0, 6)}`;
    await client.query(
      `INSERT INTO milestones (
        id, studio_id, project_id, name, ordinal, kind, planned_days, parallel_with_prev,
        completion_rule, deliverable_kind, status, owner_id, owner_ids
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'not_started',$11,ARRAY[$11])`,
      [
        newId,
        ctx.studioId,
        projectId,
        input.name,
        newOrdinal,
        input.kind,
        input.plannedDays,
        input.parallelWithPrev,
        input.completionRule,
        input.deliverableKind,
        ownerId,
      ]
    );

    // Log internal studio reason strictly as studio_production (NEVER visible to client!)
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "milestone.created",
      objectType: "milestone",
      objectId: newId,
      visibilityScope: "studio_production",
      data: {
        milestoneName: input.name,
        plannedDays: input.plannedDays,
        deliverableKind: input.deliverableKind,
        reason: input.reason ?? undefined,
      },
    });

    const schedule = await recomputeProjectSchedule(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      createTimelineCrIfOverrun: Boolean(proj.brief_locked_at),
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        milestone: {
          id: newId,
          projectId,
          name: input.name,
          ordinal: newOrdinal,
          kind: input.kind,
          plannedDays: input.plannedDays,
          parallelWithPrev: input.parallelWithPrev,
          completionRule: input.completionRule,
          deliverableKind: input.deliverableKind,
          status: "not_started",
          ownerId,
        },
        ...schedule,
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not add milestone" }, { status: 400 });
  } finally {
    client.release();
  }
}
