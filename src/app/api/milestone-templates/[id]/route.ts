import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const templateItemSchema = z
  .object({
    name: z.string().trim().min(1, "Milestone name is required").max(160),
    kind: z.enum(["client_input", "client_review", "internal", "delivery"]),
    plannedDays: z.number().int().min(0).max(60),
    completionRule: z.enum(["client", "studio", "both"]),
    parallelWithPrev: z.boolean().default(false),
    deliverableKind: z.enum(["video", "stills", "3d"]).default("video"),
  })
  .strict();

const patchTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    items: z.array(templateItemSchema).min(2).optional(),
  })
  .strict();

/**
 * PATCH /api/milestone-templates/[id] — Update template name and/or ordered items.
 * Enforces Brief anchor first and Final delivery anchor last (can be renamed, never removed).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "templates.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = patchTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid template update", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  if (input.items) {
    if (input.items[0].kind !== "client_input") {
      return NextResponse.json(
        { error: 'First milestone must remain the brief anchor ("Brief and assets locked").' },
        { status: 400 }
      );
    }
    if (input.items[input.items.length - 1].kind !== "delivery") {
      return NextResponse.json(
        { error: 'Last milestone must remain the final delivery anchor ("Final delivery").' },
        { status: 400 }
      );
    }
  }

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const tRes = await client.query(
      `SELECT id, name, is_default FROM milestone_templates WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [id, ctx.studioId]
    );
    const tpl = tRes.rows[0];
    if (!tpl) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const nextName = input.name ?? tpl.name;
    if (input.name && input.name.toLowerCase() !== String(tpl.name).toLowerCase()) {
      const dup = await client.query(
        `SELECT 1 FROM milestone_templates WHERE studio_id = $1 AND lower(name) = lower($2) AND id <> $3`,
        [ctx.studioId, input.name, id]
      );
      if ((dup.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A template with this name already exists." }, { status: 409 });
      }
      await client.query(`UPDATE milestone_templates SET name = $1 WHERE id = $2`, [nextName, id]);
    }

    let updatedItems: Array<Record<string, unknown>> = [];
    if (input.items) {
      await client.query(`DELETE FROM milestone_template_items WHERE template_id = $1`, [id]);
      for (let i = 0; i < input.items.length; i++) {
        const it = input.items[i];
        const itemId = `tpli_${id}_${crypto.randomUUID().slice(0, 6)}_${i + 1}`;
        await client.query(
          `INSERT INTO milestone_template_items (id, template_id, ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            itemId,
            id,
            i + 1,
            it.name,
            it.kind,
            it.plannedDays,
            it.completionRule,
            i === 0 ? false : Boolean(it.parallelWithPrev),
            it.deliverableKind,
          ]
        );
        updatedItems.push({ id: itemId, ordinal: i + 1, ...it, parallelWithPrev: i === 0 ? false : Boolean(it.parallelWithPrev) });
      }
    } else {
      const rows = (
        await client.query(
          `SELECT id, ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind
           FROM milestone_template_items WHERE template_id = $1 ORDER BY ordinal ASC`,
          [id]
        )
      ).rows;
      updatedItems = rows.map((r) => ({
        id: r.id,
        ordinal: Number(r.ordinal),
        name: r.name,
        kind: r.kind,
        plannedDays: Number(r.planned_days),
        completionRule: r.completion_rule,
        parallelWithPrev: Boolean(r.parallel_with_prev),
        deliverableKind: r.deliverable_kind || "video",
      }));
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "milestone_template.updated",
      objectType: "milestone_template",
      objectId: id,
      visibilityScope: "studio_production",
      data: { name: nextName, milestoneCount: updatedItems.length },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      template: { id, name: nextName, isDefault: Boolean(tpl.is_default), items: updatedItems },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update template" }, { status: 400 });
  } finally {
    client.release();
  }
}

/**
 * DELETE /api/milestone-templates/[id] — Delete a non-default custom milestone template.
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "templates.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const tRes = await client.query(
      `SELECT id, name, is_default FROM milestone_templates WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [id, ctx.studioId]
    );
    const tpl = tRes.rows[0];
    if (!tpl) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (tpl.is_default) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The default template cannot be deleted." }, { status: 409 });
    }

    await client.query(`DELETE FROM milestone_templates WHERE id = $1`, [id]);
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "milestone_template.deleted",
      objectType: "milestone_template",
      objectId: id,
      visibilityScope: "studio_production",
      data: { name: tpl.name },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not delete template" }, { status: 400 });
  } finally {
    client.release();
  }
}
