import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { validateOptionalGstin } from "@/lib/validation/gstin";

const patchCompanySchema = z
  .object({
    name: z.string().trim().min(1, "Company name is required").max(160).optional(),
    billingName: z.string().trim().max(200).nullable().optional(),
    gstin: z.string().trim().max(30).nullable().optional(),
    billingAddress: z.string().trim().max(500).nullable().optional(),
    billingContactEmail: z.union([z.string().trim().email("Enter a valid billing email"), z.literal(""), z.null()]).optional(),
    defaultCurrency: z.enum(["INR", "USD"]).optional(),
    status: z.enum(["active", "archived"]).optional(),
  })
  .strict();

/**
 * GET /api/clients/[id] — Company detail with contacts and projects.
 * Billing details & project amounts are stripped for Design Head.
 * Artists and Clients ALWAYS receive 404.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "clients.view")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const canViewBilling = can(ctx, "clients.view_billing");

  const data = await withAuthContext(ctx, async (client) => {
    const cRes = await client.query(
      `SELECT id, key, name, billing_name, gstin, billing_address, billing_contact_email,
              default_currency, status, created_at
       FROM client_companies
       WHERE id = $1 OR key = $1
       LIMIT 1`,
      [id]
    );
    const comp = cRes.rows[0];
    if (!comp) return null;

    const contactsRes = await client.query(
      `SELECT ct.id, ct.client_company_id, ct.full_name, ct.email, ct.phone, ct.designation,
              ct.tags, ct.status, ct.user_id, ct.created_at,
              u.status AS portal_user_status
       FROM client_contacts ct
       LEFT JOIN users u ON u.id = ct.user_id
       WHERE ct.client_company_id = $1
       ORDER BY CASE WHEN ct.status = 'active' THEN 0 ELSE 1 END, lower(ct.full_name) ASC`,
      [comp.id]
    );

    const projectsRes = await client.query(
      `SELECT p.id, p.code, p.name, p.stage, p.value_minor, p.currency,
              p.current_due_date::text, p.created_at
       FROM projects p
       WHERE p.client_company_id = $1
       ORDER BY p.created_at DESC`,
      [comp.id]
    );

    return {
      company: {
        id: comp.id,
        key: comp.key,
        name: comp.name,
        defaultCurrency: comp.default_currency,
        status: comp.status,
        createdAt: comp.created_at,
        ...(canViewBilling
          ? {
              billingName: comp.billing_name,
              gstin: comp.gstin,
              billingAddress: comp.billing_address,
              billingContactEmail: comp.billing_contact_email,
            }
          : {}),
      },
      contacts: contactsRes.rows.map((ct) => ({
        id: ct.id,
        companyId: ct.client_company_id,
        fullName: ct.full_name,
        email: ct.email,
        phone: ct.phone,
        designation: ct.designation,
        tags: ct.tags ?? [],
        status: ct.status,
        userId: ct.user_id,
        portalUserStatus: ct.portal_user_status ?? null,
        createdAt: ct.created_at,
      })),
      projects: projectsRes.rows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        stage: p.stage,
        currentDueDate: p.current_due_date,
        ...(canViewBilling ? { valueMinor: Number(p.value_minor), currency: p.currency } : {}),
      })),
    };
  });

  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(data);
}

/**
 * PATCH /api/clients/[id] — Sales / Admin updates company profile, billing info, or archive status.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "clients.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = patchCompanySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid company update", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  let validatedGstin: string | null | undefined = undefined;
  if (input.gstin !== undefined) {
    const gstinCheck = validateOptionalGstin(input.gstin);
    if (!gstinCheck.ok) {
      return NextResponse.json({ error: gstinCheck.error }, { status: 400 });
    }
    validatedGstin = gstinCheck.value;
  }
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `SELECT * FROM client_companies WHERE (id = $1 OR key = $1) AND studio_id = $2 FOR UPDATE`,
      [id, ctx.studioId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (input.name && input.name.toLowerCase() !== String(existing.name).toLowerCase()) {
      const dup = await client.query(
        `SELECT 1 FROM client_companies WHERE studio_id = $1 AND lower(name) = lower($2) AND id <> $3`,
        [ctx.studioId, input.name, existing.id]
      );
      if ((dup.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "A client company with this name already exists." }, { status: 409 });
      }
    }

    const nextName = input.name ?? existing.name;
    const nextBillingName = input.billingName !== undefined ? (input.billingName?.trim() || null) : existing.billing_name;
    const nextGstin = validatedGstin !== undefined ? validatedGstin : existing.gstin;
    const nextBillingAddress = input.billingAddress !== undefined ? (input.billingAddress?.trim() || null) : existing.billing_address;
    const nextBillingEmail =
      input.billingContactEmail !== undefined
        ? (input.billingContactEmail?.trim().toLowerCase() || null)
        : existing.billing_contact_email;
    const nextCurrency = input.defaultCurrency ?? existing.default_currency;
    const nextStatus = input.status ?? existing.status;

    await client.query(
      `UPDATE client_companies
       SET name = $1, billing_name = $2, gstin = $3, billing_address = $4,
           billing_contact_email = $5, default_currency = $6, status = $7
       WHERE id = $8`,
      [nextName, nextBillingName, nextGstin, nextBillingAddress, nextBillingEmail, nextCurrency, nextStatus, existing.id]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "client_company.updated",
      objectType: "client_company",
      objectId: existing.id,
      visibilityScope: "studio_production",
      data: {
        beforeName: existing.name,
        afterName: nextName,
        beforeStatus: existing.status,
        afterStatus: nextStatus,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      company: {
        id: existing.id,
        key: existing.key,
        name: nextName,
        billingName: nextBillingName,
        gstin: nextGstin,
        billingAddress: nextBillingAddress,
        billingContactEmail: nextBillingEmail,
        defaultCurrency: nextCurrency,
        status: nextStatus,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update company" }, { status: 400 });
  } finally {
    client.release();
  }
}
