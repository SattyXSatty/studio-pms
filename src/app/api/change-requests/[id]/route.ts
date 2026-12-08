import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";

const priceCrSchema = z.object({
  amountMinor: z.number().int().min(0),
  daysImpact: z.number().int().min(0).optional(),
});

/**
 * Sales / Admin prices a change request and sends it for Client Owner approval (PRD §8.5).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "finance.price_change_request")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: crId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = priceCrSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid price payload" }, { status: 400 });

  const updated = await withAuthContext(ctx, async (client) => {
    const res = await client.query(
      `UPDATE change_requests
       SET amount_minor = $1,
           days_impact = COALESCE($2, days_impact),
           status = 'pending_approval'
       WHERE id = $3 AND status IN ('awaiting_price', 'pending_approval')
       RETURNING id, project_id, type, amount_minor, currency, days_impact, status`,
      [parsed.data.amountMinor, parsed.data.daysImpact ?? null, crId]
    );
    return res.rows[0] ?? null;
  });

  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, changeRequest: updated });
}
