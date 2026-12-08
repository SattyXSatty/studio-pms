import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";
import { computeParallelGroupDays, groupMilestonesByParallelism } from "@/lib/scheduler/engine";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";
import { sendEmail } from "@/lib/providers/email";
import { sendWhatsAppNotification } from "@/lib/providers/whatsapp";

const bookingSchema = z.object({
  artistUserId: z.string().min(1),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  minutes: z.number().int().min(30).max(960),
});

const clientInviteSchema = z.object({
  contactId: z.string().min(1).optional(),
  email: z.string().email(),
  name: z.string().min(1),
  role: z.enum(["client_owner", "client_reviewer"]),
  isBackupApprover: z.boolean().optional(),
});

const customMilestoneSchema = z.object({
  name: z.string().trim().min(1, "Milestone name is required").max(160),
  kind: z.enum(["client_input", "client_review", "internal", "delivery"]),
  plannedDays: z.number().int().min(0).max(60),
  completionRule: z.enum(["client", "studio", "both"]),
  ownerId: z.string().min(1).nullable().optional(),
  parallelWithPrev: z.boolean().default(false),
  deliverableKind: z.enum(["video", "stills", "3d"]).default("video"),
});

const acceptProjectSchema = z.object({
  idempotencyKey: z.string().min(1).optional(),
  templateId: z.string().default("tpl_default_cgi_film"),
  artistUserIds: z.array(z.string().min(1)).default([]),
  bookings: z.array(bookingSchema).default([]),
  clientInvites: z.array(clientInviteSchema).min(1),
  customMilestones: z.array(customMilestoneSchema).min(2).optional(),
});

function hashInviteToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:invite`).update(raw).digest("hex");
}

/**
 * Producer / Design Head accepts a Won deal, instantiates custom or template milestones + threads,
 * creates dated artist bookings, validates client contacts belong to the project's company,
 * and sends project-scoped client invitations (PRD §5.1, §8.8, M2, Part A & B).
 * Strictly idempotent & concurrency-safe via FOR UPDATE row lock.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "project.accept")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: rawProjectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = acceptProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid kickoff payload", details: parsed.error.flatten() }, { status: 400 });
  }

  const input = parsed.data;
  const ownerInvites = input.clientInvites.filter((c) => c.role === "client_owner");
  if (ownerInvites.length !== 1) {
    return NextResponse.json({ error: "Exactly one client_owner invite is required at kickoff" }, { status: 400 });
  }
  const backupInvites = input.clientInvites.filter((c) => c.isBackupApprover && c.role === "client_reviewer");
  if (backupInvites.length > 1) {
    return NextResponse.json({ error: "At most one backup approver is allowed per project." }, { status: 400 });
  }

  // Validate custom milestone anchor rules when customMilestones are provided
  if (input.customMilestones) {
    if (input.customMilestones[0].kind !== "client_input") {
      return NextResponse.json(
        { error: 'First milestone must be the brief lock anchor ("Brief and assets locked").' },
        { status: 400 }
      );
    }
    if (input.customMilestones[input.customMilestones.length - 1].kind !== "delivery") {
      return NextResponse.json(
        { error: 'Last milestone must be the final delivery anchor ("Final delivery").' },
        { status: 400 }
      );
    }
  }

  const pool = getAdminPool();
  const client = await pool.connect();
  const now = getStudioNow();
  const nowIso = now.toISOString();
  const todayStudio = getStudioDateString(now);
  const inviteExpiresIso = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    await client.query("BEGIN");

    // Lock project row to serialize concurrent accepts (resolve by id, XP code, or previous PROS code)
    const pRes = await client.query(
      `SELECT id, code, name, stage, project_type, client_company_id, contract_days, kickoff_idempotency_key
       FROM projects WHERE (id = $1 OR code = $1 OR previous_code = $1) AND studio_id = $2 FOR UPDATE`,
      [rawProjectId, ctx.studioId]
    );
    const project = pRes.rows[0];
    if (!project) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const projectId: string = project.id;

    // Idempotent replay: already accepted with same key or already in kickoff+
    if (project.stage !== "won") {
      if (input.idempotencyKey && project.kickoff_idempotency_key === input.idempotencyKey) {
        const invRows = await client.query(
          `SELECT id, email, roles, is_backup_approver, expires_at FROM invitations WHERE project_id = $1`,
          [projectId]
        );
        await client.query("COMMIT");
        return NextResponse.json(
          { ok: true, deduplicated: true, projectId, stage: project.stage, invitations: invRows.rows },
          { status: 200 }
        );
      }
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: `Project is already in stage '${project.stage}' and cannot be accepted again` },
        { status: 409 }
      );
    }

    // Validate EVERY invited contact belongs to THIS project's client_company_id (never studio or another company!)
    const seenInviteEmails = new Set<string>();
    for (const inv of input.clientInvites) {
      const emailNorm = inv.email.trim().toLowerCase();
      if (seenInviteEmails.has(emailNorm)) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: `Duplicate invitation email: ${emailNorm}` }, { status: 400 });
      }
      seenInviteEmails.add(emailNorm);

      // If contactId was passed, verify it belongs to this project's company and is active
      if (inv.contactId) {
        const ctIdRes = await client.query(
          `SELECT id, client_company_id, status FROM client_contacts WHERE id = $1 AND studio_id = $2`,
          [inv.contactId, ctx.studioId]
        );
        const ctRow = ctIdRes.rows[0];
        if (!ctRow || ctRow.client_company_id !== project.client_company_id) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Selected contact does not belong to this project's client company." },
            { status: 409 }
          );
        }
        if (ctRow.status !== "active") {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Cannot invite an inactive contact." }, { status: 400 });
        }
      }

      // Check existing user collision (studio user OR client from a different company)
      const existingUserRes = await client.query(
        `SELECT u.id, u.side, u.client_company_id, cc.name AS company_name
         FROM users u
         LEFT JOIN client_companies cc ON cc.id = u.client_company_id
         WHERE u.studio_id = $1 AND lower(u.email) = $2`,
        [ctx.studioId, emailNorm]
      );
      if ((existingUserRes.rowCount ?? 0) > 0) {
        const u = existingUserRes.rows[0];
        if (u.side === "studio") {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: `${emailNorm} belongs to a studio user and cannot be invited as a client.` },
            { status: 409 }
          );
        }
        if (u.client_company_id && u.client_company_id !== project.client_company_id) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: `${emailNorm} belongs to ${u.company_name || "another company"} and cannot be invited to this project.` },
            { status: 409 }
          );
        }
      }

      // Check existing client_contacts collision (another company)
      const existingCtRes = await client.query(
        `SELECT ct.id, ct.client_company_id, cc.name AS company_name
         FROM client_contacts ct
         JOIN client_companies cc ON cc.id = ct.client_company_id
         WHERE ct.studio_id = $1 AND lower(ct.email) = $2`,
        [ctx.studioId, emailNorm]
      );
      if ((existingCtRes.rowCount ?? 0) > 0) {
        const existingCt = existingCtRes.rows[0];
        if (existingCt.client_company_id !== project.client_company_id) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: `${emailNorm} belongs to ${existingCt.company_name} and cannot be invited to this project.` },
            { status: 409 }
          );
        }
      }
    }

    // Fetch studio calendar for computing milestone dates & projected finish
    const studioRes = await client.query(
      `SELECT working_days, holidays FROM studios WHERE id = $1`,
      [ctx.studioId]
    );
    const workingDays: string[] = studioRes.rows[0]?.working_days ?? ["mon", "tue", "wed", "thu", "fri", "sat"];
    const holidays: string[] = (studioRes.rows[0]?.holidays || []).map((d: Date | string) =>
      typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)
    );

    // 2. Add Design Head & assigned Artists as active project_members
    await client.query(
      `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
       VALUES ($1,$2,$3,$4,'design_head',false,'active',$5)
       ON CONFLICT (studio_id, project_id, user_id) DO UPDATE SET status = 'active'`,
      [`pm_${projectId}_${ctx.userId}`, ctx.studioId, projectId, ctx.userId, nowIso]
    );

    const uniqueArtists = Array.from(
      new Set([
        ...input.artistUserIds,
        ...input.bookings.map((b) => b.artistUserId),
        ...(input.customMilestones ?? [])
          .map((m) => m.ownerId)
          .filter((oid): oid is string => Boolean(oid && oid !== ctx.userId)),
      ])
    );
    for (const artistId of uniqueArtists) {
      await client.query(
        `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
         VALUES ($1,$2,$3,$4,'artist',false,'active',$5)
         ON CONFLICT (studio_id, project_id, user_id) DO UPDATE SET status = 'active'`,
        [`pm_${projectId}_${artistId}`, ctx.studioId, projectId, artistId, nowIso]
      );
    }

    // 3. Record dated artist bookings
    for (const bk of input.bookings) {
      await client.query(
        `INSERT INTO dated_bookings (id, studio_id, project_id, artist_id, booking_date, minutes, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          `bk_${crypto.randomUUID().slice(0, 10)}`,
          ctx.studioId,
          projectId,
          bk.artistUserId,
          bk.bookingDate,
          bk.minutes,
          ctx.userId,
          nowIso,
        ]
      );
    }

    // 4. Resolve milestone plan (customMilestones OR template items) & compute total working days
    let planItems: Array<{
      ordinal: number;
      name: string;
      kind: string;
      plannedDays: number;
      completionRule: string;
      ownerId: string | null;
      parallelWithPrev: boolean;
      deliverableKind: string;
    }> = [];

    if (input.customMilestones && input.customMilestones.length >= 2) {
      planItems = input.customMilestones.map((m, idx) => ({
        ordinal: idx + 1,
        name: m.name,
        kind: m.kind,
        plannedDays: m.plannedDays,
        completionRule: m.completionRule,
        ownerId: m.ownerId ?? null,
        parallelWithPrev: idx === 0 ? false : Boolean(m.parallelWithPrev),
        deliverableKind: m.deliverableKind ?? "video",
      }));
    } else {
      const tplItems = await client.query(
        `SELECT ordinal, name, kind, planned_days, completion_rule, parallel_with_prev, deliverable_kind
         FROM milestone_template_items WHERE template_id = $1 ORDER BY ordinal ASC`,
        [input.templateId]
      );
      planItems = tplItems.rows.map((item) => ({
        ordinal: Number(item.ordinal),
        name: item.name,
        kind: item.kind ?? "client_review",
        plannedDays: Number(item.planned_days),
        completionRule: item.completion_rule ?? "client",
        ownerId: null,
        parallelWithPrev: Boolean(item.parallel_with_prev),
        deliverableKind: item.deliverable_kind ?? "video",
      }));
    }

    const groups = groupMilestonesByParallelism(
      planItems.map((p) => ({
        id: String(p.ordinal),
        plannedDays: p.plannedDays,
        parallelWithPrev: p.parallelWithPrev,
        status: "not_started",
      }))
    );
    const totalPlannedDays = computeParallelGroupDays(groups.map((g) => g.map((x) => x.plannedDays)));
    const planExceedsContractDays = totalPlannedDays > Number(project.contract_days);
    const projectedFinish = addWorkingDays(todayStudio, totalPlannedDays, workingDays, holidays);

    // Infer effective projectType from template/customMilestones/deal so deliverable & checklist match project type
    const kindCounts = { video: 0, stills: 0, "3d": 0 };
    for (const item of planItems) {
      if (item.deliverableKind === "stills") kindCounts.stills += 1;
      else if (item.deliverableKind === "3d") kindCounts["3d"] += 1;
      else kindCounts.video += 1;
    }
    const effectiveProjectType: "video" | "stills" | "3d" =
      input.templateId === "tpl_key_visuals" || kindCounts.stills > kindCounts.video && kindCounts.stills >= kindCounts["3d"]
        ? "stills"
        : input.templateId === "tpl_3d_model" || kindCounts["3d"] > kindCounts.video && kindCounts["3d"] > kindCounts.stills
          ? "3d"
          : (project.project_type === "stills" || project.project_type === "3d" ? project.project_type : "video");

    // 1. Transition stage: won -> kickoff + persist template, project_type & overrun flag
    await client.query(
      `UPDATE projects
       SET stage = 'kickoff',
           project_type = $1,
           kickoff_idempotency_key = $2,
           milestone_template_id = $3,
           plan_exceeds_contract_days = $4,
           projected_finish = $5
       WHERE id = $6`,
      [
        effectiveProjectType,
        input.idempotencyKey ?? `ko_${projectId}`,
        input.templateId,
        planExceedsContractDays,
        projectedFinish,
        projectId,
      ]
    );

    // If kickoff selects Key visuals or 3D model on a deal that only has the generic auto-created film deliverable, upgrade it
    if (effectiveProjectType === "stills" || effectiveProjectType === "3d") {
      const existingDels = await client.query(
        `SELECT id, description, kind FROM deliverables WHERE project_id = $1`,
        [projectId]
      );
      if (
        existingDels.rowCount === 1 &&
        existingDels.rows[0].kind === "film" &&
        /master$/i.test(String(existingDels.rows[0].description || "").trim())
      ) {
        const nextDesc =
          effectiveProjectType === "stills"
            ? `${project.name} key visuals (stills set)`
            : `${project.name} 3D model (files + turntable)`;
        const nextFormats = effectiveProjectType === "stills" ? ["PNG", "TIFF"] : ["GLB", "MP4"];
        await client.query(
          `UPDATE deliverables SET description = $1, kind = $2, formats = $3 WHERE id = $4`,
          [nextDesc, effectiveProjectType, nextFormats, existingDels.rows[0].id]
        );
      }
    }

    const existingMs = await client.query(`SELECT COUNT(*)::int AS cnt FROM milestones WHERE project_id = $1`, [projectId]);
    if ((existingMs.rows[0]?.cnt ?? 0) === 0) {
      let cursorDate = todayStudio;
      let prevGroupStart = todayStudio;
      let prevGroupMaxEnd = todayStudio;

      for (let idx = 0; idx < planItems.length; idx++) {
        const item = planItems[idx];
        const primaryOwnerId =
          item.ownerId ||
          (item.kind === "client_input" || item.kind === "delivery"
            ? ctx.userId
            : uniqueArtists.length > 0
              ? uniqueArtists[idx % uniqueArtists.length]
              : ctx.userId);

        let pStart: string;
        let pEnd: string;
        if (item.parallelWithPrev && idx > 0) {
          pStart = prevGroupStart;
          pEnd = item.plannedDays > 0 ? addWorkingDays(pStart, item.plannedDays, workingDays, holidays) : pStart;
          if (pEnd > prevGroupMaxEnd) prevGroupMaxEnd = pEnd;
          cursorDate = prevGroupMaxEnd;
        } else {
          pStart = cursorDate;
          pEnd = item.plannedDays > 0 ? addWorkingDays(pStart, item.plannedDays, workingDays, holidays) : pStart;
          prevGroupStart = pStart;
          prevGroupMaxEnd = pEnd;
          cursorDate = pEnd;
        }

        await client.query(
          `INSERT INTO milestones (
             id, studio_id, project_id, name, ordinal, kind, planned_days, parallel_with_prev,
             completion_rule, deliverable_kind, status, planned_start, planned_end, owner_id, owner_ids
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            `${projectId}-m${item.ordinal - 1}`,
            ctx.studioId,
            projectId,
            item.name,
            item.ordinal,
            item.kind,
            item.plannedDays,
            item.parallelWithPrev,
            item.completionRule,
            item.deliverableKind,
            item.ordinal === 1 ? "in_progress" : "not_started",
            pStart,
            pEnd,
            primaryOwnerId,
            [primaryOwnerId],
          ]
        );
      }
    }

    // 5. Create client & internal threads + default brief checklist items
    await client.query(
      `INSERT INTO threads (id, studio_id, project_id, kind)
       VALUES ($1,$2,$3,'client'), ($4,$2,$3,'internal')
       ON CONFLICT (project_id, kind) DO NOTHING`,
      [`thr_${projectId}_client`, ctx.studioId, projectId, `thr_${projectId}_internal`]
    );

    const defaultChecklist: Array<[string, string]> =
      effectiveProjectType === "stills"
        ? [
            ["product_references", "Product references uploaded"],
            ["angles_crops", "Angles / crops list confirmed"],
            ["copy_logo_files", "Copy and logo files uploaded"],
          ]
        : effectiveProjectType === "3d"
          ? [
              ["cad_reference_photos", "CAD / reference photos uploaded"],
              ["material_references", "Material references uploaded"],
              ["file_formats", "File formats wanted confirmed"],
            ]
          : [
              ["cad_files", "Product CAD / 3D reference files uploaded"],
              ["brand_guidelines", "Brand guidelines, logo & colour codes uploaded"],
              ["script_notes", "Shot list / key product features confirmed"],
            ];
    for (const [k, label] of defaultChecklist) {
      await client.query(
        `INSERT INTO brief_checklist_items (id, studio_id, project_id, item_key, label, required, completed)
         VALUES ($1,$2,$3,$4,$5,true,false) ON CONFLICT DO NOTHING`,
        [`bci_${projectId}_${k}`, ctx.studioId, projectId, k, label]
      );
    }

    // 6. Create project-scoped invitations (status = 'invited' -> ZERO access until accepted!)
    const createdInvites: Array<{
      id: string;
      email: string;
      name: string;
      role: string;
      isBackupApprover: boolean;
      rawToken: string;
    }> = [];

    for (const inv of input.clientInvites) {
      const emailNorm = inv.email.trim().toLowerCase();

      // Ensure client_contacts record exists on this project's company
      const ctRes = await client.query(
        `SELECT id FROM client_contacts WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, emailNorm]
      );
      if ((ctRes.rowCount ?? 0) === 0) {
        const tag = inv.role === "client_owner" ? "client_owner" : "reviewer";
        await client.query(
          `INSERT INTO client_contacts (id, studio_id, client_company_id, full_name, email, tags, status, user_id)
           VALUES ($1,$2,$3,$4,$5,$6,'active',NULL)`,
          [`cnt_${crypto.randomUUID().slice(0, 10)}`, ctx.studioId, project.client_company_id, inv.name, emailNorm, [tag]]
        );
      }

      // Ensure client user record exists (status stays 'invited' if new/uninvited)
      const userRes = await client.query(
        `SELECT id, status FROM users WHERE studio_id = $1 AND lower(email) = $2`,
        [ctx.studioId, emailNorm]
      );
      let clientUserId: string;
      if (userRes.rowCount === 0) {
        clientUserId = `usr_${crypto.randomUUID().slice(0, 8)}`;
        const uKey = emailNorm.split("@")[0].replace(/[^a-z0-9]/g, "") + "_" + clientUserId.slice(-4);
        await client.query(
          `INSERT INTO users (id, studio_id, key, name, email, side, client_company_id, status)
           VALUES ($1,$2,$3,$4,$5,'client',$6,'invited')`,
          [clientUserId, ctx.studioId, uKey, inv.name, emailNorm, project.client_company_id]
        );
      } else {
        clientUserId = userRes.rows[0].id;
        // If user is already active, ensure their contact row is linked
        if (userRes.rows[0].status === "active") {
          await client.query(
            `UPDATE client_contacts SET user_id = $1 WHERE studio_id = $2 AND lower(email) = $3 AND user_id IS NULL`,
            [clientUserId, ctx.studioId, emailNorm]
          );
        }
      }

      // Create project_members row with status = 'invited' (RLS blocks access until status = 'active')
      await client.query(
        `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status)
         VALUES ($1,$2,$3,$4,$5,$6,'invited')
         ON CONFLICT (studio_id, project_id, user_id)
         DO UPDATE SET role = EXCLUDED.role, is_backup_approver = EXCLUDED.is_backup_approver`,
        [
          `pm_${projectId}_${clientUserId}`,
          ctx.studioId,
          projectId,
          clientUserId,
          inv.role,
          Boolean(inv.isBackupApprover && inv.role === "client_reviewer"),
        ]
      );

      const rawToken = crypto.randomBytes(24).toString("base64url");
      const tokenHash = hashInviteToken(rawToken);
      const inviteId = `inv_${crypto.randomUUID().slice(0, 10)}`;
      const invIdemp = `invite_${projectId}_${emailNorm}`;

      await client.query(
        `INSERT INTO invitations (id, studio_id, email, side, roles, client_company_id, project_id, invited_by, expires_at, token_hash, is_backup_approver, idempotency_key, created_at)
         VALUES ($1,$2,$3,'client',$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (studio_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          inviteId,
          ctx.studioId,
          emailNorm,
          [inv.role],
          project.client_company_id,
          projectId,
          ctx.userId,
          inviteExpiresIso,
          tokenHash,
          Boolean(inv.isBackupApprover && inv.role === "client_reviewer"),
          invIdemp,
          nowIso,
        ]
      );

      createdInvites.push({
        id: inviteId,
        email: emailNorm,
        name: inv.name,
        role: inv.role,
        isBackupApprover: Boolean(inv.isBackupApprover && inv.role === "client_reviewer"),
        rawToken,
      });
    }

    // 7. Record project.accepted & client.invited events atomically
    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "project.accepted",
      objectType: "project",
      objectId: projectId,
      visibilityScope: "studio_production",
      eventId: `evt_project_accepted_${projectId}`,
      data: {
        artistCount: uniqueArtists.length,
        bookingCount: input.bookings.length,
        milestoneCount: planItems.length,
        totalPlannedDays,
        planExceedsContractDays,
      },
    });

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "client.invited",
      objectType: "project",
      objectId: projectId,
      visibilityScope: "client_safe",
      eventId: `evt_client_invited_${projectId}`,
      data: { invitedCount: createdInvites.length },
    });

    await client.query("COMMIT");

    // 8. Dispatch local Email (with invite link) and WhatsApp (navigate-only link, ZERO auth tokens!)
    const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    for (const inv of createdInvites) {
      const inviteUrl = `${appUrl}/invite?token=${encodeURIComponent(inv.rawToken)}`;
      await sendEmail({
        to: inv.email,
        subject: `[${project.name}] You're invited to Pipeline by Xperienz`,
        text: `Hi ${inv.name},\n\nAccept your project-scoped invitation to '${project.name}':\n${inviteUrl}\n\nThis invitation expires in 7 days.`,
        metadata: { inviteUrl, projectId, role: inv.role },
      });
      await sendWhatsAppNotification({
        toUserId: inv.email,
        phone: "+919800000001",
        template: "client_project_invited",
        url: `${appUrl}/projects/${projectId}`,
      });
    }

    return NextResponse.json(
      {
        ok: true,
        deduplicated: false,
        projectId,
        stage: "kickoff",
        milestoneCount: planItems.length,
        totalPlannedDays,
        planExceedsContractDays,
        projectedFinish,
        invitations: createdInvites.map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          isBackupApprover: i.isBackupApprover,
          ...(process.env.EMAIL_PROVIDER === "local-capture" ? { devInviteToken: i.rawToken } : {}),
        })),
      },
      { status: 200 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Kickoff accept failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
