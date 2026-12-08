import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const contactTagEnum = z.enum(["client_owner", "reviewer", "billing_contact"]);

const createContactSchema = z
  .object({
    fullName: z.string().trim().min(1, "Contact name is required").max(160),
    email: z.string().trim().email("Enter a valid work email"),
    phone: z.string().trim().max(40).nullable().optional(),
    designation: z.string().trim().max(120).nullable().optional(),
    tags: z.array(contactTagEnum).default([]),
    projectId: z.string().min(1).optional(),
  })
  .strict();

/**
 * GET /api/clients/[id]/contacts — Lists contacts for a single company (used by Clients page, Deal form, Kickoff).
 * Artists and Clients receive 404.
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
  const url = new URL(request.url);
  const statusFilter = url.searchParams.get("status");

  const result = await withAuthContext(ctx, async (client) => {
    const cRes = await client.query(
      `SELECT id, name FROM client_companies WHERE id = $1 OR key = $1 LIMIT 1`,
      [id]
    );
    const comp = cRes.rows[0];
    if (!comp) return null;

    const params: unknown[] = [comp.id];
    let statusClause = "";
    if (statusFilter === "active" || statusFilter === "inactive") {
      params.push(statusFilter);
      statusClause = `AND status = $2`;
    }

    const ctRes = await client.query(
      `SELECT id, client_company_id, full_name, email, phone, designation, tags, status, user_id, created_at
       FROM client_contacts
       WHERE client_company_id = $1 ${statusClause}
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, lower(full_name) ASC`,
      params
    );

    return {
      companyId: comp.id,
      companyName: comp.name,
      contacts: ctRes.rows.map((ct) => ({
        id: ct.id,
        companyId: ct.client_company_id,
        fullName: ct.full_name,
        email: ct.email,
        phone: ct.phone,
        designation: ct.designation,
        tags: ct.tags ?? [],
        status: ct.status,
        userId: ct.user_id,
      })),
    };
  });

  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(result);
}

/**
 * POST /api/clients/[id]/contacts — Add a contact to an existing client company.
 * Allowed for Admin, Sales, AND Design Head (from the kickoff screen; logged in audit/activity).
 * Design Head cannot add billing tags or modify company billing details.
 * Artists and Clients receive 404.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  if (!can(ctx, "clients.add_contact")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = createContactSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid contact payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const emailLower = input.email.trim().toLowerCase();
  const canManageBilling = can(ctx, "clients.manage");
  const tags = canManageBilling
    ? input.tags
    : input.tags.filter((t) => t !== "billing_contact");

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const cRes = await client.query(
      `SELECT id, name, status, billing_contact_email FROM client_companies WHERE (id = $1 OR key = $1) AND studio_id = $2 FOR UPDATE`,
      [id, ctx.studioId]
    );
    const comp = cRes.rows[0];
    if (!comp) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (comp.status === "archived") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Cannot add contacts to an archived company." }, { status: 409 });
    }

    // Email must be unique across ALL users and contacts
    const dupUser = await client.query(
      `SELECT u.id, u.side, u.client_company_id, cc.name AS company_name
       FROM users u
       LEFT JOIN client_companies cc ON cc.id = u.client_company_id
       WHERE u.studio_id = $1 AND lower(u.email) = $2`,
      [ctx.studioId, emailLower]
    );
    if ((dupUser.rowCount ?? 0) > 0) {
      const u = dupUser.rows[0];
      await client.query("ROLLBACK");
      if (u.side === "studio") {
        return NextResponse.json({ error: "This email already belongs to a studio user." }, { status: 409 });
      }
      if (u.client_company_id !== comp.id) {
        return NextResponse.json(
          { error: `This email already belongs to a ${u.company_name || "different"} client user.` },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: "This email already exists on this company." }, { status: 409 });
    }

    const dupContact = await client.query(
      `SELECT ct.id, ct.client_company_id, cc.name AS company_name
       FROM client_contacts ct
       JOIN client_companies cc ON cc.id = ct.client_company_id
       WHERE ct.studio_id = $1 AND lower(ct.email) = $2`,
      [ctx.studioId, emailLower]
    );
    if ((dupContact.rowCount ?? 0) > 0) {
      const existing = dupContact.rows[0];
      await client.query("ROLLBACK");
      if (existing.client_company_id !== comp.id) {
        return NextResponse.json(
          { error: `This email already belongs to a contact at ${existing.company_name}.` },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: "A contact with this email already exists on this company." }, { status: 409 });
    }

    const contactId = `cnt_${crypto.randomUUID().slice(0, 10)}`;
    await client.query(
      `INSERT INTO client_contacts (
        id, studio_id, client_company_id, full_name, email, phone, designation, tags, status, user_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',NULL)`,
      [
        contactId,
        ctx.studioId,
        comp.id,
        input.fullName,
        emailLower,
        input.phone?.trim() || null,
        input.designation?.trim() || null,
        tags,
      ]
    );

    if (canManageBilling && tags.includes("billing_contact") && !comp.billing_contact_email) {
      await client.query(
        `UPDATE client_companies SET billing_contact_email = $1 WHERE id = $2`,
        [emailLower, comp.id]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: input.projectId ?? null,
      actorId: ctx.userId,
      verb: "client_contact.created",
      objectType: "client_contact",
      objectId: contactId,
      visibilityScope: "studio_production",
      data: {
        companyId: comp.id,
        companyName: comp.name,
        fullName: input.fullName,
        email: emailLower,
        tags,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        contact: {
          id: contactId,
          companyId: comp.id,
          fullName: input.fullName,
          email: emailLower,
          phone: input.phone?.trim() || null,
          designation: input.designation?.trim() || null,
          tags,
          status: "active",
          userId: null,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not add contact" }, { status: 400 });
  } finally {
    client.release();
  }
}
