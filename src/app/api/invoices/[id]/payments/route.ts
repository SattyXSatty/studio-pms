import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const recordReceiptSchema = z.object({
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountMinor: z.number().int().min(0),
  tdsMinor: z.number().int().min(0).default(0),
  mode: z.string().min(1),
  reference: z.string().optional(),
});

/**
 * Records a manual receipt (cash + TDS kept separate) against an issued invoice (PRD §8.4, M3).
 * Automatically updates invoice status (partly_paid / paid) and settles linked obligation when covered.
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
  const parsed = recordReceiptSchema.safeParse(raw);
  if (!parsed.success || parsed.data.amountMinor + parsed.data.tdsMinor <= 0) {
    return NextResponse.json({ error: "Invalid receipt payload" }, { status: 400 });
  }

  const input = parsed.data;

  const result = await withAuthContext(ctx, async (client) => {
    const invRes = await client.query(
      `SELECT id, project_id, obligation_id, total_minor, issue_date::text AS issue_date, status
       FROM invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv) return { status: 404 as const, body: { error: "Not found" } };
    if (inv.status === "void" || inv.status === "draft") {
      return { status: 400 as const, body: { error: `Cannot record receipt against ${inv.status} invoice` } };
    }
    if (inv.issue_date && input.receivedOn < inv.issue_date) {
      return { status: 400 as const, body: { error: "Receipt date cannot precede invoice issue date" } };
    }

    const paidRes = await client.query(
      `SELECT COALESCE(SUM(amount_minor + tds_minor), 0)::bigint AS settled FROM payments WHERE invoice_id = $1`,
      [invoiceId]
    );
    const alreadySettled = Number(paidRes.rows[0]?.settled ?? 0);
    const nextSettled = alreadySettled + input.amountMinor + input.tdsMinor;
    const totalMinor = Number(inv.total_minor);

    if (nextSettled > totalMinor) {
      return { status: 400 as const, body: { error: "Receipt exceeds remaining invoice balance" } };
    }

    const payId = `pay_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO payments (id, studio_id, project_id, invoice_id, received_on, amount_minor, tds_minor, mode, reference, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        payId,
        ctx.studioId,
        inv.project_id,
        invoiceId,
        input.receivedOn,
        input.amountMinor,
        input.tdsMinor,
        input.mode,
        input.reference ?? null,
        ctx.userId,
      ]
    );

    const newInvoiceStatus = nextSettled === totalMinor ? "paid" : "partly_paid";
    await client.query(`UPDATE invoices SET status = $1 WHERE id = $2`, [newInvoiceStatus, invoiceId]);

    let obligationSettled = false;
    if (inv.obligation_id && newInvoiceStatus === "paid") {
      // Mark obligation settled once full agreed principal is billed and all its issued invoices are paid
      const obCheck = await client.query(
        `SELECT o.principal_minor,
                COALESCE(SUM(i.subtotal_minor) FILTER (WHERE i.status = 'paid'), 0)::bigint AS paid_principal
         FROM obligations o
         LEFT JOIN invoices i ON i.obligation_id = o.id AND i.status <> 'void'
         WHERE o.id = $1
         GROUP BY o.id`,
        [inv.obligation_id]
      );
      const row = obCheck.rows[0];
      if (row && Number(row.paid_principal) >= Number(row.principal_minor)) {
        await client.query(`UPDATE obligations SET status = 'settled' WHERE id = $1`, [inv.obligation_id]);
        obligationSettled = true;
      }
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: inv.project_id,
      actorId: ctx.userId,
      verb: "payment.recorded",
      objectType: "payment",
      objectId: payId,
      visibilityScope: "studio_finance",
      data: {
        invoiceId,
        amountMinor: input.amountMinor,
        tdsMinor: input.tdsMinor,
        invoiceStatus: newInvoiceStatus,
        obligationSettled,
      },
    });

    return {
      status: 201 as const,
      body: {
        ok: true,
        paymentId: payId,
        invoiceStatus: newInvoiceStatus,
        obligationSettled,
        remainingMinor: totalMinor - nextSettled,
      },
    };
  });

  return NextResponse.json(result.body, { status: result.status });
}
