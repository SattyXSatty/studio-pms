import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { projectChangeRequest, type RawChangeRequestRow } from "@/lib/policy/projections";
import { hasStudioRole, isFinanceRole } from "@/lib/policy/roles";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;

  const result = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT p.id, p.code, p.currency, p.value_minor, pm.role AS member_role
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE p.id = $1 OR p.code = $1 OR p.previous_code = $1
       LIMIT 1`,
      [id, ctx.userId]
    );
    const project = pRes.rows[0];
    if (!project) return null;
    const pid: string = project.id;

    // Artist and Client Reviewer have zero access to Billing tab -> 404
    if (hasStudioRole(ctx, "artist") || (ctx.side === "client" && project.member_role !== "client_owner")) {
      return null;
    }

    // Design Head sees payment status ONLY — zero amounts, zero invoices
    if (hasStudioRole(ctx, "design_head")) {
      return {
        projectId: project.id,
        paymentStatus: "Advance received",
      };
    }

    const invRes = await client.query(
      `SELECT id, number, label, currency, subtotal_minor, tax_minor, total_minor,
              issue_date::text, due_date::text, status
       FROM invoices WHERE project_id = $1 ORDER BY issue_date ASC`,
      [pid]
    );
    const crRes = await client.query<RawChangeRequestRow>(
      `SELECT id, project_id, type, description, amount_minor, currency, days_impact, status
       FROM change_requests WHERE project_id = $1 ORDER BY created_at ASC`,
      [pid]
    );

    return {
      projectId: project.id,
      ...(isFinanceRole(ctx) ? { valueMinor: Number(project.value_minor), currency: project.currency } : {}),
      invoices: invRes.rows.map((i) => ({
        ...i,
        subtotalMinor: Number(i.subtotal_minor),
        taxMinor: Number(i.tax_minor),
        totalMinor: Number(i.total_minor),
      })),
      changeRequests: crRes.rows.map((cr) => projectChangeRequest(ctx, cr, project.member_role)),
    };
  });

  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(result);
}

const recordPaymentSchema = z.object({
  invoiceId: z.string().min(1),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountMinor: z.number().int().positive(),
  tdsMinor: z.number().int().min(0).default(0),
  mode: z.string().min(1),
  reference: z.string().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!can(ctx, "finance.record_payment")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = recordPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payment payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const payment = await withAuthContext(ctx, async (client) => {
    const invRes = await client.query(
      `SELECT id, project_id FROM invoices WHERE id = $1 AND project_id = $2`,
      [parsed.data.invoiceId, id]
    );
    if (invRes.rowCount === 0) return null;

    const payId = `pay_${crypto.randomUUID()}`;
    await client.query(
      `INSERT INTO payments (id, studio_id, project_id, invoice_id, received_on, amount_minor, tds_minor, mode, reference, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        payId,
        ctx.studioId,
        id,
        parsed.data.invoiceId,
        parsed.data.receivedOn,
        parsed.data.amountMinor,
        parsed.data.tdsMinor,
        parsed.data.mode,
        parsed.data.reference ?? null,
        ctx.userId,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: id,
      actorId: ctx.userId,
      verb: "payment.recorded",
      objectType: "payment",
      objectId: payId,
      visibilityScope: "studio_finance",
      data: {
        invoiceId: parsed.data.invoiceId,
        amountMinor: parsed.data.amountMinor,
        tdsMinor: parsed.data.tdsMinor,
      },
    });

    return { id: payId, ...parsed.data };
  });

  if (!payment) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ payment }, { status: 201 });
}
