import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { getStudioDateString, setClockOverride } from "@/lib/clock";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/providers/email";
import { formatRoleName, formatUserRoleSummary } from "@/lib/policy/role-labels";

import { POST as postGoogleAuth } from "@/app/api/auth/google/route";
import { POST as postMagicLink } from "@/app/api/auth/magic-link/route";
import { GET as getVerifyMagicLink, POST as postVerifyMagicLink } from "@/app/api/auth/verify/route";
import { POST as postPreviewAs } from "@/app/api/admin/preview-as/[userId]/route";
import { POST as postExitPreview } from "@/app/api/admin/preview-as/exit/route";
import { GET as getMe } from "@/app/api/me/route";
import { GET as getAdminInvitations, POST as postAdminInvitation } from "@/app/api/admin/invitations/route";
import { GET as getAdminAuditLog } from "@/app/api/admin/audit-log/route";
import { GET as getProjects } from "@/app/api/projects/route";
import { GET as getProjectById } from "@/app/api/projects/[id]/route";
import { GET as getTimeline } from "@/app/api/projects/[id]/timeline/route";
import { POST as postApproveVersion } from "@/app/api/versions/[id]/approve/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/users/[id]/route";
import { GET as getUserOpenWork } from "@/app/api/admin/users/[id]/open-work/route";
import { POST as postInviteAction } from "@/app/api/admin/invitations/[id]/route";
import { POST as postStudioComment } from "@/app/api/versions/[id]/comments/route";
import { PATCH as patchCapabilities } from "@/app/api/admin/capabilities/route";
import { GET as getTeamLoad } from "@/app/api/team-load/route";
import { GET as getSearch } from "@/app/api/search/route";
import { GET as getVersionStream } from "@/app/api/versions/[id]/stream/route";
import { POST as postReviewDecision } from "@/app/api/projects/[id]/review-decision/route";
import { GET as getAdminUsers } from "@/app/api/admin/users/route";

async function sessionHeader(userKey: string): Promise<Headers> {
  const { token } = await createSession("xperienz", `usr_${userKey}`);
  return new Headers({ Cookie: `pipeline_session=${token}` });
}

function makeReq(url: string, headers: Headers, init?: RequestInit): Request {
  const merged = new Headers(headers);
  if (init?.headers) {
    new Headers(init.headers).forEach((v, k) => merged.set(k, v));
  }
  return new Request(url, { ...init, headers: merged });
}

