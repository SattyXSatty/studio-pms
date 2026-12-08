import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const overrideSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("advance"),
    obligationId: z.string().min(1).optional(),
    reason: z.string().min(5, "Audit reason must be at least 5 characters"),
  }),
  z.object({
    kind: z.literal("release"),
    deliverableId: z.string().min(1),
    reason: z.string().min(5, "Audit reason must be at least 5 characters"),
  }),
]);

/**
 * Audited overrides (PRD §8.6, FIN-04):
 * - `kind: "advance"` -> unblocks ONLY brief lock; never settles debt or unlocks masters.
 * - `kind: "release"` -> bypasses ONLY the financial gate for the specified `deliverableId`;
 *   still requires active membership and creative approval, and never settles debt.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "finance.early_release_override")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = overrideSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid override payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const nowIso = getStudioNow().toISOString();
  const result = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    if (pRes.rowCount === 0) return null;
    const pid: string = pRes.rows[0].id;

    if (parsed.data.kind === "advance") {
      const overrideId = `aov_${crypto.randomUUID().slice(0, 10)}`;
      await client.query(
        `INSERT INTO advance_overrides (id, studio_id, project_id, obligation_id, actor_id, reason, effective_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
        [overrideId, ctx.studioId, pid, parsed.data.obligationId ?? null, ctx.userId, parsed.data.reason.trim(), nowIso]
      );
      await recordActivityAndOutbox(client, {
        studioId: ctx.studioId,
        projectId: pid,
        actorId: ctx.userId,
        verb: "advance.overridden",
        objectType: "advance_override",
        objectId: overrideId,
        visibilityScope: "studio_finance",
        data: { reason: parsed.data.reason.trim(), obligationId: parsed.data.obligationId ?? null },
      });
      return { id: overrideId, projectId: pid, kind: "advance", actorId: ctx.userId, reason: parsed.data.reason.trim(), effectiveAt: nowIso };
    }

    // Scoped deliverable release override
    const dRes = await client.query(
      `SELECT id FROM deliverables WHERE id = $1 AND project_id = $2`,
      [parsed.data.deliverableId, pid]
    );
    if (dRes.rowCount === 0) return null;

    const overrideId = `rov_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO release_overrides (id, studio_id, project_id, deliverable_id, actor_id, reason, effective_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [overrideId, ctx.studioId, projectId, parsed.data.deliverableId, ctx.userId, parsed.data.reason.trim(), nowIso]
    );
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "finals.release_overridden",
      objectType: "release_override",
      objectId: overrideId,
      visibilityScope: "studio_finance",
      data: { deliverableId: parsed.data.deliverableId, reason: parsed.data.reason.trim() },
    });
    return {
      id: overrideId,
      projectId,
      deliverableId: parsed.data.deliverableId,
      kind: "release",
      actorId: ctx.userId,
      reason: parsed.data.reason.trim(),
      effectiveAt: nowIso,
    };
  });

  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, override: result }, { status: 201 });
}
