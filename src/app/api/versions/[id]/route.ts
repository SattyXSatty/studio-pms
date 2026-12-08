import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStorageRoot } from "@/lib/providers/storage";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

/**
 * Removes a failed version upload (Design Head / Admin ONLY; Round 11 #1).
 * - Clients receive 404.
 * - Non-Design Head / Admin studio users receive 403.
 * - Ready or shared versions cannot be removed (409).
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side === "client") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Only Design Head or Admin can remove failed versions." }, { status: 403 });
  }

  const { id: versionId } = await context.params;
  const pool = getAdminPool();
  const client = await pool.connect();
  const filesToDelete: string[] = [];

  try {
    await client.query("BEGIN");
    const vRes = await client.query(
      `SELECT id, project_id, milestone_id, visibility, proxy_status, proxy_storage_key
       FROM versions WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [versionId, ctx.studioId]
    );
    const v = vRes.rows[0];
    if (!v) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (v.proxy_status !== "failed" || v.visibility === "shared") {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only failed internal uploads can be removed." },
        { status: 409 }
      );
    }

    const faRes = await client.query<{ id: string; storage_key: string }>(
      `SELECT id, storage_key FROM file_assets WHERE version_id = $1`,
      [versionId]
    );
    for (const row of faRes.rows) {
      if (row.storage_key && !row.storage_key.startsWith("public/")) {
        filesToDelete.push(path.join(getStorageRoot(), row.storage_key));
      }
    }
    if (v.proxy_storage_key && !String(v.proxy_storage_key).startsWith("/media/")) {
      filesToDelete.push(path.join(getStorageRoot(), String(v.proxy_storage_key)));
    }

    await client.query(`DELETE FROM rendition_jobs WHERE version_id = $1`, [versionId]);
    await client.query(`DELETE FROM version_assets WHERE version_id = $1`, [versionId]);
    await client.query(`DELETE FROM file_assets WHERE version_id = $1`, [versionId]);
    await client.query(`DELETE FROM versions WHERE id = $1`, [versionId]);

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "version.removed",
      objectType: "version",
      objectId: versionId,
      visibilityScope: "studio_production",
      data: { milestoneId: v.milestone_id, reason: "failed_processing" },
    });

    await client.query("COMMIT");

    for (const fp of filesToDelete) {
      if (fs.existsSync(fp)) fs.rmSync(fp, { force: true });
    }

    return NextResponse.json({ ok: true, removedVersionId: versionId });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[versions:delete] failed:", versionId, err);
    return NextResponse.json({ error: "Could not remove failed version." }, { status: 400 });
  } finally {
    client.release();
  }
}
