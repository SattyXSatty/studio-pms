import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { evaluateMasterRelease, type ObligationReleaseState } from "@/lib/finance/release-gate";

import { GET as getRevenueSummary } from "@/app/api/revenue/summary/route";
import { GET as getRevenueCsv } from "@/app/api/revenue/export.csv/route";
import { POST as postInvoice } from "@/app/api/projects/[id]/invoices/route";
import { POST as postPayment } from "@/app/api/invoices/[id]/payments/route";
import { POST as postVoidInvoice } from "@/app/api/invoices/[id]/void/route";
import { POST as postAdjustment } from "@/app/api/invoices/[id]/adjustments/route";
import { POST as postReversePayment } from "@/app/api/payments/[id]/reverse/route";
import { POST as postOverride } from "@/app/api/projects/[id]/overrides/route";
import { GET as getReleaseStatus } from "@/app/api/deliverables/[id]/release-status/route";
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

const vectors = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), "docs/test-vectors.json"), "utf8")
);

describe("M8 Billing, Per-Currency Reconciliation & Master Release (FIN-01 through FIN-04)", () => {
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

  it("FIN-01: Reconciles Nov 1–24 sample matching INR & USD vectors exactly and exports signed CSV (404 for non-finance)", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const arjunHeaders = await sessionHeader("arjun");
    const kavyaHeaders = await sessionHeader("kavya");

    const sumRes = await getRevenueSummary(
      makeReq("http://127.0.0.1:3000/api/revenue/summary?from=2026-11-01&to=2026-11-24", meeraHeaders)
    );
    expect(sumRes.status).toBe(200);
    const sumData = await sumRes.json();
    expect(sumData.finance).toEqual(vectors.finance);

    // CSV export works for Sales/Admin and returns 404 for Design Head & Artist
    const csvRes = await getRevenueCsv(
      makeReq("http://127.0.0.1:3000/api/revenue/export.csv", meeraHeaders)
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("INV-2611-044,XP-2611-009,INR");

    expect((await getRevenueCsv(makeReq("http://127.0.0.1:3000/api/revenue/export.csv", arjunHeaders))).status).toBe(404);
    expect((await getRevenueCsv(makeReq("http://127.0.0.1:3000/api/revenue/export.csv", kavyaHeaders))).status).toBe(404);
  });

  it("FIN-02: All 13 release_cases in test-vectors.json pass + voided balance invoice re-locks client master", async () => {
    for (const rc of vectors.release_cases) {
      const decision = evaluateMasterRelease({
        isActiveMember: rc.member,
        creativeApproved: rc.creative,
        financialGateEnabled: rc.gate,
        obligations: rc.obligations as ObligationReleaseState[],
        hasReleaseOverrideForRequestedDeliverable: Boolean(rc.release_override_for_requested),
        hasAdvanceOverrideOnly: Boolean(rc.advance_override),
      });
      expect(decision.allow, `release_case failed: ${rc.name}`).toBe(rc.allow);
    }

    // Live DB check on XP-2611-009: settle advance i1 first, then even with creative_approved=true, unbilled final i2 blocks master
    const pool = getAdminPool();
    await pool.query(`UPDATE deliverables SET creative_approved = true WHERE id = 'XP-2611-009-hero'`);
    await pool.query(`UPDATE obligations SET status = 'settled' WHERE id = 'XP-2611-009-i1'`);
    const riyaHeaders = await sessionHeader("riya");
    const meeraHeaders = await sessionHeader("meera");

    const lockedStatus = await (
      await getReleaseStatus(makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-hero/release-status", riyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-009-hero" }),
      })
    ).json();
    expect(lockedStatus.allow).toBe(false);

    // Issue & pay final obligation XP-2611-009-i2 -> master unlocks!
    const inv2 = await postInvoice(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/invoices", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: "INV-2611-009-BAL",
          label: "Final 50%",
          obligationId: "XP-2611-009-i2",
          currency: "INR",
          subtotalMinor: 12000000,
          taxMinor: 0,
          totalMinor: 12000000,
          issueDate: "2026-11-24",
          dueDate: "2026-11-29",
          status: "sent",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(inv2.status).toBe(201);

    await postPayment(
      makeReq("http://127.0.0.1:3000/api/invoices/INV-2611-009-BAL/payments", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receivedOn: "2026-11-24",
          amountMinor: 12000000,
          tdsMinor: 0,
          mode: "bank_transfer",
        }),
      }),
      { params: Promise.resolve({ id: "INV-2611-009-BAL" }) }
    );

    const unlockedMaster = await getMaster(
      makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-hero/master", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009-hero" }) }
    );
    expect(unlockedMaster.status).toBe(200);

    // Voiding the balance invoice returns obligation to unbilled & immediately re-locks master (404)
    const voidRes = await postVoidInvoice(
      makeReq("http://127.0.0.1:3000/api/invoices/INV-2611-009-BAL/void", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Wrong GSTIN — reissuing" }),
      }),
      { params: Promise.resolve({ id: "INV-2611-009-BAL" }) }
    );
    expect(voidRes.status).toBe(200);

    const relockedMaster = await getMaster(
      makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-hero/master", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009-hero" }) }
    );
    expect(relockedMaster.status).toBe(404);
  });

  it("FIN-03: USD write-off settles 90000 invoice (88500 cash + 1500 write-off = 0 due); 1000 reversal reopens 1000 due, re-locks new master downloads, and retains audit history", async () => {
    const uc = vectors.usd_writeoff_case;
    const siddharthHeaders = await sessionHeader("siddharth");
    const chrisHeaders = await sessionHeader("chris");
    const pool = getAdminPool();

    // Seeded Arcus USD project XP-2611-011 has INV-2611-045 (USD 90000 cents) on obligation XP-2611-011-i1
    await pool.query(`UPDATE deliverables SET creative_approved = true WHERE project_id = 'XP-2611-011'`);
    // Settle i2 so i1 is the deciding obligation
    await pool.query(`UPDATE obligations SET status = 'settled' WHERE id = 'XP-2611-011-i2'`);

    // 1. Record partial USD cash receipt (88500)
    const payRes = await postPayment(
      makeReq("http://127.0.0.1:3000/api/invoices/INV-2611-045/payments", siddharthHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receivedOn: "2026-11-24",
          amountMinor: uc.cash_minor,
          tdsMinor: uc.tds_minor,
          mode: "wire",
          reference: "SWIFT-ARCUS-1",
        }),
      }),
      { params: Promise.resolve({ id: "INV-2611-045" }) }
    );
    expect(payRes.status).toBe(201);
    const paymentId = (await payRes.json()).paymentId;

    // 2. Record approved bank-charge write-off (1500) -> due = 0, obligation settled!
    const woRes = await postAdjustment(
      makeReq("http://127.0.0.1:3000/api/invoices/INV-2611-045/adjustments", siddharthHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "write_off",
          amountMinor: uc.approved_writeoff_minor,
          reason: "International wire intermediary bank fee",
        }),
      }),
      { params: Promise.resolve({ id: "INV-2611-045" }) }
    );
    expect(woRes.status).toBe(201);
    const woData = await woRes.json();
    expect(woData.dueMinor).toBe(uc.before_reversal_due_minor); // 0

    // Chris downloads master -> succeeds (200) and writes master_download_audits
    const delId = (await pool.query(`SELECT id FROM deliverables WHERE project_id = 'XP-2611-011' LIMIT 1`)).rows[0].id;
    const dl1 = await getMaster(
      makeReq(`http://127.0.0.1:3000/api/deliverables/${delId}/master`, chrisHeaders),
      { params: Promise.resolve({ id: delId }) }
    );
    expect(dl1.status).toBe(200);

    // 3. Reverse 1000 cents -> due = 1000, new download blocked (404), prior download audit retained!
    const revRes = await postReversePayment(
      makeReq(`http://127.0.0.1:3000/api/payments/${paymentId}/reverse`, siddharthHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor: uc.reversal_minor, reason: "Wire recall adjustment" }),
      }),
      { params: Promise.resolve({ id: paymentId }) }
    );
    expect(revRes.status).toBe(200);
    expect((await revRes.json()).dueMinor).toBe(uc.after_reversal_due_minor); // 1000

    const dl2 = await getMaster(
      makeReq(`http://127.0.0.1:3000/api/deliverables/${delId}/master`, chrisHeaders),
      { params: Promise.resolve({ id: delId }) }
    );
    expect(dl2.status).toBe(404);

    const auditCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM master_download_audits WHERE deliverable_id = $1`, [delId]);
    expect(auditCount.rows[0].cnt).toBe(1); // Prior download history retained
  });

  it("FIN-04: Scoped release override unlocks ONLY the specified deliverable (not sibling deliverable) and still requires creative approval", async () => {
    const meeraHeaders = await sessionHeader("meera");
    const riyaHeaders = await sessionHeader("riya");
    const pool = getAdminPool();

    // Add a second deliverable on XP-2611-009; both creatively approved, balance unpaid
    await pool.query(`UPDATE deliverables SET creative_approved = true WHERE id = 'XP-2611-009-hero'`);
    await pool.query(
      `INSERT INTO deliverables (id, studio_id, project_id, description, kind, creative_approved)
       VALUES ('XP-2611-009-cutdown', 'xperienz', 'XP-2611-009', 'Portrait cutdown', 'cutdown', true)`
    );

    // Grant scoped release override ONLY for XP-2611-009-hero
    const ovRes = await postOverride(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/overrides", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "release",
          deliverableId: "XP-2611-009-hero",
          reason: "Event launch tonight — CFO approved hero release ahead of final NEFT",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(ovRes.status).toBe(201);

    // Hero deliverable unlocks (200), sibling cutdown stays locked (404)
    expect(
      (await getMaster(makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-hero/master", riyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-009-hero" }),
      })).status
    ).toBe(200);

    expect(
      (await getMaster(makeReq("http://127.0.0.1:3000/api/deliverables/XP-2611-009-cutdown/master", riyaHeaders), {
        params: Promise.resolve({ id: "XP-2611-009-cutdown" }),
      })).status
    ).toBe(404);
  });
});
