import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";

import { POST as postInvoice } from "@/app/api/projects/[id]/invoices/route";
import { POST as postInvoicePayment } from "@/app/api/invoices/[id]/payments/route";
import { POST as postOverride } from "@/app/api/projects/[id]/overrides/route";
import { GET as getBrief, PATCH as patchBrief, POST as postBriefReady } from "@/app/api/projects/[id]/brief/route";
import { POST as postDecideApproval } from "@/app/api/approvals/[id]/decide/route";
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

describe("M3 Brief Lock, Manual Invoicing/Receipts, Advance Override & Concurrency", () => {
  beforeAll(() => {
    setClockOverride("2026-11-12T10:00:00+05:30");
  });

  beforeEach(async () => {
    setClockOverride("2026-11-12T10:00:00+05:30");
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("CLOCK-01 baseline: Lock on 2026-11-12 with 12-day Mon–Sat contract produces original_due_date 2026-11-26", () => {
    expect(addWorkingDays("2026-11-12", 12)).toBe("2026-11-26");
  });

  it("Blocks brief lock until advance is paid (cash + TDS), then concurrent Owner confirmation starts the clock ONCE and freezes immutable snapshot", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const meeraHeaders = await sessionHeader("meera");
    const lakshmiHeaders = await sessionHeader("lakshmi");
    const kavyaHeaders = await sessionHeader("kavya");

    // Seeded XP-2611-013 (Veda Cookware, owned by Lakshmi) is in stage 'kickoff' with advance_required = true
    // Reset its advance obligation to unbilled for clean M3 gate test
    const pool = getAdminPool();
    await pool.query(`DELETE FROM payments WHERE project_id = 'XP-2611-013'`);
    await pool.query(`DELETE FROM invoices WHERE project_id = 'XP-2611-013'`);
    await pool.query(`UPDATE obligations SET status = 'unbilled' WHERE project_id = 'XP-2611-013'`);

    // Complete all required brief checklist items
    for (const itemKey of ["cad_files", "brand_guidelines", "script_notes"]) {
      const r = await patchBrief(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", lakshmiHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemKey, completed: true }),
        }),
        { params: Promise.resolve({ id: "XP-2611-013" }) }
      );
      expect(r.status).toBe(200);
    }

    // Design Head raises Brief Lock approval card
    const raiseRes = await postBriefReady(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    expect(raiseRes.status).toBe(201);
    const approvalId = (await raiseRes.json()).approval.id;

    // Attempting brief lock BEFORE advance is paid fails with 409
    const blockedRes = await postDecideApproval(
      makeReq(`http://127.0.0.1:3000/api/approvals/${approvalId}/decide`, lakshmiHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: approvalId }) }
    );
    expect(blockedRes.status).toBe(409);

    // Artist & Design Head cannot record manual invoices -> 404
    const deniedInv = await postInvoice(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/invoices", kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: "INV-DENY-1",
          label: "Advance",
          currency: "INR",
          subtotalMinor: 1000,
          taxMinor: 0,
          totalMinor: 1000,
          issueDate: "2026-11-12",
          dueDate: "2026-11-17",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    expect(deniedInv.status).toBe(404);

    // Sales (Meera) records manual advance invoice linked to XP-2611-013-i1
    const obRow = (await pool.query(`SELECT id, principal_minor FROM obligations WHERE project_id = 'XP-2611-013' ORDER BY id ASC LIMIT 1`)).rows[0];
    const principal = Number(obRow.principal_minor);

    const invRes = await postInvoice(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/invoices", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: "INV-2611-M3-ADV",
          label: "Advance 50%",
          obligationId: obRow.id,
          currency: "INR",
          subtotalMinor: principal,
          taxMinor: 0,
          totalMinor: principal,
          issueDate: "2026-11-12",
          dueDate: "2026-11-17",
          status: "sent",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    expect(invRes.status).toBe(201);

    // Sales records receipt splitting cash (90%) + TDS (10%) -> settles invoice & obligation
    const tds = Math.floor(principal * 0.1);
    const cash = principal - tds;
    const payRes = await postInvoicePayment(
      makeReq("http://127.0.0.1:3000/api/invoices/INV-2611-M3-ADV/payments", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          receivedOn: "2026-11-12",
          amountMinor: cash,
          tdsMinor: tds,
          mode: "bank_transfer",
          reference: "NEFT-VEDA-ADV",
        }),
      }),
      { params: Promise.resolve({ id: "INV-2611-M3-ADV" }) }
    );
    expect(payRes.status).toBe(201);
    const payData = await payRes.json();
    expect(payData.invoiceStatus).toBe("paid");
    expect(payData.obligationSettled).toBe(true);

    // Concurrent brief-lock confirmation by Lakshmi (Client Owner): starts clock ONCE
    const [d1, d2] = await Promise.all([
      postDecideApproval(
        makeReq(`http://127.0.0.1:3000/api/approvals/${approvalId}/decide`, lakshmiHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve", idempotencyKey: "lock-013-1" }),
        }),
        { params: Promise.resolve({ id: approvalId }) }
      ),
      postDecideApproval(
        makeReq(`http://127.0.0.1:3000/api/approvals/${approvalId}/decide`, lakshmiHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve", idempotencyKey: "lock-013-1" }),
        }),
        { params: Promise.resolve({ id: approvalId }) }
      ),
    ]);

    expect([d1.status, d2.status]).toEqual([200, 200]);
    const bodies = [await d1.json(), await d2.json()];
    expect(bodies.filter((b) => !b.deduplicated).length).toBe(1);
    expect(bodies.filter((b) => b.deduplicated).length).toBe(1);

    const fresh = bodies.find((b) => !b.deduplicated);
    expect(fresh.project.stage).toBe("in_production");
    expect(fresh.project.briefLockedAt).toBe("2026-11-12");

    // Exactly ONE immutable brief_snapshots row & ONE brief.locked outbox event
    const snapCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM brief_snapshots WHERE project_id = 'XP-2611-013'`);
    expect(snapCount.rows[0].cnt).toBe(1);
    const outboxCount = await pool.query(`SELECT COUNT(*)::int AS cnt FROM outbox_events WHERE project_id = 'XP-2611-013' AND event_type = 'brief.locked'`);
    expect(outboxCount.rows[0].cnt).toBe(1);

    // Immutable trigger prevents mutating brief_snapshots
    await expect(
      pool.query(`UPDATE brief_snapshots SET contract_days = 99 WHERE project_id = 'XP-2611-013'`)
    ).rejects.toThrow(/immutable/i);
  });

  it("FIN-04: Audited advance override unlocks brief lock only — never settles debt and never unlocks client master download", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const meeraHeaders = await sessionHeader("meera");
    const lakshmiHeaders = await sessionHeader("lakshmi");

    const pool = getAdminPool();
    await pool.query(`DELETE FROM payments WHERE project_id = 'XP-2611-013'`);
    await pool.query(`DELETE FROM invoices WHERE project_id = 'XP-2611-013'`);
    await pool.query(`UPDATE obligations SET status = 'unbilled' WHERE project_id = 'XP-2611-013'`);

    for (const itemKey of ["cad_files", "brand_guidelines", "script_notes"]) {
      await patchBrief(
        makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", lakshmiHeaders, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemKey, completed: true }),
        }),
        { params: Promise.resolve({ id: "XP-2611-013" }) }
      );
    }

    const raiseRes = await postBriefReady(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    const approvalId = (await raiseRes.json()).approval.id;

    // Sales records audited advance override
    const ovRes = await postOverride(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/overrides", meeraHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "advance",
          reason: "Trusted repeat brand client — PO in SAP queue, CFO approved start.",
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-013" }) }
    );
    expect(ovRes.status).toBe(201);

    // P1 #10: Client NEVER receives advanceGate details; Studio (Admin/Sales) sees audited_override
    const clientBriefState = await (
      await getBrief(makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", lakshmiHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(clientBriefState.advanceGate).toBeUndefined();

    const studioBriefState = await (
      await getBrief(makeReq("http://127.0.0.1:3000/api/projects/XP-2611-013/brief", meeraHeaders), {
        params: Promise.resolve({ id: "XP-2611-013" }),
      })
    ).json();
    expect(studioBriefState.advanceGate).toEqual({ allowed: true, reason: "audited_override" });

    // Owner confirms brief lock -> succeeds
    const lockRes = await postDecideApproval(
      makeReq(`http://127.0.0.1:3000/api/approvals/${approvalId}/decide`, lakshmiHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: approvalId }) }
    );
    expect(lockRes.status).toBe(200);

    // Obligation is STILL unbilled (advance override NEVER settles debt)
    const obStatuses = (await pool.query(`SELECT status FROM obligations WHERE project_id = 'XP-2611-013'`)).rows;
    expect(obStatuses.every((r) => r.status === "unbilled")).toBe(true);

    // Even if creative_approved = true, client master download remains LOCKED (404)
    const delRow = (await pool.query(`UPDATE deliverables SET creative_approved = true WHERE project_id = 'XP-2611-013' RETURNING id`)).rows[0];
    const masterRes = await getMaster(
      makeReq(`http://127.0.0.1:3000/api/deliverables/${delRow.id}/master`, lakshmiHeaders),
      { params: Promise.resolve({ id: delRow.id }) }
    );
    expect(masterRes.status).toBe(404);
  });
});
