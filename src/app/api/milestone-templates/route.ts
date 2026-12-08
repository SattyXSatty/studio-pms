import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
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

const createTemplateSchema = z
  .object({
    name: z.string().trim().min(1, "Template name is required").max(120),
    items: z.array(templateItemSchema).min(2, "Template must include Brief lock and Final delivery anchors"),
  })
  .strict();

/**
 * GET /api/milestone-templates — Lists milestone templates + ordered items.
 * Admin and Design Head only; Artists, Sales, and Clients receive 404.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "templates.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const templates = await withAuthContext(ctx, async (client) => {
    const tRes = await client.query(
      `SELECT id, name, is_default, created_at
       FROM milestone_templates
       ORDER BY is_default DESC, lower(name) ASC`
    );
    const itemsRes = await client.query(
      `SELECT id, template_id, ordinal, name, kind, planned_days, completion_rule,
              parallel_with_prev, deliverable_kind
       FROM milestone_template_items
       ORDER BY template_id ASC, ordinal ASC`
    );

    const byTpl = new Map<string, Array<Record<string, unknown>>>();
    for (const row of itemsRes.rows) {
      const list = byTpl.get(row.template_id) ?? [];
      list.push({
        id: row.id,
        ordinal: Number(row.ordinal),
        name: row.name,
        kind: row.kind,
        plannedDays: Number(row.planned_days),
        completionRule: row.completion_rule,
        parallelWithPrev: Boolean(row.parallel_with_prev),
        deliverableKind: row.deliverable_kind || "video",
      });
      byTpl.set(row.template_id, list);
    }

    return tRes.rows.map((t) => ({
      id: t.id,
      name: t.name,
      isDefault: Boolean(t.is_default),
      createdAt: t.created_at,
      items: byTpl.get(t.id) ?? [],
    }));
  });

  return NextResponse.json({ templates });
}

/**
 * POST /api/milestone-templates — Create a new custom milestone template.
 * Enforces Brief anchor first (kind = 'client_input') and Final delivery anchor last (kind = 'delivery').
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "templates.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = createTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid template payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { name, items } = parsed.data;
  if (items[0].kind !== "client_input") {
    return NextResponse.json(
      { error: 'First milestone must be the brief anchor (e.g. "Brief and assets locked").' },
      { status: 400 }
    );
  }
  if (items[items.length - 1].kind !== "delivery") {
    return NextResponse.json(
      { error: 'Last milestone must be the final delivery anchor (e.g. "Final delivery").' },
      { status: 400 }
    );
  }

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const dup = await client.query(
      `SELECT 1 FROM milestone_templates WHERE studio_id = $1 AND lower(name) = lower($2)`,
      [ctx.studioId, name]
    );
    if ((dup.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A template with this name already exists." }, { status: 409 });
    }

    const templateId = `tpl_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO milestone_templates (id, studio_id, name, is_default)
       VALUES ($1, $2, $3, false)`,
      [templateId, ctx.studioId, name]
    );

    const createdItems = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const itemId = `tpli_${templateId}_${i + 1}`;
      await client.query(
        `INSERT INTO milestone_template_items (id, template_id, ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          itemId,
          templateId,
          i + 1,
          it.name,
          it.kind,
          it.plannedDays,
          it.completionRule,
          i === 0 ? false : Boolean(it.parallelWithPrev),
          it.deliverableKind,
        ]
      );
      createdItems.push({ id: itemId, ordinal: i + 1, ...it, parallelWithPrev: i === 0 ? false : Boolean(it.parallelWithPrev) });
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "milestone_template.created",
      objectType: "milestone_template",
      objectId: templateId,
      visibilityScope: "studio_production",
      data: { name, milestoneCount: items.length },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      { ok: true, template: { id: templateId, name, isDefault: false, items: createdItems } },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not create template" }, { status: 400 });
  } finally {
    client.release();
  }
}
