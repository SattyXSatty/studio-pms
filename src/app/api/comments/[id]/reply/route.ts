import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const replySchema = z.object({
  body: z.string().trim().min(1, "Reply cannot be empty").max(4000),
});

/**
 * Studio staff replies to a client or studio comment (P0 #8).
 * Replies inherit the parent comment's audience ('client' when replying to client feedback, 'studio' on studio notes).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: parentId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = replySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid reply" }, { status: 400 });
  }

  const nowIso = getStudioNow().toISOString();
  const replyId = `cmt_${crypto.randomUUID().slice(0, 10)}`;

  const created = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id, project_id, version_id, audience, frame, fps, status FROM comments WHERE id = $1`,
      [parentId]
    );
    const parent = pRes.rows[0];
    if (!parent || parent.status === "draft") return null;

    await client.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, parent_comment_id, anchor_type, frame, fps, body, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'general',$8,$9,$10,'open',$11)`,
      [
        replyId,
        ctx.studioId,
        parent.project_id,
        parent.version_id,
        ctx.userId,
        parent.audience,
        parentId,
        parent.frame,
        parent.fps ?? 25,
        parsed.data.body,
        nowIso,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: parent.project_id,
      actorId: ctx.userId,
      verb: "comment.replied",
      objectType: "comment",
      objectId: replyId,
      visibilityScope: parent.audience === "studio" ? "studio_production" : "client_safe",
      data: { parentCommentId: parentId, versionId: parent.version_id },
    });

    return {
      id: replyId,
      version_id: parent.version_id,
      parent_comment_id: parentId,
      author_name: ctx.userName,
      audience: parent.audience,
      frame: parent.frame,
      x_pct: null,
      y_pct: null,
      body: parsed.data.body,
      status: "open",
      conflict_flagged: false,
    };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, reply: created }, { status: 201 });
}
