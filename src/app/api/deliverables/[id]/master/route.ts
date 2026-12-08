import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { evaluateMasterRelease, type ObligationReleaseState } from "@/lib/finance/release-gate";

/**
 * Session-, obligation-, and release-checked master download gateway (PRD §8.6, §13, AUTH-04, FIN-02..04).
 * Rechecks active session, studio/freelancer expiry, project membership, creative approval,
 * and every release-required obligation (or scoped release override) on EVERY request including byte-range.
 * Records every logical download in `master_download_audits`.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: deliverableId } = await context.params;
  const adminPool = getAdminPool();

  const access = await withAuthContext(ctx, async (client) => {
    const dRes = await client.query(
      `SELECT d.id, d.project_id, d.creative_approved, d.master_storage_key,
              p.finals_locked_until_paid,
              pm.role AS member_role,
              (SELECT enabled FROM capability_settings
               WHERE studio_id = d.studio_id AND role = 'artist' AND capability = 'finals.download') AS artist_finals_enabled
       FROM deliverables d
       JOIN projects p ON p.id = d.project_id
       LEFT JOIN project_members pm ON pm.project_id = d.project_id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE d.id = $1`,
      [deliverableId, ctx.userId]
    );
    const row = dRes.rows[0];
    if (!row) return null;

    if (ctx.side === "studio") {
      const studioAllowed = can(ctx, "project.master.download", {
        projectId: row.project_id,
        memberRole: row.member_role,
        isActiveMember: Boolean(row.member_role),
        artistFinalsDownloadEnabled: row.artist_finals_enabled ?? true,
      });
      return studioAllowed ? row : null;
    }

    // Client release evaluation using live obligations & scoped release_overrides
    const obs = (
      await adminPool.query(
        `SELECT status, release_required FROM obligations WHERE project_id = $1`,
        [row.project_id]
      )
    ).rows.map<ObligationReleaseState>((o) =>
      !o.release_required && o.status !== "settled" && o.status !== "credited"
        ? "post_release_unpaid"
        : (o.status as ObligationReleaseState)
    );

    const ovRes = await adminPool.query(
      `SELECT 1 FROM release_overrides WHERE deliverable_id = $1 LIMIT 1`,
      [deliverableId]
    );

    const decision = evaluateMasterRelease({
      isActiveMember: Boolean(row.member_role),
      creativeApproved: Boolean(row.creative_approved),
      financialGateEnabled: Boolean(row.finals_locked_until_paid),
      obligations: obs,
      hasReleaseOverrideForRequestedDeliverable: (ovRes.rowCount ?? 0) > 0,
    });

    return decision.allow ? row : null;
  });

  if (!access) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const rangeHeader = request.headers.get("range");
  await adminPool.query(
    `INSERT INTO master_download_audits (id, studio_id, project_id, deliverable_id, user_id, range_header)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [`mda_${crypto.randomUUID().slice(0, 10)}`, ctx.studioId, access.project_id, deliverableId, ctx.userId, rangeHeader]
  );

  const filePath = path.resolve(process.cwd(), "public/media/frame-reference.mp4");
  const stat = fs.statSync(filePath);

  if (rangeHeader) {
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    if (!match) return new NextResponse(null, { status: 416 });
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) return new NextResponse(null, { status: 416 });

    const chunk = Buffer.alloc(end - start + 1);
    const fd = fs.openSync(filePath, "r");
    try {
      fs.readSync(fd, chunk, 0, chunk.length, start);
    } finally {
      fs.closeSync(fd);
    }
    return new NextResponse(chunk, {
      status: 206,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunk.length),
        "Cache-Control": "private, no-store",
      },
    });
  }

  const full = fs.readFileSync(filePath);
  return new NextResponse(full, {
    status: 200,
    headers: {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Length": String(full.length),
      "Cache-Control": "private, no-store",
    },
  });
}
