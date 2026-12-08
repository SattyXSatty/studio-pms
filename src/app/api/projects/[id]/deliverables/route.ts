import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const requestDeliverableSchema = z.object({
  description: z.string().min(1),
  kind: z.string().default("film"),
  aspectRatio: z.string().default("16:9"),
  formats: z.array(z.string()).default(["MP4"]),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: projectId } = await context.params;
  const rows = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(`SELECT id FROM projects WHERE id = $1`, [projectId]);
    if (pRes.rowCount === 0) return null;
    const dRes = await client.query(
      `SELECT id, description, kind, scope_revision, formats, aspect_ratio, quantity, creative_approved
       FROM deliverables WHERE project_id = $1 ORDER BY created_at ASC`,
      [projectId]
    );
    return dRes.rows;
  });

  if (!rows) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ deliverables: rows });
}

/**
 * SCOPE-01 enforcement: Once a deal is confirmed (won/kickoff/in_production),
 * requesting an uncontracted deliverable (e.g. a new 6-second edit) does NOT mutate
 * accepted deliverables; it creates an out_of_scope change_request requiring Sales pricing
 * and Client Owner approval.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = requestDeliverableSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid deliverable request" }, { status: 400 });
  }

  const outcome = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(`SELECT id, stage, currency FROM projects WHERE id = $1`, [projectId]);
    const project = pRes.rows[0];
    if (!project) return null;

    const crId = `cr_${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `INSERT INTO change_requests (id, studio_id, project_id, type, description, currency, status)
       VALUES ($1,$2,$3,'out_of_scope',$4,$5,'awaiting_price')`,
      [
        crId,
        ctx.studioId,
        projectId,
        `New deliverable request: ${parsed.data.description} (${parsed.data.aspectRatio})`,
        project.currency,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "change_request.raised",
      objectType: "change_request",
      objectId: crId,
      visibilityScope: "client_safe",
      data: { type: "out_of_scope", description: parsed.data.description },
    });

    return {
      requiresChangeRequest: true,
      changeRequest: {
        id: crId,
        projectId,
        type: "out_of_scope",
        description: `New deliverable request: ${parsed.data.description} (${parsed.data.aspectRatio})`,
        status: "awaiting_price",
      },
    };
  });

  if (!outcome) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(outcome, { status: 202 });
}
