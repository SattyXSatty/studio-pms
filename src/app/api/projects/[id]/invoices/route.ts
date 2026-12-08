import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const createInvoiceSchema = z.object({
  number: z.string().min(1),
  label: z.string().min(1),
  obligationId: z.string().min(1).optional(),
  currency: z.enum(["INR", "USD"]),
  subtotalMinor: z.number().int().positive(),
  taxMinor: z.number().int().min(0).default(0),
  totalMinor: z.number().int().positive(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["draft", "sent"]).default("sent"),
});

/**
 * Minimal manual invoice recording from the studio's accounting tool (PRD §8.3, M3).
 * Admin and Sales ONLY; returns 404 for Design Head, Artist, and Clients.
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

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = createInvoiceSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid invoice payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const input = parsed.data;
  if (input.subtotalMinor + input.taxMinor !== input.totalMinor) {
    return NextResponse.json({ error: "totalMinor must equal subtotalMinor + taxMinor" }, { status: 400 });
  }
  if (input.dueDate < input.issueDate) {
    return NextResponse.json({ error: "dueDate cannot precede issueDate" }, { status: 400 });
  }

  const result = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id, currency FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    const project = pRes.rows[0];
    if (!project) return { status: 404 as const, body: { error: "Not found" } };
    const pid: string = project.id;
    if (project.currency !== input.currency) {
      return { status: 400 as const, body: { error: `Currency mismatch: project is ${project.currency}` } };
    }

    if (input.obligationId) {
      const obRes = await client.query(
        `SELECT id, principal_minor, currency FROM obligations WHERE id = $1 AND project_id = $2`,
        [input.obligationId, pid]
      );
      const ob = obRes.rows[0];
      if (!ob) return { status: 404 as const, body: { error: "Obligation not found on project" } };
      if (ob.currency !== input.currency) {
        return { status: 400 as const, body: { error: "Invoice currency does not match obligation currency" } };
      }
      const billedRes = await client.query(
        `SELECT COALESCE(SUM(subtotal_minor), 0)::bigint AS billed FROM invoices WHERE obligation_id = $1 AND status <> 'void'`,
        [input.obligationId]
      );
      const alreadyBilled = Number(billedRes.rows[0]?.billed ?? 0);
      if (alreadyBilled + input.subtotalMinor > Number(ob.principal_minor)) {
        return { status: 400 as const, body: { error: "Invoice subtotal exceeds obligation principal" } };
      }
    }

    const invId = input.number;
    await client.query(
      `INSERT INTO invoices (id, studio_id, project_id, obligation_id, number, label, currency, subtotal_minor, tax_minor, total_minor, issue_date, due_date, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        invId,
        ctx.studioId,
        pid,
        input.obligationId ?? null,
        input.number,
        input.label,
        input.currency,
        input.subtotalMinor,
        input.taxMinor,
        input.totalMinor,
        input.issueDate,
        input.dueDate,
        input.status,
      ]
    );

    if (input.obligationId && input.status === "sent") {
      await client.query(
        `UPDATE obligations SET status = 'invoiced' WHERE id = $1 AND status = 'unbilled'`,
        [input.obligationId]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: pid,
      actorId: ctx.userId,
      verb: "invoice.recorded",
      objectType: "invoice",
      objectId: invId,
      visibilityScope: "studio_finance",
      data: { number: input.number, totalMinor: input.totalMinor, currency: input.currency },
    });

    return { status: 201 as const, body: { ok: true, invoice: { id: invId, ...input } } };
  });

  return NextResponse.json(result.body, { status: result.status });
}
