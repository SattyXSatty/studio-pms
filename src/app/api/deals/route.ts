import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioNow } from "@/lib/clock";
import { SCHEDULE_PRESETS, splitObligations } from "@/lib/deals/obligations";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { sendEmail } from "@/lib/providers/email";
import { sendWhatsAppNotification } from "@/lib/providers/whatsapp";

const deliverableSchema = z.object({
  id: z.string().min(1).optional(),
  description: z.string().min(1),
  kind: z.string().min(1).default("film"),
  formats: z.array(z.string()).default(["MP4"]),
  aspectRatio: z.string().default("16:9"),
  resolution: z.string().optional(),
  quantity: z.number().int().positive().default(1),
  acceptanceCriteria: z.string().optional(),
});

const scheduleItemSchema = z.object({
  label: z.string().min(1),
  percent: z.number().int().min(1).max(100),
  trigger: z.enum(["on_won", "on_brief_lock", "on_milestone", "on_delivery", "days_after_delivery"]),
  releaseRequired: z.boolean().optional(),
});

const createDealSchema = z.object({
  idempotencyKey: z.string().min(1).optional(),
  stage: z.enum(["lead", "quoted", "won"]).default("won"),
  projectType: z.enum(["video", "stills", "3d"]).default("video"),
  code: z.string().min(3).optional(),
  name: z.string().min(1),
  campaignKey: z.string().optional(),
  clientCompanyId: z.string().min(1).optional(),
  clientCompanyKey: z.string().min(1).optional(),
  clientCompanyName: z.string().min(1).optional(),
  billingContactEmail: z.union([z.string().email("Enter a valid billing contact email"), z.literal("")]).optional(),
  valueMinor: z.number().int().positive("Project value must be greater than zero"),
  currency: z.enum(["INR", "USD"]).default("INR"),
  includedRounds: z.number().int().min(1).default(3),
  contractDays: z.number().int().min(1).default(12),
  responseWindowHours: z.number().int().min(1).default(8),
  extraRoundPriceMinor: z.number().int().min(0).optional(),
  schedulePreset: z.enum(["50/50", "100%", "40/40/20"]).optional(),
  scheduleItems: z.array(scheduleItemSchema).optional(),
  advanceRequired: z.boolean().default(true),
  finalsLockedUntilPaid: z.boolean().default(true),
  proofType: z.enum(["written", "call_only"]).default("written"),
  poNumber: z.string().optional(),
  callConfirmationNote: z.string().optional(),
  dealNote: z.string().optional(),
  clientTargetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  deliverables: z.array(deliverableSchema).optional(),
});

