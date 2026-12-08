import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { dispatchQueuedNotification } from "@/lib/outbox/writer";

/**
 * Admin-only replay of failed notification deliveries (OPS-01, M9).
 * Replays idempotently without duplicating already-sent deliveries.
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "admin.users.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const pool = getAdminPool();
  const failed = await pool.query(
    `SELECT id FROM notification_deliveries WHERE studio_id = $1 AND status = 'failed' ORDER BY created_at ASC`,
    [ctx.studioId]
  );

  const results: Array<{ id: string; status: string }> = [];
  for (const row of failed.rows) {
    const status = await dispatchQueuedNotification(row.id);
    results.push({ id: row.id, status });
  }

  return NextResponse.json({ ok: true, replayedCount: results.length, results });
}
