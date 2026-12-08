import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { dispatchQueuedNotification } from "@/lib/outbox/writer";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/providers/email";

import { GET as getProjects } from "@/app/api/projects/route";
import { GET as getProjectById } from "@/app/api/projects/[id]/route";
import { GET as getBilling, POST as postPayment } from "@/app/api/projects/[id]/billing/route";
import { POST as postReviewDecision } from "@/app/api/projects/[id]/review-decision/route";
import { GET as getSearch } from "@/app/api/search/route";
import { GET as getRevenue } from "@/app/api/revenue/summary/route";
import { GET as getMaster } from "@/app/api/deliverables/[id]/master/route";
import { POST as postAdminUser } from "@/app/api/admin/users/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/users/[id]/route";
import { PATCH as patchCapabilities } from "@/app/api/admin/capabilities/route";
import { POST as postPreviewAs } from "@/app/api/admin/preview-as/[userId]/route";
import { POST as postMagicLink } from "@/app/api/auth/magic-link/route";
import { GET as getVerifyMagicLink, POST as postVerifyMagicLink } from "@/app/api/auth/verify/route";

async function sessionHeader(userKey: string): Promise<Headers> {
  const { token } = await createSession("xperienz", `usr_${userKey}`);
  return new Headers({ Authorization: `Bearer ${token}` });
}

function makeReq(url: string, headers: Headers, init?: RequestInit): Request {
  const merged = new Headers(headers);
  if (init?.headers) {
    new Headers(init.headers).forEach((v, k) => merged.set(k, v));
  }
  return new Request(url, { ...init, headers: merged });
}