export async function POST(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "deal.create")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = createDealSchema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const friendly = firstIssue?.message || "Please complete all required fields.";
    return NextResponse.json({ error: friendly, details: parsed.error.flatten() }, { status: 400 });
  }

  const input = parsed.data;
  if (input.stage === "won" && input.proofType === "call_only" && !input.callConfirmationNote?.trim()) {
    return NextResponse.json(
      { error: "Call-only confirmation requires a dated callConfirmationNote" },
      { status: 400 }
    );
  }

  const scheduleInput =
    input.scheduleItems && input.scheduleItems.length > 0
      ? input.scheduleItems
      : SCHEDULE_PRESETS[input.schedulePreset ?? "50/50"];

  let computedObligations;
  try {
    computedObligations = splitObligations(input.valueMinor, input.currency, scheduleInput);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid payment schedule" },
      { status: 400 }
    );
  }

  const pool = getAdminPool();
  const client = await pool.connect();
  const now = getStudioNow();
  const nowIso = now.toISOString();

  try {
    await client.query("BEGIN");

    // Idempotent replay check (SCOPE-01): return the exact existing project without duplicating
    if (input.idempotencyKey) {
      const existing = await client.query(
        `SELECT id, code, name, stage, proof_on_file, proof_pending FROM projects
         WHERE studio_id = $1 AND handoff_idempotency_key = $2`,
        [ctx.studioId, input.idempotencyKey]
      );
      if ((existing.rowCount ?? 0) > 0) {
        await client.query("COMMIT");
        return NextResponse.json(
          { ok: true, deduplicated: true, project: existing.rows[0] },
          { status: 200 }
        );
      }
    }

    // Resolve or create client company (supports selecting from client directory via clientCompanyId OR legacy clientCompanyKey)
    let clientCompanyId: string;
    let clientCompanyName: string;

    if (input.clientCompanyId) {
      const compRes = await client.query(
        `SELECT id, name, status FROM client_companies WHERE studio_id = $1 AND (id = $2 OR key = $2)`,
        [ctx.studioId, input.clientCompanyId]
      );
      if (compRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Selected client company not found." }, { status: 404 });
      }
      if (compRes.rows[0].status === "archived") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Cannot log a deal for an archived client company." }, { status: 409 });
      }
      clientCompanyId = compRes.rows[0].id;
      clientCompanyName = compRes.rows[0].name;
    } else if (input.clientCompanyKey) {
      const companyKey = input.clientCompanyKey.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      const companyRes = await client.query(
        `SELECT id, name FROM client_companies WHERE studio_id = $1 AND (key = $2 OR lower(name) = lower($3))`,
        [ctx.studioId, companyKey, input.clientCompanyName || input.clientCompanyKey]
      );
      if (companyRes.rowCount === 0) {
        clientCompanyId = `cmp_${companyKey}`;
        clientCompanyName = input.clientCompanyName || input.clientCompanyKey;
        await client.query(
          `INSERT INTO client_companies (id, studio_id, key, name, billing_name, billing_contact_email, default_currency, advance_required, finals_locked_until_paid, status)
           VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,'active')`,
          [
            clientCompanyId,
            ctx.studioId,
            companyKey,
            clientCompanyName,
            input.billingContactEmail?.trim().toLowerCase() || null,
            input.currency,
            input.advanceRequired,
            input.finalsLockedUntilPaid,
          ]
        );
      } else {
        clientCompanyId = companyRes.rows[0].id;
        clientCompanyName = companyRes.rows[0].name;
      }
    } else {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Brand / client company is required." }, { status: 400 });
    }

    // Ensure billing contact exists on company if provided
    const billingEmailNorm = input.billingContactEmail?.trim().toLowerCase() || null;
    if (billingEmailNorm) {
      const existingCt = await client.query(
        `SELECT id FROM client_contacts WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, billingEmailNorm]
      );
      const existingUsr = await client.query(
        `SELECT id FROM users WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, billingEmailNorm]
      );
      if ((existingCt.rowCount ?? 0) === 0 && (existingUsr.rowCount ?? 0) === 0) {
        await client.query(
          `INSERT INTO client_contacts (id, studio_id, client_company_id, full_name, email, designation, tags, status)
           VALUES ($1,$2,$3,$4,$5,'Accounts & Billing',ARRAY['billing_contact'],'active')`,
          [`cnt_${crypto.randomUUID().slice(0, 10)}`, ctx.studioId, clientCompanyId, `${clientCompanyName} Billing`, billingEmailNorm]
        );
      }
      await client.query(
        `UPDATE client_companies SET billing_contact_email = COALESCE(billing_contact_email, $1) WHERE id = $2`,
        [billingEmailNorm, clientCompanyId]
      );
    }

    // Sequential project code: XP-YYMM-NNN (never random) (P1 #14)
    let code = input.code;
    if (!code) {
      const yy = String(now.getUTCFullYear()).slice(-2);
      const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
      const prefix = `XP-${yy}${mm}-`;
      const seqRes = await client.query(
        `SELECT COALESCE(MAX(NULLIF(regexp_replace(code, '^XP-[0-9]{4}-', ''), '')::int), 0)::int AS max_seq
         FROM projects
         WHERE studio_id = $1 AND code LIKE $2`,
        [ctx.studioId, `${prefix}%`]
      );
      const nextSeq = (seqRes.rows[0]?.max_seq ?? 0) + 1;
      code = `${prefix}${String(nextSeq).padStart(3, "0")}`;
    }
    const projectId = code;
    const proofPending = input.stage === "won" && input.proofType === "call_only";
    const proofOnFile = input.stage === "won" && input.proofType === "written";

    await client.query(
      `INSERT INTO projects (
        id, studio_id, code, name, client_company_id, stage, project_type, sales_owner_id, campaign_key,
        value_minor, currency, schedule_label, included_rounds, contract_days, response_window_hours,
        extra_round_price_minor, advance_required, finals_locked_until_paid,
        proof_on_file, proof_pending, po_number, call_confirmation_note, client_target_date,
        won_at, handoff_idempotency_key, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
      [
        projectId,
        ctx.studioId,
        code,
        input.name,
        clientCompanyId,
        input.stage,
        input.projectType,
        ctx.userId,
        input.campaignKey ?? null,
        input.valueMinor,
        input.currency,
        input.schedulePreset ?? "custom",
        input.includedRounds,
        input.contractDays,
        input.responseWindowHours,
        input.extraRoundPriceMinor ?? null,
        input.advanceRequired,
        input.finalsLockedUntilPaid,
        proofOnFile,
        proofPending,
        input.poNumber ?? null,
        input.callConfirmationNote ?? null,
        input.clientTargetDate ?? null,
        input.stage === "won" ? nowIso : null,
        input.idempotencyKey ?? null,
        nowIso,
      ]
    );

    // Insert accepted deliverables (scope_revision = 1), tailored to projectType when not explicitly supplied
    const defaultDeliverablesForType =
      input.projectType === "stills"
        ? [{ description: `${input.name} key visuals (stills set)`, kind: "stills", formats: ["PNG", "TIFF"], aspectRatio: "16:9", quantity: 1 }]
        : input.projectType === "3d"
          ? [{ description: `${input.name} 3D model (files + turntable)`, kind: "3d", formats: ["GLB", "MP4"], aspectRatio: "16:9", quantity: 1 }]
          : [{ description: `${input.name} master`, kind: "film", formats: ["MP4"], aspectRatio: "16:9", quantity: 1 }];
    const deliverablesToInsert =
      input.deliverables && input.deliverables.length > 0 ? input.deliverables : defaultDeliverablesForType;

    const createdDeliverables = [];
    for (let i = 0; i < deliverablesToInsert.length; i++) {
      const d = deliverablesToInsert[i];
      const delId = ("id" in d && d.id) || `${code}-d${i + 1}`;
      await client.query(
        `INSERT INTO deliverables (id, studio_id, project_id, description, kind, scope_revision, formats, aspect_ratio, resolution, quantity, acceptance_criteria)
         VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10)`,
        [
          delId,
          ctx.studioId,
          projectId,
          d.description,
          d.kind,
          d.formats,
          d.aspectRatio,
          "resolution" in d ? (d.resolution ?? null) : null,
          d.quantity,
          "acceptanceCriteria" in d ? (d.acceptanceCriteria ?? null) : null,
        ]
      );
      createdDeliverables.push({ id: delId, description: d.description, kind: d.kind, aspectRatio: d.aspectRatio, scopeRevision: 1 });
    }

    // Insert obligations for Won deals
    const createdObligations = [];
    if (input.stage === "won") {
      for (let i = 0; i < computedObligations.length; i++) {
        const ob = computedObligations[i];
        const obId = `${code}-i${i + 1}`;
        await client.query(
          `INSERT INTO obligations (id, studio_id, project_id, label, percent, principal_minor, currency, trigger, release_required, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unbilled')`,
          [obId, ctx.studioId, projectId, ob.label, ob.percent, ob.principalMinor, ob.currency, ob.trigger, ob.releaseRequired]
        );
        createdObligations.push({ id: obId, ...ob });
      }
    }

    if (input.dealNote?.trim()) {
      await client.query(
        `INSERT INTO deal_notes (id, studio_id, project_id, author_id, body, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [`dn_${crypto.randomUUID().slice(0, 8)}`, ctx.studioId, projectId, ctx.userId, input.dealNote.trim(), nowIso]
      );
    }

    // Record domain event & outbox atomically
    const eventVerb = input.stage === "won" ? "deal.won" : input.stage === "quoted" ? "deal.quoted" : "deal.lead_created";
    const eventId = input.idempotencyKey ? `evt_${eventVerb}_${input.idempotencyKey}` : undefined;
    const { eventId: recordedEventId } = await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: eventVerb,
      objectType: "project",
      objectId: projectId,
      visibilityScope: "studio_production",
      eventId,
      data: {
        code,
        name: input.name,
        clientCompanyName,
        proofPending,
        proofOnFile,
      },
    });

    // Notify Design Head & Admin instantly on Won (zero amounts/PO in payload!)
    let notifiedUsers: Array<{ id: string; email: string; name: string }> = [];
    if (input.stage === "won" && recordedEventId) {
      const staffRes = await client.query(
        `SELECT u.id, u.email, u.name, u.phone
         FROM users u
         JOIN studio_memberships sm ON sm.user_id = u.id
         WHERE u.studio_id = $1 AND u.status = 'active' AND sm.status = 'active'
           AND ('design_head' = ANY(sm.roles) OR 'admin' = ANY(sm.roles))`,
        [ctx.studioId]
      );
      notifiedUsers = staffRes.rows;
      for (const staff of staffRes.rows) {
        await client.query(
          `INSERT INTO notification_deliveries (id, studio_id, event_id, recipient_id, channel, status, payload, sent_at)
           VALUES ($1,$2,$3,$4,'email','sent',$5::jsonb,$6)
           ON CONFLICT (event_id, recipient_id, channel) DO NOTHING`,
          [
            `nd_${crypto.randomUUID()}`,
            ctx.studioId,
            recordedEventId,
            staff.id,
            JSON.stringify({
              subject: `[${input.name}] Confirmed deal ready for kickoff`,
              text: `${ctx.userName} confirmed '${input.name}' for ${clientCompanyName}. Accept and assign team.`,
            }),
            nowIso,
          ]
        );
      }
    }

    await client.query("COMMIT");

    // Emit local provider adapters outside DB transaction
    const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    for (const staff of notifiedUsers) {
      await sendEmail({
        to: staff.email,
        subject: `[${input.name}] Confirmed deal ready for kickoff`,
        text: `${ctx.userName} confirmed '${input.name}' for ${clientCompanyName}. Proof pending: ${proofPending}. Open: ${appUrl}/projects/${projectId}`,
      });
      await sendWhatsAppNotification({
        toUserId: staff.id,
        phone: "+919800000000",
        template: "deal_won_kickoff",
        url: `${appUrl}/projects/${projectId}`,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        deduplicated: false,
        project: {
          id: projectId,
          code,
          name: input.name,
          clientCompanyName,
          stage: input.stage,
          proofOnFile,
          proofPending,
        },
        deliverables: createdDeliverables,
        obligations: createdObligations,
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Failed to create deal";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
