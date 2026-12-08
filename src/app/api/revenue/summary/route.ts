import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString } from "@/lib/clock";
import { reconcilePeriodByCurrency, type ReconciliationInvoice, type ReconciliationProject } from "@/lib/finance/reconciliation";

/**
 * Per-currency Revenue & Receivables Reconciliation (PRD §8.4, FIN-01).
 * Admin and Sales ONLY; returns 404 for Artist, Design Head, and Clients.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "revenue.view")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const asOf = url.searchParams.get("to") || getStudioDateString();
  const periodStart = url.searchParams.get("from") || `${asOf.slice(0, 7)}-01`;

  const data = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT currency, value_minor, (won_at AT TIME ZONE 'Asia/Kolkata')::date::text AS won_date
       FROM projects
       WHERE stage NOT IN ('lead', 'quoted', 'lost')`
    );
    const projects: ReconciliationProject[] = pRes.rows.map((r) => ({
      currency: r.currency,
      valueMinor: Number(r.value_minor),
      wonDate: r.won_date ?? null,
    }));

    const invRes = await client.query(
      `SELECT i.id, i.project_id, p.code AS project_code, p.name AS project_name,
              c.name AS client_name, i.number, i.currency,
              i.issue_date::text AS issue_date, i.due_date::text AS due_date,
              i.subtotal_minor, i.tax_minor, i.total_minor, i.status
       FROM invoices i
       JOIN projects p ON p.id = i.project_id
       JOIN client_companies c ON c.id = p.client_company_id
       ORDER BY i.issue_date DESC NULLS LAST, i.created_at DESC`
    );
    const payRes = await client.query(
      `SELECT invoice_id, received_on::text AS received_on, amount_minor, tds_minor FROM payments`
    );
    const adjRes = await client.query(
      `SELECT invoice_id, effective_on::text AS effective_on, kind, amount_minor FROM invoice_adjustments`
    );

    const payByInv = new Map<string, ReconciliationInvoice["payments"]>();
    for (const p of payRes.rows) {
      const list = payByInv.get(p.invoice_id) ?? [];
      list.push({ receivedOn: p.received_on, amountMinor: Number(p.amount_minor), tdsMinor: Number(p.tds_minor) });
      payByInv.set(p.invoice_id, list);
    }

    const adjByInv = new Map<string, ReconciliationInvoice["adjustments"]>();
    for (const a of adjRes.rows) {
      const list = adjByInv.get(a.invoice_id) ?? [];
      list.push({ effectiveOn: a.effective_on, kind: a.kind, amountMinor: Number(a.amount_minor) });
      adjByInv.set(a.invoice_id, list);
    }

    const invoices: ReconciliationInvoice[] = invRes.rows.map((i) => ({
      currency: i.currency,
      issueDate: i.issue_date ?? null,
      dueDate: i.due_date ?? null,
      totalMinor: Number(i.total_minor),
      status: i.status,
      payments: payByInv.get(i.id) ?? [],
      adjustments: adjByInv.get(i.id) ?? [],
    }));

    const finance = reconcilePeriodByCurrency({ periodStart, asOf, projects, invoices });

    const invoiceLedger = invRes.rows.map((i) => {
      const pays = payByInv.get(i.id) ?? [];
      const adjs = adjByInv.get(i.id) ?? [];
      const cashMinor = pays.reduce((sum, p) => sum + p.amountMinor, 0);
      const tdsMinor = pays.reduce((sum, p) => sum + p.tdsMinor, 0);
      const settledMinor =
        cashMinor +
        tdsMinor +
        adjs.reduce((sum, a) => sum + (a.kind === "payment_reversal" ? -a.amountMinor : a.amountMinor), 0);
      const outstandingMinor = Math.max(0, Number(i.total_minor) - settledMinor);
      return {
        id: i.id,
        projectId: i.project_id,
        projectCode: i.project_code,
        projectName: i.project_name,
        clientName: i.client_name,
        number: i.number,
        currency: i.currency,
        issueDate: i.issue_date ?? null,
        dueDate: i.due_date ?? null,
        totalMinor: Number(i.total_minor),
        cashMinor,
        tdsMinor,
        outstandingMinor,
        status: i.status,
      };
    });

    return { finance, invoices: invoiceLedger };
  });

  return NextResponse.json({ periodStart, asOf, finance: data.finance, invoices: data.invoices });
}
