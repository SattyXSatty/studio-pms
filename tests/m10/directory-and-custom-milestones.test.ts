import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool, withAuthContext, type AuthContext } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/providers/email";

import { GET as getClients, POST as postClient } from "@/app/api/clients/route";
import { GET as getClientDetail, PATCH as patchClient } from "@/app/api/clients/[id]/route";
import { GET as getCompanyContacts, POST as postCompanyContact } from "@/app/api/clients/[id]/contacts/route";
import { PATCH as patchContact } from "@/app/api/contacts/[id]/route";
import { POST as postDeal } from "@/app/api/deals/route";
import { POST as postAccept } from "@/app/api/projects/[id]/accept/route";
import { POST as postAcceptInvite } from "@/app/api/invitations/accept/route";
import { GET as getProjectById } from "@/app/api/projects/[id]/route";
import { GET as getBrief, PATCH as patchBriefChecklist, POST as postRaiseBrief } from "@/app/api/projects/[id]/brief/route";
import { POST as postApproveDecide } from "@/app/api/approvals/[id]/decide/route";
import { POST as postOverride } from "@/app/api/projects/[id]/overrides/route";
import { GET as getTemplates, POST as postTemplate } from "@/app/api/milestone-templates/route";
import { PATCH as patchTemplate, DELETE as deleteTemplate } from "@/app/api/milestone-templates/[id]/route";
import { POST as postAddMilestone } from "@/app/api/projects/[id]/milestones/route";
import { POST as postReorderMilestones } from "@/app/api/projects/[id]/milestones/reorder/route";
import { PATCH as patchMilestone, DELETE as deleteMilestone } from "@/app/api/milestones/[id]/route";
import { POST as postDecideCr } from "@/app/api/change-requests/[id]/decide/route";
import { POST as postUploadVersion } from "@/app/api/milestones/[id]/versions/route";
import { POST as postProcessRendition } from "@/app/api/renditions/[id]/process/route";
import { POST as postShareVersion } from "@/app/api/versions/[id]/share/route";
import { GET as getVersionStream } from "@/app/api/versions/[id]/stream/route";
import { POST as postReviewDecision } from "@/app/api/projects/[id]/review-decision/route";
import { POST as postSubmitRound } from "@/app/api/versions/[id]/rounds/route";
import { POST as postApproveVersion } from "@/app/api/versions/[id]/approve/route";
import { GET as getTimeline } from "@/app/api/projects/[id]/timeline/route";
import { GET as getRevenueSummary } from "@/app/api/revenue/summary/route";
import { createWatermarkPngBuffer } from "@/lib/providers/watermark-png";
import { probeMediaDurationSeconds, transcodeWatermarkedStill } from "@/lib/providers/media";
import { getStorageRoot } from "@/lib/providers/storage";
import { evaluateAdminRouteAccess, evaluateRevenueRouteAccess } from "@/lib/policy/route-guards";
import { resolveAuthContextFromToken } from "@/lib/auth/session";
import { GET as getProjects } from "@/app/api/projects/route";
import { humanizeActivityVerb } from "@/lib/policy/human-copy";
import { runGoLiveBootstrap } from "../../scripts/go-live";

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

