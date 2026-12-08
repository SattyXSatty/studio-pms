import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { PROJECT_PAYMENT_STATUS_SQL, projectChangeRequest, projectProjectRow, type RawChangeRequestRow, type RawProjectRow } from "@/lib/policy/projections";
import { serializeActivityEvents, type RawActivityRow } from "@/lib/policy/activity-serializer";
import { isFinanceRole } from "@/lib/policy/roles";
import { getStudioNow } from "@/lib/clock";
import { SCHEDULE_PRESETS, splitObligations } from "@/lib/deals/obligations";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;

  const data = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query<RawProjectRow>(
      `SELECT
         p.id, p.code, p.name, p.client_company_id, cc.name AS client_name,
         cc.billing_contact_email, p.stage, p.campaign_key, p.value_minor, p.currency,
         p.schedule_label, p.included_rounds, p.contract_days, p.proof_on_file,
         p.po_number, p.quote_sent_at::text, p.brief_locked_at::text, p.original_due_date::text,
         p.current_due_date::text, p.projected_finish::text,
         p.plan_exceeds_contract_days, p.milestone_template_id, p.project_type,
         pm.role AS member_role, pm.is_backup_approver,
         ${PROJECT_PAYMENT_STATUS_SQL},
         (SELECT COUNT(*)::int FROM rounds r WHERE r.project_id = p.id AND r.counted = true) AS rounds_used,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL AND m.status = 'done') AS milestones_done,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL) AS milestones_total,
         (SELECT COALESCE(SUM(ada.days_added), 0)::int FROM approved_date_adjustments ada WHERE ada.project_id = p.id) AS approved_extension_days
       FROM projects p
       JOIN client_companies cc ON cc.id = p.client_company_id
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE p.id = $1 OR p.code = $1 OR p.previous_code = $1
       LIMIT 1`,
      [id, ctx.userId]
    );

    const projectRow = pRes.rows[0];
    if (!projectRow) return null;
    const pid = projectRow.id;

    const milestonesRes = await client.query(
      `SELECT m.id, m.name, m.ordinal, m.kind, m.planned_days, m.parallel_with_prev, m.completion_rule,
              m.deliverable_kind, m.status,
              m.planned_start::text, m.planned_end::text, m.actual_start::text, m.actual_end::text, m.projected_end::text,
              m.owner_id, u.name AS owner_name
       FROM milestones m
       LEFT JOIN users u ON u.id = m.owner_id
       WHERE m.project_id = $1 AND m.archived_at IS NULL
       ORDER BY m.ordinal ASC`,
      [pid]
    );

    const threadsRes = await client.query(
      `SELECT t.id, t.kind,
              COALESCE(json_agg(json_build_object(
                'id', m.id, 'body', m.body, 'authorName', u.name, 'createdAt', m.created_at
              ) ORDER BY m.created_at ASC) FILTER (WHERE m.id IS NOT NULL), '[]') AS messages
       FROM threads t
       LEFT JOIN messages m ON m.thread_id = t.id
       LEFT JOIN users u ON u.id = m.author_id
       WHERE t.project_id = $1
       GROUP BY t.id, t.kind`,
      [pid]
    );

    const versionsRes = await client.query(
      `SELECT v.id, v.milestone_id, m.name AS milestone_name, m.deliverable_kind, v.deliverable_id, v.number,
              v.visibility, v.proxy_status, v.source_fps, v.duration_seconds, v.created_at,
              u.name AS uploader_name, v.approved_at, au.name AS approved_by_name,
              (SELECT fa.filename FROM file_assets fa WHERE fa.version_id = v.id ORDER BY fa.created_at ASC LIMIT 1) AS filename,
              (SELECT COALESCE(SUM(fa.size_bytes), 0)::bigint FROM file_assets fa WHERE fa.version_id = v.id) AS size_bytes,
              (SELECT rj.id FROM rendition_jobs rj WHERE rj.version_id = v.id ORDER BY rj.created_at DESC LIMIT 1) AS rendition_job_id,
              (SELECT rj.error_message FROM rendition_jobs rj WHERE rj.version_id = v.id ORDER BY rj.created_at DESC LIMIT 1) AS error_message,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', va.id,
                  'ordinal', va.ordinal,
                  'filename', fa.filename,
                  'mime', fa.mime,
                  'previewUrl', '/api/versions/' || v.id || '/stream?assetId=' || va.id
                ) ORDER BY va.ordinal ASC)
                FROM version_assets va
                JOIN file_assets fa ON fa.id = va.file_asset_id
                WHERE va.version_id = v.id
              ), '[]'::json) AS assets
       FROM versions v
       LEFT JOIN milestones m ON m.id = v.milestone_id
       LEFT JOIN users u ON u.id = v.uploaded_by
       LEFT JOIN users au ON au.id = v.approved_by
       WHERE v.project_id = $1
         ${ctx.side === "client" ? "AND v.visibility = 'shared' AND v.proxy_status = 'ready'" : ""}
       ORDER BY m.ordinal ASC NULLS LAST, v.number ASC NULLS LAST, v.created_at ASC`,
      [pid]
    );
    const versions = versionsRes.rows.map((v) => ({
      ...v,
      deliverable_kind: v.deliverable_kind || "video",
      streamUrl: `/api/versions/${encodeURIComponent(v.id)}/stream`,
    }));

    const commentsRes = await client.query(
      `SELECT c.id, c.version_id, c.parent_comment_id, c.author_id, u.name AS author_name, c.audience,
              c.asset_id, c.anchor_type, c.frame, c.fps, c.x_pct, c.y_pct, c.body, c.status, c.conflict_flagged,
              c.revision, c.resolved_at, ru.name AS resolved_by_name, c.created_at
       FROM comments c
       JOIN users u ON u.id = c.author_id
       LEFT JOIN users ru ON ru.id = c.resolved_by
       JOIN versions v ON v.id = c.version_id
       WHERE c.project_id = $1
         ${ctx.side === "client" ? "AND c.audience = 'client' AND v.visibility = 'shared'" : ""}
       ORDER BY c.created_at ASC`,
      [pid]
    );

    const filesRes = await client.query(
      `SELECT f.id, f.section, f.category, f.visibility, f.filename, f.mime, f.size_bytes,
              f.status, f.created_at, u.name AS uploader_name
       FROM file_assets f
       LEFT JOIN users u ON u.id = f.uploaded_by
       WHERE f.project_id = $1
         AND f.version_id IS NULL
         ${ctx.side === "client" ? "AND f.visibility = 'client' AND f.section <> 'commercial'" : ""}
       ORDER BY f.created_at DESC`,
      [pid]
    );

    const dealNotesRes = can(ctx, "project.view_deal_notes")
      ? await client.query(
          `SELECT dn.id, dn.body, dn.created_at, u.name AS author_name
           FROM deal_notes dn
           LEFT JOIN users u ON u.id = dn.author_id
           WHERE dn.project_id = $1
           ORDER BY dn.created_at ASC`,
          [pid]
        )
      : { rows: [] };

    const crRes = await client.query<RawChangeRequestRow>(
      `SELECT id, project_id, type, description, amount_minor, currency, days_impact, status
       FROM change_requests WHERE project_id = $1 ORDER BY created_at ASC`,
      [pid]
    );

    const extraRoundsRes = await client.query(
      `SELECT COALESCE(SUM(delta), 0)::int AS extra FROM round_adjustments WHERE project_id = $1 AND delta > 0`,
      [pid]
    );
    const extraRoundsGranted = extraRoundsRes.rows[0]?.extra ?? 0;

    // Invoices & obligations
    const canSeeInvoices = isFinanceRole(ctx) || (ctx.side === "client" && projectRow.member_role === "client_owner");
    const invRes = canSeeInvoices
      ? await client.query(
          `SELECT i.id, i.number, i.label, i.obligation_id, i.currency, i.subtotal_minor, i.tax_minor, i.total_minor,
                  i.issue_date::text, i.due_date::text, i.status,
                  COALESCE((SELECT SUM(p.amount_minor)::bigint FROM payments p WHERE p.invoice_id = i.id), 0) AS paid_minor,
                  COALESCE((SELECT SUM(p.tds_minor)::bigint FROM payments p WHERE p.invoice_id = i.id), 0) AS tds_minor
           FROM invoices i
           WHERE i.project_id = $1
           ORDER BY i.issue_date ASC NULLS LAST, i.number ASC`,
          [pid]
        )
      : { rows: [] };

    const obsRes = isFinanceRole(ctx)
      ? await client.query(
          `SELECT id, label, percent, principal_minor, currency, trigger, status
           FROM obligations WHERE project_id = $1 ORDER BY id ASC`,
          [pid]
        )
      : { rows: [] };

    const activityRes = await client.query<RawActivityRow>(
      `SELECT ae.id, ae.verb, ae.object_type, ae.object_id, ae.visibility_scope, ae.data, ae.created_at,
              u.name AS actor_name
       FROM activity_events ae
       LEFT JOIN users u ON u.id = ae.actor_id
       WHERE ae.project_id = $1
       ORDER BY ae.created_at DESC LIMIT 50`,
      [pid]
    );
    const safeActivity = serializeActivityEvents(ctx, activityRes.rows);

    return {
      project: {
        ...projectProjectRow(ctx, projectRow),
        extraRoundsGranted,
      },
      extraRoundsGranted,
      milestones: milestonesRes.rows,
      threads: threadsRes.rows,
      versions,
      comments: commentsRes.rows,
      files: filesRes.rows,
      ...(can(ctx, "project.view_deal_notes") ? { dealNotes: dealNotesRes.rows } : {}),
      changeRequests: crRes.rows.map((cr) => projectChangeRequest(ctx, cr, projectRow.member_role)),
      ...(canSeeInvoices ? { invoices: invRes.rows } : {}),
      ...(isFinanceRole(ctx) ? { obligations: obsRes.rows } : {}),
      activity: safeActivity,
    };
  });

  if (!data) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(data);
}

