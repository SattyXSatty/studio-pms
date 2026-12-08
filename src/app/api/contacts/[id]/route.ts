import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const contactTagEnum = z.enum(["client_owner", "reviewer", "billing_contact"]);

const patchContactSchema = z
  .object({
    fullName: z.string().trim().min(1).max(160).optional(),
    email: z.string().trim().email("Enter a valid email").optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    designation: z.string().trim().max(120).nullable().optional(),
    tags: z.array(contactTagEnum).optional(),
    status: z.enum(["active", "inactive"]).optional(),
  })
  .strict();

/**
 * PATCH /api/contacts/[id] — Sales / Admin edits or deactivates a client contact.
 * Design Head, Artists, and Clients receive 404.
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
  const parsed = patchContactSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid contact update", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `SELECT * FROM client_contacts WHERE id = $1 AND studio_id = $2 FOR UPDATE`,
      [id, ctx.studioId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const nextEmail = input.email ? input.email.trim().toLowerCase() : existing.email;
    if (nextEmail !== existing.email) {
      const dupContact = await client.query(
        `SELECT 1 FROM client_contacts WHERE studio_id = $1 AND lower(email) = $2 AND id <> $3`,
        [ctx.studioId, nextEmail, existing.id]
      );
      if ((dupContact.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Another contact already uses this email." }, { status: 409 });
      }
      const dupUser = await client.query(
        `SELECT 1 FROM users WHERE studio_id = $1 AND lower(email) = $2 AND ($3::text IS NULL OR id <> $3::text)`,
        [ctx.studioId, nextEmail, existing.user_id]
      );
      if ((dupUser.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Another user already uses this email." }, { status: 409 });
      }
    }

    const nextFullName = input.fullName ?? existing.full_name;
    const nextPhone = input.phone !== undefined ? (input.phone?.trim() || null) : existing.phone;
    const nextDesignation = input.designation !== undefined ? (input.designation?.trim() || null) : existing.designation;
    const nextTags = input.tags ?? existing.tags;
    const nextStatus = input.status ?? existing.status;

    await client.query(
      `UPDATE client_contacts
       SET full_name = $1, email = $2, phone = $3, designation = $4, tags = $5, status = $6, updated_at = now()
       WHERE id = $7`,
      [nextFullName, nextEmail, nextPhone, nextDesignation, nextTags, nextStatus, existing.id]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: "client_contact.updated",
      objectType: "client_contact",
      objectId: existing.id,
      visibilityScope: "studio_production",
      data: {
        companyId: existing.client_company_id,
        fullName: nextFullName,
        beforeStatus: existing.status,
        afterStatus: nextStatus,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      contact: {
        id: existing.id,
        companyId: existing.client_company_id,
        fullName: nextFullName,
        email: nextEmail,
        phone: nextPhone,
        designation: nextDesignation,
        tags: nextTags,
        status: nextStatus,
        userId: existing.user_id,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update contact" }, { status: 400 });
  } finally {
    client.release();
  }
}
