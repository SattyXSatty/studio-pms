import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const postMessageSchema = z.object({
  body: z.string().min(1),
});

/**
 * Posts a message to a project's `client` or `internal` thread.
 * Postgres RLS on `threads` & `messages` guarantees clients and unassigned artists receive 404 on internal threads.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: threadId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = postMessageSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Message body required" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const created = await withAuthContext(ctx, async (client) => {
    const tRes = await client.query(
      `SELECT id, project_id, kind FROM threads WHERE id = $1`,
      [threadId]
    );
    const thread = tRes.rows[0];
    if (!thread) return null;

    const msgId = `msg_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO messages (id, studio_id, project_id, thread_id, author_id, body, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [msgId, ctx.studioId, thread.project_id, threadId, ctx.userId, parsed.data.body.trim(), nowIso]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: thread.project_id,
      actorId: ctx.userId,
      verb: "message.posted",
      objectType: "message",
      objectId: msgId,
      visibilityScope: thread.kind === "internal" ? "studio_production" : "client_safe",
      data: { threadId, kind: thread.kind },
    });

    return { id: msgId, threadId, kind: thread.kind, body: parsed.data.body.trim(), createdAt: nowIso };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, message: created }, { status: 201 });
}
