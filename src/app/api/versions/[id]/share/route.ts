import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Shares an internal version with the client (PRD §6.1, §10.4, M5).
 * ONLY Admin or Design Head may share a version — Artists and Clients are denied.
 * Blocks sharing if `proxy_status !== 'ready'` so failed/partial renditions never reach clients.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side === "client") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Only Design Head or Admin may share a version with clients" }, { status: 403 });
  }

  const { id: versionId } = await context.params;
  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const vRes = await client.query(
      `SELECT id, project_id, milestone_id, visibility, proxy_status FROM versions
       WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [versionId, ctx.studioId]
    );
    const v = vRes.rows[0];
    if (!v) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (v.proxy_status !== "ready") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: `Cannot share version while proxy_status is '${v.proxy_status}'` },
        { status: 409 }
      );
    }

    await client.query(
      `UPDATE versions SET visibility = 'shared', shared_at = $1, shared_by = $2 WHERE id = $3`,
      [nowIso, ctx.userId, versionId]
    );
    await client.query(
      `UPDATE file_assets SET visibility = 'client' WHERE version_id = $1`,
      [versionId]
    );
    await client.query(
      `UPDATE milestones SET status = 'with_client' WHERE id = $1 AND status <> 'done'`,
      [v.milestone_id]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "version.shared",
      objectType: "version",
      objectId: versionId,
      visibilityScope: "client_safe",
      eventId: `evt_version_shared_${versionId}`,
      data: { milestoneId: v.milestone_id },
    });

    await client.query("COMMIT");
    return NextResponse.json({ ok: true, versionId, visibility: "shared", sharedAt: nowIso });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Could not share version";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
