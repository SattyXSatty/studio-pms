import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import {
  PROJECT_ADVANCE_STATUS_SQL,
  PROJECT_PAYMENT_STATUS_SQL,
  projectProjectRow,
  type RawProjectRow,
} from "@/lib/policy/projections";

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const stageFilter = url.searchParams.get("stage");

  const rows = await withAuthContext(ctx, async (client) => {
    const params: unknown[] = [ctx.userId];
    let stageClause = "";
    if (stageFilter) {
      params.push(stageFilter);
      stageClause = `AND p.stage = $2`;
    }

    const res = await client.query<RawProjectRow>(
      `SELECT
         p.id, p.code, p.name, p.client_company_id, cc.name AS client_name,
         cc.billing_contact_email, p.stage, p.campaign_key, p.value_minor, p.currency,
         p.schedule_label, p.included_rounds, p.contract_days, p.proof_on_file,
         p.po_number, p.quote_sent_at::text, p.won_at::text, so.name AS sales_owner_name,
         p.brief_locked_at::text, p.original_due_date::text,
         p.current_due_date::text, p.projected_finish::text,
         p.plan_exceeds_contract_days, p.milestone_template_id, p.project_type,
         pm.role AS member_role, pm.is_backup_approver,
         ${PROJECT_PAYMENT_STATUS_SQL},
         ${PROJECT_ADVANCE_STATUS_SQL},
         (SELECT COUNT(*)::int FROM rounds r WHERE r.project_id = p.id AND r.counted = true) AS rounds_used,
         (SELECT COALESCE(SUM(ra.delta), 0)::int FROM round_adjustments ra WHERE ra.project_id = p.id AND ra.delta > 0) AS extra_rounds_granted,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL AND m.status = 'done') AS milestones_done,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL) AS milestones_total,
         (SELECT COALESCE(SUM(ada.days_added), 0)::int FROM approved_date_adjustments ada WHERE ada.project_id = p.id) AS approved_extension_days
       FROM projects p
       JOIN client_companies cc ON cc.id = p.client_company_id
       LEFT JOIN users so ON so.id = p.sales_owner_id
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1 AND pm.status = 'active'
       WHERE 1=1 ${stageClause}
       ORDER BY p.code ASC`,
      params
    );
    return res.rows;
  });

  const projects = rows.map((row) => projectProjectRow(ctx, row));
  const counts = {
    total: projects.length,
    prospects: projects.filter((p) => ["lead", "quoted", "lost"].includes(String(p.stage))).length,
    readyToKickoff: projects.filter((p) => p.stage === "won").length,
    active: projects.filter((p) => ["kickoff", "in_production"].includes(String(p.stage))).length,
    delivered: projects.filter((p) => ["delivered", "closed"].includes(String(p.stage))).length,
  };

  return NextResponse.json({ projects, counts });
}
