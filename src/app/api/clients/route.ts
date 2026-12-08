import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { validateOptionalGstin } from "@/lib/validation/gstin";

const contactTagEnum = z.enum(["client_owner", "reviewer", "billing_contact"]);

const firstContactSchema = z
  .object({
    fullName: z.string().trim().min(1, "Contact name is required").max(160),
    email: z.string().trim().email("Enter a valid contact email"),
    phone: z.string().trim().max(40).nullable().optional(),
    designation: z.string().trim().max(120).nullable().optional(),
    tags: z.array(contactTagEnum).default(["client_owner"]),
  })
  .strict();

const createCompanySchema = z
  .object({
    name: z.string().trim().min(1, "Company name is required").max(160),
    billingName: z.string().trim().max(200).nullable().optional(),
    gstin: z.string().trim().max(30).nullable().optional(),
    billingAddress: z.string().trim().max(500).nullable().optional(),
    billingContactEmail: z.union([z.string().trim().email("Enter a valid billing email"), z.literal(""), z.null()]).optional(),
    defaultCurrency: z.enum(["INR", "USD"]).default("INR"),
    firstContact: firstContactSchema.optional(),
  })
  .strict();

function slugifyCompanyKey(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return base || `client_${crypto.randomUUID().slice(0, 6)}`;
}

/**
 * GET /api/clients — Client directory list for Sales, Admin, and (read-only, no billing) Design Head.
 * Artists and ALL Client users receive 404.
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "clients.view")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() || "";
  const statusFilter = url.searchParams.get("status")?.trim() || "all";
  const canViewBilling = can(ctx, "clients.view_billing");

  const companies = await withAuthContext(ctx, async (client) => {
    const params: unknown[] = [];
    const clauses: string[] = ["1=1"];
    if (statusFilter === "active" || statusFilter === "archived") {
      params.push(statusFilter);
      clauses.push(`cc.status = $${params.length}`);
    }
    if (q) {
      params.push(`%${q}%`);
      const pIdx = params.length;
      clauses.push(
        `(cc.name ILIKE $${pIdx} OR COALESCE(cc.billing_name, '') ILIKE $${pIdx} OR EXISTS (
          SELECT 1 FROM client_contacts ct
          WHERE ct.client_company_id = cc.id
            AND (ct.full_name ILIKE $${pIdx} OR ct.email ILIKE $${pIdx})
        ))`
      );
    }

    const res = await client.query(
      `SELECT
         cc.id, cc.key, cc.name, cc.billing_name, cc.gstin, cc.billing_address,
         cc.billing_contact_email, cc.default_currency, cc.status, cc.created_at,
         (SELECT COUNT(*)::int FROM client_contacts ct WHERE ct.client_company_id = cc.id AND ct.status = 'active') AS active_contacts,
         (SELECT COUNT(*)::int FROM client_contacts ct WHERE ct.client_company_id = cc.id) AS total_contacts,
         (SELECT COUNT(*)::int FROM projects p WHERE p.client_company_id = cc.id AND p.stage NOT IN ('lead', 'quoted', 'lost')) AS project_count,
         (SELECT COUNT(*)::int FROM projects p WHERE p.client_company_id = cc.id AND p.stage IN ('lead', 'quoted')) AS prospect_count
       FROM client_companies cc
       WHERE ${clauses.join(" AND ")}
       ORDER BY CASE WHEN cc.status = 'active' THEN 0 ELSE 1 END, lower(cc.name) ASC`,
      params
    );

    return res.rows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      defaultCurrency: r.default_currency,
      status: r.status,
      activeContacts: Number(r.active_contacts ?? 0),
      totalContacts: Number(r.total_contacts ?? 0),
      projectCount: Number(r.project_count ?? 0),
      prospectCount: Number(r.prospect_count ?? 0),
      createdAt: r.created_at,
      ...(canViewBilling
        ? {
            billingName: r.billing_name,
            gstin: r.gstin,
            billingAddress: r.billing_address,
            billingContactEmail: r.billing_contact_email,
          }
        : {}),
    }));
  });

  return NextResponse.json({ companies });
}

/**
 * POST /api/clients — Create a client company (and optional first contact).
 * Sales / Admin only; Design Head, Artists, and Clients receive 404.
 */
