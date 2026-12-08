import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { recomputeProjectSchedule } from "@/lib/milestones/recompute-schedule";

const reorderSchema = z
  .object({
    orderedIds: z.array(z.string().min(1)).min(2),
    reason: z.string().trim().min(2).max(500).optional(),
  })
  .strict();

/**
 * POST /api/projects/[id]/milestones/reorder — Reorder project milestones.
 * - Brief anchor (client_input) must stay first; Final delivery anchor (delivery) must stay last.
 * - Done milestones cannot be moved out of their completed positions.
 * - After brief lock, `reason` is required (logged as studio_production only).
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
  const parsed = reorderSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid reorder payload" }, { status: 400 });
  }

  const input = parsed.data;
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pRes = await client.query(
      `SELECT id, brief_locked_at::text FROM projects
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
        { error: "A reason is required when reordering milestones after the brief is locked." },
        { status: 400 }
      );
    }

    const currentRows = (
      await client.query(
        `SELECT id, ordinal, kind, status FROM milestones
         WHERE project_id = $1 AND archived_at IS NULL
         ORDER BY ordinal ASC FOR UPDATE`,
        [projectId]
      )
    ).rows;

    if (currentRows.length !== input.orderedIds.length) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "orderedIds must include every active milestone on the project." }, { status: 400 });
    }

    const byId = new Map(currentRows.map((r) => [r.id, r]));
    const uniqueInput = new Set(input.orderedIds);
    if (uniqueInput.size !== currentRows.length || input.orderedIds.some((id) => !byId.has(id))) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Invalid milestone IDs in reorder list." }, { status: 400 });
    }

    const firstMs = byId.get(input.orderedIds[0])!;
    const lastMs = byId.get(input.orderedIds[input.orderedIds.length - 1])!;
    if (firstMs.kind !== "client_input") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: 'First milestone must remain "Brief and assets locked".' }, { status: 400 });
    }
    if (lastMs.kind !== "delivery") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: 'Last milestone must remain "Final delivery".' }, { status: 400 });
    }

    // Done milestones cannot change position
    for (let idx = 0; idx < currentRows.length; idx++) {
      if (currentRows[idx].status === "done" && input.orderedIds[idx] !== currentRows[idx].id) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Completed milestones cannot be reordered." }, { status: 409 });
      }
    }

    for (let idx = 0; idx < input.orderedIds.length; idx++) {
      await client.query(
        `UPDATE milestones SET ordinal = $1, parallel_with_prev = CASE WHEN $1 = 1 THEN false ELSE parallel_with_prev END WHERE id = $2`,
        [idx + 1, input.orderedIds[idx]]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "milestone.reordered",
      objectType: "project",
      objectId: projectId,
      visibilityScope: "studio_production",
      data: {
        orderedIds: input.orderedIds,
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
    return NextResponse.json({ ok: true, orderedIds: input.orderedIds, ...schedule });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not reorder milestones" }, { status: 400 });
  } finally {
    client.release();
  }
}
