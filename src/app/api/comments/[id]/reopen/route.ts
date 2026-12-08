import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";

const reopenSchema = z.object({
  targetVersionId: z.string().min(1).optional(),
  note: z.string().min(1),
});

/**
 * Free reopen of a studio-resolved comment (PRD §6.3, REVIEW-02).
 * Creates a client-side draft flagged `is_reopen = true`, preserving original `asset_id` and anchor.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "client" || ctx.isPreview) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id: commentId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = reopenSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Reopen note required" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const created = await withAuthContext(ctx, async (client) => {
    const cRes = await client.query(
      `SELECT id, project_id, version_id, asset_id, anchor_type, frame, fps, x_pct, y_pct, status
       FROM comments WHERE id = $1`,
      [commentId]
    );
    const orig = cRes.rows[0];
    if (!orig) return null;

    const newId = `cmt_reopen_${crypto.randomUUID().slice(0, 8)}`;
    const versionId = parsed.data.targetVersionId ?? orig.version_id;
    await client.query(
      `INSERT INTO comments (
        id, studio_id, project_id, version_id, author_id, asset_id, anchor_type,
        frame, fps, x_pct, y_pct, body, status, is_reopen, reopened_from_comment_id, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'draft',true,$13,$14)`,
      [
        newId,
        ctx.studioId,
        orig.project_id,
        versionId,
        ctx.userId,
        orig.asset_id,
        orig.anchor_type,
        orig.frame,
        orig.fps,
        orig.x_pct,
        orig.y_pct,
        parsed.data.note.trim(),
        orig.id,
        nowIso,
      ]
    );
    return {
      id: newId,
      versionId,
      assetId: orig.asset_id,
      isReopen: true,
      reopenedFromCommentId: orig.id,
      status: "draft",
    };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, comment: created }, { status: 201 });
}
