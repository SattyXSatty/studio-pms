import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const supersedeSchema = z.object({
  replacementVersionId: z.string().min(1),
});

/**
 * Supersedes a shared version with a replacement version (PRD §6.4, REVIEW-03).
 * Preserves existing client drafts on the old version privately — NEVER auto-moves them
 * to the new version and NEVER reveals them to studio artists.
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

  const { id: oldVersionId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = supersedeSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "replacementVersionId required" }, { status: 400 });

  const pool = getAdminPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upd = await client.query(
      `UPDATE versions SET superseded_by_version_id = $1
       WHERE id = $2 AND studio_id = $3
       RETURNING id, project_id`,
      [parsed.data.replacementVersionId, oldVersionId, ctx.studioId]
    );
    const v = upd.rows[0];
    if (!v) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: v.project_id,
      actorId: ctx.userId,
      verb: "version.superseded",
      objectType: "version",
      objectId: oldVersionId,
      visibilityScope: "client_safe",
      data: { replacementVersionId: parsed.data.replacementVersionId },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      supersededVersionId: oldVersionId,
      replacementVersionId: parsed.data.replacementVersionId,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Supersede failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
