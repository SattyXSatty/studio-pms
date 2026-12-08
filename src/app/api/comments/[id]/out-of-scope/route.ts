import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Design Head / Admin tags a submitted comment "Out of scope" (PRD §6.3, REVIEW-02).
 * Creates an out_of_scope change request; if zero in-scope comments remain in that round,
 * returns 1 consumed round unit (`rounds.counted = false`) while retaining `ordinal` & audit trail.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id: commentId } = await context.params;
  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const cRes = await client.query(
      `SELECT c.id, c.project_id, c.body, c.status, c.round_id, p.currency
       FROM comments c
       JOIN projects p ON p.id = c.project_id
       WHERE c.id = $1 AND c.studio_id = $2
       FOR UPDATE OF c`,
      [commentId, ctx.studioId]
    );
    const c = cRes.rows[0];
    if (!c || c.status === "draft") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const crId = `cr_oos_${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `INSERT INTO change_requests (id, studio_id, project_id, type, description, currency, status, created_at)
       VALUES ($1,$2,$3,'out_of_scope',$4,$5,'awaiting_price',$6)`,
      [crId, ctx.studioId, c.project_id, c.body, c.currency, nowIso]
    );

    await client.query(
      `UPDATE comments SET out_of_scope = true, change_request_id = $1 WHERE id = $2`,
      [crId, commentId]
    );

    let roundRefunded = false;
    if (c.round_id) {
      const remainingInScope = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM comments
         WHERE round_id = $1 AND out_of_scope = false AND is_reopen = false`,
        [c.round_id]
      );
      if ((remainingInScope.rows[0]?.cnt ?? 0) === 0) {
        const upd = await client.query(
          `UPDATE rounds SET counted = false WHERE id = $1 AND counted = true RETURNING ordinal`,
          [c.round_id]
        );
        if ((upd.rowCount ?? 0) > 0) {
          roundRefunded = true;
          await client.query(
            `INSERT INTO round_adjustments (id, studio_id, project_id, round_id, delta, reason, actor_id, created_at)
             VALUES ($1,$2,$3,$4,-1,'All in-scope items tagged out of scope',$5,$6)`,
            [`radj_${crypto.randomUUID().slice(0, 8)}`, ctx.studioId, c.project_id, c.round_id, ctx.userId, nowIso]
          );
        }
      }
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: c.project_id,
      actorId: ctx.userId,
      verb: "comment.out_of_scope",
      objectType: "comment",
      objectId: commentId,
      visibilityScope: "client_safe",
      data: { changeRequestId: crId, roundRefunded },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, commentId, changeRequestId: crId, roundRefunded });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
