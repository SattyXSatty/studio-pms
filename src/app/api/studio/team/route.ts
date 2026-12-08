import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";

/**
 * Returns active studio Artists and Design Head with current-week booked minutes
 * for the Kickoff team picker and Milestone owner reassignment dropdowns (P0 #4 & #6).
 * Admin and Design Head ONLY; returns 404 for Artists, Sales, and Clients.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const todayStudio = getStudioDateString();
  const base = new Date(`${todayStudio}T00:00:00Z`);
  const dow = base.getUTCDay();
  const monOffset = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(base.getTime() + monOffset * 86400000);
  const sat = new Date(mon.getTime() + 5 * 86400000);
  const weekStart = mon.toISOString().slice(0, 10);
  const weekEnd = sat.toISOString().slice(0, 10);

  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT u.id, u.key, u.name, sm.roles, sm.is_freelance, sm.access_ends_on::text AS access_ends_on,
            COALESCE((
              SELECT SUM(db.minutes)::int
              FROM dated_bookings db
              WHERE db.studio_id = u.studio_id
                AND db.artist_id = u.id
                AND db.booking_date >= $2::date
                AND db.booking_date <= $3::date
            ), 0) AS booked_minutes
     FROM users u
     JOIN studio_memberships sm ON sm.user_id = u.id
     WHERE u.studio_id = $1
       AND u.side = 'studio'
       AND u.status = 'active'
       AND sm.status = 'active'
       AND (sm.access_ends_on IS NULL OR sm.access_ends_on >= $4::date)
       AND ('artist' = ANY(sm.roles) OR 'design_head' = ANY(sm.roles))
     ORDER BY ('design_head' = ANY(sm.roles)) DESC, u.name ASC`,
    [ctx.studioId, weekStart, weekEnd, todayStudio]
  );

  const members = res.rows.map((r) => ({
    id: r.id,
    key: r.key,
    name: r.name,
    roles: r.roles,
    isFreelance: Boolean(r.is_freelance),
    accessEndsOn: r.access_ends_on,
    bookedMinutes: Number(r.booked_minutes),
    capacityMinutes: 2880,
    bookedDays: Number((Number(r.booked_minutes) / 480).toFixed(1)),
    overbooked: Number(r.booked_minutes) >= 2880,
  }));

  return NextResponse.json({
    weekStart,
    weekEnd,
    capacityMinutes: 2880,
    members,
    team: members,
  });
}
