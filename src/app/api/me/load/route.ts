import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { hasStudioRole } from "@/lib/policy/roles";

/**
 * Artist own weekly load (PRD §10.2: Artists see own load only, never other artists' load).
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio" || !hasStudioRole(ctx, "artist")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const weekStart = url.searchParams.get("weekStart") || "2026-11-23";
  const weekEnd = url.searchParams.get("weekEnd") || "2026-11-28";

  const bookings = await withAuthContext(ctx, async (client) => {
    // RLS on dated_bookings already restricts artist to artist_id = app_user_id()
    const res = await client.query(
      `SELECT id, project_id, booking_date::text AS booking_date, minutes
       FROM dated_bookings
       WHERE booking_date >= $1 AND booking_date <= $2
       ORDER BY booking_date ASC`,
      [weekStart, weekEnd]
    );
    return res.rows;
  });

  const totalMinutes = bookings.reduce((sum, b) => sum + Number(b.minutes), 0);
  return NextResponse.json({ weekStart, weekEnd, totalMinutes, bookings });
}