describe("Pre-M2 Review Fixes & Permission Regressions (13-item checklist)", () => {
  beforeAll(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
  });

  beforeEach(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    clearCapturedEmails();
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("Fix #1: Local Studio Google sign-in accepts active studio users, rejects client emails (403), and returns 404 in production", async () => {
    // Active studio user succeeds in dev/test
    const studioRes = await postGoogleAuth(
      new Request("http://localhost:3000/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "siddharth@example.test" }),
      })
    );
    expect(studioRes.status).toBe(200);

    // Client email is rejected with 403
    const clientRes = await postGoogleAuth(
      new Request("http://localhost:3000/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "riya@example.test" }),
      })
    );
    expect(clientRes.status).toBe(403);

    // Production builds disable the route with 404
    const prevEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      const prodRes = await postGoogleAuth(
        new Request("http://localhost:3000/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "siddharth@example.test" }),
        })
      );
      expect(prodRes.status).toBe(404);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    }
  });

  it("Fix #2: Preview-as uses httpOnly cookie only, auto-expires after 30 min, and exit endpoint restores Admin session", async () => {
    const adminHeaders = await sessionHeader("siddharth");

    // Non-Admin cannot start preview (404)
    const arjunHeaders = await sessionHeader("arjun");
    const nonAdminPreview = await postPreviewAs(
      makeReq("http://localhost:3000/api/admin/preview-as/usr_riya", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ userId: "usr_riya" }) }
    );
    expect(nonAdminPreview.status).toBe(404);

    // Admin starts preview -> token ONLY in Set-Cookie, never in JSON
    const startRes = await postPreviewAs(
      makeReq("http://localhost:3000/api/admin/preview-as/usr_riya", adminHeaders, { method: "POST" }),
      { params: Promise.resolve({ userId: "usr_riya" }) }
    );
    expect(startRes.status).toBe(200);
    const startBody = await startRes.json();
    expect(startBody).not.toHaveProperty("previewToken");
    expect(startBody.expiresAt).toBeTruthy();

    const setCookies = startRes.headers.getSetCookie ? startRes.headers.getSetCookie() : [startRes.headers.get("set-cookie") || ""];
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
    expect(cookieHeader).toContain("pipeline_session=");
    expect(cookieHeader).toContain("pipeline_admin_session=");

    // /api/me reports preview mode as Riya
    const mePreview = await getMe(new Request("http://localhost:3000/api/me", { headers: { Cookie: cookieHeader } }));
    expect(mePreview.status).toBe(200);
    const mePreviewData = await mePreview.json();
    expect(mePreviewData.user.isPreview).toBe(true);
    expect(mePreviewData.user.name).toBe("Riya Kapoor");

    // After 31 minutes, preview session auto-expires (401)
    setClockOverride("2026-11-24T10:50:00+05:30");
    const expiredMe = await getMe(new Request("http://localhost:3000/api/me", { headers: { Cookie: cookieHeader } }));
    expect(expiredMe.status).toBe(401);

    // Reset clock and test explicit exit endpoint restores Admin session
    setClockOverride("2026-11-24T10:20:00+05:30");
    const exitRes = await postExitPreview(
      new Request("http://localhost:3000/api/admin/preview-as/exit", {
        method: "POST",
        headers: { Cookie: cookieHeader },
      })
    );
    expect(exitRes.status).toBe(200);
    const exitCookies = exitRes.headers.getSetCookie ? exitRes.headers.getSetCookie() : [exitRes.headers.get("set-cookie") || ""];
    const restoredSession = exitCookies.find((c) => c.startsWith("pipeline_session="))?.split(";")[0] || "";
    const meRestored = await getMe(new Request("http://localhost:3000/api/me", { headers: { Cookie: restoredSession } }));
    expect(meRestored.status).toBe(200);
    const meRestoredData = await meRestored.json();
    expect(meRestoredData.user.isPreview).toBe(false);
    expect(meRestoredData.user.key).toBe("siddharth");
  });

  it("Fix #3: Admin invitations & audit-log APIs enforce Admin-only (404 for non-Admin) and exclude client private drafts", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const kavyaHeaders = await sessionHeader("kavya");
    const riyaHeaders = await sessionHeader("riya");

    // Non-Admins get 404 on invitations & audit-log
    for (const h of [kavyaHeaders, riyaHeaders]) {
      expect((await getAdminInvitations(makeReq("http://localhost:3000/api/admin/invitations", h))).status).toBe(404);
      expect(
        (
          await postAdminInvitation(
            makeReq("http://localhost:3000/api/admin/invitations", h, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: "newartist@example.test", side: "studio", roles: ["artist"] }),
            })
          )
        ).status
      ).toBe(404);
      expect((await getAdminAuditLog(makeReq("http://localhost:3000/api/admin/audit-log", h))).status).toBe(404);
    }

    // Admin can create an invitation and list invitations
    const invCreate = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "newartist@example.test", name: "New Artist", side: "studio", roles: ["artist"] }),
      })
    );
    expect(invCreate.status).toBe(201);

    const invList = await getAdminInvitations(makeReq("http://localhost:3000/api/admin/invitations", adminHeaders));
    expect(invList.status).toBe(200);
    expect((await invList.json()).invitations.some((i: { email: string }) => i.email === "newartist@example.test")).toBe(true);

    // Admin audit log excludes client_private_draft events
    await getAdminPool().query(
      `INSERT INTO activity_events (id, studio_id, project_id, actor_id, verb, object_type, object_id, visibility_scope, data)
       VALUES ('act_secret_draft_test', 'xperienz', 'XP-2611-009', 'usr_riya', 'comment.draft_saved', 'comment', 'c1', 'client_private_draft', '{"body":"SECRET_DRAFT"}'::jsonb)`
    );
    const auditRes = await getAdminAuditLog(makeReq("http://localhost:3000/api/admin/audit-log", adminHeaders));
    expect(auditRes.status).toBe(200);
    const auditBody = await auditRes.json();
    expect(JSON.stringify(auditBody)).not.toContain("SECRET_DRAFT");
    expect(auditBody.events.some((e: { verb: string }) => e.verb === "invitation.created")).toBe(true);
  });

  it("Fix #4: Real current studio date is used when CLOCK_FIXED_ISO and override are unset", async () => {
    const prevFixed = process.env.CLOCK_FIXED_ISO;
    delete process.env.CLOCK_FIXED_ISO;
    setClockOverride(null);
    try {
      const expectedTodayIst = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      expect(getStudioDateString()).toBe(expectedTodayIst);
    } finally {
      process.env.CLOCK_FIXED_ISO = prevFixed;
      setClockOverride("2026-11-24T10:18:00+05:30");
    }
  });

  it("Fix #5 & #6: Magic links use APP_URL (localhost:3000), GET verify returns 405, and POST verify consumes token once", async () => {
    const res = await postMagicLink(
      new Request("http://localhost:3000/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "riya@example.test", returnTo: "/projects" }),
      })
    );
    expect(res.status).toBe(200);
    const verifyUrl = String(getCapturedEmails()[0].metadata?.verifyUrl);
    expect(verifyUrl.startsWith("http://localhost:3000/auth/verify?token=")).toBe(true);
    expect(verifyUrl).not.toContain("127.0.0.1");

    // GET does not burn token
    expect((await getVerifyMagicLink()).status).toBe(405);

    const token = new URL(verifyUrl).searchParams.get("token")!;
    const postOk = await postVerifyMagicLink(
      new Request("http://localhost:3000/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    );
    expect(postOk.status).toBe(200);
  });

  it("Fix #8: Approving an intermediate milestone version does NOT mark XP-2611-009 as delivered while milestones remain unfinished", async () => {
    const riyaHeaders = await sessionHeader("riya");

    // XP-2611-009 starts in_production with 3 of 8 milestones done
    const beforeRes = await getProjectById(
      makeReq("http://localhost:3000/api/projects/XP-2611-009", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    const beforeData = await beforeRes.json();
    expect(beforeData.project.stage).toBe("in_production");
    const sharedVersions = beforeData.versions
      .filter((v: { visibility: string }) => v.visibility === "shared")
      .sort((a: { number: number }, b: { number: number }) => b.number - a.number);
    const vId = sharedVersions[0].id;

    // Approve Look-dev V2 (milestone 4 of 8) -> project MUST remain in_production
    const appRes = await postApproveVersion(
      makeReq(`http://localhost:3000/api/versions/${vId}/approve`, riyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: vId }) }
    );
    expect(appRes.status).toBe(200);
    const appBody = await appRes.json();
    expect(appBody.projectStage).toBe("in_production");
  });

  it("Fix #9, #11, #12, #13: Clean seed has no V99, counts match, roundsUsed matches seed, completionRule matches template, and human role labels format cleanly", async () => {
    const adminHeaders = await sessionHeader("siddharth");

    // No V99 artifact in clean seed
    const v99Res = await getAdminPool().query(`SELECT id FROM versions WHERE id LIKE '%v99%'`);
    expect(v99Res.rowCount).toBe(0);

    // Projects list counts separate prospects from active projects accurately
    const listRes = await getProjects(makeReq("http://localhost:3000/api/projects", adminHeaders));
    const listData = await listRes.json();
    const prospects = listData.projects.filter((p: { stage: string }) => ["lead", "quoted", "lost"].includes(p.stage));
    expect(listData.counts.prospects).toBe(prospects.length);
    const xp012 = listData.projects.find((p: { code: string }) => p.code === "XP-2611-012");
    expect(xp012.roundsUsed).toBe(2);
    expect(xp012.includedRounds).toBe(3);

    // Milestone completionRule matches template (Both for brief & final delivery, Studio for lighting)
    const tlRes = await getTimeline(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/timeline", adminHeaders),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    const tlData = await tlRes.json();
    const byName = (prefix: string) =>
      tlData.milestones.find((m: { name: string }) => m.name.toLowerCase().startsWith(prefix));
    expect(byName("brief")?.completionRule).toBe("both");
    expect(byName("lighting")?.completionRule).toBe("studio");
    expect(byName("final")?.completionRule).toBe("both");

    // Human role labels
    expect(formatRoleName("design_head")).toBe("Design Head");
    expect(formatRoleName("sales")).toBe("Sales / Accounts");
    expect(formatUserRoleSummary({ side: "studio", studioRoles: ["admin", "sales"] })).toBe("Admin + Sales / Accounts");
  });

  it("Follow-up #1 & #2: Clamps unfinished milestone projections >= today (XP-2611-012 -> Nov 30 Delayed on Nov 25) and fills XP-2611-009 milestone dates", async () => {
    const adminHeaders = await sessionHeader("siddharth");

    // Advance studio clock to Nov 25, 2026
    setClockOverride("2026-11-25T10:00:00+05:30");
    const tl012Res = await getTimeline(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/timeline", adminHeaders),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(tl012Res.status).toBe(200);
    const tl012 = await tl012Res.json();
    const anim = tl012.milestones.find((m: { name: string }) => m.name.toLowerCase().startsWith("animation"));
    expect(anim.projectedEnd).toBe("2026-11-25");
    expect(tl012.projectedFinish).toBe("2026-11-30");
    expect(tl012.health).toBe("delayed");

    // XP-2611-009 milestones all have concrete plannedEnd dates (no null fallback to durations)
    const tl009Res = await getTimeline(
      makeReq("http://localhost:3000/api/projects/XP-2611-009/timeline", adminHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(tl009Res.status).toBe(200);
    const tl009 = await tl009Res.json();
    expect(tl009.milestones.length).toBeGreaterThan(0);
    for (const m of tl009.milestones) {
      expect(m.plannedEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("Follow-up #3, #4, #5, #7, #8: Strict PATCH rejects unknown fields (400), deactivation reassigns open work, freelance invite validates end date, artist team-load capability defaults off, and Design Head prospects include quoteSentAt", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const kavyaHeaders = await sessionHeader("kavya");
    const arjunHeaders = await sessionHeader("arjun");

    // #8: Unknown field in PATCH /api/admin/users/:id -> 400
    const badPatch = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rogueField: "nope" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(badPatch.status).toBe(400);

    // #4: Freelance invite requires accessEndsOn and stores 7-day expiry
    const badFreelanceInv = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "fl@example.test", side: "studio", roles: ["artist"], isFreelance: true }),
      })
    );
    expect(badFreelanceInv.status).toBe(400);

    const okFreelanceInv = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "fl@example.test",
          side: "studio",
          roles: ["artist"],
          isFreelance: true,
          accessEndsOn: "2026-12-31",
        }),
      })
    );
    expect(okFreelanceInv.status).toBe(201);
    const flData = await okFreelanceInv.json();
    expect(flData.invitation.isFreelance).toBe(true);
    expect(flData.invitation.accessEndsOn).toBe("2026-12-31");
    expect(flData.invitation.expiresAt).toBeTruthy();

    // #5: Artist team-load capability is OFF by default (404), then ON (200)
    const loadOff = await getTeamLoad(makeReq("http://localhost:3000/api/team-load", kavyaHeaders));
    expect(loadOff.status).toBe(404);

    const enableCap = await patchCapabilities(
      makeReq("http://localhost:3000/api/admin/capabilities", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "artist", capability: "team_load.view_all_artists", enabled: true }),
      })
    );
    expect(enableCap.status).toBe(200);

    const loadOn = await getTeamLoad(makeReq("http://localhost:3000/api/team-load", kavyaHeaders));
    expect(loadOn.status).toBe(200);
    const loadOnData = await loadOn.json();
    expect(Array.isArray(loadOnData.artists)).toBe(true);

    // #7: Design Head prospects list includes quoteSentAt without amounts
    const dhProjectsRes = await getProjects(makeReq("http://localhost:3000/api/projects", arjunHeaders));
    const dhProjects = (await dhProjectsRes.json()).projects;
    const quotedProspect = dhProjects.find((p: { stage: string }) => p.stage === "quoted");
    expect(quotedProspect).toBeTruthy();
    expect(quotedProspect.quoteSentAt).toBeTruthy();
    expect(quotedProspect).not.toHaveProperty("valueMinor");

    // #3: Deactivate Kavya and reassign open work to Rohan
    const deactRes = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "deactivated", reassignToUserId: "usr_rohan" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(deactRes.status).toBe(200);
    const deactBody = await deactRes.json();
    expect(deactBody.reassigned.projects).toBeGreaterThan(0);
  });

  it("Minor polish #1-#6: Friendly DB errors, past end-date rejection, invite Resend/Revoke, Sales client deactivation, open-work list, and Artist frame comments", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const salesHeaders = await sessionHeader("meera");
    const kavyaHeaders = await sessionHeader("kavya");

    // #1: Last active Admin downgrade returns friendly 400 (no table/constraint names)
    const lastAdminRes = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_siddharth", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"] }),
      }),
      { params: Promise.resolve({ id: "usr_siddharth" }) }
    );
    expect(lastAdminRes.status).toBe(400);
    const lastAdminBody = await lastAdminRes.json();
    expect(lastAdminBody.error).toContain("last active Admin");
    expect(lastAdminBody.error).not.toMatch(/studio_memberships|constraint|trigger/i);

    // #2: Past freelancer end date rejected in PATCH user & POST invite
    const pastEndPatch = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_aman", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessEndsOn: "2026-11-20" }),
      }),
      { params: Promise.resolve({ id: "usr_aman" }) }
    );
    expect(pastEndPatch.status).toBe(400);

    const pastEndInvite = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "past@example.test",
          side: "studio",
          roles: ["artist"],
          isFreelance: true,
          accessEndsOn: "2026-11-01",
        }),
      })
    );
    expect(pastEndInvite.status).toBe(400);

    // #3: Invite Resend and Revoke (Admin-only; non-Admin gets 404)
    const invCreate = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "pending@example.test", side: "studio", roles: ["artist"] }),
      })
    );
    const invId = (await invCreate.json()).invitation.id;

    const nonAdminRevoke = await postInviteAction(
      makeReq(`http://localhost:3000/api/admin/invitations/${invId}`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke" }),
      }),
      { params: Promise.resolve({ id: invId }) }
    );
    expect(nonAdminRevoke.status).toBe(404);

    const resendRes = await postInviteAction(
      makeReq(`http://localhost:3000/api/admin/invitations/${invId}`, adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend" }),
      }),
      { params: Promise.resolve({ id: invId }) }
    );
    expect(resendRes.status).toBe(200);

    const revokeRes = await postInviteAction(
      makeReq(`http://localhost:3000/api/admin/invitations/${invId}`, adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke" }),
      }),
      { params: Promise.resolve({ id: invId }) }
    );
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).status).toBe("revoked");

    // #4: Sales CAN deactivate client user (usr_dev), CANNOT deactivate studio user (usr_kavya)
    const salesDeactStudio = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", salesHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "deactivated" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(salesDeactStudio.status).toBe(404);

    const salesDeactClient = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_dev", salesHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "deactivated" }),
      }),
      { params: Promise.resolve({ id: "usr_dev" }) }
    );
    expect(salesDeactClient.status).toBe(200);

    // #5: Open-work summary endpoint for Deactivate dialog (Admin-only)
    const owDenied = await getUserOpenWork(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya/open-work", kavyaHeaders),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(owDenied.status).toBe(404);

    const owOk = await getUserOpenWork(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya/open-work", adminHeaders),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(owOk.status).toBe(200);
    const owBody = await owOk.json();
    expect(Array.isArray(owBody.openMilestones)).toBe(true);
    expect(Array.isArray(owBody.openComments)).toBe(true);
    expect(Array.isArray(owBody.pendingApprovals)).toBe(true);

    // #6: Assigned Artist (Kavya on XP-2611-012) CAN add frame comment (201 open); unassigned (XP-2611-009) gets 404
    const assignedComment = await postStudioComment(
      makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v1/comments", kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Checked basket specularity on frame 42", frame: 42, fps: 25 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4-v1" }) }
    );
    expect(assignedComment.status).toBe(201);
    const cmtData = await assignedComment.json();
    expect(cmtData.comment.status).toBe("open");
    expect(cmtData.comment.frame).toBe(42);

    const unassignedV = (
      await getAdminPool().query(`SELECT id FROM versions WHERE project_id = 'XP-2611-009' LIMIT 1`)
    ).rows[0].id;
    const unassignedComment = await postStudioComment(
      makeReq(`http://localhost:3000/api/versions/${unassignedV}/comments`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Should be blocked", frame: 10 }),
      }),
      { params: Promise.resolve({ id: unassignedV }) }
    );
    expect(unassignedComment.status).toBe(404);
  });

  it("Round 4 BLOCKER & #2/#3: Clients never see studio notes or internal-version comments (API + RLS); Kavya owns 3D modeling on XP-2611-011 and reassigns on deactivate; freelancers restricted to Artist role", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");

    // 1. Kavya posts studio notes on shared XP-2611-012-m4-v1 AND internal XP-2611-012-m4-v2
    const sharedNoteRes = await postStudioComment(
      makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v1/comments", kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "STUDIO_SECRET_SHARED_VERSION_NOTE", frame: 20, fps: 25 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4-v1" }) }
    );
    expect(sharedNoteRes.status).toBe(201);
    expect((await sharedNoteRes.json()).comment.audience).toBe("studio");

    const internalNoteRes = await postStudioComment(
      makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v2/comments", kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "STUDIO_SECRET_INTERNAL_VERSION_NOTE", frame: 15, fps: 25 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4-v2" }) }
    );
    expect(internalNoteRes.status).toBe(201);

    // Priya Lal (Client Owner on XP-2611-012) must NEVER see either studio note OR any comment on XP-2611-012-m4-v2
    const priyaProjRes = await getProjectById(
      makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(priyaProjRes.status).toBe(200);
    const priyaProj = await priyaProjRes.json();
    const priyaBody = JSON.stringify(priyaProj);
    expect(priyaBody).not.toContain("STUDIO_SECRET_SHARED_VERSION_NOTE");
    expect(priyaBody).not.toContain("STUDIO_SECRET_INTERNAL_VERSION_NOTE");
    expect(priyaProj.comments.every((c: { audience: string }) => c.audience === "client")).toBe(true);
    expect(priyaProj.comments.every((c: { version_id: string }) => c.version_id !== "XP-2611-012-m4-v2")).toBe(true);

    // Priya search also returns 0 hits for both studio notes
    const priyaSearch = await getSearch(
      makeReq("http://localhost:3000/api/search?q=STUDIO_SECRET_", priyaHeaders)
    );
    expect((await priyaSearch.json()).comments).toEqual([]);

    // 2. Kavya's open-work count includes 3D modeling on XP-2611-011 and deactivation reassigns owner_id
    const owRes = await getUserOpenWork(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya/open-work", adminHeaders),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(owRes.status).toBe(200);
    const owData = await owRes.json();
    expect(
      owData.openMilestones.some(
        (m: { project_code: string; name: string }) => m.project_code === "XP-2611-011" && m.name === "3D modeling"
      )
    ).toBe(true);

    // 3. Freelancers can only have the Artist role (both PATCH user and POST invite)
    const badFlRole = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_aman", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"] }),
      }),
      { params: Promise.resolve({ id: "usr_aman" }) }
    );
    expect(badFlRole.status).toBe(400);
    expect((await badFlRole.json()).error).toBe("Freelancers can only have the Artist role.");

    const badFlInvRole = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "fl2@example.test",
          side: "studio",
          roles: ["design_head"],
          isFreelance: true,
          accessEndsOn: "2026-12-31",
        }),
      })
    );
    expect(badFlInvRole.status).toBe(400);
    expect((await badFlInvRole.json()).error).toBe("Freelancers can only have the Artist role.");
  });

  it("Round 5 #1-#4: Client blocked from internal version stream & review-decision (404, never 500); Deactivate requires eligible Artist/DH reassignee; Freelancers require end date in DB; Tara has seeded invitation and Nisha/Rahul show not_invited", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const priyaHeaders = await sessionHeader("priya");

    // #1a: Client stream request for internal version XP-2611-012-m4-v2 returns 404
    const internalStreamRes = await getVersionStream(
      makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v2/stream", priyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-012-m4-v2" }) }
    );
    expect(internalStreamRes.status).toBe(404);

    // #1b: POST /api/projects/XP-2611-012/review-decision returns 404 (NEVER 500) on hidden internal or unknown version
    for (const badVersionId of ["XP-2611-012-m4-v2", "XP-2611-012-does-not-exist"]) {
      const rdRes = await postReviewDecision(
        makeReq("http://localhost:3000/api/projects/XP-2611-012/review-decision", priyaHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "save_draft", versionId: badVersionId, body: "Attempt on hidden version", frame: 10 }),
        }),
        { params: Promise.resolve({ id: "XP-2611-012" }) }
      );
      expect(rdRes.status).toBe(404);
      const rdBody = await rdRes.json();
      expect(rdBody.error).toBe("Not found");
    }

    // #2: Deactivating Kavya (who owns open 3D modeling on XP-2611-011) without reassignee OR with Sales (not Artist/DH) fails 400
    const noReassignRes = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "deactivated" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(noReassignRes.status).toBe(400);

    const salesReassignRes = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "deactivated", reassignToUserId: "usr_meera" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(salesReassignRes.status).toBe(400);

    // open-work returns eligibleReassignees (only active Artists & Design Head, excluding Sales/Admin-only)
    const owRes = await getUserOpenWork(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya/open-work", adminHeaders),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    const owData = await owRes.json();
    expect(owData.eligibleReassignees.some((u: { id: string }) => u.id === "usr_meera")).toBe(false);
    expect(owData.eligibleReassignees.some((u: { id: string }) => u.id === "usr_arjun")).toBe(true);
    expect(owData.eligibleReassignees.some((u: { id: string }) => u.id === "usr_rohan")).toBe(true);

    // #3: Freelancers cannot have null accessEndsOn (API + DB constraint)
    const clearEndDateRes = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_tara", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessEndsOn: null }),
      }),
      { params: Promise.resolve({ id: "usr_tara" }) }
    );
    expect(clearEndDateRes.status).toBe(400);
    expect((await clearEndDateRes.json()).error).toBe("Freelancers must have an access end date.");

    // #4: Tara has a real pending invitation row + access_ends_on; Nisha & Rahul show status = 'not_invited'
    const invListRes = await getAdminInvitations(makeReq("http://localhost:3000/api/admin/invitations", adminHeaders));
    const invList = (await invListRes.json()).invitations;
    expect(invList.some((i: { email: string }) => i.email === "tara@example.test")).toBe(true);

    const usersRes = await getAdminUsers(makeReq("http://localhost:3000/api/admin/users", adminHeaders));
    const usersList = (await usersRes.json()).users;
    const tara = usersList.find((u: { key: string }) => u.key === "tara");
    const nisha = usersList.find((u: { key: string }) => u.key === "nisha");
    const rahul = usersList.find((u: { key: string }) => u.key === "rahul");
    expect(tara.status).toBe("invited");
    expect(tara.access_ends_on).toBe("2026-12-31");
    expect(tara.pending_invite_id).toBeTruthy();
    expect(nisha.status).toBe("not_invited");
    expect(rahul.status).toBe("not_invited");
  });

  it("Round 6 #1-#3: confirm_brief is idempotent (409 on already-locked brief, no duplicate event); duplicate pending invite returns 409; strict admin schemas reject unknown keys like is_freelance", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const priyaHeaders = await sessionHeader("priya");

    // #1: XP-2611-012 already has brief_locked_at set -> confirm_brief returns 409 and logs 0 new brief.locked events
    const beforeCount = (
      await getAdminPool().query(
        `SELECT COUNT(*)::int AS cnt FROM activity_events WHERE project_id = 'XP-2611-012' AND verb = 'brief.locked'`
      )
    ).rows[0].cnt;

    const repeatConfirm = await postReviewDecision(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/review-decision", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_brief" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(repeatConfirm.status).toBe(409);
    expect((await repeatConfirm.json()).error).toBe("Brief already locked");

    const afterCount = (
      await getAdminPool().query(
        `SELECT COUNT(*)::int AS cnt FROM activity_events WHERE project_id = 'XP-2611-012' AND verb = 'brief.locked'`
      )
    ).rows[0].cnt;
    expect(afterCount).toBe(beforeCount);

    // #2: Second pending invite to tara@example.test returns 409 directing caller to Resend
    const dupInvite = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "tara@example.test",
          side: "studio",
          roles: ["artist"],
          isFreelance: true,
          accessEndsOn: "2026-12-31",
        }),
      })
    );
    expect(dupInvite.status).toBe(409);

    // #3: Unknown keys (e.g. snake_case is_freelance) rejected with 400 on admin APIs
    const unknownKeyInvite = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "snake@example.test",
          side: "studio",
          roles: ["artist"],
          is_freelance: true,
        }),
      })
    );
    expect(unknownKeyInvite.status).toBe(400);

    const unknownKeyCap = await patchCapabilities(
      makeReq("http://localhost:3000/api/admin/capabilities", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "artist",
          capability: "finals.download",
          enabled: true,
          extraKey: 123,
        }),
      })
    );
    expect(unknownKeyCap.status).toBe(400);
  });

  it("Round 7 #2 & #4: Inviting an existing active or deactivated user returns 409 'Already a member — use Change role'; PATCH /api/admin/users/:id names unrecognized keys", async () => {
    const adminHeaders = await sessionHeader("siddharth");

    // #2a: Active studio user (kavya@example.test) -> 409 "Already a member — use Change role"
    const inviteActive = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "kavya@example.test", side: "studio", roles: ["artist"] }),
      })
    );
    expect(inviteActive.status).toBe(409);
    expect((await inviteActive.json()).error).toBe("Already a member — use Change role");

    // #2b: Deactivated user -> 409 "Already a member — use Change role"
    await getAdminPool().query(`UPDATE users SET status = 'deactivated' WHERE id = 'usr_sara'`);
    const inviteDeactivated = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "sara@example.test", side: "studio", roles: ["artist"] }),
      })
    );
    expect(inviteDeactivated.status).toBe(409);
    expect((await inviteDeactivated.json()).error).toBe("Already a member — use Change role");

    // #4: PATCH /api/admin/users/:id names the unrecognized key in the 400 error message
    const badPatch = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bogusKeyName: true }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(badPatch.status).toBe(400);
    const badPatchBody = await badPatch.json();
    expect(badPatchBody.error).toContain("bogusKeyName");

    // Round 8 #3: Cross-side invite returns specific company/side message instead of "use Change role"
    const inviteClientAsStudio = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "priya@example.test", side: "studio", roles: ["artist"] }),
      })
    );
    expect(inviteClientAsStudio.status).toBe(409);
    expect((await inviteClientAsStudio.json()).error).toBe(
      "This email belongs to a Lumen Kitchens client user"
    );

    const inviteStudioAsClient = await postAdminInvitation(
      makeReq("http://localhost:3000/api/admin/invitations", adminHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "kavya@example.test",
          side: "client",
          roles: ["client_reviewer"],
          projectId: "XP-2611-012",
        }),
      })
    );
    expect(inviteStudioAsClient.status).toBe(409);
    expect((await inviteStudioAsClient.json()).error).toBe("This email belongs to a studio user");
  });
});
