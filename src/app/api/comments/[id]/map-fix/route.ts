import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const mapFixSchema = z.object({
  assigneeId: z.string().min(1).optional(),
  resolvedInVersionId: z.string().min(1),
  resolvedAssetId: z.string().min(1),
  resolvedFrame: z.number().int().min(0).optional(),
  resolvedXPct: z.number().min(0).max(100).optional(),
  resolvedYPct: z.number().min(0).max(100).optional(),
});

/**
 * Explicitly maps a resolved comment to its target asset & anchor in V2 (PRD §6.4, REVIEW-03).
 * Preserves the original comment's source `asset_id`/frame/pin untouched.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio" || ctx.isPreview) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id: commentId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = mapFixSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid map-fix payload" }, { status: 400 });

  const pool = getAdminPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upd = await client.query(
      `UPDATE comments
       SET assignee_id = COALESCE($1, assignee_id),
           resolved_in_version_id = $2,
           resolved_asset_id = $3,
           resolved_frame = $4,
           resolved_x_pct = $5,
           resolved_y_pct = $6,
           status = 'resolved'
       WHERE id = $7 AND studio_id = $8 AND status <> 'draft'
       RETURNING id, project_id, asset_id, frame, x_pct, y_pct, resolved_in_version_id, resolved_asset_id, resolved_frame, resolved_x_pct, resolved_y_pct, status`,
      [
        parsed.data.assigneeId ?? null,
        parsed.data.resolvedInVersionId,
        parsed.data.resolvedAssetId,
        parsed.data.resolvedFrame ?? null,
        parsed.data.resolvedXPct ?? null,
        parsed.data.resolvedYPct ?? null,
        commentId,
        ctx.studioId,
      ]
    );
    const row = upd.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: row.project_id,
      actorId: ctx.userId,
      verb: "comment.resolved",
      objectType: "comment",
      objectId: commentId,
      visibilityScope: "client_safe",
      data: { resolvedInVersionId: row.resolved_in_version_id, resolvedAssetId: row.resolved_asset_id },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, comment: row });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
