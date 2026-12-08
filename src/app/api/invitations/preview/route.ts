import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminPool } from "@/db";
import { getStudioNow } from "@/lib/clock";

function hashInviteToken(raw: string): string {
  const secret = process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars";
  return crypto.createHmac("sha256", `${secret}:invite`).update(raw).digest("hex");
}

/**
 * Non-consuming preview of an invitation token so /invite can show the project name
 * and company name before acceptance, or clearly indicate expired/revoked links (P2).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawToken = url.searchParams.get("token") || "";
  if (!rawToken) {
    return NextResponse.json({ valid: false, reason: "Missing invitation link." }, { status: 400 });
  }

  const tokenHash = hashInviteToken(rawToken);
  const now = getStudioNow();
  const pool = getAdminPool();
  const res = await pool.query(
    `SELECT i.side, i.roles, i.expires_at, i.accepted_at, i.revoked_at,
            p.code AS project_code, p.name AS project_name,
            cc.name AS company_name, s.name AS studio_name
     FROM invitations i
     LEFT JOIN projects p ON p.id = i.project_id
     LEFT JOIN client_companies cc ON cc.id = i.client_company_id
     JOIN studios s ON s.id = i.studio_id
     WHERE i.token_hash = $1`,
    [tokenHash]
  );

  const inv = res.rows[0];
  if (!inv) {
    return NextResponse.json({ valid: false, reason: "This invitation link is invalid." }, { status: 404 });
  }
  if (inv.revoked_at) {
    return NextResponse.json({ valid: false, reason: "This invitation has been revoked." }, { status: 410 });
  }
  if (inv.accepted_at) {
    return NextResponse.json({ valid: false, reason: "This invitation has already been accepted." }, { status: 410 });
  }
  if (new Date(inv.expires_at).getTime() <= now.getTime()) {
    return NextResponse.json({ valid: false, reason: "This invitation link has expired." }, { status: 410 });
  }

  return NextResponse.json({
    valid: true,
    side: inv.side,
    roles: inv.roles,
    projectCode: inv.project_code,
    projectName: inv.project_name,
    companyName: inv.company_name || inv.studio_name,
    expiresAt: inv.expires_at,
  });
}
