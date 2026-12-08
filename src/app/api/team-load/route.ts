import { NextResponse } from "next/server";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { hasStudioRole } from "@/lib/policy/roles";
import { aggregateWeeklyBookings, type DatedBookingRow } from "@/lib/bookings/capacity";

/**
 * Team load endpoint (PRD §4, §10.2): Admin and Design Head by default.
 * Artists are permitted ONLY when the optional studio capability
 * `artist:team_load.view_all_artists` is explicitly enabled (default off).
 * Sales and Clients always receive 404.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let allowed = can(ctx, "team_load.view");
  if (!allowed && ctx.side === "studio" && hasStudioRole(ctx, "artist")) {
    const capRes = await getAdminPool().query(
      `SELECT enabled FROM capability_settings
       WHERE studio_id = $1 AND role = 'artist' AND capability = 'team_load.view_all_artists'`,
      [ctx.studioId]
    );
    allowed = Boolean(capRes.rows[0]?.enabled);
  }

  if (!allowed) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const weekStart = url.searchParams.get("weekStart") || "2026-11-23";
  const weekEnd = url.searchParams.get("weekEnd") || "2026-11-28";

  const rows = await withAuthContext(ctx, async (client) => {
    const res = await client.query<{
      artist_id: string;
      artist_key: string;
      artist_name: string;
      project_id: string;
      booking_date: string;
      minutes: number;
    }>(
      `SELECT db.artist_id, u.key AS artist_key, u.name AS artist_name,
              db.project_id, db.booking_date::text AS booking_date, db.minutes
       FROM dated_bookings db
       JOIN users u ON u.id = db.artist_id
       WHERE db.booking_date >= $1 AND db.booking_date <= $2
       ORDER BY db.booking_date ASC`,
      [weekStart, weekEnd]
    );
    return res.rows.map<DatedBookingRow>((r) => ({
      artistId: r.artist_id,
      artistKey: r.artist_key,
      artistName: r.artist_name,
      projectId: r.project_id,
      bookingDate: r.booking_date,
      minutes: Number(r.minutes),
    }));
  });

  const artists = aggregateWeeklyBookings(rows, weekStart, weekEnd);
  return NextResponse.json({ weekStart, weekEnd, artists });
}
