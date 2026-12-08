import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";
import { computeInvoiceDueMinor } from "@/lib/finance/reconciliation";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const reverseSchema = z.object({
  amountMinor: z.number().int().positive(),
  reason: z.string().min(3),
  effectiveOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/**
 * Reverses part or all of a posted payment without deleting it (PRD §8.4, §8.6, FIN-03).
 * Reopens affected invoice & obligation, reopens `closed -> delivered`, and immediately blocks
 * new client master downloads (retaining prior download history).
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

  const { id: paymentId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = reverseSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid reversal payload" }, { status: 400 });

  const effectiveOn = parsed.data.effectiveOn ?? getStudioDateString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const payRes = await client.query(
      `SELECT p.id, p.project_id, p.invoice_id, p.amount_minor, p.tds_minor,
              i.currency, i.total_minor, i.obligation_id
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       WHERE p.id = $1 AND p.studio_id = $2 FOR UPDATE OF p, i`,
      [paymentId, ctx.studioId]
    );
    const pay = payRes.rows[0];
    if (!pay) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const adjId = `rev_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO invoice_adjustments (id, studio_id, project_id, invoice_id, payment_id, kind, amount_minor, currency, reason, effective_on, actor_id)
       VALUES ($1,$2,$3,$4,$5,'payment_reversal',$6,$7,$8,$9,$10)`,
      [
        adjId,
        ctx.studioId,
        pay.project_id,
        pay.invoice_id,
        paymentId,
        parsed.data.amountMinor,
        pay.currency,
        parsed.data.reason.trim(),
        effectiveOn,
        ctx.userId,
      ]
    );

    const pays = (
      await client.query(`SELECT received_on::text AS "receivedOn", amount_minor AS "amountMinor", tds_minor AS "tdsMinor" FROM payments WHERE invoice_id = $1`, [pay.invoice_id])
    ).rows.map((r) => ({ receivedOn: r.receivedOn, amountMinor: Number(r.amountMinor), tdsMinor: Number(r.tdsMinor) }));

    const adjs = (
      await client.query(`SELECT effective_on::text AS "effectiveOn", kind, amount_minor AS "amountMinor" FROM invoice_adjustments WHERE invoice_id = $1`, [pay.invoice_id])
    ).rows.map((r) => ({ effectiveOn: r.effectiveOn, kind: r.kind, amountMinor: Number(r.amountMinor) }));

    const dueMinor = computeInvoiceDueMinor(Number(pay.total_minor), pays, adjs);
    const newStatus = dueMinor === 0 ? "paid" : dueMinor === Number(pay.total_minor) ? "sent" : "partly_paid";
    await client.query(`UPDATE invoices SET status = $1 WHERE id = $2`, [newStatus, pay.invoice_id]);

    if (dueMinor > 0) {
      if (pay.obligation_id) {
        await client.query(`UPDATE obligations SET status = 'invoiced' WHERE id = $1`, [pay.obligation_id]);
      }
      await client.query(
        `UPDATE projects SET stage = 'delivered' WHERE id = $1 AND stage = 'closed'`,
        [pay.project_id]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: pay.project_id,
      actorId: ctx.userId,
      verb: "payment.reversed",
      objectType: "invoice_adjustment",
      objectId: adjId,
      visibilityScope: "studio_finance",
      data: { paymentId, invoiceId: pay.invoice_id, reversalMinor: parsed.data.amountMinor, dueMinor },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      reversalId: adjId,
      dueMinor,
      invoiceStatus: newStatus,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Reversal failed" }, { status: 400 });
  } finally {
    client.release();
  }
}
