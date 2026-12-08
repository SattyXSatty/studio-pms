import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";

import { POST as postThreadMessage } from "@/app/api/threads/[id]/messages/route";
import { POST as postChangeRequest } from "@/app/api/projects/[id]/change-requests/route";
import { PATCH as patchChangeRequest } from "@/app/api/change-requests/[id]/route";
import { POST as postDecideCr } from "@/app/api/change-requests/[id]/decide/route";
import { POST as postApproveVersion } from "@/app/api/versions/[id]/approve/route";
import { GET as getMaster } from "@/app/api/deliverables/[id]/master/route";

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

describe("M7 Approvals, Scoped Threads & Change Requests", () => {
  beforeAll(() => {
    setClockOverride("2026-11-24T10:18:00+05:30");
  });

  beforeEach(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("Declined change request leaves obligations, allowance, and due date untouched; concurrent/double approval of extra round grants +1 allowance & 1 obligation ONCE", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const riyaHeaders = await sessionHeader("riya");
    const anikaHeaders = await sessionHeader("anika");
    const pool = getAdminPool();

    const dueBefore = (await pool.query(`SELECT current_due_date::text FROM projects WHERE id = 'XP-2611-009'`)).rows[0].current_due_date;

    // 1. Raise & price a timeline/out_of_scope CR, then Owner DECLINES it
    const crDeclineRes = await postChangeRequest(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/change-requests", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "out_of_scope",
          description: "Add exploded view animation",
          amountMinor: 7500000,
          daysImpact: 3,
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(crDeclineRes.status).toBe(201);
    const declCrId = (await crDeclineRes.json()).changeRequest.id;

    // Backup Anika CANNOT approve or decline priced CR -> 403
    const backupTry = await postDecideCr(
      makeReq(`http://127.0.0.1:3000/api/change-requests/${declCrId}/decide`, anikaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: declCrId }) }
    );
    expect(backupTry.status).toBe(403);

    // Owner Riya DECLINES -> price/time/obligations remain untouched
    const declRes = await postDecideCr(
      makeReq(`http://127.0.0.1:3000/api/change-requests/${declCrId}/decide`, riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "decline" }),
      }),
      { params: Promise.resolve({ id: declCrId }) }
    );
    expect(declRes.status).toBe(200);

    const dueAfterDecline = (await pool.query(`SELECT current_due_date::text FROM projects WHERE id = 'XP-2611-009'`)).rows[0].current_due_date;
    expect(dueAfterDecline).toBe(dueBefore);
    const declOb = await pool.query(`SELECT id FROM obligations WHERE id = $1`, [`ob_cr_${declCrId}`]);
    expect(declOb.rowCount).toBe(0);

    // 2. Raise & price an extra_round CR, then Owner approves it CONCURRENTLY TWICE
    const erRes = await postChangeRequest(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/change-requests", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "extra_round", description: "Request Round 4 for polish" }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(erRes.status).toBe(201);
    const erId = (await erRes.json()).changeRequest.id;

    // Sales prices extra round
    const priceRes = await patchChangeRequest(
      makeReq(`http://127.0.0.1:3000/api/change-requests/${erId}`, meeraHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor: 3500000, daysImpact: 1 }),
      }),
      { params: Promise.resolve({ id: erId }) }
    );
    expect(priceRes.status).toBe(200);

    // Concurrent double-approval by Riya -> ONE grant, ONE obligation, ONE date shift
    const [a1, a2] = await Promise.all([
      postDecideCr(
        makeReq(`http://127.0.0.1:3000/api/change-requests/${erId}/decide`, riyaHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve" }),
        }),
        { params: Promise.resolve({ id: erId }) }
      ),
      postDecideCr(
        makeReq(`http://127.0.0.1:3000/api/change-requests/${erId}/decide`, riyaHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve" }),
        }),
        { params: Promise.resolve({ id: erId }) }
      ),
    ]);
    expect([a1.status, a2.status]).toEqual([200, 200]);

    const adjCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM round_adjustments WHERE change_request_id = $1`, [erId]);
    expect(adjCount.rows[0].cnt).toBe(1);
    const obCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM obligations WHERE id = $1`, [`ob_cr_${erId}`]);
    expect(obCount.rows[0].cnt).toBe(1);
  });

  it("Enforces scoped threads and creative approval -> delivered without unlocking unpaid masters", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const anikaHeaders = await sessionHeader("anika");
    const rohanHeaders = await sessionHeader("rohan");

    // Client Owner posts to client thread (201) and gets 404 on internal thread
    const cMsg = await postThreadMessage(
      makeReq("http://127.0.0.1:3000/api/threads/thr_XP-2611-009_client/messages", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Looks great, ready for final sign-off." }),
      }),
      { params: Promise.resolve({ id: "thr_XP-2611-009_client" }) }
    );
    expect(cMsg.status).toBe(201);

    const iMsgDenied = await postThreadMessage(
      makeReq("http://127.0.0.1:3000/api/threads/thr_XP-2611-009_internal/messages", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Should not reach internal thread" }),
      }),
      { params: Promise.resolve({ id: "thr_XP-2611-009_internal" }) }
    );
    expect(iMsgDenied.status).toBe(404);

    // Assigned artist Rohan CAN post to internal thread
    const iMsgArtist = await postThreadMessage(
      makeReq("http://127.0.0.1:3000/api/threads/thr_XP-2611-009_internal/messages", rohanHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Compositing pass verified." }),
      }),
      { params: Promise.resolve({ id: "thr_XP-2611-009_internal" }) }
    );
    expect(iMsgArtist.status).toBe(201);

    // Backup Anika approves final creative version on XP-2611-009 (with prior milestones complete) -> project moves to delivered, 0 rounds charged, master STILL locked (404)
    const pool = getAdminPool();
    const sharedVRow = (
      await pool.query(
        `SELECT id, milestone_id FROM versions WHERE project_id = 'XP-2611-009' AND visibility = 'shared' ORDER BY number DESC LIMIT 1`
      )
    ).rows[0];
    const sharedV = sharedVRow.id;
    await pool.query(
      `UPDATE milestones SET status = 'done' WHERE project_id = 'XP-2611-009' AND id <> $1`,
      [sharedVRow.milestone_id]
    );

    const appRes = await postApproveVersion(
      makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/approve`, anikaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: sharedV }) }
    );
    expect(appRes.status).toBe(200);
    const appData = await appRes.json();
    expect(appData.roundsCharged).toBe(0);
    expect(appData.projectStage).toBe("delivered");

    // Master remains locked for Riya because final obligation is unpaid (FIN-02)
    const masterLocked = await getMaster(
      makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-hero/master", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009-hero" }) }
    );
    expect(masterLocked.status).toBe(404);
  });
});
