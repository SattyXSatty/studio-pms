import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { isFinanceRole } from "@/lib/policy/roles";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const schema = z.object({
  body: z.string().trim().min(1, "Deal note cannot be empty").max(4000),
});

/**
 * Adds a commercial deal note to a project (Sales / Admin ONLY, P0 #3).
 * Design Head, Artist, and Clients receive 404.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFinanceRole(ctx)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid deal note" }, { status: 400 });
  }

  const nowIso = getStudioNow().toISOString();
  const noteId = `dn_${crypto.randomUUID().slice(0, 10)}`;

  const created = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    if (pRes.rowCount === 0) return null;
    const pid: string = pRes.rows[0].id;

    await client.query(
      `INSERT INTO deal_notes (id, studio_id, project_id, author_id, body, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [noteId, ctx.studioId, pid, ctx.userId, parsed.data.body, nowIso]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: pid,
      actorId: ctx.userId,
      verb: "deal_note.added",
      objectType: "deal_note",
      objectId: noteId,
      visibilityScope: "studio_finance",
    });

    return { id: noteId, body: parsed.data.body, author_name: ctx.userName, created_at: nowIso };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, dealNote: created }, { status: 201 });
}
