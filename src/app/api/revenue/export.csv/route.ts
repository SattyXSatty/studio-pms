import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function minorToMajor(minor: number): string {
  return (minor / 100).toFixed(2);
}

/**
 * Signed accountant CSV export (PRD §8.4, §12.2, Round 10 #6g):
 * - Respects optional `from` & `to` query date filters (YYYY-MM-DD)
 * - Uses ISO currency, human-readable major amounts (INR/USD), client name, cash, TDS,
 *   integer minor units, explicit dates, and signed reversals.
 * - Admin and Sales ONLY; 404 for all other roles.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "revenue.export")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const fromDate = url.searchParams.get("from")?.trim() || null;
  const toDate = url.searchParams.get("to")?.trim() || null;

  const rows = await withAuthContext(ctx, async (client) => {
    const invParams: unknown[] = [];
    const invWhere: string[] = [];
    if (fromDate) {
      invParams.push(fromDate);
      invWhere.push(`i.issue_date >= $${invParams.length}::date`);
    }
    if (toDate) {
      invParams.push(toDate);
      invWhere.push(`i.issue_date <= $${invParams.length}::date`);
    }
    const invWhereSql = invWhere.length > 0 ? `WHERE ${invWhere.join(" AND ")}` : "";

    const invs = (
      await client.query(
        `SELECT i.number, p.code AS project_code, i.currency, cc.name AS client_name,
                i.issue_date::text AS issue_date, i.due_date::text AS due_date,
                i.total_minor, i.status,
                COALESCE((SELECT SUM(pay.amount_minor)::bigint FROM payments pay WHERE pay.invoice_id = i.id), 0) AS cash_minor,
                COALESCE((SELECT SUM(pay.tds_minor)::bigint FROM payments pay WHERE pay.invoice_id = i.id), 0) AS tds_minor
         FROM invoices i
         JOIN projects p ON p.id = i.project_id
         JOIN client_companies cc ON cc.id = p.client_company_id
         ${invWhereSql}
         ORDER BY i.issue_date ASC NULLS LAST, i.number ASC`,
        invParams
      )
    ).rows;

    const adjParams: unknown[] = [];
    const adjWhere: string[] = [];
    if (fromDate) {
      adjParams.push(fromDate);
      adjWhere.push(`a.effective_on >= $${adjParams.length}::date`);
    }
    if (toDate) {
      adjParams.push(toDate);
      adjWhere.push(`a.effective_on <= $${adjParams.length}::date`);
    }
    const adjWhereSql = adjWhere.length > 0 ? `WHERE ${adjWhere.join(" AND ")}` : "";

    const adjs = (
      await client.query(
        `SELECT a.invoice_id, p.code AS project_code, a.currency, cc.name AS client_name,
                a.effective_on::text AS effective_on, a.kind, a.amount_minor, a.reason
         FROM invoice_adjustments a
         JOIN projects p ON p.id = a.project_id
         JOIN client_companies cc ON cc.id = p.client_company_id
         ${adjWhereSql}
         ORDER BY a.effective_on ASC`,
        adjParams
      )
    ).rows;

    return { invs, adjs };
  });

  const lines = [
    "record_type,reference,project_code,currency,client_name,date,due_date,amount,cash_received,tds_deducted,signed_minor_units,status_or_kind",
    ...rows.invs.map((i) =>
      [
        "invoice",
        i.number,
        i.project_code,
        i.currency,
        csvCell(i.client_name),
        i.issue_date ?? "",
        i.due_date ?? "",
        minorToMajor(Number(i.total_minor)),
        minorToMajor(Number(i.cash_minor)),
        minorToMajor(Number(i.tds_minor)),
        Number(i.total_minor),
        i.status,
      ].join(",")
    ),
    ...rows.adjs.map((a) => {
      const signed = a.kind === "payment_reversal" ? -Number(a.amount_minor) : Number(a.amount_minor);
      return [
        "adjustment",
        a.invoice_id,
        a.project_code,
        a.currency,
        csvCell(a.client_name),
        a.effective_on,
        "",
        minorToMajor(signed),
        "",
        "",
        signed,
        a.kind,
      ].join(",");
    }),
  ];

  const filename =
    fromDate && toDate
      ? `pipeline-revenue-${fromDate}-to-${toDate}.csv`
      : "pipeline-revenue-export.csv";

  return new NextResponse(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