const patchProspectSchema = z
  .object({
    name: z.string().trim().min(1).optional(),
    valueMinor: z.number().int().positive().optional(),
    currency: z.enum(["INR", "USD"]).optional(),
    quoteSentAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    stage: z.enum(["lead", "quoted", "won", "lost"]).optional(),
    poNumber: z.string().nullable().optional(),
    proofType: z.enum(["written", "call_only"]).optional(),
    callConfirmationNote: z.string().nullable().optional(),
  })
  .strict();

/**
 * Sales / Admin edits a prospect (name, value, currency, quote date) or marks it Won / Lost (P1 #15).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!can(ctx, "deal.create")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const raw = await request.json().catch(() => null);
  const parsed = patchProspectSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid prospect update" },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const pRes = await client.query(
      `SELECT id, code, previous_code, name, stage, value_minor, currency, quote_sent_at::text, po_number
       FROM projects WHERE (id = $1 OR code = $1 OR previous_code = $1) AND studio_id = $2 FOR UPDATE`,
      [projectId, ctx.studioId]
    );
    const proj = pRes.rows[0];
    if (!proj) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const resolvedProjectId: string = proj.id;
    if (!["lead", "quoted", "lost"].includes(proj.stage)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Only prospects (lead, quoted, or lost) can be updated through this endpoint." },
        { status: 409 }
      );
    }

    const nextName = input.name ?? proj.name;
    const nextValue = input.valueMinor ?? Number(proj.value_minor);
    const nextCurrency = input.currency ?? proj.currency;
    const nextQuoteSentAt = input.quoteSentAt !== undefined ? input.quoteSentAt : proj.quote_sent_at;
    const nextStage = input.stage ?? proj.stage;
    const nextPo = input.poNumber !== undefined ? input.poNumber : proj.po_number;
    const becomingWon = nextStage === "won" && proj.stage !== "won";

    // Round 10 #6c & Round 11 #4: Won prospects receive the next sequential XP-YYMM-NNN code & preserve previous_code for redirects
    let nextCode: string = proj.code;
    let nextPreviousCode: string | null = proj.previous_code ?? null;
    if (becomingWon && !String(proj.code).startsWith("XP-")) {
      nextPreviousCode = proj.previous_code ?? proj.code;
      const studioNow = getStudioNow();
      const ym = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "2-digit",
        month: "2-digit",
      })
        .format(studioNow)
        .replace("-", "");
      const prefix = `XP-${ym}-`;
      const seqRes = await client.query<{ code: string }>(
        `SELECT code FROM projects WHERE studio_id = $1 AND code LIKE $2`,
        [ctx.studioId, `${prefix}%`]
      );
      let maxSeq = 0;
      for (const r of seqRes.rows) {
        const tail = Number(r.code.slice(prefix.length));
        if (Number.isInteger(tail) && tail > maxSeq) maxSeq = tail;
      }
      nextCode = `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
    }

    await client.query(
      `UPDATE projects
       SET code = $1,
           previous_code = $2,
           name = $3,
           value_minor = $4,
           currency = $5,
           quote_sent_at = $6,
           stage = $7,
           po_number = $8,
           proof_on_file = CASE WHEN $9 THEN $10 ELSE proof_on_file END,
           proof_pending = CASE WHEN $9 THEN $11 ELSE proof_pending END,
           call_confirmation_note = COALESCE($12, call_confirmation_note),
           won_at = CASE WHEN $9 THEN $13::timestamptz ELSE won_at END
       WHERE id = $14`,
      [
        nextCode,
        nextPreviousCode,
        nextName,
        nextValue,
        nextCurrency,
        nextQuoteSentAt,
        nextStage,
        nextPo,
        becomingWon,
        input.proofType !== "call_only",
        input.proofType === "call_only",
        input.callConfirmationNote ?? null,
        nowIso,
        resolvedProjectId,
      ]
    );

    if (becomingWon) {
      // Ensure default deliverable and 50/50 payment obligations exist
      const delCnt = (await client.query(`SELECT COUNT(*)::int AS cnt FROM deliverables WHERE project_id = $1`, [resolvedProjectId])).rows[0].cnt;
      if (delCnt === 0) {
        await client.query(
          `INSERT INTO deliverables (id, studio_id, project_id, description, kind, scope_revision, formats, aspect_ratio, quantity)
           VALUES ($1,$2,$3,$4,'film',1,$5,'16:9',1)`,
          [`${nextCode}-d1`, ctx.studioId, resolvedProjectId, `${nextName} master`, ["MP4"]]
        );
      }
      const obCnt = (await client.query(`SELECT COUNT(*)::int AS cnt FROM obligations WHERE project_id = $1`, [resolvedProjectId])).rows[0].cnt;
      if (obCnt === 0) {
        const obs = splitObligations(nextValue, nextCurrency as "INR" | "USD", SCHEDULE_PRESETS["50/50"]);
        for (let i = 0; i < obs.length; i++) {
          const ob = obs[i];
          await client.query(
            `INSERT INTO obligations (id, studio_id, project_id, label, percent, principal_minor, currency, trigger, release_required, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unbilled')`,
            [`${nextCode}-i${i + 1}`, ctx.studioId, resolvedProjectId, ob.label, ob.percent, ob.principalMinor, ob.currency, ob.trigger, ob.releaseRequired]
          );
        }
      }
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: resolvedProjectId,
      actorId: ctx.userId,
      verb: becomingWon ? "deal.won" : nextStage === "lost" ? "deal.lost" : "prospect.updated",
      objectType: "project",
      objectId: resolvedProjectId,
      visibilityScope: "studio_production",
      data: {
        beforeStage: proj.stage,
        afterStage: nextStage,
        stage: nextStage,
        name: nextName,
        previousCode: proj.code,
        code: nextCode,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json({
      ok: true,
      project: { id: resolvedProjectId, code: nextCode, previousCode: nextPreviousCode, name: nextName, stage: nextStage, valueMinor: nextValue, currency: nextCurrency, quoteSentAt: nextQuoteSentAt },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not update prospect" }, { status: 400 });
  } finally {
    client.release();
  }
}
