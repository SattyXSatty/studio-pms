import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";

const consentSchema = z.object({
  channel: z.enum(["whatsapp", "email"]),
  optedIn: z.boolean(),
});

/**
 * Records or revokes notification channel consent (PRD §9, DECISIONS.md: WhatsApp opt-out always wins).
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const raw = await request.json().catch(() => null);
  const parsed = consentSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid consent payload" }, { status: 400 });

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  await pool.query(
    `INSERT INTO notification_consents (id, studio_id, user_id, channel, opted_in, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (studio_id, user_id, channel)
     DO UPDATE SET opted_in = EXCLUDED.opted_in, updated_at = EXCLUDED.updated_at`,
    [`nc_${crypto.randomUUID().slice(0, 10)}`, ctx.studioId, ctx.userId, parsed.data.channel, parsed.data.optedIn, nowIso]
  );

  return NextResponse.json({ ok: true, channel: parsed.data.channel, optedIn: parsed.data.optedIn });
}
