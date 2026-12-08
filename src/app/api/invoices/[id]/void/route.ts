import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const voidSchema = z.object({
  reason: z.string().min(3),
});

/**
 * Voids an invoice (never deletes posted money) and returns its linked obligation to `unbilled` (PRD §8.4, FIN-02).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "finance.void_invoice")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: invoiceId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = voidSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Void reason required" }, { status: 400 });

  const outcome = await withAuthContext(ctx, async (client) => {
    const invRes = await client.query(
      `SELECT id, project_id, obligation_id, status FROM invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv) return null;

    await client.query(
      `UPDATE invoices SET status = 'void', void_reason = $1 WHERE id = $2`,
      [parsed.data.reason.trim(), invoiceId]
    );

    if (inv.obligation_id) {
      await client.query(
        `UPDATE obligations SET status = 'unbilled' WHERE id = $1`,
        [inv.obligation_id]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: inv.project_id,
      actorId: ctx.userId,
      verb: "invoice.voided",
      objectType: "invoice",
      objectId: invoiceId,
      visibilityScope: "studio_finance",
      data: { reason: parsed.data.reason.trim(), obligationId: inv.obligation_id },
    });

    return { invoiceId, status: "void", obligationReturnedToUnbilled: Boolean(inv.obligation_id) };
  });

  if (!outcome) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, ...outcome });
}