export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "clients.manage")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = createCompanySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid company payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const gstinCheck = validateOptionalGstin(input.gstin);
  if (!gstinCheck.ok) {
    return NextResponse.json({ error: gstinCheck.error }, { status: 400 });
  }
  const normalizedGstin = gstinCheck.value;
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Case-insensitive unique company name check
    const dupComp = await client.query(
      `SELECT id, name FROM client_companies WHERE studio_id = $1 AND lower(name) = lower($2)`,
      [ctx.studioId, input.name]
    );
    if ((dupComp.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A client company with this name already exists." }, { status: 409 });
    }

    // Check firstContact email uniqueness across ALL users & client_contacts
    const fcEmail = input.firstContact?.email.trim().toLowerCase() ?? null;
    if (fcEmail) {
      const dupUser = await client.query(
        `SELECT id, side FROM users WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, fcEmail]
      );
      if ((dupUser.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "This email already belongs to an existing user." },
          { status: 409 }
        );
      }
      const dupContact = await client.query(
        `SELECT id FROM client_contacts WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, fcEmail]
      );
      if ((dupContact.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: "This email already belongs to another contact." },
          { status: 409 }
        );
      }
    }

    let key = slugifyCompanyKey(input.name);
    const keyClash = await client.query(
      `SELECT 1 FROM client_companies WHERE studio_id = $1 AND key = $2`,
      [ctx.studioId, key]
    );
    if ((keyClash.rowCount ?? 0) > 0) {
      key = `${key}_${crypto.randomUUID().slice(0, 4)}`;
    }
    const companyId = `cmp_${key}`;
    const billingEmail =
      input.billingContactEmail?.trim().toLowerCase() ||
      (fcEmail && input.firstContact?.tags.includes("billing_contact") ? fcEmail : null);

    await client.query(
      `INSERT INTO client_companies (
        id, studio_id, key, name, billing_name, gstin, billing_address,
        billing_contact_email, default_currency, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active')`,
      [
        companyId,
        ctx.studioId,
        key,
        input.name,
        input.billingName?.trim() || input.name,
        normalizedGstin,
        input.billingAddress?.trim() || null,
        billingEmail,
        input.defaultCurrency,
      ]
    );

    let createdContact: Record<string, unknown> | null = null;
    if (input.firstContact && fcEmail) {
      const contactId = `cnt_${crypto.randomUUID().slice(0, 10)}`;
      const tags = input.firstContact.tags.length > 0 ? input.firstContact.tags : ["client_owner"];
      await client.query(
        `INSERT INTO client_contacts (
          id, studio_id, client_company_id, full_name, email, phone, designation, tags, status, user_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',NULL)`,
        [
          contactId,
          ctx.studioId,
          companyId,
          input.firstContact.fullName,
          fcEmail,
          input.firstContact.phone?.trim() || null,
          input.firstContact.designation?.trim() || null,
          tags,
        ]
      );
      createdContact = {
        id: contactId,
        companyId,
        fullName: input.firstContact.fullName,
        email: fcEmail,
        phone: input.firstContact.phone?.trim() || null,
        designation: input.firstContact.designation?.trim() || null,
        tags,
        status: "active",
        userId: null,
      };
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "client_company.created",
      objectType: "client_company",
      objectId: companyId,
      visibilityScope: "studio_production",
      data: { name: input.name, defaultCurrency: input.defaultCurrency },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        company: {
          id: companyId,
          key,
          name: input.name,
          billingName: input.billingName?.trim() || input.name,
          gstin: normalizedGstin,
          billingAddress: input.billingAddress?.trim() || null,
          billingContactEmail: billingEmail,
          defaultCurrency: input.defaultCurrency,
          status: "active",
        },
        contact: createdContact,
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not create client company" },
      { status: 400 }
    );
  } finally {
    client.release();
  }
}
