import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const studioCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  assetId: z.string().min(1).optional(),
  frame: z.number().int().min(0).optional(),
  fps: z.number().positive().optional(),
  xPct: z.number().min(0).max(100).optional(),
  yPct: z.number().min(0).max(100).optional(),
});

/**
 * Studio frame-anchored comment endpoint (PRD §10.4).
 * Artists (on assigned projects), Design Head, and Admin can add `open` frame/pin comments on versions.
 * Studio comments are NEVER private drafts; Postgres RLS enforces project visibility & scope.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  }
  if (ctx.side !== "studio") {
    return NextResponse.json({ error: "Clients must submit feedback via drafts and rounds" }, { status: 403 });
  }

  const { id: versionId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = studioCommentSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid comment payload" }, { status: 400 });
  }

  const now = getStudioNow().toISOString();
  const commentId = `cmt_${crypto.randomUUID().slice(0, 10)}`;
  const { body, assetId, frame, fps, xPct, yPct } = parsed.data;
  const anchorType = xPct !== undefined ? "pin" : frame !== undefined ? "frame" : "general";

  const result = await withAuthContext(ctx, async (client) => {
    // RLS on versions ensures out-of-scope projects (e.g. unassigned artist) return 0 rows -> 404
    const vRes = await client.query(
      `SELECT id, project_id FROM versions WHERE id = $1`,
      [versionId]
    );
    const v = vRes.rows[0];
    if (!v) return null;

    await client.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, asset_id, anchor_type, frame, fps, x_pct, y_pct, body, status, created_at)
       VALUES ($1,$2,$3,$4,$5,'studio',$6,$7,$8,$9,$10,$11,$12,'open',$13)`,
      [
        commentId,
        ctx.studioId,
        v.project_id,
        versionId,
        ctx.userId,
        assetId ?? null,
        anchorType,
        frame ?? null,
        fps ?? (frame !== undefined ? 25 : null),
        xPct ?? null,
        yPct ?? null,
        body,
        now,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "comment.studio_added",
      objectType: "comment",
      objectId: commentId,
      visibilityScope: "studio_production",
      data: { versionId, assetId: assetId ?? null, frame: frame ?? null },
    });

    return {
      id: commentId,
      version_id: versionId,
      asset_id: assetId ?? null,
      author_name: ctx.userName,
      audience: "studio",
      frame: frame ?? null,
      x_pct: xPct ?? null,
      y_pct: yPct ?? null,
      body,
      status: "open",
      conflict_flagged: false,
    };
  });

  if (!result) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, comment: result }, { status: 201 });
}
