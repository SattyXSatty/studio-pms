import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { PROJECT_PAYMENT_STATUS_SQL, projectProjectRow, type RawProjectRow } from "@/lib/policy/projections";

/**
 * Role-scoped search (PRD §10.6: side doors closed; P1 #17: identical row data as GET /api/projects).
 */
export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) {
    return NextResponse.json({ projects: [], comments: [] });
  }

  const pattern = `%${q}%`;
  const results = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query<RawProjectRow>(
      `SELECT
         p.id, p.code, p.name, p.client_company_id, cc.name AS client_name,
         cc.billing_contact_email, p.stage, p.campaign_key, p.value_minor, p.currency,
         p.schedule_label, p.included_rounds, p.contract_days, p.proof_on_file,
         p.po_number, p.quote_sent_at::text, p.brief_locked_at::text, p.original_due_date::text,
         p.current_due_date::text, p.projected_finish::text,
         pm.role AS member_role, pm.is_backup_approver,
         ${PROJECT_PAYMENT_STATUS_SQL},
         (SELECT COUNT(*)::int FROM rounds r WHERE r.project_id = p.id AND r.counted = true) AS rounds_used,
         (SELECT COALESCE(SUM(ra.delta), 0)::int FROM round_adjustments ra WHERE ra.project_id = p.id AND ra.delta > 0) AS extra_rounds_granted,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL AND m.status = 'done') AS milestones_done,
         (SELECT COUNT(*)::int FROM milestones m WHERE m.project_id = p.id AND m.archived_at IS NULL) AS milestones_total
       FROM projects p
       JOIN client_companies cc ON cc.id = p.client_company_id
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2 AND pm.status = 'active'
       WHERE p.name ILIKE $1 OR p.code ILIKE $1 OR cc.name ILIKE $1
       ORDER BY p.code ASC`,
      [pattern, ctx.userId]
    );

    const cRes = await client.query(
      `SELECT c.id, c.project_id, c.version_id, c.audience, c.body, c.status
       FROM comments c
       JOIN versions v ON v.id = c.version_id
       WHERE c.body ILIKE $1
         ${ctx.side === "client" ? "AND c.audience = 'client' AND v.visibility = 'shared'" : ""}
       ORDER BY c.created_at DESC LIMIT 25`,
      [pattern]
    );

    return {
      projects: pRes.rows.map((r) => projectProjectRow(ctx, r)),
      comments: cRes.rows,
    };
  });

  return NextResponse.json(results);
}
