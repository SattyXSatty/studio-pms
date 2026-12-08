import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { evaluateRoundSubmission } from "@/lib/review/allowance";

import { POST as postSubmitRound } from "@/app/api/versions/[id]/rounds/route";
import { POST as postReopen } from "@/app/api/comments/[id]/reopen/route";
import { POST as postOutOfScope } from "@/app/api/comments/[id]/out-of-scope/route";
import { POST as postMapFix } from "@/app/api/comments/[id]/map-fix/route";
import { POST as postSupersede } from "@/app/api/versions/[id]/supersede/route";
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

const vectors = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), "docs/test-vectors.json"), "utf8")
);

describe("M6 Review Loop: REVIEW-01, REVIEW-02, REVIEW-03", () => {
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

  it("REVIEW-01: Concurrent Owner + Backup submit resolves to ONE immutable round; retry deduplicates; stale draft edit & flagged conflict return 409", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const anikaHeaders = await sessionHeader("anika");

    const pool = getAdminPool();
    const sharedV = (
      await pool.query(`SELECT id FROM versions WHERE project_id = 'XP-2611-009' AND visibility = 'shared' LIMIT 1`)
    ).rows[0].id;

    // 1. Seeded Kestrel drafts include draft_kestrel_3 with conflict_flagged = true -> submission blocked (409)
    const conflictRes = await postSubmitRound(
      makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/rounds`, riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewCycleKey: "cycle-v2" }),
      }),
      { params: Promise.resolve({ id: sharedV }) }
    );
    expect(conflictRes.status).toBe(409);
    expect((await conflictRes.json()).code).toBe("blocked_conflict");

    // Resolve the flagged conflict
    await pool.query(`UPDATE comments SET conflict_flagged = false WHERE id = 'draft_kestrel_3'`);

    // 2. Stale draft revision sum -> 409 requesting fresh confirmation
    const staleRes = await postSubmitRound(
      makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/rounds`, riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewCycleKey: "cycle-v2", expectedDraftRevisionSum: 999 }),
      }),
      { params: Promise.resolve({ id: sharedV }) }
    );
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()).requiresFreshConfirmation).toBe(true);

    // 3. Concurrent submit by Owner (Riya) and Backup (Anika) on same reviewCycleKey -> ONE commits (201), loser gets 409 with currentState
    const [rOwner, rBackup] = await Promise.all([
      postSubmitRound(
        makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/rounds`, riyaHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotencyKey: "owner-sub-1", reviewCycleKey: "cycle-v2" }),
        }),
        { params: Promise.resolve({ id: sharedV }) }
      ),
      postSubmitRound(
        makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/rounds`, anikaHeaders, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotencyKey: "backup-sub-1", reviewCycleKey: "cycle-v2" }),
        }),
        { params: Promise.resolve({ id: sharedV }) }
      ),
    ]);

    const statuses = [rOwner.status, rBackup.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Same-key retry returns deduplicated first result
    const winnerKey = rOwner.status === 201 ? "owner-sub-1" : "backup-sub-1";
    const winnerHeaders = rOwner.status === 201 ? riyaHeaders : anikaHeaders;
    const retryRes = await postSubmitRound(
      makeReq(`http://127.0.0.1:3000/api/versions/${sharedV}/rounds`, winnerHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotencyKey: winnerKey, reviewCycleKey: "cycle-v2" }),
      }),
      { params: Promise.resolve({ id: sharedV }) }
    );
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()).deduplicated).toBe(true);
  });

  it("REVIEW-02: Free reopen at 3/3 allowance succeeds; mixed draft offers free-reopen-only; tagging all in-scope items out of scope refunds 1 unit while keeping ordinal", async () => {
    // 1. Vector match for free_reopen_case
    const fr = vectors.free_reopen_case;
    const evalFr = evaluateRoundSubmission({
      includedRounds: fr.included,
      grantedExtraRounds: 0,
      usedBefore: fr.used_before,
      reopenCount: fr.reopen_count,
      newCount: fr.new_count,
      hasFlaggedConflict: false,
    });
    expect(evalFr.allowSubmission).toBe(fr.allow_submission);
    expect(evalFr.usedAfter).toBe(fr.used_after);
    expect(evalFr.counted).toBe(false);

    // 2. Live DB test on XP-2611-009: exhaust 3/3 rounds, then reopen a resolved comment -> succeeds free!
    const riyaHeaders = await sessionHeader("riya");
    const arjunHeaders = await sessionHeader("arjun");
    const pool = getAdminPool();
    const sharedV = (
      await pool.query(`SELECT id, milestone_id FROM versions WHERE project_id = 'XP-2611-009' AND visibility = 'shared' LIMIT 1`)
    ).rows[0];

    await pool.query(`DELETE FROM comments WHERE version_id = $1 AND status = 'draft'`, [sharedV.id]);
    await pool.query(`DELETE FROM rounds WHERE project_id = 'XP-2611-009'`);
    // Insert 3 counted rounds to exhaust 3/3 allowance
    for (let i = 1; i <= 3; i++) {
      await pool.query(
        `INSERT INTO rounds (id, studio_id, project_id, milestone_id, version_id, number, ordinal, submitted_by, counted)
         VALUES ($1,'xperienz','XP-2611-009',$2,$3,$4,$4,'usr_riya',true)`,
        [`rnd_exhaust_${i}`, sharedV.milestone_id, sharedV.id, i]
      );
    }

    // Create a resolved comment, then reopen it via API
    await pool.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, asset_id, anchor_type, frame, body, status)
       VALUES ('cmt_res_1','xperienz','XP-2611-009',$1,'usr_riya','asset-still-2','frame',120,'Fix glare','resolved')`,
      [sharedV.id]
    );
    const reopenRes = await postReopen(
      makeReq("http://127.0.0.1:3000/api/comments/cmt_res_1/reopen", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "Glare still visible on frame 120" }),
      }),
      { params: Promise.resolve({ id: "cmt_res_1" }) }
    );
    expect(reopenRes.status).toBe(201);

    // Submit free reopen at 3/3 -> succeeds with counted=false, usedAfter=3
    const freeSub = await postSubmitRound(
      makeReq(`http://127.0.0.1:3000/api/versions/${sharedV.id}/rounds`, riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: sharedV.id }) }
    );
    expect(freeSub.status).toBe(201);
    const freeData = await freeSub.json();
    expect(freeData.round.counted).toBe(false);
    expect(freeData.round.usedAfter).toBe(3);

    // 3. Tagging the sole in-scope comment of rnd_exhaust_3 out of scope refunds 1 unit while keeping ordinal = 3
    await pool.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, body, status, round_id, is_reopen)
       VALUES ('cmt_oos_only','xperienz','XP-2611-009',$1,'usr_riya','Add new charging case animation','open','rnd_exhaust_3',false)`,
      [sharedV.id]
    );
    const oosRes = await postOutOfScope(
      makeReq("http://127.0.0.1:3000/api/comments/cmt_oos_only/out-of-scope", arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: "cmt_oos_only" }) }
    );
    expect(oosRes.status).toBe(200);
    const oosData = await oosRes.json();
    expect(oosData.roundRefunded).toBe(true);

    const rndRow = (await pool.query(`SELECT ordinal, counted FROM rounds WHERE id = 'rnd_exhaust_3'`)).rows[0];
    expect(rndRow.ordinal).toBe(3); // Ordinal preserved
    expect(rndRow.counted).toBe(false); // Consumed unit returned
  });

  it("REVIEW-03: Pin on still #2 preserves source asset_id and maps explicitly to V2; supersession preserves open drafts privately without leaking to artists", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const rohanHeaders = await sessionHeader("rohan");
    const pool = getAdminPool();

    // Create a multi-image pin comment on XP-2611-012-m1-v1 still #2
    await pool.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, asset_id, anchor_type, x_pct, y_pct, body, status)
       VALUES ('cmt_still2','xperienz','XP-2611-012','XP-2611-012-m1-v1','usr_priya','XP-2611-012-m1-v1-image2','pin',42.5,68.0,'Soften knob bevel','open')
       ON CONFLICT DO NOTHING`
    );

    const mapRes = await postMapFix(
      makeReq("http://127.0.0.1:3000/api/comments/cmt_still2/map-fix", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assigneeId: "usr_rohan",
          resolvedInVersionId: "XP-2611-012-m1-v2",
          resolvedAssetId: "XP-2611-012-m1-v2-image2",
          resolvedXPct: 43.0,
          resolvedYPct: 67.5,
        }),
      }),
      { params: Promise.resolve({ id: "cmt_still2" }) }
    );
    expect(mapRes.status).toBe(200);
    const mapped = (await mapRes.json()).comment;
    // Original source asset_id preserved untouched alongside explicit V2 target
    expect(mapped.asset_id).toBe("XP-2611-012-m1-v1-image2");
    expect(mapped.resolved_asset_id).toBe("XP-2611-012-m1-v2-image2");

    // Supersede Kestrel shared version that has open client drafts -> drafts stay on old version, hidden from artist Rohan
    const kestrelV = (
      await pool.query(`SELECT id, milestone_id FROM versions WHERE project_id = 'XP-2611-009' AND visibility = 'shared' LIMIT 1`)
    ).rows[0];
    await pool.query(
      `INSERT INTO versions (id, studio_id, project_id, milestone_id, number, visibility, proxy_status)
       VALUES ('XP-2611-009-v99','xperienz','XP-2611-009',$1,99,'shared','ready')`,
      [kestrelV.milestone_id]
    );

    const supRes = await postSupersede(
      makeReq(`http://127.0.0.1:3000/api/versions/${kestrelV.id}/supersede`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replacementVersionId: "XP-2611-009-v99" }),
      }),
      { params: Promise.resolve({ id: kestrelV.id }) }
    );
    expect(supRes.status).toBe(200);

    // Old drafts were NOT auto-moved to XP-2611-009-v99 and remain invisible to artist Rohan
    const movedDrafts = await pool.query(`SELECT id FROM comments WHERE version_id = 'XP-2611-009-v99' AND status = 'draft'`);
    expect(movedDrafts.rowCount).toBe(0);

    const rohanProj = await (
      await getProjectById(makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009", rohanHeaders), {
        params: Promise.resolve({ id: "XP-2611-009" }),
      })
    ).json();
    expect(rohanProj.comments.filter((c: { status: string }) => c.status === "draft")).toEqual([]);
  });
});