describe("M10 Client Directory & Custom Milestones Acceptance Suite", () => {
  beforeAll(() => {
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

  it("Check 1 & 2: Sales creates 'QA Client' with contact -> logs deal -> Design Head kicks off picking that contact -> API refuses another company's contact", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");

    // 1. Sales creates company "QA Client" with a contact
    const createCompRes = await postClient(
      makeReq("http://localhost:3000/api/clients", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "QA Client",
          billingName: "QA Client Private Limited",
          gstin: "27AABCQ1234K1Z5",
          billingAddress: "Bandra Kurla Complex, Mumbai",
          defaultCurrency: "INR",
          firstContact: {
            fullName: "Neha QA",
            email: "Neha.QA@example.test",
            phone: "+91-98111-22222",
            designation: "Head of Marketing",
            tags: ["client_owner", "billing_contact"],
          },
        }),
      })
    );
    expect(createCompRes.status).toBe(201);
    const created = await createCompRes.json();
    expect(created.company.name).toBe("QA Client");
    expect(created.contact.email).toBe("neha.qa@example.test");
    expect(created.contact.userId).toBeNull();

    // Case-insensitive duplicate company name rejected (409)
    const dupCompRes = await postClient(
      makeReq("http://localhost:3000/api/clients", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "qa client", defaultCurrency: "INR" }),
      })
    );
    expect(dupCompRes.status).toBe(409);

    // 2. Sales logs a confirmed deal selecting "QA Client"
    const dealRes = await postDeal(
      makeReq("http://localhost:3000/api/deals", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: "won",
          name: "QA Brand Launch Film",
          clientCompanyId: created.company.id,
          billingContactEmail: "neha.qa@example.test",
          valueMinor: 25000000,
          currency: "INR",
          contractDays: 10,
          deliverables: [{ description: "Hero film", kind: "film", aspectRatio: "16:9" }],
        }),
      })
    );
    expect(dealRes.status).toBe(201);
    const deal = await dealRes.json();
    const projectCode = deal.project.code;

    // 3. Kickoff contacts dropdown lists ONLY QA Client's active contacts
    const ctRes = await getCompanyContacts(
      makeReq(`http://localhost:3000/api/clients/${created.company.id}/contacts?status=active`, arjunHeaders),
      { params: Promise.resolve({ id: created.company.id }) }
    );
    expect(ctRes.status).toBe(200);
    const ctData = await ctRes.json();
    expect(ctData.contacts.map((c: { email: string }) => c.email)).toEqual(["neha.qa@example.test"]);

    // 4. API refuses inviting a contact from another company (e.g. Priya from Lumen Kitchens)
    const wrongCompanyRes = await postAccept(
      makeReq(`http://localhost:3000/api/projects/${projectCode}/accept`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artistUserIds: ["usr_rohan"],
          bookings: [],
          clientInvites: [{ name: "Priya Lal", email: "priya@example.test", role: "client_owner" }],
        }),
      }),
      { params: Promise.resolve({ id: projectCode }) }
    );
    expect(wrongCompanyRes.status).toBe(409);

    // 5. Design Head adds a second contact to QA Client from kickoff (logged in audit, billing_contact tag stripped)
    const dhAddCtRes = await postCompanyContact(
      makeReq(`http://localhost:3000/api/clients/${created.company.id}/contacts`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Vikram QA Reviewer",
          email: "vikram.qa@example.test",
          designation: "Brand Manager",
          tags: ["reviewer", "billing_contact"],
          projectId: projectCode,
        }),
      }),
      { params: Promise.resolve({ id: created.company.id }) }
    );
    expect(dhAddCtRes.status).toBe(201);
    const dhCt = (await dhAddCtRes.json()).contact;
    expect(dhCt.tags).toEqual(["reviewer"]); // billing_contact stripped for Design Head

    // 6. Design Head kicks off picking Neha QA as Owner and Vikram QA as Backup Reviewer -> invite sent & linked on accept
    clearCapturedEmails();
    const okKickoff = await postAccept(
      makeReq(`http://localhost:3000/api/projects/${projectCode}/accept`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          artistUserIds: ["usr_rohan"],
          bookings: [],
          clientInvites: [
            { contactId: created.contact.id, name: "Neha QA", email: "neha.qa@example.test", role: "client_owner" },
            { contactId: dhCt.id, name: "Vikram QA Reviewer", email: "vikram.qa@example.test", role: "client_reviewer", isBackupApprover: true },
          ],
        }),
      }),
      { params: Promise.resolve({ id: projectCode }) }
    );
    expect(okKickoff.status).toBe(200);
    const koBody = await okKickoff.json();
    const ownerInvite = koBody.invitations.find((i: { email: string }) => i.email === "neha.qa@example.test");
    expect(ownerInvite).toBeTruthy();
    expect(getCapturedEmails().some((e) => e.to === "neha.qa@example.test")).toBe(true);

    // Accept invite -> links client_contacts.user_id to the new active portal user
    const accRes = await postAcceptInvite(
      new Request("http://localhost:3000/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: ownerInvite.devInviteToken }),
      })
    );
    expect(accRes.status).toBe(200);
    const accBody = await accRes.json();

    const pool = getAdminPool();
    const linked = await pool.query(`SELECT user_id FROM client_contacts WHERE id = $1`, [created.contact.id]);
    expect(linked.rows[0].user_id).toBe(accBody.userId);
  });

  it("Check 3: Artists and client users get 404 on all client directory APIs & 0 rows via RLS; Design Head sees no billing details", async () => {
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");
    const riyaHeaders = await sessionHeader("riya");
    const lakshmiHeaders = await sessionHeader("lakshmi");
    const arjunHeaders = await sessionHeader("arjun");

    for (const h of [kavyaHeaders, priyaHeaders, riyaHeaders, lakshmiHeaders]) {
      expect((await getClients(makeReq("http://localhost:3000/api/clients", h))).status).toBe(404);
      expect(
        (await getClientDetail(makeReq("http://localhost:3000/api/clients/cmp_kestrel", h), {
          params: Promise.resolve({ id: "cmp_kestrel" }),
        })).status
      ).toBe(404);
      expect(
        (await getCompanyContacts(makeReq("http://localhost:3000/api/clients/cmp_kestrel/contacts", h), {
          params: Promise.resolve({ id: "cmp_kestrel" }),
        })).status
      ).toBe(404);
      expect(
        (await patchContact(
          makeReq("http://localhost:3000/api/contacts/cnt_riya", h, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fullName: "Hacked" }),
          }),
          { params: Promise.resolve({ id: "cnt_riya" }) }
        )).status
      ).toBe(404);
    }

    // Direct Postgres RLS check: Kavya (artist) & Lakshmi (client) see 0 rows in client_contacts
    const kavyaCtx: AuthContext = {
      studioId: "xperienz",
      userId: "usr_kavya",
      userKey: "kavya",
      userName: "Kavya Menon",
      email: "kavya@example.test",
      side: "studio",
      studioRoles: ["artist"],
      clientCompanyId: null,
      isFreelance: false,
      accessEndsOn: null,
      isPreview: false,
      previewActorId: null,
    };
    const kavyaContacts = await withAuthContext(kavyaCtx, async (c) => (await c.query(`SELECT id FROM client_contacts`)).rows);
    expect(kavyaContacts).toEqual([]);

    // Design Head can read clients & contacts, NEVER sees billing details, and gets 404 on company/contact edits
    const dhList = await (await getClients(makeReq("http://localhost:3000/api/clients", arjunHeaders))).json();
    expect(dhList.companies.length).toBeGreaterThanOrEqual(8);
    for (const c of dhList.companies) {
      expect(c).not.toHaveProperty("billingName");
      expect(c).not.toHaveProperty("gstin");
      expect(c).not.toHaveProperty("billingAddress");
      expect(c).not.toHaveProperty("billingContactEmail");
    }

    const dhDetail = await (
      await getClientDetail(makeReq("http://localhost:3000/api/clients/cmp_kestrel", arjunHeaders), {
        params: Promise.resolve({ id: "cmp_kestrel" }),
      })
    ).json();
    expect(dhDetail.company).not.toHaveProperty("gstin");
    expect(dhDetail.company).not.toHaveProperty("billingAddress");
    for (const p of dhDetail.projects) {
      expect(p).not.toHaveProperty("valueMinor");
    }

    expect(
      (await patchClient(
        makeReq("http://localhost:3000/api/clients/cmp_kestrel", arjunHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gstin: "99FAKE" }),
        }),
        { params: Promise.resolve({ id: "cmp_kestrel" }) }
      )).status
    ).toBe(404);
  });

  it("Check 4, 5 & 6: Key visuals kickoff customization -> brief snapshot -> post-brief-lock milestone add raises pending timeline CR -> anchor & done guards hold", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const meeraHeaders = await sessionHeader("meera");

    // Verify 3 seeded templates & template CRUD guards
    const tplRes = await getTemplates(makeReq("http://localhost:3000/api/milestone-templates", arjunHeaders));
    expect(tplRes.status).toBe(200);
    const templates = (await tplRes.json()).templates;
    const kvTpl = templates.find((t: { id: string }) => t.id === "tpl_key_visuals");
    expect(kvTpl).toBeTruthy();
    expect(kvTpl.items.length).toBe(5);

    // Create & edit custom template; reject missing anchor
    const badTpl = await postTemplate(
      makeReq("http://localhost:3000/api/milestone-templates", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Invalid No Anchor",
          items: [
            { name: "Step 1", kind: "client_review", plannedDays: 2, completionRule: "client", deliverableKind: "stills" },
            { name: "Step 2", kind: "client_review", plannedDays: 2, completionRule: "client", deliverableKind: "stills" },
          ],
        }),
      })
    );
    expect(badTpl.status).toBe(400);

    const goodTplRes = await postTemplate(
      makeReq("http://localhost:3000/api/milestone-templates", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Packaging Stills",
          items: [
            { name: "Brief locked", kind: "client_input", plannedDays: 0, completionRule: "both", deliverableKind: "stills" },
            { name: "Pack render", kind: "client_review", plannedDays: 3, completionRule: "client", deliverableKind: "stills" },
            { name: "Final pack files", kind: "delivery", plannedDays: 1, completionRule: "both", deliverableKind: "stills" },
          ],
        }),
      })
    );
    expect(goodTplRes.status).toBe(201);
    const goodTplId = (await goodTplRes.json()).template.id;
    expect(
      (await patchTemplate(
        makeReq(`http://localhost:3000/api/milestone-templates/${goodTplId}`, arjunHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Packaging Stills v2" }),
        }),
        { params: Promise.resolve({ id: goodTplId }) }
      )).status
    ).toBe(200);
    expect(
      (await deleteTemplate(
        makeReq(`http://localhost:3000/api/milestone-templates/${goodTplId}`, arjunHeaders, { method: "DELETE" }),
        { params: Promise.resolve({ id: goodTplId }) }
      )).status
    ).toBe(200);

    // Kickoff XP-2611-014 (Northwind Fans, contract_days=12) using Key visuals customized (5 -> +1, reorder, -1 = 5 steps totaling 14 days > 12 contract days!)
    const customPlan = [
      { name: "Brief and assets locked", kind: "client_input", plannedDays: 0, completionRule: "both", deliverableKind: "stills" },
      { name: "KV drafts", kind: "client_review", plannedDays: 4, completionRule: "client", deliverableKind: "stills" },
      { name: "Look-dev frame", kind: "client_review", plannedDays: 3, completionRule: "client", deliverableKind: "stills" },
      { name: "Hero retouching pass", kind: "client_review", plannedDays: 5, completionRule: "client", deliverableKind: "stills" },
      { name: "Final delivery", kind: "delivery", plannedDays: 2, completionRule: "both", deliverableKind: "stills" },
    ];
    const koRes = await postAccept(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/accept", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_key_visuals",
          artistUserIds: ["usr_rohan"],
          bookings: [],
          clientInvites: [{ name: "Nisha Rao", email: "nisha@example.test", role: "client_owner" }],
          customMilestones: customPlan,
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(koRes.status).toBe(200);
    const koData = await koRes.json();
    expect(koData.milestoneCount).toBe(5);
    expect(koData.totalPlannedDays).toBe(14);
    expect(koData.planExceedsContractDays).toBe(true); // Overrun flagged for Sales!

    // Accept Nisha's invite so she can confirm brief lock
    const nishaToken = koData.invitations[0].devInviteToken;
    const nishaAcc = await (
      await postAcceptInvite(
        new Request("http://localhost:3000/api/invitations/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: nishaToken }),
        })
      )
    ).json();
    const nishaHeaders = new Headers({ Authorization: `Bearer ${nishaAcc.sessionToken}` });

    // Complete brief checklist (now KV-specific items: product_references, angles_crops, copy_logo_files!)
    const kvBriefBefore = await (
      await getBrief(makeReq("http://localhost:3000/api/projects/XP-2611-014/brief", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-014" }),
      })
    ).json();
    expect(kvBriefBefore.checklist.map((i: { item_key: string }) => i.item_key).sort()).toEqual([
      "angles_crops",
      "copy_logo_files",
      "product_references",
    ]);
    for (const itemKey of ["product_references", "angles_crops", "copy_logo_files"]) {
      await patchBriefChecklist(
        makeReq("http://localhost:3000/api/projects/XP-2611-014/brief", arjunHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemKey, completed: true }),
        }),
        { params: Promise.resolve({ id: "XP-2611-014" }) }
      );
    }
    await postOverride(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/overrides", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "advance", reason: "Enterprise PO verified" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    const raiseRes = await postRaiseBrief(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/brief", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(raiseRes.status).toBe(201);
    const approval = (await raiseRes.json()).approval;
    expect(approval.termsSnapshot.milestonePlan.length).toBe(5);
    expect(approval.termsSnapshot.milestonePlan[3].name).toBe("Hero retouching pass");

    // Nisha confirms brief lock -> writes brief_snapshots.milestone_plan
    const confirmRes = await postApproveDecide(
      makeReq(`http://localhost:3000/api/approvals/${approval.id}/decide`, nishaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: approval.id }) }
    );
    expect(confirmRes.status).toBe(200);
    const briefAfter = await (
      await getBrief(makeReq("http://localhost:3000/api/projects/XP-2611-014/brief", nishaHeaders), {
        params: Promise.resolve({ id: "XP-2611-014" }),
      })
    ).json();
    expect(briefAfter.snapshots[0].milestone_plan.length).toBe(5);

    const beforeProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-014", nishaHeaders), {
        params: Promise.resolve({ id: "XP-2611-014" }),
      })
    ).json();
    const dueBefore = beforeProj.project.currentDueDate;

    // Check 6: Anchor milestones & done milestones CANNOT be deleted (or edited if done)
    const briefMs = beforeProj.milestones[0];
    const finalMs = beforeProj.milestones[beforeProj.milestones.length - 1];
    expect(briefMs.status).toBe("done");

    expect(
      (await deleteMilestone(
        makeReq(`http://localhost:3000/api/milestones/${briefMs.id}`, arjunHeaders, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Try delete brief" }),
        }),
        { params: Promise.resolve({ id: briefMs.id }) }
      )).status
    ).toBe(400);

    expect(
      (await deleteMilestone(
        makeReq(`http://localhost:3000/api/milestones/${finalMs.id}`, arjunHeaders, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Try delete final" }),
        }),
        { params: Promise.resolve({ id: finalMs.id }) }
      )).status
    ).toBe(400);

    expect(
      (await patchMilestone(
        makeReq(`http://localhost:3000/api/milestones/${briefMs.id}`, arjunHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Renamed Done", reason: "Attempt edit done" }),
        }),
        { params: Promise.resolve({ id: briefMs.id }) }
      )).status
    ).toBe(409);

    // Check 5: After brief lock, adding a milestone WITHOUT reason -> 400; WITH reason -> creates pending timeline CR, keeps current_due_date unchanged, hides internal reason from client!
    const noReasonRes = await postAddMilestone(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/milestones", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Extra lighting pass", plannedDays: 3, deliverableKind: "stills" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(noReasonRes.status).toBe(400);

    const secretStudioReason = "INTERNAL_STUDIO_REASON_DO_NOT_LEAK_7741";
    const addRes = await postAddMilestone(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/milestones", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Extra lighting pass",
          plannedDays: 3,
          deliverableKind: "stills",
          reason: secretStudioReason,
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(addRes.status).toBe(201);
    const added = await addRes.json();
    expect(added.timelineChangeRequest).toBeTruthy();
    expect(added.timelineChangeRequest.type).toBe("timeline");
    expect(added.timelineChangeRequest.status).toBe("pending_approval");
    expect(added.timelineChangeRequest.daysImpact).toBeGreaterThan(0);
    expect(added.dates.current_due_date).toBe(dueBefore); // Unchanged until Client Owner approves!
    expect(added.dates.projected_finish > dueBefore).toBe(true);

    // Reorder unfinished milestones with reason works
    const afterAddProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-014", nishaHeaders), {
        params: Promise.resolve({ id: "XP-2611-014" }),
      })
    ).json();
    // Client sees the new milestone plan, NEVER sees the internal studio reason!
    expect(JSON.stringify(afterAddProj)).not.toContain(secretStudioReason);
    expect(afterAddProj.milestones.some((m: { name: string }) => m.name === "Extra lighting pass")).toBe(true);
    expect(afterAddProj.project.currentDueDate).toBe(dueBefore);

    const reorderIds = afterAddProj.milestones.map((m: { id: string }) => m.id);
    [reorderIds[2], reorderIds[3]] = [reorderIds[3], reorderIds[2]];
    const reorderRes = await postReorderMilestones(
      makeReq("http://localhost:3000/api/projects/XP-2611-014/milestones/reorder", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds: reorderIds, reason: "Align look-dev before hero pass" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(reorderRes.status).toBe(200);

    // Client Owner approves the pending timeline CR -> current_due_date advances!
    const crDecideRes = await postDecideCr(
      makeReq(`http://localhost:3000/api/change-requests/${added.timelineChangeRequest.id}/decide`, nishaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: added.timelineChangeRequest.id }) }
    );
    expect(crDecideRes.status).toBe(200);
    const crDecided = await crDecideRes.json();
    expect(crDecided.newDueDate > dueBefore).toBe(true);
  });

  it("Check 7 & 8: Upload 2-PNG stills set -> watermarked JPEG previews -> client pins comment on image 2 -> submits round -> approves; seed invariants preserved", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const rohanHeaders = await sessionHeader("rohan");
    const priyaHeaders = await sessionHeader("priya");

    // Check 8: Original seed project XP-2611-012 still has 8 milestones; XP-2611-015 (KV) & XP-2611-016 (3D) each have 5; Kestrel has 3+ contacts
    const origProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(origProj.milestones.length).toBe(8);

    const kvProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-015", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    expect(kvProj.milestones.length).toBe(5);

    const modelProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-016", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-016" }),
      })
    ).json();
    expect(modelProj.milestones.length).toBe(5);

    const kestrelContacts = await (
      await getCompanyContacts(makeReq("http://localhost:3000/api/clients/cmp_kestrel/contacts", arjunHeaders), {
        params: Promise.resolve({ id: "cmp_kestrel" }),
      })
    ).json();
    expect(kestrelContacts.contacts.length).toBeGreaterThanOrEqual(3);

    // Check 7: Upload 2 dynamically generated PNG files to stills milestone XP-2611-015-m2 (KV drafts)
    const png1 = createWatermarkPngBuffer("ESPRESSO HERO FRONT TEST");
    const png2 = createWatermarkPngBuffer("ESPRESSO STEAM DETAIL TEST");
    const fd = new FormData();
    fd.append("files", new File([new Uint8Array(png1)], "angle-front.png", { type: "image/png" }));
    fd.append("files", new File([new Uint8Array(png2)], "angle-closeup.png", { type: "image/png" }));

    const upRes = await postUploadVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-015-m2/versions", rohanHeaders, {
        method: "POST",
        body: fd,
      }),
      { params: Promise.resolve({ id: "XP-2611-015-m2" }) }
    );
    expect(upRes.status).toBe(201);
    const upBody = await upRes.json();
    expect(upBody.assetIds.length).toBe(2);
    const versionId = upBody.version.id;
    const image2AssetId = upBody.assetIds[1];

    // Process stills rendition -> generates watermarked JPEG previews for both images
    const procRes = await postProcessRendition(
      makeReq(`http://localhost:3000/api/renditions/${upBody.renditionJobId}/process`, rohanHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: upBody.renditionJobId }) }
    );
    expect(procRes.status).toBe(200);
    const procBody = await procRes.json();
    expect(procBody.status).toBe("ready");
    expect(procBody.assetCount).toBe(2);

    // Before sharing, Priya gets 404 on image 2 stream
    const hiddenImgRes = await getVersionStream(
      makeReq(`http://localhost:3000/api/versions/${versionId}/stream?assetId=${image2AssetId}`, priyaHeaders),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(hiddenImgRes.status).toBe(404);

    // Design Head shares stills version with client
    expect(
      (await postShareVersion(
        makeReq(`http://localhost:3000/api/versions/${versionId}/share`, arjunHeaders, { method: "POST" }),
        { params: Promise.resolve({ id: versionId }) }
      )).status
    ).toBe(200);

    // Priya can now fetch image 2 watermarked JPEG preview
    const img2Res = await getVersionStream(
      makeReq(`http://localhost:3000/api/versions/${versionId}/stream?assetId=${image2AssetId}`, priyaHeaders),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(img2Res.status).toBe(200);
    expect(img2Res.headers.get("content-type")).toBe("image/jpeg");

    // Priya pins a comment on image 2 (assetId + xPct + yPct, NO frame)
    const pinDraftRes = await postReviewDecision(
      makeReq("http://localhost:3000/api/projects/XP-2611-015/review-decision", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          versionId,
          assetId: image2AssetId,
          xPct: 62.5,
          yPct: 44.0,
          body: "Brighten the brushed steel highlight on the steam wand",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-015" }) }
    );
    expect(pinDraftRes.status).toBe(201);

    // Priya submits round -> comment moves to open with asset_id preserved
    const roundRes = await postSubmitRound(
      makeReq(`http://localhost:3000/api/versions/${versionId}/rounds`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(roundRes.status).toBe(201);

    const afterRound = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-015", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    const pinnedComment = afterRound.comments.find((c: { asset_id: string }) => c.asset_id === image2AssetId);
    expect(pinnedComment).toBeTruthy();
    expect(pinnedComment.status).toBe("open");
    expect(pinnedComment.frame).toBeNull();

    // Priya approves the stills version -> completes KV drafts milestone (free of extra round charge)
    const approveRes = await postApproveVersion(
      makeReq(`http://localhost:3000/api/versions/${versionId}/approve`, priyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(approveRes.status).toBe(200);
  });

  it("Fix round: Activity billing-leak guard, real 3s ffprobe duration, KV/3D deal deliverables & checklists, and GSTIN validation", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const rohanHeaders = await sessionHeader("rohan");
    const lakshmiHeaders = await sessionHeader("lakshmi");

    // 1. SECURITY: Lock XP-2611-013 brief with an advance override, then recursively walk Client & Artist
    //    GET /api/projects/:code payloads for keys matching /advance|payment|amount|invoice|price/
    const pool = getAdminPool();
    await pool.query(`DELETE FROM payments WHERE project_id = 'XP-2611-013'`);
    await pool.query(`DELETE FROM invoices WHERE project_id = 'XP-2611-013'`);
    await pool.query(`UPDATE obligations SET status = 'unbilled' WHERE project_id = 'XP-2611-013'`);
    for (const itemKey of ["cad_files", "brand_guidelines", "script_notes"]) {
      await patchBriefChecklist(
        makeReq("http://localhost:3000/api/projects/XP-2611-013/brief", lakshmiHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemKey, completed: true }),
        }),
        { params: Promise.resolve({ id: "XP-2611-013" }) }
      );
    }
    await postOverride(
      makeReq("http://localhost:3000/api/projects/XP-2611-013/overrides", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "advance", reason: "CFO approved advance override" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    const raiseRes = await postRaiseBrief(
      makeReq("http://localhost:3000/api/projects/XP-2611-013/brief", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    const approvalId = (await raiseRes.json()).approval.id;
    expect(
      (await postApproveDecide(
        makeReq(`http://localhost:3000/api/approvals/${approvalId}/decide`, lakshmiHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve" }),
        }),
        { params: Promise.resolve({ id: approvalId }) }
      )).status
    ).toBe(200);

    const SENSITIVE_RE = /advance|payment|amount|invoice|price/i;
    function findSensitiveKeyPaths(obj: unknown, prefix = "", skipPaths: string[] = []): string[] {
      const hits: string[] = [];
      if (!obj || typeof obj !== "object") return hits;
      if (Array.isArray(obj)) {
        obj.forEach((el, idx) => {
          hits.push(...findSensitiveKeyPaths(el, `${prefix}[${idx}]`, skipPaths));
        });
        return hits;
      }
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const fullPath = prefix ? `${prefix}.${k}` : k;
        if (skipPaths.some((sp) => fullPath === sp || fullPath.startsWith(`${sp}.`) || fullPath.startsWith(`${sp}[`))) {
          continue;
        }
        if (SENSITIVE_RE.test(k)) {
          hits.push(fullPath);
        }
        hits.push(...findSensitiveKeyPaths(v, fullPath, skipPaths));
      }
      return hits;
    }

    // Artist (Kavya): ZERO hits anywhere in entire GET /api/projects/XP-2611-013 payload or brief payload!
    const kavyaProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-013", kavyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(findSensitiveKeyPaths(kavyaProj)).toEqual([]);
    expect(JSON.stringify(kavyaProj.activity)).not.toContain("audited_override");

    const kavyaBrief = await (
      await getBrief(makeReq("http://localhost:3000/api/projects/XP-2611-013/brief", kavyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(findSensitiveKeyPaths(kavyaBrief)).toEqual([]);

    // Client Owner (Lakshmi): ZERO hits in activity (no advanceGateReason, no paymentTerms) or outside allowed owner fields!
    const lakshmiProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-013", lakshmiHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(findSensitiveKeyPaths(lakshmiProj.activity, "activity")).toEqual([]);
    expect(JSON.stringify(lakshmiProj.activity)).not.toContain("audited_override");
    // For client reviewer (Dev on XP-2611-009): ZERO hits anywhere outside changeRequests
    const devHeaders = await sessionHeader("dev");
    const devProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-009", devHeaders), {
        params: Promise.resolve({ id: "XP-2611-009" }),
      })
    ).json();
    expect(findSensitiveKeyPaths(devProj, "", ["changeRequests"])).toEqual([]);

    // Sales (Meera) STILL sees full activity details including advanceGateReason
    const meeraProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-013", meeraHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(JSON.stringify(meeraProj.activity)).toContain("audited_override");

    // 2. REGRESSION: Real 3.16s MP4 upload probes & stores real duration_seconds (~3.16s, NEVER 15s) in film AND 3D turntable!
    const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
    const tmpShortMp4 = path.join(os.tmpdir(), `pipeline-short-3s-${Date.now()}.mp4`);
    try {
      execFileSync(ffmpegBin, [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x111116:s=320x180:r=25:d=3.16",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        tmpShortMp4,
      ]);
      const mp4Bytes = fs.readFileSync(tmpShortMp4);

      // Test on Film milestone (XP-2611-012-m4) AND 3D turntable milestone (XP-2611-016-m1)
      for (const [msId, projCode, uploaderHeaders] of [
        ["XP-2611-012-m4", "XP-2611-012", kavyaHeaders],
        ["XP-2611-016-m1", "XP-2611-016", arjunHeaders],
      ] as const) {
        const fd = new FormData();
        fd.append("file", new File([mp4Bytes], "clip-3s.mp4", { type: "video/mp4" }));
        const up = await postUploadVersion(
          makeReq(`http://localhost:3000/api/milestones/${msId}/versions`, uploaderHeaders, { method: "POST", body: fd }),
          { params: Promise.resolve({ id: msId }) }
        );
        expect(up.status).toBe(201);
        const upData = await up.json();
        const proc = await postProcessRendition(
          makeReq(`http://localhost:3000/api/renditions/${upData.renditionJobId}/process`, uploaderHeaders, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: upData.renditionJobId }) }
        );
        expect(proc.status).toBe(200);
        const procData = await proc.json();
        expect(procData.durationSeconds).toBeGreaterThan(2.8);
        expect(procData.durationSeconds).toBeLessThan(3.6);

        const pAfter = await (
          await getProjectById(makeReq(`http://localhost:3000/api/projects/${projCode}`, arjunHeaders), {
            params: Promise.resolve({ id: projCode }),
          })
        ).json();
        const vRow = pAfter.versions.find((v: { id: string }) => v.id === upData.version.id);
        expect(Number(vRow.duration_seconds)).toBeGreaterThan(2.8);
        expect(Number(vRow.duration_seconds)).toBeLessThan(3.6);
      }
    } finally {
      if (fs.existsSync(tmpShortMp4)) fs.rmSync(tmpShortMp4, { force: true });
    }

    // 5. Deal & brief by project type: KV deal gets stills deliverable & stills checklist; 3D deal gets 3D deliverable & 3D checklist
    const kvDeal = await (
      await postDeal(
        makeReq("http://localhost:3000/api/deals", meeraHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stage: "won",
            projectType: "stills",
            name: "Blender Pack",
            clientCompanyId: "cmp_lumen",
            valueMinor: 12000000,
            currency: "INR",
          }),
        })
      )
    ).json();
    expect(kvDeal.deliverables[0].description).toBe("Blender Pack key visuals (stills set)");
    expect(kvDeal.deliverables[0].kind).toBe("stills");

    const modelDeal = await (
      await postDeal(
        makeReq("http://localhost:3000/api/deals", meeraHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stage: "won",
            projectType: "3d",
            name: "Juicer CAD",
            clientCompanyId: "cmp_sora",
            valueMinor: 10000000,
            currency: "INR",
          }),
        })
      )
    ).json();
    expect(modelDeal.deliverables[0].description).toBe("Juicer CAD 3D model (files + turntable)");
    expect(modelDeal.deliverables[0].kind).toBe("3d");

    await postAccept(
      makeReq(`http://localhost:3000/api/projects/${modelDeal.project.code}/accept`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_3d_model",
          artistUserIds: ["usr_ishaan"],
          bookings: [],
          clientInvites: [{ name: "Neel Varma", email: "neel@example.test", role: "client_owner" }],
        }),
      }),
      { params: Promise.resolve({ id: modelDeal.project.code }) }
    );
    const modelBrief = await (
      await getBrief(makeReq(`http://localhost:3000/api/projects/${modelDeal.project.code}/brief`, arjunHeaders), {
        params: Promise.resolve({ id: modelDeal.project.code }),
      })
    ).json();
    expect(modelBrief.checklist.map((i: { item_key: string }) => i.item_key).sort()).toEqual([
      "cad_reference_photos",
      "file_formats",
      "material_references",
    ]);

    // 8. GSTIN validation: "BADGSTIN" rejected with 400 and clear message; valid 15-char GSTIN accepted; blank allowed
    const badGstinCreate = await postClient(
      makeReq("http://localhost:3000/api/clients", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bad GSTIN Brand", gstin: "BADGSTIN", defaultCurrency: "INR" }),
      })
    );
    expect(badGstinCreate.status).toBe(400);
    expect((await badGstinCreate.json()).error).toMatch(/15-character Indian GSTIN/i);

    const badGstinEdit = await patchClient(
      makeReq("http://localhost:3000/api/clients/cmp_kestrel", meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gstin: "BADGSTIN" }),
      }),
      { params: Promise.resolve({ id: "cmp_kestrel" }) }
    );
    expect(badGstinEdit.status).toBe(400);

    const goodGstinCreate = await postClient(
      makeReq("http://localhost:3000/api/clients", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Valid GSTIN Brand", gstin: "27aabcv1234f1z5", defaultCurrency: "INR" }),
      })
    );
    expect(goodGstinCreate.status).toBe(201);
    expect((await goodGstinCreate.json()).company.gstin).toBe("27AABCV1234F1Z5");
    void rohanHeaders;
  });

  it("Polish & QA regression matrix: timeline approved extension vs client delay, watermark outline on white frame, seeded media streams, RBAC 404s, and Client Owner tagging", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const priyaHeaders = await sessionHeader("priya");
    const kavyaHeaders = await sessionHeader("kavya");
    const lakshmiHeaders = await sessionHeader("lakshmi");
    const neelHeaders = await sessionHeader("neel");
    const meeraHeaders = await sessionHeader("meera");

    // 1. Timeline approved extension vs client review delay & overrun banner condition
    //    Add a +1d milestone to brief-locked XP-2611-015 -> raises pending timeline CR -> projectedFinish > currentDueDate
    const addRes = await postAddMilestone(
      makeReq("http://localhost:3000/api/projects/XP-2611-015/milestones", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Color grading pass",
          plannedDays: 1,
          deliverableKind: "stills",
          reason: "Extra color calibration requested before finals",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-015" }) }
    );
    expect(addRes.status).toBe(201);
    const addedData = await addRes.json();
    expect(addedData.timelineChangeRequest?.daysImpact).toBe(1);

    const tlPending = await (
      await getTimeline(makeReq("http://localhost:3000/api/projects/XP-2611-015/timeline", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    expect(tlPending.projectedFinish > tlPending.currentDueDate).toBe(true); // Overrun banner shown while pending
    expect(tlPending.approvedExtensionDays).toBe(0);
    expect(tlPending.clientDelayDays).toBe(0);

    // Approve the +1d timeline CR as Client Owner (Priya)
    const approveCr = await postDecideCr(
      makeReq(`http://localhost:3000/api/change-requests/${addedData.timelineChangeRequest.id}/decide`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: addedData.timelineChangeRequest.id }) }
    );
    expect(approveCr.status).toBe(200);

    const tlApproved = await (
      await getTimeline(makeReq("http://localhost:3000/api/projects/XP-2611-015/timeline", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    expect(tlApproved.approvedExtensionDays).toBe(1);
    expect(tlApproved.clientDelayDays).toBe(0); // Never mislabeled as client review delay!
    expect(tlApproved.currentDueDate > tlApproved.originalDueDate).toBe(true);
    expect(tlApproved.projectedFinish <= tlApproved.currentDueDate).toBe(true); // Overrun cleared once approved!

    const projAfterCr = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-015", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    expect(projAfterCr.project.approvedExtensionDays).toBe(1);

    // 2. Watermark readability on pure white (#FFFFFF) frame: dark outline pixels keep watermark legible (YMIN < 200)
    const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
    const tmpWhitePng = path.join(os.tmpdir(), `pipeline-white-${Date.now()}.png`);
    const tmpWmJpg = path.join(os.tmpdir(), `pipeline-white-wm-${Date.now()}.jpg`);
    try {
      execFileSync(ffmpegBin, [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0xffffff:s=1280x720:d=0.1",
        "-frames:v",
        "1",
        "-update",
        "1",
        tmpWhitePng,
      ]);
      await transcodeWatermarkedStill({
        sourcePath: tmpWhitePng,
        outputPath: tmpWmJpg,
        watermarkText: "XP-2611-012 | CONFIDENTIAL REVIEW COPY | CLIENT",
      });
      const statsOut = execFileSync(
        ffmpegBin,
        ["-i", tmpWmJpg, "-vf", "signalstats,metadata=print:file=-", "-f", "null", "-"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
      );
      const yminMatch = /lavfi\.signalstats\.YMIN=(\d+)/.exec(statsOut);
      expect(yminMatch).toBeTruthy();
      expect(Number(yminMatch![1])).toBeLessThan(200);
    } finally {
      if (fs.existsSync(tmpWhitePng)) fs.rmSync(tmpWhitePng, { force: true });
      if (fs.existsSync(tmpWmJpg)) fs.rmSync(tmpWmJpg, { force: true });
    }

    // 3. Seeded demo media verification: XP-2611-012 (film V1/V2 + 2 pins), XP-2611-015 (3 stills + pin on image 2), XP-2611-016 (3D turntable)
    const xp012 = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    const v1 = xp012.versions.find((v: { id: string }) => v.id === "XP-2611-012-m4-v1");
    const v2 = xp012.versions.find((v: { id: string }) => v.id === "XP-2611-012-m4-v2");
    expect(Number(v1.size_bytes)).toBeGreaterThan(0);
    expect(Number(v2.size_bytes)).toBeGreaterThan(0);
    expect(Number(v1.duration_seconds)).toBeGreaterThan(3);
    expect(Number(v1.duration_seconds)).toBeLessThan(6);
    const v1DiskDur = await probeMediaDurationSeconds(path.join(getStorageRoot(), "seed-media-v3/xp012-m4-v1.mp4"));
    expect(Math.abs(Number(v1.duration_seconds) - Number(v1DiskDur))).toBeLessThan(0.05);

    // Pinned comments on XP-2611-012-m4-v1 sit inside real duration
    const xp012Pins = xp012.comments.filter(
      (c: { version_id: string; anchor_type: string }) => c.version_id === "XP-2611-012-m4-v1" && c.anchor_type === "pin"
    );
    expect(xp012Pins.length).toBeGreaterThanOrEqual(2);
    const maxV1Frame = Math.round(Number(v1.duration_seconds) * 25) - 1;
    for (const pin of xp012Pins) {
      expect(pin.frame).toBeGreaterThanOrEqual(0);
      expect(pin.frame).toBeLessThanOrEqual(maxV1Frame);
    }

    // Stream XP-2611-012 V1 (client 200) & V2 (studio 200, client 404)
    expect(
      (await getVersionStream(makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v1/stream", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012-m4-v1" }),
      })).status
    ).toBe(200);
    expect(
      (await getVersionStream(makeReq("http://localhost:3000/api/versions/XP-2611-012-m4-v2/stream", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-012-m4-v2" }),
      })).status
    ).toBe(200);

    // XP-2611-015: 3 generated watermarked JPEG images + 1 pinned comment on image 2 (va_kv_2)
    const kvVer = projAfterCr.versions.find((v: { id: string }) => v.id === "XP-2611-015-m2-v1");
    expect(kvVer.assets.length).toBe(3);
    expect(Number(kvVer.size_bytes)).toBeGreaterThan(0);
    for (const asset of kvVer.assets) {
      const r = await getVersionStream(
        makeReq(`http://localhost:3000/api/versions/XP-2611-015-m2-v1/stream?assetId=${asset.id}`, priyaHeaders),
        { params: Promise.resolve({ id: "XP-2611-015-m2-v1" }) }
      );
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/jpeg");
    }
    const kvPin = projAfterCr.comments.find((c: { asset_id: string }) => c.asset_id === "va_kv_2");
    expect(kvPin).toBeTruthy();
    expect(kvPin.anchor_type).toBe("pin");

    // XP-2611-016: 3D turntable streams 200 with non-zero bytes & real ~4s duration
    const p3d = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-016", neelHeaders), {
        params: Promise.resolve({ id: "XP-2611-016" }),
      })
    ).json();
    const v3d = p3d.versions.find((v: { id: string }) => v.id === "XP-2611-016-m1-v1");
    expect(Number(v3d.size_bytes)).toBeGreaterThan(0);
    expect(Number(v3d.duration_seconds)).toBeGreaterThan(3.5);
    expect(Number(v3d.duration_seconds)).toBeLessThan(4.5);
    const stream3d = await getVersionStream(
      makeReq("http://localhost:3000/api/versions/XP-2611-016-m1-v1/stream", neelHeaders),
      { params: Promise.resolve({ id: "XP-2611-016-m1-v1" }) }
    );
    expect(stream3d.status).toBe(200);
    expect(stream3d.headers.get("content-type")).toBe("video/mp4");

    // 4. RBAC 404 checks: artists & clients get 404 on /api/milestone-templates, /api/clients, /api/revenue/summary
    for (const h of [kavyaHeaders, priyaHeaders, lakshmiHeaders]) {
      expect((await getTemplates(makeReq("http://localhost:3000/api/milestone-templates", h))).status).toBe(404);
      expect((await getClients(makeReq("http://localhost:3000/api/clients", h))).status).toBe(404);
      expect((await getRevenueSummary(makeReq("http://localhost:3000/api/revenue/summary", h))).status).toBe(404);
    }

    // 5. Client Owner tagging on company contacts + Video deal default deliverable
    const lumenContacts = await (
      await getCompanyContacts(makeReq("http://localhost:3000/api/clients/cmp_lumen/contacts", arjunHeaders), {
        params: Promise.resolve({ id: "cmp_lumen" }),
      })
    ).json();
    const taggedOwners = lumenContacts.contacts.filter((c: { tags: string[] }) => c.tags.includes("client_owner"));
    const nonOwners = lumenContacts.contacts.filter((c: { tags: string[] }) => !c.tags.includes("client_owner"));
    expect(taggedOwners.some((c: { email: string }) => c.email === "priya@example.test")).toBe(true);
    expect(nonOwners.length).toBeGreaterThanOrEqual(1);

    const filmDeal = await (
      await postDeal(
        makeReq("http://localhost:3000/api/deals", meeraHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stage: "won",
            projectType: "video",
            name: "Toaster Film",
            clientCompanyId: "cmp_lumen",
            valueMinor: 20000000,
            currency: "INR",
          }),
        })
      )
    ).json();
    expect(filmDeal.deliverables[0].kind).toBe("film");
  });

  it("Bug fix & Seed polish: 2-day milestone on zero-slack project raises exact +2d CR (single projection source) + unique 4–6 s project-watermarked clips & valid frame anchors", async () => {
    // Reproduce exact QA date: Nov 26 on XP-2611-015 (due Dec 1, plan ending Dec 1 — zero slack)
    setClockOverride("2026-11-26T10:18:00+05:30");
    const arjunHeaders = await sessionHeader("arjun");
    const priyaHeaders = await sessionHeader("priya");

    // 1. Add a 2-day milestone to XP-2611-015 -> Final delivery moves Dec 1 -> Dec 3 (+2 working days, NOT +4!)
    const add2dRes = await postAddMilestone(
      makeReq("http://localhost:3000/api/projects/XP-2611-015/milestones", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Crop variants",
          plannedDays: 2,
          deliverableKind: "stills",
          reason: "Add square and portrait social crops",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-015" }) }
    );
    expect(add2dRes.status).toBe(201);
    const added = await add2dRes.json();
    expect(added.timelineChangeRequest).toBeTruthy();
    expect(added.timelineChangeRequest.daysImpact).toBe(2);
    expect(added.projectedFinish).toBe("2026-12-03");
    expect(added.dates.projected_finish).toBe("2026-12-03");
    expect(added.dates.current_due_date).toBe("2026-12-01");

    // Timeline, header project payload, and Final-delivery milestone ALL agree on 2026-12-03!
    const tlBefore = await (
      await getTimeline(makeReq("http://localhost:3000/api/projects/XP-2611-015/timeline", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    const finalBefore = tlBefore.milestones[tlBefore.milestones.length - 1];
    expect(finalBefore.projectedEnd).toBe("2026-12-03");
    expect(tlBefore.projectedFinish).toBe("2026-12-03");
    expect(tlBefore.currentDueDate).toBe("2026-12-01");

    const projBefore = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-015", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    expect(projBefore.project.projectedFinish).toBe("2026-12-03");

    // 2. Client Owner approves the +2 request -> due date equals Final-delivery date (2026-12-03) everywhere!
    const approveRes = await postDecideCr(
      makeReq(`http://localhost:3000/api/change-requests/${added.timelineChangeRequest.id}/decide`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: added.timelineChangeRequest.id }) }
    );
    expect(approveRes.status).toBe(200);
    const approved = await approveRes.json();
    expect(approved.newDueDate).toBe("2026-12-03");

    const tlAfter = await (
      await getTimeline(makeReq("http://localhost:3000/api/projects/XP-2611-015/timeline", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-015" }),
      })
    ).json();
    const finalAfter = tlAfter.milestones[tlAfter.milestones.length - 1];
    expect(tlAfter.currentDueDate).toBe("2026-12-03");
    expect(tlAfter.projectedFinish).toBe("2026-12-03");
    expect(finalAfter.projectedEnd).toBe("2026-12-03");
    expect(tlAfter.approvedExtensionDays).toBe(2);
    expect(tlAfter.clientDelayDays).toBe(0);

    // 3. Slack test: if a project has 3 working days of slack, adding a 1-day milestone raises NO CR (daysImpact = 0)
    const pool = getAdminPool();
    await pool.query(`UPDATE projects SET current_due_date = '2026-12-08' WHERE id = 'XP-2611-015'`);
    const addSlackRes = await postAddMilestone(
      makeReq("http://localhost:3000/api/projects/XP-2611-015/milestones", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Minor packaging tweak",
          plannedDays: 1,
          deliverableKind: "stills",
          reason: "Quick tweak within existing slack",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-015" }) }
    );
    expect(addSlackRes.status).toBe(201);
    expect((await addSlackRes.json()).timelineChangeRequest).toBeNull();

    // 4. Seed polish verification: every seeded video has a unique 4–6 s clip, project-coded watermark, and valid frame anchors
    const ffprobeBin = fs.existsSync("/opt/homebrew/bin/ffprobe") ? "/opt/homebrew/bin/ffprobe" : "ffprobe";
    const videoVersions = (
      await pool.query<{
        id: string;
        project_id: string;
        visibility: string;
        proxy_storage_key: string;
        duration_seconds: number;
      }>(
        `SELECT v.id, v.project_id, v.visibility, v.proxy_storage_key, v.duration_seconds
         FROM versions v
         JOIN milestones m ON m.id = v.milestone_id
         WHERE COALESCE(m.deliverable_kind, 'video') <> 'stills'
         ORDER BY v.id ASC`
      )
    ).rows;

    expect(videoVersions.length).toBe(14);
    const uniqueStorageKeys = new Set<string>();
    for (const v of videoVersions) {
      expect(uniqueStorageKeys.has(v.proxy_storage_key)).toBe(false);
      uniqueStorageKeys.add(v.proxy_storage_key);

      expect(Number(v.duration_seconds)).toBeGreaterThanOrEqual(4.0);
      expect(Number(v.duration_seconds)).toBeLessThanOrEqual(6.0);

      const fullPath = path.join(getStorageRoot(), v.proxy_storage_key);
      expect(fs.existsSync(fullPath)).toBe(true);
      const commentMeta = execFileSync(
        ffprobeBin,
        ["-v", "error", "-show_entries", "format_tags=comment", "-of", "default=noprint_wrappers=1:nokey=1", fullPath],
        { encoding: "utf8" }
      ).trim();
      expect(commentMeta).toContain(v.project_id);
      expect(commentMeta).not.toContain("XPERIENZ");
    }

    // Every comment on every video version has asset_id = NULL and a real frame number strictly inside the clip!
    const videoComments = (
      await pool.query<{
        id: string;
        version_id: string;
        asset_id: string | null;
        frame: number | null;
        duration_seconds: number;
      }>(
        `SELECT c.id, c.version_id, c.asset_id, c.frame, v.duration_seconds
         FROM comments c
         JOIN versions v ON v.id = c.version_id
         JOIN milestones m ON m.id = v.milestone_id
         WHERE COALESCE(m.deliverable_kind, 'video') <> 'stills'`
      )
    ).rows;

    expect(videoComments.length).toBeGreaterThan(20);
    for (const c of videoComments) {
      expect(c.asset_id).toBeNull();
      expect(c.frame).not.toBeNull();
      const maxFrame = Math.round(Number(c.duration_seconds) * 25) - 1;
      expect(Number(c.frame)).toBeGreaterThanOrEqual(0);
      expect(Number(c.frame)).toBeLessThanOrEqual(maxFrame);
    }

    // Specifically verify XP-2611-012 Styleframes V1 comments have real frames and NO image1/image2 asset anchors
    const sfComments = videoComments.filter((c) => c.version_id === "XP-2611-012-m1-v1");
    expect(sfComments.length).toBe(4);
    expect(sfComments.every((c) => c.asset_id === null && c.frame !== null)).toBe(true);
  });

  it("Route-level server guards on /admin and /revenue: clients get not_found; Sales/Artist get access_card on /admin; Admin/Design Head allowed", async () => {
    const ctxFor = async (userKey: string) => {
      const { token } = await createSession("xperienz", `usr_${userKey}`);
      return resolveAuthContextFromToken(token);
    };

    const [siddharth, arjun, meera, kavya, priya, dev] = await Promise.all([
      ctxFor("siddharth"),
      ctxFor("arjun"),
      ctxFor("meera"),
      ctxFor("kavya"),
      ctxFor("priya"),
      ctxFor("dev"),
    ]);

    // Unauthenticated -> redirect to login
    expect(evaluateAdminRouteAccess(null)).toBe("unauthenticated");
    expect(evaluateRevenueRouteAccess(null)).toBe("unauthenticated");

    // /admin: Admin & Design Head allowed; Sales & Artist get access_card; Clients get not_found
    expect(evaluateAdminRouteAccess(siddharth)).toBe("allow");
    expect(evaluateAdminRouteAccess(arjun)).toBe("allow");
    expect(evaluateAdminRouteAccess(meera)).toBe("access_card");
    expect(evaluateAdminRouteAccess(kavya)).toBe("access_card");
    expect(evaluateAdminRouteAccess(priya)).toBe("not_found");
    expect(evaluateAdminRouteAccess(dev)).toBe("not_found");

    // /revenue: Admin & Sales allowed; Design Head & Artist get access_card; Clients get not_found
    expect(evaluateRevenueRouteAccess(siddharth)).toBe("allow");
    expect(evaluateRevenueRouteAccess(meera)).toBe("allow");
    expect(evaluateRevenueRouteAccess(arjun)).toBe("access_card");
    expect(evaluateRevenueRouteAccess(kavya)).toBe("access_card");
    expect(evaluateRevenueRouteAccess(priya)).toBe("not_found");
    expect(evaluateRevenueRouteAccess(dev)).toBe("not_found");
  });

  it("Ready-to-kick-off banner metadata (multiple Won deals, advanceStatus, role isolation), Deal confirmed activity label, and Go-live bootstrap script", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");

    // 1. Log a second confirmed Won deal so 2 Won projects exist (XP-2611-014 oldest, new deal second)
    const dealRes = await postDeal(
      makeReq("http://localhost:3000/api/deals", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: "won",
          name: "Mixer Grinder Launch",
          clientCompanyId: "cmp_arcus",
          valueMinor: 18000000,
          currency: "USD",
          contractDays: 10,
        }),
      })
    );
    expect(dealRes.status).toBe(201);
    const deal2Code = (await dealRes.json()).project.code;

    // Both Meera (Sales) and Arjun (Design Head) see both Won deals with wonAt, salesOwnerName, advanceStatus
    for (const h of [meeraHeaders, arjunHeaders]) {
      const list = await (await getProjects(makeReq("http://localhost:3000/api/projects", h))).json();
      const won = list.projects
        .filter((p: { stage: string }) => p.stage === "won")
        .sort((a: { wonAt?: string; code: string }, b: { wonAt?: string; code: string }) =>
          (a.wonAt || "").localeCompare(b.wonAt || "") || a.code.localeCompare(b.code)
        );
      expect(won.length).toBe(2);
      expect(won[0].code).toBe("XP-2611-014");
      expect(won[1].code).toBe(deal2Code);
      expect(won[0].salesOwnerName).toBe("Meera Pillai");
      expect(won[0].advanceStatus).toBe("invoiced"); // XP-2611-014 has seeded advance invoice
      expect(won[1].salesOwnerName).toBe("Meera Pillai");
      expect(won[1].advanceStatus).toBe("not raised"); // newly logged deal has no invoice yet
    }

    // Artists & Clients NEVER receive advanceStatus or Won deals
    for (const h of [kavyaHeaders, priyaHeaders]) {
      const list = await (await getProjects(makeReq("http://localhost:3000/api/projects", h))).json();
      for (const p of list.projects) {
        expect(p).not.toHaveProperty("advanceStatus");
        expect(p).not.toHaveProperty("wonAt");
        expect(p.stage).not.toBe("won");
      }
    }

    // 2. Activity label for deal.won renders as "Deal confirmed"
    expect(humanizeActivityVerb("deal.won")).toBe("Deal confirmed");
    const d2Proj = await (
      await getProjectById(makeReq(`http://localhost:3000/api/projects/${deal2Code}`, meeraHeaders), {
        params: Promise.resolve({ id: deal2Code }),
      })
    ).json();
    const wonEv = d2Proj.activity.find((e: { verb: string }) => e.verb === "deal.won");
    expect(wonEv).toBeTruthy();
    expect(wonEv.actor_name).toBe("Meera Pillai");

    // 3. Go-live bootstrap script wipes all demo data and creates ONLY configured studio team
    const tmpCfgPath = path.join(os.tmpdir(), `studio-team-test-${Date.now()}.json`);
    const badCfgPath = path.join(os.tmpdir(), `studio-team-bad-${Date.now()}.json`);
    try {
      fs.writeFileSync(
        tmpCfgPath,
        JSON.stringify({
          studio: {
            id: "xperienz",
            name: "Xperienz Studio",
            timezone: "Asia/Kolkata",
            working_days: ["mon", "tue", "wed", "thu", "fri", "sat"],
            holidays: [],
            calendar_version: "cal-1",
            hours_local: ["09:00", "17:00"],
            working_minutes_per_day: 480,
          },
          team: [
            { key: "founder", name: "Real Admin", email: "admin@xperie.nz", roles: ["admin"], sign_in: "google" },
            { key: "dh", name: "Real DH", email: "dh@xperie.nz", roles: ["design_head"], sign_in: "google" },
            { key: "sales", name: "Real Sales", email: "sales@xperie.nz", roles: ["sales"], sign_in: "google" },
          ],
        })
      );
      fs.writeFileSync(
        badCfgPath,
        JSON.stringify({
          studio: { id: "xperienz", name: "Xperienz" },
          team: [{ key: "bad", name: "No Admin", email: "artist@xperie.nz", roles: ["artist"] }],
        })
      );

      // Rejects config with 0 admins
      await expect(
        runGoLiveBootstrap({ configPath: badCfgPath, adminUrl: process.env.DATABASE_ADMIN_URL, cleanDemoMedia: false })
      ).rejects.toThrow(/at least one active Admin/i);

      // Valid go-live wipes all demo tables and creates ONLY the 3 real studio users + 3 templates
      const res = await runGoLiveBootstrap({
        configPath: tmpCfgPath,
        adminUrl: process.env.DATABASE_ADMIN_URL,
        cleanDemoMedia: false,
      });
      expect(res.teamCount).toBe(3);
      expect(res.templateCount).toBe(3);

      const pool = getAdminPool();
      const counts = (
        await pool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM projects) AS projects,
            (SELECT COUNT(*)::int FROM client_companies) AS companies,
            (SELECT COUNT(*)::int FROM client_contacts) AS contacts,
            (SELECT COUNT(*)::int FROM versions) AS versions,
            (SELECT COUNT(*)::int FROM comments) AS comments,
            (SELECT COUNT(*)::int FROM invoices) AS invoices,
            (SELECT COUNT(*)::int FROM users) AS users,
            (SELECT COUNT(*)::int FROM milestone_templates) AS templates
        `)
      ).rows[0];
      expect(counts).toEqual({
        projects: 0,
        companies: 0,
        contacts: 0,
        versions: 0,
        comments: 0,
        invoices: 0,
        users: 3,
        templates: 3,
      });
    } finally {
      if (fs.existsSync(tmpCfgPath)) fs.rmSync(tmpCfgPath, { force: true });
      if (fs.existsSync(badCfgPath)) fs.rmSync(badCfgPath, { force: true });
    }
  });
});
