import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";

/**
 * Admin-only audit log API (PRD §10.4 & M1).
 * Returns append-only activity_events (strictly excluding `client_private_draft`)
 * alongside admin_preview_logs. Returns 404 for any non-Admin caller.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.audit.view")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 50), 1), 200);

  const pool = getAdminPool();
  const [eventsRes, previewsRes] = await Promise.all([
    pool.query(
      `SELECT ae.id, ae.project_id, p.code AS project_code, p.name AS project_name,
              ae.actor_id, u.name AS actor_name,
              ae.verb, ae.object_type, ae.object_id, ae.visibility_scope,
              ae.data, ae.created_at,
              tu.name AS target_name,
              ru.name AS reassigned_to_name
       FROM activity_events ae
       LEFT JOIN users u ON u.id = ae.actor_id
       LEFT JOIN projects p ON p.id = ae.project_id
       LEFT JOIN users tu ON ae.object_type = 'user' AND tu.id = ae.object_id
       LEFT JOIN users ru ON ru.id = ae.data->>'reassignToUserId'
       WHERE ae.studio_id = $1
         AND ae.visibility_scope <> 'client_private_draft'
       ORDER BY ae.created_at DESC
       LIMIT $2`,
      [ctx.studioId, limit]
    ),
    pool.query(
      `SELECT apl.id, apl.admin_user_id, admin_u.name AS admin_name,
              apl.target_user_id, target_u.name AS target_name,
              apl.started_at, apl.ended_at
       FROM admin_preview_logs apl
       LEFT JOIN users admin_u ON admin_u.id = apl.admin_user_id
       LEFT JOIN users target_u ON target_u.id = apl.target_user_id
       WHERE apl.studio_id = $1
       ORDER BY apl.started_at DESC
       LIMIT 50`,
      [ctx.studioId]
    ),
  ]);

  return NextResponse.json({
    events: eventsRes.rows,
    previewLogs: previewsRes.rows,
  });
}
