import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";

/**
 * Returns open milestones (with target dates), open assigned comments, pending approvals,
 * future bookings, and eligible reassignees (active Artists & Design Head whose access
 * runs past the open milestone dates) for the Deactivate dialog.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: targetUserId } = await context.params;
  const todayStudio = getStudioDateString();
  const pool = getAdminPool();

  const uRes = await pool.query(
    `SELECT id, name, side FROM users WHERE id = $1 AND studio_id = $2`,
    [targetUserId, ctx.studioId]
  );
  if (uRes.rowCount === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const [msRes, cmtRes, apprRes, bkRes] = await Promise.all([
    pool.query(
      `SELECT m.id, m.name, m.status, p.code AS project_code, p.name AS project_name,
              COALESCE(m.projected_end, m.planned_end)::text AS target_date
       FROM milestones m
       JOIN projects p ON p.id = m.project_id
       WHERE m.studio_id = $1 AND m.archived_at IS NULL AND m.status <> 'done'
         AND (m.owner_id = $2 OR $2 = ANY(m.owner_ids))
       ORDER BY p.code ASC, m.ordinal ASC`,
      [ctx.studioId, targetUserId]
    ),
    pool.query(
      `SELECT c.id, c.body, c.status, p.code AS project_code
       FROM comments c
       JOIN projects p ON p.id = c.project_id
       WHERE c.studio_id = $1 AND c.status IN ('open','in_progress','reopened')
         AND c.assignee_id = $2
       ORDER BY c.created_at DESC LIMIT 20`,
      [ctx.studioId, targetUserId]
    ),
    pool.query(
      `SELECT a.id, a.type AS kind, p.code AS project_code, p.name AS project_name
       FROM approvals a
       JOIN projects p ON p.id = a.project_id
       JOIN project_members pm ON pm.project_id = a.project_id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE a.studio_id = $1 AND a.status = 'pending'
       ORDER BY a.created_at DESC LIMIT 20`,
      [ctx.studioId, targetUserId]
    ),
    pool.query(
      `SELECT db.id, db.booking_date::text AS booking_date, db.minutes, p.code AS project_code
       FROM dated_bookings db
       JOIN projects p ON p.id = db.project_id
       WHERE db.studio_id = $1 AND db.artist_id = $2 AND db.booking_date >= $3
       ORDER BY db.booking_date ASC`,
      [ctx.studioId, targetUserId, todayStudio]
    ),
  ]);

  const milestoneDates = msRes.rows
    .map((m) => m.target_date as string | null)
    .filter((d): d is string => Boolean(d))
    .sort();
  const latestMilestoneDate =
    milestoneDates.length > 0 && milestoneDates[milestoneDates.length - 1] > todayStudio
      ? milestoneDates[milestoneDates.length - 1]
      : todayStudio;

  // Eligible reassignees: active Artists or Design Head whose access covers all open milestone dates
  const eligibleRes = await pool.query(
    `SELECT u.id, u.name, sm.roles, sm.is_freelance, sm.access_ends_on::text AS access_ends_on
     FROM users u
     JOIN studio_memberships sm ON sm.user_id = u.id
     WHERE u.studio_id = $1
       AND u.side = 'studio'
       AND u.status = 'active'
       AND sm.status = 'active'
       AND u.id <> $2
       AND ('artist' = ANY(sm.roles) OR 'design_head' = ANY(sm.roles))
       AND (sm.access_ends_on IS NULL OR sm.access_ends_on >= $3::date)
     ORDER BY ('design_head' = ANY(sm.roles)) DESC, u.name ASC`,
    [ctx.studioId, targetUserId, latestMilestoneDate]
  );

  return NextResponse.json({
    userId: targetUserId,
    latestMilestoneDate,
    openMilestones: msRes.rows,
    openComments: cmtRes.rows,
    pendingApprovals: apprRes.rows,
    futureBookings: bkRes.rows,
    eligibleReassignees: eligibleRes.rows,
  });
}