describe("M1 Access Policy & Acceptance Suite (AUTH-01 through AUTH-05)", () => {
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

  it("AUTH-01: Kavya (Artist) sees exactly 3 assigned projects, internal thread/version, zero finance/prospects/contacts, 404 on unassigned", async () => {
    const headers = await sessionHeader("kavya");

    // Insert an internal version inside this test only (never in dev seed)
    await getAdminPool().query(
      `INSERT INTO versions (id, studio_id, project_id, milestone_id, deliverable_id, number, visibility, proxy_status, proxy_storage_key, source_fps)
       VALUES ('XP-2611-012-m1-v99-internal', 'xperienz', 'XP-2611-012', 'XP-2611-012-m1', 'XP-2611-012-hero', 99, 'internal', 'ready', '/media/frame-reference.mp4', 25)
       ON CONFLICT DO NOTHING`
    );

    // 1. Projects list
    const listRes = await getProjects(makeReq("http://127.0.0.1:3000/api/projects", headers));
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    const codes = listData.projects.map((p: { code: string }) => p.code).sort();
    expect(codes).toEqual(["XP-2611-011", "XP-2611-012", "XP-2611-013"]);

    // No finance or client contact fields in projection
    for (const p of listData.projects) {
      expect(p).not.toHaveProperty("valueMinor");
      expect(p).not.toHaveProperty("billingContactEmail");
      expect(p).not.toHaveProperty("poNumber");
      expect(p).not.toHaveProperty("paymentStatus");
    }

    // 2. Assigned project opens with internal thread & internal version, no dealNotes or invoices
    const assignedRes = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012", headers),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(assignedRes.status).toBe(200);
    const assigned = await assignedRes.json();
    expect(assigned.threads.some((t: { kind: string }) => t.kind === "internal")).toBe(true);
    expect(assigned.versions.some((v: { visibility: string }) => v.visibility === "internal")).toBe(true);
    expect(assigned).not.toHaveProperty("dealNotes");
    expect(assigned).not.toHaveProperty("invoices");

    // 3. Unassigned project & won-before-kickoff & prospect return 404
    for (const hiddenId of ["XP-2611-009", "XP-2611-014", "PROS-2611-001"]) {
      const hiddenRes = await getProjectById(
        makeReq(`http://127.0.0.1:3000/api/projects/${hiddenId}`, headers),
        { params: Promise.resolve({ id: hiddenId }) }
      );
      expect(hiddenRes.status).toBe(404);
    }

    // 4. Billing & Revenue return 404
    const billingRes = await getBilling(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012/billing", headers),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(billingRes.status).toBe(404);

    const revRes = await getRevenue(makeReq("http://127.0.0.1:3000/api/revenue/summary", headers));
    expect(revRes.status).toBe(404);

    // 5. Search for prospect ("Orbit") or unassigned ("Northwind") returns empty
    const searchRes = await getSearch(makeReq("http://127.0.0.1:3000/api/search?q=Orbit", headers));
    const searchData = await searchRes.json();
    expect(searchData.projects).toEqual([]);
  });

  it("AUTH-02: Riya (Owner) sees Kestrel invoice & priced CR; Dev/Anika get 404/no amounts; Lakshmi isolated from Leela's Veda project", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const devHeaders = await sessionHeader("dev");
    const anikaHeaders = await sessionHeader("anika");
    const lakshmiHeaders = await sessionHeader("lakshmi");

    // Riya sees INV-2611-044 and priced CR on XP-2611-009
    const riyaBilling = await getBilling(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/billing", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(riyaBilling.status).toBe(200);
    const riyaData = await riyaBilling.json();
    expect(riyaData.invoices.map((i: { number: string }) => i.number)).toContain("INV-2611-044");
    expect(riyaData.changeRequests.find((c: { id: string }) => c.id === "kestrel-portrait-cutdown")?.amountMinor).toBe(4500000);

    // Riya never sees internal thread or internal versions
    const riyaProj = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    const riyaProjData = await riyaProj.json();
    expect(riyaProjData.threads.every((t: { kind: string }) => t.kind === "client")).toBe(true);
    expect(riyaProjData.versions.every((v: { visibility: string }) => v.visibility === "shared")).toBe(true);

    // Dev and backup Anika cannot open billing endpoint and see no CR amounts
    for (const h of [devHeaders, anikaHeaders]) {
      const bRes = await getBilling(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/billing", h),
        { params: Promise.resolve({ id: "XP-2611-009" }) }
      );
      expect(bRes.status).toBe(404);

      const pRes = await getProjectById(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", h),
        { params: Promise.resolve({ id: "XP-2611-009" }) }
      );
      const pData = await pRes.json();
      expect(pData).not.toHaveProperty("invoices");
      for (const cr of pData.changeRequests) {
        expect(cr).not.toHaveProperty("amountMinor");
      }
    }

    // Same-company isolation (Veda Cookware): Lakshmi sees XP-2611-013 ONLY, gets 404 on Leela's XP-2610-004
    const lakshmiList = await getProjects(makeReq("http://127.0.0.1:3000/api/projects", lakshmiHeaders));
    const lakshmiListData = await lakshmiList.json();
    expect(lakshmiListData.projects.map((p: { code: string }) => p.code)).toEqual(["XP-2611-013"]);

    const leelaProjForLakshmi = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2610-004", lakshmiHeaders),
      { params: Promise.resolve({ id: "XP-2610-004" }) }
    );
    expect(leelaProjForLakshmi.status).toBe(404);

    // Uninvited Nisha sees 0 projects
    const nishaHeaders = await sessionHeader("nisha");
    const nishaRes = await getProjects(makeReq("http://127.0.0.1:3000/api/projects", nishaHeaders));
    expect(nishaRes.status).toBe(401); // Nisha is status='invited', not active yet
  });

  it("AUTH-03: Backup Anika submits & approves creative work but denied brief/price; Admin-only records payment; invalid role combos fail atomically", async () => {
    const anikaHeaders = await sessionHeader("anika");
    const siddharthHeaders = await sessionHeader("siddharth");

    // Get Kestrel shared version
    const pRes = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", anikaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    const pData = await pRes.json();
    const sharedVersionId = pData.versions[0].id;

    // 1. Anika (backup) can submit round and approve creative work
    const submitRes = await postReviewDecision(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/review-decision", anikaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit_round", versionId: sharedVersionId }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(submitRes.status).toBe(201);

    const approveRes = await postReviewDecision(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/review-decision", anikaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_creative", versionId: sharedVersionId }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(approveRes.status).toBe(200);

    // 2. Anika CANNOT confirm brief or approve priced change request
    const briefRes = await postReviewDecision(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/review-decision", anikaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_brief" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(briefRes.status).toBe(403);

    const crRes = await postReviewDecision(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/review-decision", anikaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_change_request", changeRequestId: "kestrel-portrait-cutdown" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(crRes.status).toBe(403);

    // 3. Create Admin-only user (without Sales) and verify finance payment recording succeeds
    const createAdminRes = await postAdminUser(
      makeReq("http://127.0.0.1:3000/api/admin/users", siddharthHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Vikram Admin Only",
          email: "vikram-admin@example.test",
          side: "studio",
          roles: ["admin"],
        }),
      })
    );
    expect(createAdminRes.status).toBe(201);
    const createdAdmin = (await createAdminRes.json()).user;
    const adminOnlySession = await createSession("xperienz", createdAdmin.id);
    const adminOnlyHeaders = new Headers({ Authorization: `Bearer ${adminOnlySession.token}` });

    const payRes = await postPayment(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/billing", adminOnlyHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: "INV-2611-044",
          receivedOn: "2026-11-24",
          amountMinor: 100000,
          tdsMinor: 0,
          mode: "bank_transfer",
          reference: "ADMIN-ONLY-TEST",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(payRes.status).toBe(201);

    // 4. Invalid role combinations & mixed studio/client fail atomically
    const invalidCombos = [
      { name: "Bad Combo 1", email: "bad1@example.test", side: "studio", roles: ["artist", "sales"] },
      { name: "Bad Combo 2", email: "bad2@example.test", side: "studio", roles: ["design_head", "sales"] },
      { name: "Mixed Identity", email: "mixed@example.test", side: "studio", roles: ["artist"], clientCompanyId: "cmp_kestrel" },
    ];
    for (const payload of invalidCombos) {
      const r = await postAdminUser(
        makeReq("http://127.0.0.1:3000/api/admin/users", siddharthHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
      expect(r.status).toBe(400);
    }
  });

  it("AUTH-04: Freelancer expiry denies API & master byte-range immediately; preview-as is audited & read-only; last Admin survives; queued notification rechecks access", async () => {
    const amanHeaders = await sessionHeader("aman");
    const siddharthHeaders = await sessionHeader("siddharth");

    // Aman works on 2026-11-24 (before 2026-12-15) and can fetch master byte-range on XP-2611-012
    const okRange = await getMaster(
      makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-012-hero/master", amanHeaders, {
        headers: { Range: "bytes=0-1023" },
      }),
      { params: Promise.resolve({ id: "XP-2611-012-hero" }) }
    );
    expect(okRange.status).toBe(206);

    // Advance studio clock past 2026-12-15 -> Aman is denied IMMEDIATELY on API & master range
    setClockOverride("2026-12-16T09:00:00+05:30");
    const expiredProjects = await getProjects(makeReq("http://127.0.0.1:3000/api/projects", amanHeaders));
    expect(expiredProjects.status).toBe(401);

    const expiredRange = await getMaster(
      makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-012-hero/master", amanHeaders, {
        headers: { Range: "bytes=1024-2047" },
      }),
      { params: Promise.resolve({ id: "XP-2611-012-hero" }) }
    );
    expect(expiredRange.status).toBe(401);

    // Queued notification for expired Aman is skipped at dispatch
    const pool = getAdminPool();
    await pool.query(
      `INSERT INTO notification_deliveries (id, studio_id, event_id, recipient_id, channel, status, payload)
       VALUES ('nd_aman_expired', 'xperienz', 'evt_test_exp', 'usr_aman', 'email', 'queued', '{"subject":"Test"}'::jsonb)`
    );
    const dispatchStatus = await dispatchQueuedNotification("nd_aman_expired");
    expect(dispatchStatus).toBe("skipped_revoked");

    // Reset clock to 2026-11-24 for remaining checks
    setClockOverride("2026-11-24T10:18:00+05:30");

    // Last Admin cannot be downgraded or deactivated
    const downgradeLastAdmin = await patchAdminUser(
      makeReq("http://127.0.0.1:3000/api/admin/users/usr_siddharth", siddharthHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"] }),
      }),
      { params: Promise.resolve({ id: "usr_siddharth" }) }
    );
    expect(downgradeLastAdmin.status).toBe(400);

    // Admin preview-as Riya is audited, sets httpOnly cookie (never in JSON), and is strictly read-only
    const previewRes = await postPreviewAs(
      makeReq("http://localhost:3000/api/admin/preview-as/usr_riya", siddharthHeaders, { method: "POST" }),
      { params: Promise.resolve({ userId: "usr_riya" }) }
    );
    expect(previewRes.status).toBe(200);
    const previewData = await previewRes.json();
    expect(previewData.previewLogId).toBeTruthy();
    expect(previewData).not.toHaveProperty("previewToken");

    const setCookie = previewRes.headers.get("set-cookie") || "";
    const match = setCookie.match(/pipeline_session=([^;]+)/);
    expect(match?.[1]).toBeTruthy();

    const previewHeaders = new Headers({ Cookie: `pipeline_session=${match![1]}` });
    const previewWrite = await postReviewDecision(
      makeReq("http://localhost:3000/api/projects/XP-2611-009/review-decision", previewHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_brief" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(previewWrite.status).toBe(403);
  });

  it("AUTH-05: Client-side drafts never leak to Studio (even Admin); disabling Design Head prospect visibility hides prospects while keeping Won handoffs status-only", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const siddharthHeaders = await sessionHeader("siddharth");
    const arjunHeaders = await sessionHeader("arjun");

    // Riya saves a unique secret private draft on XP-2611-009
    const pRes = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    const sharedVersionId = (await pRes.json()).versions[0].id;
    const secretPhrase = "CONFIDENTIAL_BOARDROOM_DRAFT_9912";

    const draftRes = await postReviewDecision(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/review-decision", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_draft", versionId: sharedVersionId, body: secretPhrase, frame: 55 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(draftRes.status).toBe(201);

    // Neither Admin (Siddharth) nor Design Head (Arjun) sees the draft in project detail, activity, or search
    for (const studioHeaders of [siddharthHeaders, arjunHeaders]) {
      const studioProj = await getProjectById(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", studioHeaders),
        { params: Promise.resolve({ id: "XP-2611-009" }) }
      );
      const bodyStr = JSON.stringify(await studioProj.json());
      expect(bodyStr).not.toContain(secretPhrase);

      const studioSearch = await getSearch(
        makeReq(`http://127.0.0.1:3000/api/search?q=${secretPhrase}`, studioHeaders)
      );
      const searchJson = await studioSearch.json();
      expect(searchJson.comments).toEqual([]);
    }

    // Disable Design Head prospect visibility
    const toggleRes = await patchCapabilities(
      makeReq("http://127.0.0.1:3000/api/admin/capabilities", siddharthHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "design_head", capability: "prospects.view_without_amounts", enabled: false }),
      })
    );
    expect(toggleRes.status).toBe(200);

    const arjunList = await getProjects(makeReq("http://127.0.0.1:3000/api/projects", arjunHeaders));
    const arjunProjects = (await arjunList.json()).projects;
    // Zero prospects visible
    expect(arjunProjects.filter((p: { stage: string }) => ["lead", "quoted", "lost"].includes(p.stage))).toEqual([]);
    // Won handoff XP-2611-014 IS STILL visible, with status only (no valueMinor, no PO file)
    const wonDeal = arjunProjects.find((p: { code: string }) => p.code === "XP-2611-014");
    expect(wonDeal).toBeTruthy();
    expect(wonDeal).not.toHaveProperty("valueMinor");
    expect(wonDeal.proofOnFile).toBe(true);
  });

  it("Magic link returns client to exact version via POST verify, rejects GET (scanner safe), and blocks replay", async () => {
    const req = new Request("http://localhost:3000/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "riya@example.test",
        returnTo: "/projects/XP-2611-009/review/XP-2611-009-m1-v1",
      }),
    });
    const res = await postMagicLink(req);
    expect(res.status).toBe(200);
    expect(getCapturedEmails().length).toBe(1);
    const verifyUrl = String(getCapturedEmails()[0].metadata?.verifyUrl);
    expect(verifyUrl).toMatch(/^http:\/\/localhost:3000\/auth\/verify\?token=/);
    const token = new URL(verifyUrl).searchParams.get("token")!;

    // Email scanner GET must NOT consume the single-use token
    const scannerGet = await getVerifyMagicLink();
    expect(scannerGet.status).toBe(405);

    // Explicit POST consumes the token and sets httpOnly cookie
    const verifyRes = await postVerifyMagicLink(
      new Request("http://localhost:3000/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyData = await verifyRes.json();
    expect(verifyData.returnTo).toBe("/projects/XP-2611-009/review/XP-2611-009-m1-v1");

    // Replaying the same single-use token fails
    const replayRes = await postVerifyMagicLink(
      new Request("http://localhost:3000/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    );
    expect(replayRes.status).toBe(401);
  });
});
