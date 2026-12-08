import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";
import { computeInvoiceDueMinor } from "@/lib/finance/reconciliation";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const adjSchema = z.object({
  kind: z.enum(["write_off", "credit"]),
  amountMinor: z.number().int().positive(),
  reason: z.string().min(3),
  effectiveOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/**
 * Records an approved non-cash write-off or credit against an invoice (PRD §8.4, FIN-03).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "finance.record_payment")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: invoiceId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = adjSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid adjustment payload" }, { status: 400 });

  const effectiveOn = parsed.data.effectiveOn ?? getStudioDateString();
  const result = await withAuthContext(ctx, async (client) => {
    const invRes = await client.query(
      `SELECT id, project_id, obligation_id, currency, total_minor, status FROM invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv || inv.status === "void" || inv.status === "draft") {
      return { status: 404 as const, body: { error: "Not found" } };
    }

    const adjId = `adj_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO invoice_adjustments (id, studio_id, project_id, invoice_id, kind, amount_minor, currency, reason, effective_on, actor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        adjId,
        ctx.studioId,
        inv.project_id,
        invoiceId,
        parsed.data.kind,
        parsed.data.amountMinor,
        inv.currency,
        parsed.data.reason.trim(),
        effectiveOn,
        ctx.userId,
      ]
    );

    const pays = (
      await client.query(`SELECT received_on::text AS "receivedOn", amount_minor AS "amountMinor", tds_minor AS "tdsMinor" FROM payments WHERE invoice_id = $1`, [invoiceId])
    ).rows.map((r) => ({ receivedOn: r.receivedOn, amountMinor: Number(r.amountMinor), tdsMinor: Number(r.tdsMinor) }));

    const adjs = (
      await client.query(`SELECT effective_on::text AS "effectiveOn", kind, amount_minor AS "amountMinor" FROM invoice_adjustments WHERE invoice_id = $1`, [invoiceId])
    ).rows.map((r) => ({ effectiveOn: r.effectiveOn, kind: r.kind, amountMinor: Number(r.amountMinor) }));

    const dueMinor = computeInvoiceDueMinor(Number(inv.total_minor), pays, adjs);
    const newStatus = dueMinor === 0 ? "paid" : "partly_paid";
    await client.query(`UPDATE invoices SET status = $1 WHERE id = $2`, [newStatus, invoiceId]);

    if (inv.obligation_id && newStatus === "paid") {
      await client.query(`UPDATE obligations SET status = 'settled' WHERE id = $1`, [inv.obligation_id]);
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: inv.project_id,
      actorId: ctx.userId,
      verb: "invoice.adjusted",
      objectType: "invoice_adjustment",
      objectId: adjId,
      visibilityScope: "studio_finance",
      data: { invoiceId, kind: parsed.data.kind, amountMinor: parsed.data.amountMinor, dueMinor },
    });

    return { status: 201 as const, body: { ok: true, adjustmentId: adjId, dueMinor, invoiceStatus: newStatus } };
  });

  return NextResponse.json(result.body, { status: result.status });
}
