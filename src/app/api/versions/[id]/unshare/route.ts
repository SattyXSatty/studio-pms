import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Unshares a wrongly shared version ONLY if zero comments exist on it (PRD §16.1).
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

  const { id: versionId } = await context.params;
  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const vRes = await client.query(
      `SELECT id, project_id, visibility FROM versions WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [versionId, ctx.studioId]
    );
    const v = vRes.rows[0];
    if (!v) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const cRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM comments WHERE version_id = $1`,
      [versionId]
    );
    if ((cRes.rows[0]?.cnt ?? 0) > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Cannot unshare a version once comments or drafts exist on it; use supersede instead" },
        { status: 409 }
      );
    }

    await client.query(
      `UPDATE versions SET visibility = 'internal', unshared_at = $1, unshared_by = $2 WHERE id = $3`,
      [nowIso, ctx.userId, versionId]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "version.unshared",
      objectType: "version",
      objectId: versionId,
      visibilityScope: "studio_production",
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, versionId, visibility: "internal" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unshare failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
