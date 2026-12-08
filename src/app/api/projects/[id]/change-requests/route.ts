import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { isFinanceRole } from "@/lib/policy/roles";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const createCrSchema = z.object({
  type: z.enum(["extra_round", "out_of_scope", "timeline"]),
  description: z.string().min(3),
  amountMinor: z.number().int().min(0).optional(),
  daysImpact: z.number().int().min(0).default(0),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = createCrSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid change request payload" }, { status: 400 });

  // Only Admin/Sales may set an initial price
  if (parsed.data.amountMinor !== undefined && !isFinanceRole(ctx)) {
    return NextResponse.json({ error: "Only Sales or Admin may price change requests" }, { status: 403 });
  }

  const nowIso = getStudioNow().toISOString();
  const created = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id, currency FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    const project = pRes.rows[0];
    if (!project) return null;
    const pid: string = project.id;

    const crId = `cr_${crypto.randomUUID().slice(0, 10)}`;
    const status =
      parsed.data.type === "timeline" || parsed.data.amountMinor !== undefined
        ? "pending_approval"
        : "awaiting_price";

    await client.query(
      `INSERT INTO change_requests (id, studio_id, project_id, type, description, amount_minor, currency, days_impact, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        crId,
        ctx.studioId,
        pid,
        parsed.data.type,
        parsed.data.description.trim(),
        parsed.data.amountMinor ?? null,
        project.currency,
        parsed.data.daysImpact,
        status,
        nowIso,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: pid,
      actorId: ctx.userId,
      verb: "change_request.raised",
      objectType: "change_request",
      objectId: crId,
      visibilityScope: "client_safe",
      data: { type: parsed.data.type, daysImpact: parsed.data.daysImpact, status },
    });

    return {
      id: crId,
      projectId: pid,
      type: parsed.data.type,
      description: parsed.data.description.trim(),
      ...(isFinanceRole(ctx) ? { amountMinor: parsed.data.amountMinor ?? null, currency: project.currency } : {}),
      daysImpact: parsed.data.daysImpact,
      status,
    };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, changeRequest: created }, { status: 201 });
}
