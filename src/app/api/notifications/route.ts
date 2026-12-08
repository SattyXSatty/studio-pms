import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT id, event_id, channel, status, payload, created_at, sent_at
     FROM notification_deliveries
     WHERE studio_id = $1 AND recipient_id = $2
     ORDER BY created_at DESC LIMIT 50`,
    [ctx.studioId, ctx.userId]
  );

  return NextResponse.json({ notifications: res.rows });
}
