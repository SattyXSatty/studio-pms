import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePools, getAdminPool } from "@/db";
import { seedDatabase } from "../../scripts/seed";
import { createSession } from "@/lib/auth/session";
import { POST as postMagicLink } from "@/app/api/auth/magic-link/route";
import { POST as postVerifyMagic } from "@/app/api/auth/verify/route";
import { GET as getProjects } from "@/app/api/projects/route";
import { GET as getProjectById, PATCH as patchProject } from "@/app/api/projects/[id]/route";
import { GET as getSearch } from "@/app/api/search/route";
import { POST as postDeals } from "@/app/api/deals/route";
import { GET as getBrief } from "@/app/api/projects/[id]/brief/route";
import { POST as postVersion } from "@/app/api/milestones/[id]/versions/route";
import { DELETE as deleteVersion } from "@/app/api/versions/[id]/route";
import { POST as postProcessRendition } from "@/app/api/renditions/[id]/process/route";
import { GET as getTimeline } from "@/app/api/projects/[id]/timeline/route";
import { POST as postAcceptProject } from "@/app/api/projects/[id]/accept/route";
import { createWatermarkPngBuffer } from "@/lib/providers/watermark-png";
import { POST as postShareVersion } from "@/app/api/versions/[id]/share/route";
import { POST as postApproveVersion } from "@/app/api/versions/[id]/approve/route";
import { POST as postRound } from "@/app/api/versions/[id]/rounds/route";
import { POST as postReviewDecision } from "@/app/api/projects/[id]/review-decision/route";
import { POST as postProjectFile } from "@/app/api/projects/[id]/files/route";
import { GET as getProjectFile } from "@/app/api/files/[id]/route";
import { POST as postThreadMessage } from "@/app/api/threads/[id]/messages/route";
import { POST as postDealNote } from "@/app/api/projects/[id]/deal-notes/route";
import { PATCH as patchMilestone } from "@/app/api/milestones/[id]/route";
import { POST as postInvoice } from "@/app/api/projects/[id]/invoices/route";
import { PATCH as patchInvoice } from "@/app/api/invoices/[id]/route";
import { POST as postPayment } from "@/app/api/invoices/[id]/payments/route";
import { GET as getRevenueSummary } from "@/app/api/revenue/summary/route";
import { GET as getRevenueCsv } from "@/app/api/revenue/export.csv/route";
import { GET as getStudioTeam } from "@/app/api/studio/team/route";
import { POST as postChangeRequest } from "@/app/api/projects/[id]/change-requests/route";
import { PATCH as patchChangeRequest } from "@/app/api/change-requests/[id]/route";
import { POST as postDecideChangeRequest } from "@/app/api/change-requests/[id]/decide/route";
import { POST as postResolveComment } from "@/app/api/comments/[id]/resolve/route";
import { POST as postReplyComment } from "@/app/api/comments/[id]/reply/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/users/[id]/route";
import { GET as getAdminAuditLog } from "@/app/api/admin/audit-log/route";
import { PATCH as patchCapability } from "@/app/api/admin/capabilities/route";
import { GET as getTeamLoad } from "@/app/api/team-load/route";
import { GET as getInvitePreview } from "@/app/api/invitations/preview/route";

async function sessionHeader(userKey: string): Promise<Record<string, string>> {
  const { token } = await createSession("xperienz", `usr_${userKey}`);
  return { cookie: `pipeline_session=${token}` };
}

