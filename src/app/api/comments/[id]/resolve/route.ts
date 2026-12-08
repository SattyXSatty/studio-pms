import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Studio staff (Design Head, Admin, or assigned Artist) marks a comment resolved (or toggles back open) (P0 #8).
 * Clients receive 404.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: commentId } = await context.params;
  const body = await request.json().catch(() => ({}));
  const targetStatus = body?.status === "open" ? "open" : "resolved";
  const nowIso = getStudioNow().toISOString();

  const updated = await withAuthContext(ctx, async (client) => {
    const cRes = await client.query(
      `SELECT id, project_id, version_id, status FROM comments WHERE id = $1`,
      [commentId]
    );
    const c = cRes.rows[0];
    if (!c || c.status === "draft") return null;

    await client.query(
      `UPDATE comments
       SET status = $1,
           resolved_by = CASE WHEN $1 = 'resolved' THEN $2 ELSE NULL END,
           resolved_at = CASE WHEN $1 = 'resolved' THEN $3::timestamptz ELSE NULL END
       WHERE id = $4`,
      [targetStatus, ctx.userId, nowIso, commentId]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: c.project_id,
      actorId: ctx.userId,
      verb: targetStatus === "resolved" ? "comment.resolved" : "comment.reopened_by_studio",
      objectType: "comment",
      objectId: commentId,
      visibilityScope: "client_safe",
      data: { versionId: c.version_id, status: targetStatus },
    });

    return { id: commentId, status: targetStatus, resolvedByName: targetStatus === "resolved" ? ctx.userName : null };
  });

  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, comment: updated });
}
