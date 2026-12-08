import { NextResponse } from "next/server";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { evaluateMasterRelease, type ObligationReleaseState } from "@/lib/finance/release-gate";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: deliverableId } = await context.params;
  const info = await withAuthContext(ctx, async (client) => {
    const dRes = await client.query(
      `SELECT d.id, d.project_id, d.creative_approved, p.finals_locked_until_paid,
              pm.role AS member_role
       FROM deliverables d
       JOIN projects p ON p.id = d.project_id
       LEFT JOIN project_members pm ON pm.project_id = d.project_id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE d.id = $1`,
      [deliverableId, ctx.userId]
    );
    return dRes.rows[0] ?? null;
  });

  if (!info) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const adminPool = getAdminPool();
  const obs = (
    await adminPool.query(
      `SELECT status, release_required FROM obligations WHERE project_id = $1`,
      [info.project_id]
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
    isActiveMember: ctx.side === "studio" ? true : Boolean(info.member_role),
    creativeApproved: Boolean(info.creative_approved),
    financialGateEnabled: Boolean(info.finals_locked_until_paid),
    obligations: obs,
    hasReleaseOverrideForRequestedDeliverable: (ovRes.rowCount ?? 0) > 0,
  });

  return NextResponse.json({
    deliverableId,
    projectId: info.project_id,
    creativeApproved: Boolean(info.creative_approved),
    financialGateEnabled: Boolean(info.finals_locked_until_paid),
    hasScopedReleaseOverride: (ovRes.rowCount ?? 0) > 0,
    ...decision,
  });
}
