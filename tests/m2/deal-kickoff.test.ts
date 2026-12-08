import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool, withAuthContext, type AuthContext } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/providers/email";
import { clearCapturedWhatsAppMessages, getCapturedWhatsAppMessages } from "@/lib/providers/whatsapp";
import { splitObligations, SCHEDULE_PRESETS } from "@/lib/deals/obligations";

import { POST as postDeal } from "@/app/api/deals/route";
import { POST as postAcceptProject } from "@/app/api/projects/[id]/accept/route";
import { POST as postAcceptInvite } from "@/app/api/invitations/accept/route";
import { GET as getDeliverables, POST as postDeliverable } from "@/app/api/projects/[id]/deliverables/route";
import { GET as getTeamLoad } from "@/app/api/team-load/route";
import { GET as getMyLoad } from "@/app/api/me/load/route";
import { GET as getProjectById } from "@/app/api/projects/[id]/route";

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

describe("M2 Confirmed Deal, Kickoff, Dated Bookings & Invitations", () => {
  beforeAll(() => {
    setClockOverride("2026-11-24T10:18:00+05:30");
  });

  beforeEach(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    clearCapturedEmails();
    clearCapturedWhatsAppMessages();
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("Obligation splitter allocates integer minor units with residual rounding to final installment", () => {
    const split = splitObligations(100001, "INR", SCHEDULE_PRESETS["40/40/20"]);
    expect(split.map((s) => s.principalMinor)).toEqual([40000, 40000, 20001]);
    expect(split.reduce((sum, s) => sum + s.principalMinor, 0)).toBe(100001);
  });

  it("SCOPE-01: Call-only confirmed deal sets proof_pending, deduplicates on replay, notifies Design Head without amounts, and routes new uncontracted edit to out_of_scope CR", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");

    const dealPayload = {
      idempotencyKey: "handoff-bosch-drill-2026",
      stage: "won",
      code: "XP-2611-021",
      name: "Bosch Cordless Drill Launch Film",
      campaignKey: "bosch-q4-26",
      clientCompanyKey: "bosch",
      clientCompanyName: "Bosch Power Tools",
      billingContactEmail: "bosch-ap@example.test",
      valueMinor: 55000000,
      currency: "INR",
      schedulePreset: "50/50",
      proofType: "call_only",
      callConfirmationNote: "Confirmed on call with Bosch Brand Manager on 24 Nov 2026; PO pending.",
      dealNote: "Enterprise brand launch; strict embargo until Dec 15.",
      deliverables: [
        { description: "Hero 20 s product film", kind: "film", aspectRatio: "16:9", formats: ["MP4"] },
        { description: "Agreed portrait crop", kind: "cutdown", aspectRatio: "9:16", formats: ["MP4"] },
      ],
    };

    // 1. First Won handoff creates project, 2 deliverables, 2 obligations, 1 deal.won event
    const res1 = await postDeal(
      makeReq("http://127.0.0.1:3000/api/deals", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dealPayload),
      })
    );
    expect(res1.status).toBe(201);
    const data1 = await res1.json();
    expect(data1.deduplicated).toBe(false);
    expect(data1.project.proofPending).toBe(true);
    expect(data1.project.proofOnFile).toBe(false);
    expect(data1.deliverables.length).toBe(2);
    expect(data1.obligations.length).toBe(2);

    // 2. Replay with same idempotencyKey returns existing project without duplicating obligations or events
    const res2 = await postDeal(
      makeReq("http://127.0.0.1:3000/api/deals", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dealPayload),
      })
    );
    expect(res2.status).toBe(200);
    const data2 = await res2.json();
    expect(data2.deduplicated).toBe(true);
    expect(data2.project.id).toBe("XP-2611-021");

    const pool = getAdminPool();
    const obCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM obligations WHERE project_id = 'XP-2611-021'`);
    expect(obCount.rows[0].cnt).toBe(2);
    const outboxCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM outbox_events WHERE project_id = 'XP-2611-021' AND event_type = 'deal.won'`);
    expect(outboxCount.rows[0].cnt).toBe(1);

    // Design Head notification contains ZERO amounts
    const dhEmail = getCapturedEmails().find((e) => e.to === "arjun@example.test");
    expect(dhEmail).toBeTruthy();
    expect(dhEmail!.text).not.toContain("550000");

    // 3. Requesting a new uncontracted 6-second edit raises an out_of_scope CR and preserves original deliverables
    const extraRes = await postDeliverable(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-021/deliverables", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "New 6-second bumper edit", kind: "cutdown", aspectRatio: "16:9" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-021" }) }
    );
    expect(extraRes.status).toBe(202);
    const extraData = await extraRes.json();
    expect(extraData.requiresChangeRequest).toBe(true);
    expect(extraData.changeRequest.type).toBe("out_of_scope");

    const delRes = await getDeliverables(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-021/deliverables", arjunHeaders),
      { params: Promise.resolve({ id: "XP-2611-021" }) }
    );
    const delList = (await delRes.json()).deliverables;
    expect(delList.length).toBe(2); // Original accepted scope untouched
  });

  it("Producer accepts XP-2611-014 idempotently (and under concurrency), sends zero-auth WA link, and enforces zero client access before invite acceptance", async () => {
    const arjunHeaders = await sessionHeader("arjun");

    const acceptBody = {
      idempotencyKey: "kickoff-northwind-014",
      artistUserIds: ["usr_rohan", "usr_kavya"],
      bookings: [
        { artistUserId: "usr_rohan", bookingDate: "2026-11-25", minutes: 240 },
        { artistUserId: "usr_kavya", bookingDate: "2026-11-26", minutes: 480 },
      ],
      clientInvites: [
        { email: "nisha@example.test", name: "Nisha Rao", role: "client_owner" },
        { email: "rahul@example.test", name: "Rahul Iyer", role: "client_reviewer", isBackupApprover: true },
      ],
    };

    // Concurrent accept requests on XP-2611-014: one commits, replay deduplicates
    const [r1, r2] = await Promise.all([
      postAcceptProject(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-014/accept", arjunHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(acceptBody),
        }),
        { params: Promise.resolve({ id: "XP-2611-014" }) }
      ),
      postAcceptProject(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-014/accept", arjunHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(acceptBody),
        }),
        { params: Promise.resolve({ id: "XP-2611-014" }) }
      ),
    ]);

    expect([r1.status, r2.status]).toEqual([200, 200]);
    const bodies = [await r1.json(), await r2.json()];
    expect(bodies.filter((b) => !b.deduplicated).length).toBe(1);
    expect(bodies.filter((b) => b.deduplicated).length).toBe(1);

    // WhatsApp invite links NEVER contain auth/invite tokens
    const waMsgs = getCapturedWhatsAppMessages();
    expect(waMsgs.length).toBeGreaterThan(0);
    for (const m of waMsgs) {
      expect(m.url).not.toMatch(/token=|session=|auth=/i);
    }

    // Billing-only contact (northwind-billing@example.test) was NOT invited
    const inviteEmails = getCapturedEmails().map((e) => e.to);
    expect(inviteEmails).toContain("nisha@example.test");
    expect(inviteEmails).not.toContain("northwind-billing@example.test");

    // Extract Nisha's raw invite token from captured email
    const nishaEmail = getCapturedEmails().find((e) => e.to === "nisha@example.test");
    const inviteUrl = new URL(String(nishaEmail!.metadata!.inviteUrl));
    const nishaToken = inviteUrl.searchParams.get("token")!;

    // BEFORE acceptance: Nisha has ZERO access to XP-2611-014 (even with a DB session, status='invited')
    const preSession = await createSession("xperienz", "usr_nisha");
    const preRes = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-014", new Headers({ Authorization: `Bearer ${preSession.token}` })),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(preRes.status).toBe(401);

    // Accept invitation -> activates Nisha & grants access to XP-2611-014 ONLY
    const accRes = await postAcceptInvite(
      new Request("http://127.0.0.1:3000/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: nishaToken }),
      })
    );
    expect(accRes.status).toBe(200);
    const accData = await accRes.json();
    const nishaHeaders = new Headers({ Authorization: `Bearer ${accData.sessionToken}` });

    const postRes = await getProjectById(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-014", nishaHeaders),
      { params: Promise.resolve({ id: "XP-2611-014" }) }
    );
    expect(postRes.status).toBe(200);
    expect((await postRes.json()).project.stage).toBe("kickoff");
  });

  it("Weekly dated bookings match docs/test-vectors.json exactly and enforce role isolation on team load", async () => {
    const vectors = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "docs/test-vectors.json"), "utf8")
    );

    const arjunHeaders = await sessionHeader("arjun");
    const meeraHeaders = await sessionHeader("meera");
    const kavyaHeaders = await sessionHeader("kavya");
    const riyaHeaders = await sessionHeader("riya");

    // 1. Design Head gets exact weekly_booking_minutes vector
    const loadRes = await getTeamLoad(
      makeReq("http://127.0.0.1:3000/api/team-load?weekStart=2026-11-23&weekEnd=2026-11-28", arjunHeaders)
    );
    expect(loadRes.status).toBe(200);
    const loadData = await loadRes.json();
    const actualMap: Record<string, number> = {};
    for (const a of loadData.artists) {
      actualMap[a.artistKey] = a.totalMinutes;
    }
    expect(actualMap).toEqual(vectors.weekly_booking_minutes);

    // 2. Sales, Artist, and Client get 404 on /api/team-load
    for (const h of [meeraHeaders, kavyaHeaders, riyaHeaders]) {
      const denied = await getTeamLoad(
        makeReq("http://127.0.0.1:3000/api/team-load?weekStart=2026-11-23&weekEnd=2026-11-28", h)
      );
      expect(denied.status).toBe(404);
    }

    // 3. Artist (Kavya) sees OWN load only on /api/me/load (1920 min) & RLS blocks other artists' bookings
    const myLoadRes = await getMyLoad(
      makeReq("http://127.0.0.1:3000/api/me/load?weekStart=2026-11-23&weekEnd=2026-11-28", kavyaHeaders)
    );
    expect(myLoadRes.status).toBe(200);
    const myLoadData = await myLoadRes.json();
    expect(myLoadData.totalMinutes).toBe(1920);

    // Direct RLS check on dated_bookings for Kavya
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
    const rlsRows = await withAuthContext(kavyaCtx, async (c) => {
      return (await c.query(`SELECT DISTINCT artist_id FROM dated_bookings`)).rows;
    });
    expect(rlsRows.map((r) => r.artist_id)).toEqual(["usr_kavya"]);
  });
});