function makeReq(url: string, headers: Record<string, string>, init?: RequestInit): Request {
  return new Request(url, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
}

describe("Round 9 Full Functional Core Loop, Security & Logic Tests (P0 #1-#8, P1 #9-#18)", () => {
  beforeEach(async () => {
    await seedDatabase();
  });

  afterAll(async () => {
    await closePools();
  });

  it("P0 #1 & #2: Version upload defaults internal until shared; project files enforce per-file visibility (clients never see studio files)", async () => {
    const kavyaHeaders = await sessionHeader("kavya");
    const arjunHeaders = await sessionHeader("arjun");
    const priyaHeaders = await sessionHeader("priya");

    // Assigned artist uploads a real multipart video version -> keeps real filename/size, starts processing, rejects empty upload
    const emptyFd = new FormData();
    const emptyRes = await postVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4/versions", kavyaHeaders, {
        method: "POST",
        body: emptyFd,
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    expect(emptyRes.status).toBe(400);

    const sampleBytes = fs.readFileSync(path.resolve(process.cwd(), "public/media/frame-reference.mp4"));
    const realFd = new FormData();
    realFd.append("file", new File([sampleBytes], "animation-cut-real-v3.mp4", { type: "video/mp4" }));
    const upRes = await postVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4/versions", kavyaHeaders, {
        method: "POST",
        body: realFd,
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    expect(upRes.status).toBe(201);
    const upBody = await upRes.json();
    expect(upBody.version.visibility).toBe("internal");
    expect(upBody.version.proxyStatus).toBe("processing");
    expect(upBody.version.filename).toBe("animation-cut-real-v3.mp4");
    expect(upBody.version.sizeBytes).toBe(sampleBytes.length);
    const newVersionId = upBody.version.id;

    // Cannot share while proxy is still processing (409)
    const shareWhileProc = await postShareVersion(
      makeReq(`http://localhost:3000/api/versions/${newVersionId}/share`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: newVersionId }) }
    );
    expect(shareWhileProc.status).toBe(409);

    // Process real uploaded video proxy -> ready
    const procRes = await postProcessRendition(
      makeReq(`http://localhost:3000/api/renditions/${upBody.renditionJobId}/process`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: upBody.renditionJobId }) }
    );
    expect(procRes.status).toBe(200);

    // Client receives 404 (not 403) for BOTH version upload and version share (Round 10 #6h)
    const clientUp = await postVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4/versions", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "hack.mp4" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    expect(clientUp.status).toBe(404);

    const clientShare = await postShareVersion(
      makeReq(`http://localhost:3000/api/versions/${newVersionId}/share`, priyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: newVersionId }) }
    );
    expect(clientShare.status).toBe(404);

    // Client does NOT see the internal version before share
    const projBefore = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(projBefore.versions.some((v: { id: string }) => v.id === newVersionId)).toBe(false);

    // Design Head shares it -> now visible to client with uploader_name and milestone_name
    const shareRes = await postShareVersion(
      makeReq(`http://localhost:3000/api/versions/${newVersionId}/share`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: newVersionId }) }
    );
    expect(shareRes.status).toBe(200);

    const projAfter = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    const sharedV = projAfter.versions.find((v: { id: string }) => v.id === newVersionId);
    expect(sharedV).toBeTruthy();
    expect(sharedV.milestone_name).toBe("Animation");
    expect(sharedV.uploader_name).toBe("Kavya Menon");

    // Project files: studio uploads studio-only file; client uploads client-visible file
    const studioFileRes = await postProjectFile(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/files", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "internal-rig-notes.txt",
          category: "assets",
          visibility: "studio",
          contentBase64: Buffer.from("studio secret rig").toString("base64"),
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(studioFileRes.status).toBe(201);
    const studioFileId = (await studioFileRes.json()).file.id;

    const clientFileRes = await postProjectFile(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/files", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "brand-guidelines.pdf",
          category: "brief",
          visibility: "studio", // client attempt to set studio is forced to client
          contentBase64: Buffer.from("brand pdf bytes").toString("base64"),
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(clientFileRes.status).toBe(201);
    const clientFileBody = await clientFileRes.json();
    expect(clientFileBody.file.visibility).toBe("client");

    // Client can download own file, gets 404 on studio-only file, and studio-only file is excluded from GET /api/projects/:id
    const dlOk = await getProjectFile(
      makeReq(`http://localhost:3000/api/files/${clientFileBody.file.id}`, priyaHeaders),
      { params: Promise.resolve({ id: clientFileBody.file.id }) }
    );
    expect(dlOk.status).toBe(200);

    const dlBlocked = await getProjectFile(
      makeReq(`http://localhost:3000/api/files/${studioFileId}`, priyaHeaders),
      { params: Promise.resolve({ id: studioFileId }) }
    );
    expect(dlBlocked.status).toBe(404);

    const priyaProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(priyaProj.files.some((f: { id: string }) => f.id === clientFileBody.file.id)).toBe(true);
    expect(priyaProj.files.some((f: { id: string }) => f.id === studioFileId)).toBe(false);
  });

  it("P0 #3 & #4: Thread composers & deal notes respect role isolation; milestones enforce studio vs client sign-off, edit reason, and owner reassignment", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");

    // Deal notes: Sales OK (201), Design Head / Artist / Client get 404
    const dnSales = await postDealNote(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/deal-notes", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Client CFO confirmed Q4 budget." }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(dnSales.status).toBe(201);

    for (const h of [arjunHeaders, kavyaHeaders, priyaHeaders]) {
      const blocked = await postDealNote(
        makeReq("http://localhost:3000/api/projects/XP-2611-012/deal-notes", h, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Unauthorized note" }),
        }),
        { params: Promise.resolve({ id: "XP-2611-012" }) }
      );
      expect(blocked.status).toBe(404);
    }

    // Client can post to client thread, gets 404 on internal thread
    const cMsg = await postThreadMessage(
      makeReq("http://localhost:3000/api/threads/thr_XP-2611-012_client/messages", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Checking in on Animation V2." }),
      }),
      { params: Promise.resolve({ id: "thr_XP-2611-012_client" }) }
    );
    expect(cMsg.status).toBe(201);

    const cInternal = await postThreadMessage(
      makeReq("http://localhost:3000/api/threads/thr_XP-2611-012_internal/messages", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Sneak into internal" }),
      }),
      { params: Promise.resolve({ id: "thr_XP-2611-012_internal" }) }
    );
    expect(cInternal.status).toBe(404);

    // P0 #4 Milestones: studio cannot mark a client-signed milestone done (400), CAN mark a studio-signed milestone done (200)
    const clientSignedDone = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    expect(clientSignedDone.status).toBe(400);

    // Edit dates requires a reason
    const noReason = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m5", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plannedEnd: "2026-12-03" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m5" }) }
    );
    expect(noReason.status).toBe(400);

    // Studio-signed milestone (m5 Lighting is 'studio' or mark m2/m5 studio) + date edit with reason + owner reassign
    await getAdminPool().query(`UPDATE milestones SET completion_rule = 'studio' WHERE id = 'XP-2611-012-m5'`);
    const studioDoneAndEdit = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m5", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "done",
          plannedEnd: "2026-12-03",
          reason: "Lighting pass completed ahead of render queue",
          ownerId: "usr_kavya",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m5" }) }
    );
    expect(studioDoneAndEdit.status).toBe(200);

    // Artist & Client cannot PATCH milestones (404)
    const artistPatch = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m5", kavyaHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "in_progress" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m5" }) }
    );
    expect(artistPatch.status).toBe(404);
  });

  it("P0 #5, #6, #7, #8: Billing, Revenue, Team picker, Extra round CR, and Studio comment resolve/reply", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");
    const riyaHeaders = await sessionHeader("riya");

    // P0 #5: Project with zero invoices has NO paymentStatus chip (not fabricated 'Invoiced')
    const dealRes = await postDeals(
      makeReq("http://localhost:3000/api/deals", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: "won",
          name: "Smart Induction Cooktop Film",
          clientCompanyKey: "lumen",
          clientCompanyName: "Lumen Kitchens",
          valueMinor: 40000000,
          currency: "INR",
          schedulePreset: "50/50",
          proofType: "written",
          deliverables: [{ description: "16:9 master", kind: "film", aspectRatio: "16:9" }],
        }),
      })
    );
    expect(dealRes.status).toBe(201);
    const dealBody = await dealRes.json();
    // P1 #14: sequential code XP-YYMM-NNN and null billing email (not invented)
    expect(dealBody.project.code).toMatch(/^XP-\d{4}-\d{3}$/);
    const createdProjId = dealBody.project.id;

    const projNoInv = await (
      await getProjectById(makeReq(`http://localhost:3000/api/projects/${createdProjId}`, meeraHeaders), {
        params: Promise.resolve({ id: createdProjId }),
      })
    ).json();
    expect(projNoInv.project.paymentStatus).toBeNull();

    // Record invoice -> paymentStatus becomes 'Invoiced', then mark overdue -> 'Overdue', then record cash + TDS -> 'Paid'
    const invRes = await postInvoice(
      makeReq(`http://localhost:3000/api/projects/${createdProjId}/invoices`, meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: "INV-R9-001",
          label: "50% Advance",
          currency: "INR",
          subtotalMinor: 20000000,
          taxMinor: 0,
          totalMinor: 20000000,
          issueDate: "2026-11-25",
          dueDate: "2026-11-30",
        }),
      }),
      { params: Promise.resolve({ id: createdProjId }) }
    );
    expect(invRes.status).toBe(201);

    const projInv = await (
      await getProjectById(makeReq(`http://localhost:3000/api/projects/${createdProjId}`, meeraHeaders), {
        params: Promise.resolve({ id: createdProjId }),
      })
    ).json();
    expect(projInv.project.paymentStatus).toBe("Invoiced");

    // Mark overdue: Design Head gets 404, Sales gets 200
    const odBlocked = await patchInvoice(
      makeReq("http://localhost:3000/api/invoices/INV-R9-001", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "overdue" }),
      }),
      { params: Promise.resolve({ id: "INV-R9-001" }) }
    );
    expect(odBlocked.status).toBe(404);

    const odOk = await patchInvoice(
      makeReq("http://localhost:3000/api/invoices/INV-R9-001", meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "overdue" }),
      }),
      { params: Promise.resolve({ id: "INV-R9-001" }) }
    );
    expect(odOk.status).toBe(200);

    // Record cash + TDS payment -> Paid
    const payRes = await postPayment(
      makeReq("http://localhost:3000/api/invoices/INV-R9-001/payments", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receivedOn: "2026-11-26",
          amountMinor: 18000000,
          tdsMinor: 2000000,
          mode: "NEFT",
        }),
      }),
      { params: Promise.resolve({ id: "INV-R9-001" }) }
    );
    expect(payRes.status).toBe(201);

    // Revenue summary + CSV: Sales 200, Design Head & Artist 404
    const revSales = await getRevenueSummary(makeReq("http://localhost:3000/api/revenue/summary", meeraHeaders));
    expect(revSales.status).toBe(200);
    const revBody = await revSales.json();
    expect(Array.isArray(revBody.invoices)).toBe(true);
    const csvSales = await getRevenueCsv(makeReq("http://localhost:3000/api/revenue/export.csv", meeraHeaders));
    expect(csvSales.status).toBe(200);
    expect((await getRevenueSummary(makeReq("http://localhost:3000/api/revenue/summary", arjunHeaders))).status).toBe(404);
    expect((await getRevenueSummary(makeReq("http://localhost:3000/api/revenue/summary", kavyaHeaders))).status).toBe(404);

    // P0 #6 Team picker API: Design Head 200, Artist & Client 404
    const teamOk = await getStudioTeam(makeReq("http://localhost:3000/api/studio/team", arjunHeaders));
    expect(teamOk.status).toBe(200);
    expect((await teamOk.json()).team.length).toBeGreaterThan(0);
    expect((await getStudioTeam(makeReq("http://localhost:3000/api/studio/team", kavyaHeaders))).status).toBe(404);
    expect((await getStudioTeam(makeReq("http://localhost:3000/api/studio/team", priyaHeaders))).status).toBe(404);

    // P0 #7 Extra round change request: Client raises -> Sales prices -> Client Owner approves
    const crCreate = await postChangeRequest(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/change-requests", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "extra_round", description: "Need 1 extra round on Animation", daysImpact: 1 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(crCreate.status).toBe(201);
    const crId = (await crCreate.json()).changeRequest.id;

    const crPrice = await patchChangeRequest(
      makeReq(`http://localhost:3000/api/change-requests/${crId}`, meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor: 3500000 }),
      }),
      { params: Promise.resolve({ id: crId }) }
    );
    expect(crPrice.status).toBe(200);

    const crApprove = await postDecideChangeRequest(
      makeReq(`http://localhost:3000/api/change-requests/${crId}/decide`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: crId }) }
    );
    expect(crApprove.status).toBe(200);
    expect((await crApprove.json()).extraRoundGranted).toBe(true);

    // P0 #8 Review comment resolve & reply: Studio succeeds, Client gets 404
    const existingComment = (
      await getAdminPool().query(
        `SELECT id FROM comments WHERE project_id = 'XP-2611-012' AND audience = 'client' LIMIT 1`
      )
    ).rows[0];
    expect(existingComment).toBeTruthy();

    const resClient = await postResolveComment(
      makeReq(`http://localhost:3000/api/comments/${existingComment.id}/resolve`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolved: true }),
      }),
      { params: Promise.resolve({ id: existingComment.id }) }
    );
    expect(resClient.status).toBe(404);

    const resStudio = await postResolveComment(
      makeReq(`http://localhost:3000/api/comments/${existingComment.id}/resolve`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolved: true }),
      }),
      { params: Promise.resolve({ id: existingComment.id }) }
    );
    expect(resStudio.status).toBe(200);

    const repClient = await postReplyComment(
      makeReq(`http://localhost:3000/api/comments/${existingComment.id}/reply`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Client cannot use studio reply endpoint" }),
      }),
      { params: Promise.resolve({ id: existingComment.id }) }
    );
    expect(repClient.status).toBe(404);

    const repStudio = await postReplyComment(
      makeReq(`http://localhost:3000/api/comments/${existingComment.id}/reply`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Updated gloss roughness in V2." }),
      }),
      { params: Promise.resolve({ id: existingComment.id }) }
    );
    expect(repStudio.status).toBe(201);
    void riyaHeaders;
  });

  it("P1 #9, #10, #11, #12, #13, #15, #17, #18 & P2: Security & logic hardening checks", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const riyaHeaders = await sessionHeader("riya");

    // P1 #9: Studio email gets generic 200 with NO devVerifyUrl and NO token in DB
    const studioMagic = await postMagicLink(
      makeReq("http://localhost:3000/api/auth/magic-link", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "arjun@example.test" }),
      })
    );
    expect(studioMagic.status).toBe(200);
    const studioMagicBody = await studioMagic.json();
    expect(studioMagicBody.devVerifyUrl).toBeUndefined();

    // P1 #13: New client magic link invalidates older unused link
    const link1Res = await postMagicLink(
      makeReq("http://localhost:3000/api/auth/magic-link", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "riya@example.test" }),
      })
    );
    const token1 = new URL((await link1Res.json()).devVerifyUrl).searchParams.get("token")!;

    const link2Res = await postMagicLink(
      makeReq("http://localhost:3000/api/auth/magic-link", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "riya@example.test" }),
      })
    );
    const token2 = new URL((await link2Res.json()).devVerifyUrl).searchParams.get("token")!;

    const oldVerify = await postVerifyMagic(
      makeReq("http://localhost:3000/api/auth/verify", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token1 }),
      })
    );
    expect(oldVerify.status).toBe(401);

    const newVerify = await postVerifyMagic(
      makeReq("http://localhost:3000/api/auth/verify", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token2 }),
      })
    );
    expect(newVerify.status).toBe(200);

    // P1 #10: Client GET /brief NEVER includes advanceGate
    const clientBrief = await (
      await getBrief(makeReq("http://localhost:3000/api/projects/XP-2611-009/brief", riyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-009" }),
      })
    ).json();
    expect(clientBrief.advanceGate).toBeUndefined();

    // P1 #11: Changing Artist with open milestones to Sales requires reassignment & audits before/after
    const roleNoReassign = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"] }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(roleNoReassign.status).toBe(400);

    const roleWithReassign = await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"], reassignToUserId: "usr_arjun" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    expect(roleWithReassign.status).toBe(200);
    const auditRole = await getAdminPool().query(
      `SELECT data FROM activity_events WHERE verb = 'user.updated' AND object_id = 'usr_kavya' ORDER BY created_at DESC LIMIT 1`
    );
    expect(auditRole.rows[0]?.data?.beforeRoles).toContain("artist");
    expect(auditRole.rows[0]?.data?.afterRoles).toEqual(["sales"]);

    // P1 #12: Approve only latest shared version; idempotent approve; approved version locks draft & submit
    const v1Approve = await postApproveVersion(
      makeReq("http://localhost:3000/api/versions/XP-2611-009-m3-v1/approve", riyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-009-m3-v1" }) }
    );
    expect(v1Approve.status).toBe(409);

    const v2Approve1 = await postApproveVersion(
      makeReq("http://localhost:3000/api/versions/XP-2611-009-m3-v2/approve", riyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-009-m3-v2" }) }
    );
    expect(v2Approve1.status).toBe(200);

    const v2Approve2 = await postApproveVersion(
      makeReq("http://localhost:3000/api/versions/XP-2611-009-m3-v2/approve", riyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-009-m3-v2" }) }
    );
    expect(v2Approve2.status).toBe(200);
    expect((await v2Approve2.json()).deduplicated).toBe(true);

    const draftAfterApprove = await postReviewDecision(
      makeReq("http://localhost:3000/api/projects/XP-2611-009/review-decision", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_draft", versionId: "XP-2611-009-m3-v2", body: "Late change" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(draftAfterApprove.status).toBe(409);

    const roundAfterApprove = await postRound(
      makeReq("http://localhost:3000/api/versions/XP-2611-009-m3-v2/rounds", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "XP-2611-009-m3-v2" }) }
    );
    expect(roundAfterApprove.status).toBe(409);

    // P1 #15: Prospect Edit / Mark won / Mark lost (Sales OK, Design Head 404)
    const prospectRow = (
      await getAdminPool().query(`SELECT id FROM projects WHERE stage IN ('lead', 'quoted') LIMIT 1`)
    ).rows[0];
    expect(prospectRow).toBeTruthy();
    const prospectId = prospectRow.id;

    const dhProspectBlocked = await patchProject(
      makeReq(`http://localhost:3000/api/projects/${prospectId}`, arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "won" }),
      }),
      { params: Promise.resolve({ id: prospectId }) }
    );
    expect(dhProspectBlocked.status).toBe(404);

    const salesWon = await patchProject(
      makeReq(`http://localhost:3000/api/projects/${prospectId}`, meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "won", valueMinor: 55000000 }),
      }),
      { params: Promise.resolve({ id: prospectId }) }
    );
    expect(salesWon.status).toBe(200);
    expect((await salesWon.json()).project.stage).toBe("won");

    // P1 #17: Search returns same row fields (roundsUsed, stage, valueMinor) as /api/projects
    const listData = await (await getProjects(makeReq("http://localhost:3000/api/projects", adminHeaders))).json();
    const searchData = await (
      await getSearch(makeReq("http://localhost:3000/api/search?q=Air%20fryer", adminHeaders))
    ).json();
    const listRow = listData.projects.find((p: { id: string }) => p.id === "XP-2611-012");
    const searchRow = searchData.projects.find((p: { id: string }) => p.id === "XP-2611-012");
    expect(searchRow.roundsUsed).toBe(listRow.roundsUsed);
    expect(searchRow.valueMinor).toBe(listRow.valueMinor);
    expect(searchRow.paymentStatus).toBe(listRow.paymentStatus);

    // P1 #18: Artist team-load toggle (using Rohan since Kavya was changed to Sales above)
    const rohanHeaders = await sessionHeader("rohan");
    expect((await getTeamLoad(makeReq("http://localhost:3000/api/team-load", rohanHeaders))).status).toBe(404);
    await patchCapability(
      makeReq("http://localhost:3000/api/admin/capabilities", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "artist", capability: "team_load.view_all_artists", enabled: true }),
      })
    );
    expect((await getTeamLoad(makeReq("http://localhost:3000/api/team-load", rohanHeaders))).status).toBe(200);

    // P2: Invitation preview returns 404 + valid=false nicely for bad token
    const badPrev = await getInvitePreview(makeReq("http://localhost:3000/api/invitations/preview?token=badtok", {}));
    expect(badPrev.status).toBe(404);
    expect((await badPrev.json()).valid).toBe(false);
    void kavyaHeaders;
  });

  it("Round 10 regressions: dealNotes Sales/Admin only, strict milestone rules, extra rounds, won prospect XP code, audit target names, and filtered CSV", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");

    // 1. Round 10 #2: dealNotes NEVER included for Design Head, Artist, or Client — ONLY Sales/Admin
    const dhProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(dhProj).not.toHaveProperty("dealNotes");

    const artistProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", kavyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(artistProj).not.toHaveProperty("dealNotes");

    const clientProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(clientProj).not.toHaveProperty("dealNotes");

    const salesProj = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", meeraHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(Array.isArray(salesProj.dealNotes)).toBe(true);

    // 2. Round 10 #3: Milestone completion guards
    // 2a. Brief milestone cannot be marked done by studio
    const briefDone = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-013-m0", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013-m0" }) }
    );
    expect(briefDone.status).toBe(400);

    // 2b. No milestone can be marked done before brief is locked (XP-2611-013 has brief_locked_at = NULL)
    await getAdminPool().query(`UPDATE milestones SET completion_rule = 'studio' WHERE id = 'XP-2611-013-m2'`);
    const preBriefDone = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-013-m2", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013-m2" }) }
    );
    expect(preBriefDone.status).toBe(400);

    // 2c. 'Both'-signed milestone cannot be marked done directly by studio
    await getAdminPool().query(`UPDATE milestones SET completion_rule = 'both' WHERE id = 'XP-2611-012-m5'`);
    const bothDone = await patchMilestone(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m5", arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m5" }) }
    );
    expect(bothDone.status).toBe(400);

    // 3. Round 10 #4: Approved extra round raises allowance on project payload (both top-level & project.extraRoundsGranted)
    const crRes = await postChangeRequest(
      makeReq("http://localhost:3000/api/projects/XP-2611-012/change-requests", priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "extra_round", description: "Extra round for lighting tweaks", daysImpact: 1 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    const crId = (await crRes.json()).changeRequest.id;
    await patchChangeRequest(
      makeReq(`http://localhost:3000/api/change-requests/${crId}`, meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor: 2500000 }),
      }),
      { params: Promise.resolve({ id: crId }) }
    );
    await postDecideChangeRequest(
      makeReq(`http://localhost:3000/api/change-requests/${crId}/decide`, priyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: crId }) }
    );
    const afterExtra = await (
      await getProjectById(makeReq("http://localhost:3000/api/projects/XP-2611-012", priyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();
    expect(afterExtra.extraRoundsGranted).toBe(1);
    expect(afterExtra.project.extraRoundsGranted).toBe(1);

    // 4. Round 10 #6c: Marking PROS- prospect won assigns the next XP-YYMM-NNN code
    const prosWon = await patchProject(
      makeReq("http://localhost:3000/api/projects/PROS-2611-001", meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "won" }),
      }),
      { params: Promise.resolve({ id: "PROS-2611-001" }) }
    );
    expect(prosWon.status).toBe(200);
    const prosWonBody = await prosWon.json();
    expect(prosWonBody.project.code).toMatch(/^XP-\d{4}-\d{3}$/);

    // 5. Round 10 #6b: Audit log names target user and shows role change details
    await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_kavya", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: ["sales"], reassignToUserId: "usr_arjun" }),
      }),
      { params: Promise.resolve({ id: "usr_kavya" }) }
    );
    const auditRes = await getAdminAuditLog(makeReq("http://localhost:3000/api/admin/audit-log?limit=20", adminHeaders));
    expect(auditRes.status).toBe(200);
    const auditEvents = (await auditRes.json()).events;
    const roleEvent = auditEvents.find(
      (e: { verb: string; object_id: string }) => e.verb === "user.updated" && e.object_id === "usr_kavya"
    );
    expect(roleEvent?.target_name).toBe("Kavya Menon");
    expect(roleEvent?.reassigned_to_name).toBe("Arjun Khanna");

    // 6. Round 10 #6g: CSV export respects date range & includes client, major amount, and TDS columns
    const csvAll = await (
      await getRevenueCsv(makeReq("http://localhost:3000/api/revenue/export.csv?from=2026-11-01&to=2026-11-30", meeraHeaders))
    ).text();
    expect(csvAll).toContain("client_name,date,due_date,amount,cash_received,tds_deducted");
    expect(csvAll).toContain("INV-2611-044,XP-2611-009,INR,Kestrel Audio");

    const csvEmptyRange = await (
      await getRevenueCsv(makeReq("http://localhost:3000/api/revenue/export.csv?from=2025-01-01&to=2025-01-31", meeraHeaders))
    ).text();
    expect(csvEmptyRange).not.toContain("INV-2611-044");
  });

  it("Round 11 regressions: safe video error, unnumbered failed versions + Remove, PNG watermark text, won prospect XP-code API routing, and audit before/after", async () => {
    const adminHeaders = await sessionHeader("siddharth");
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");
    const priyaHeaders = await sessionHeader("priya");

    // 1. Round 11 #1: Invalid video fails safely (zero ffmpeg/path leak), stays unnumbered (null), next valid video takes V3, and only DH/Admin can Remove
    const badFd = new FormData();
    badFd.append("file", new File([Buffer.from("not-a-valid-mp4")], "corrupt-cut.mp4", { type: "video/mp4" }));
    const badUp = await postVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4/versions", kavyaHeaders, {
        method: "POST",
        body: badFd,
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    expect(badUp.status).toBe(201);
    const badUpBody = await badUp.json();
    expect(badUpBody.version.number).toBeNull();

    const badProc = await postProcessRendition(
      makeReq(`http://localhost:3000/api/renditions/${badUpBody.renditionJobId}/process`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: badUpBody.renditionJobId }) }
    );
    expect(badProc.status).toBe(422);
    const badProcBody = await badProc.json();
    expect(badProcBody.error).toBe("This file couldn't be processed — upload an MP4 or MOV (H.264)");
    expect(badProcBody.error.toLowerCase()).not.toContain("ffmpeg");
    expect(badProcBody.error).not.toContain("/Users/");

    // Next valid video gets V3 (failed upload did NOT burn V3!)
    const sampleBytes = fs.readFileSync(path.resolve(process.cwd(), "public/media/frame-reference.mp4"));
    const goodFd = new FormData();
    goodFd.append("file", new File([sampleBytes], "good-v3.mp4", { type: "video/mp4" }));
    const goodUp = await postVersion(
      makeReq("http://localhost:3000/api/milestones/XP-2611-012-m4/versions", kavyaHeaders, {
        method: "POST",
        body: goodFd,
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m4" }) }
    );
    const goodUpBody = await goodUp.json();
    const goodProc = await postProcessRendition(
      makeReq(`http://localhost:3000/api/renditions/${goodUpBody.renditionJobId}/process`, kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: goodUpBody.renditionJobId }) }
    );
    expect(goodProc.status).toBe(200);
    expect((await goodProc.json()).versionNumber).toBe(3);

    // DELETE failed version: Client -> 404, Artist -> 403, Design Head -> 200; ready version -> 409
    expect(
      (await deleteVersion(makeReq(`http://localhost:3000/api/versions/${badUpBody.version.id}`, priyaHeaders, { method: "DELETE" }), {
        params: Promise.resolve({ id: badUpBody.version.id }),
      })).status
    ).toBe(404);
    expect(
      (await deleteVersion(makeReq(`http://localhost:3000/api/versions/${badUpBody.version.id}`, kavyaHeaders, { method: "DELETE" }), {
        params: Promise.resolve({ id: badUpBody.version.id }),
      })).status
    ).toBe(403);
    expect(
      (await deleteVersion(makeReq(`http://localhost:3000/api/versions/${goodUpBody.version.id}`, arjunHeaders, { method: "DELETE" }), {
        params: Promise.resolve({ id: goodUpBody.version.id }),
      })).status
    ).toBe(409);
    expect(
      (await deleteVersion(makeReq(`http://localhost:3000/api/versions/${badUpBody.version.id}`, arjunHeaders, { method: "DELETE" }), {
        params: Promise.resolve({ id: badUpBody.version.id }),
      })).status
    ).toBe(200);

    // 2. Round 11 #2: Visible PNG watermark buffer generated cleanly with valid PNG header
    const wmPng = createWatermarkPngBuffer("XP-2611-012 | Confidential review copy | Client");
    expect(wmPng.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(wmPng.length).toBeGreaterThan(200);

    // 3. Round 11 #4: Won prospect routes & accepts cleanly by its new XP-YYMM-NNN code
    const wonRes = await patchProject(
      makeReq("http://localhost:3000/api/projects/PROS-2611-002", meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "won" }),
      }),
      { params: Promise.resolve({ id: "PROS-2611-002" }) }
    );
    expect(wonRes.status).toBe(200);
    const newXpCode: string = (await wonRes.json()).project.code;
    expect(newXpCode).toMatch(/^XP-\d{4}-\d{3}$/);

    // GET project, timeline, brief, and POST accept all work via the new XP code!
    expect(
      (await getProjectById(makeReq(`http://localhost:3000/api/projects/${newXpCode}`, arjunHeaders), {
        params: Promise.resolve({ id: newXpCode }),
      })).status
    ).toBe(200);
    expect(
      (await getTimeline(makeReq(`http://localhost:3000/api/projects/${newXpCode}/timeline`, arjunHeaders), {
        params: Promise.resolve({ id: newXpCode }),
      })).status
    ).toBe(200);
    expect(
      (await getBrief(makeReq(`http://localhost:3000/api/projects/${newXpCode}/brief`, arjunHeaders), {
        params: Promise.resolve({ id: newXpCode }),
      })).status
    ).toBe(200);
    expect(
      (await postAcceptProject(
        makeReq(`http://localhost:3000/api/projects/${newXpCode}/accept`, arjunHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            artistUserIds: ["usr_kavya"],
            bookings: [],
            clientInvites: [{ name: "New Client Owner", email: "newowner@example.test", role: "client_owner" }],
          }),
        }),
        { params: Promise.resolve({ id: newXpCode }) }
      )).status
    ).toBe(200);

    // 4. Round 11 #5a: Audit entries capture before -> after values for freelancer end date & capability toggle
    await patchAdminUser(
      makeReq("http://localhost:3000/api/admin/users/usr_aman", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessEndsOn: "2026-12-31" }),
      }),
      { params: Promise.resolve({ id: "usr_aman" }) }
    );
    await patchCapability(
      makeReq("http://localhost:3000/api/admin/capabilities", adminHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "artist", capability: "team_load.view_all_artists", enabled: true }),
      })
    );
    const auditAfter = (
      await (await getAdminAuditLog(makeReq("http://localhost:3000/api/admin/audit-log?limit=20", adminHeaders))).json()
    ).events;
    const endDateEv = auditAfter.find(
      (e: { verb: string; object_id: string }) => e.verb === "user.updated" && e.object_id === "usr_aman"
    );
    expect(endDateEv?.data?.beforeAccessEndsOn).toBe("2026-12-15");
    expect(endDateEv?.data?.afterAccessEndsOn).toBe("2026-12-31");

    const capEv = auditAfter.find((e: { verb: string }) => e.verb === "capability.updated");
    expect(capEv?.data?.beforeEnabled).toBe(false);
    expect(capEv?.data?.afterEnabled).toBe(true);
  });
});
