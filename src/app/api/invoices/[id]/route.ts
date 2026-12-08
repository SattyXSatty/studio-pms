import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const patchInvoiceSchema = z.object({
  status: z.enum(["sent", "overdue"]),
});

/**
 * Sales / Admin marks an issued invoice overdue (or back to sent) (P0 #5).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "finance.record_payment")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: invoiceId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = patchInvoiceSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid invoice status" }, { status: 400 });

  const result = await withAuthContext(ctx, async (client) => {
    const cur = await client.query(
      `SELECT id, project_id, status FROM invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId]
    );
    const inv = cur.rows[0];
    if (!inv) return { status: 404 as const, body: { error: "Not found" } };
    if (inv.status === "paid" || inv.status === "void") {
      return { status: 400 as const, body: { error: `Cannot mark a ${inv.status} invoice as ${parsed.data.status}.` } };
    }

    await client.query(`UPDATE invoices SET status = $1 WHERE id = $2`, [parsed.data.status, invoiceId]);
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: inv.project_id,
      actorId: ctx.userId,
      verb: parsed.data.status === "overdue" ? "invoice.marked_overdue" : "invoice.updated",
      objectType: "invoice",
      objectId: invoiceId,
      visibilityScope: "studio_finance",
      data: { status: parsed.data.status },
    });

    return { status: 200 as const, body: { ok: true, id: invoiceId, status: parsed.data.status } };
  });

  return NextResponse.json(result.body, { status: result.status });
}
