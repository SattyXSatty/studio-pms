import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { addWorkingDays } from "@/lib/calendar/working-days";
import {
  computeAdjustedContractualDueDate,
  computeParallelGroupDays,
  computeReviewWindowEnd,
  unionEligibleDelayMinutes,
  type DelayInterval,
} from "@/lib/scheduler/engine";

import { GET as getTimeline } from "@/app/api/projects/[id]/timeline/route";
import { PATCH as patchMilestone } from "@/app/api/milestones/[id]/route";
import { POST as postHold } from "@/app/api/projects/[id]/hold/route";
import { POST as postResume } from "@/app/api/projects/[id]/resume/route";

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

describe("M4 Production Timeline & Working-Minute Engine (CLOCK-01 through CLOCK-03)", () => {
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

  it("CLOCK-01: Parallel groups [[2,2],[1]] occupy 3 working days, baseline 2026-11-12+12d=2026-11-26, and editing forecast never alters signed contractual date", async () => {
    expect(addWorkingDays("2026-11-12", 12)).toBe("2026-11-26");
    expect(computeParallelGroupDays(vectors.parallel_groups_days.groups)).toBe(
      vectors.parallel_groups_days.elapsed_workdays
    );

    const arjunHeaders = await sessionHeader("arjun");
    const beforeTl = await (
      await getTimeline(makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012/timeline", arjunHeaders), {
        params: Promise.resolve({ id: "XP-2611-012" }),
      })
    ).json();

    // Design Head increases duration of an unfinished milestone by 5 days -> forecast shifts, contractual date stays fixed!
    const openMs = beforeTl.milestones.find((m: { status: string }) => m.status !== "done");
    const patchRes = await patchMilestone(
      makeReq(`http://127.0.0.1:3000/api/milestones/${openMs.id}`, arjunHeaders, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plannedDays: openMs.plannedDays + 5 }),
      }),
      { params: Promise.resolve({ id: openMs.id }) }
    );
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.dates.original_due_date).toBe(beforeTl.originalDueDate);
    expect(patched.dates.current_due_date).toBe(beforeTl.currentDueDate);
    expect(patched.dates.projected_finish > beforeTl.currentDueDate).toBe(true);
  });

  it("CLOCK-02: Overlapping critical waits + hold unioned once (480 net min -> 2026-11-27), excluding noncritical & studio delays via live API", async () => {
    const delayVec = vectors.delay_case;
    const intervals: DelayInterval[] = delayVec.intervals.map(
      ([kind, startMinute, endMinute]: [DelayInterval["kind"], number, number]) => ({
        kind,
        startMinute,
        endMinute,
      })
    );

    const netMinutes = unionEligibleDelayMinutes(intervals);
    expect(netMinutes).toBe(delayVec.net_minutes); // 480
    expect(
      computeAdjustedContractualDueDate({
        baselineDueDate: delayVec.baseline,
        netEligibleDelayMinutes: netMinutes,
      })
    ).toBe(delayVec.adjusted_due); // 2026-11-27

    // Exercise through real DB + Hold/Resume + Timeline API on XP-2611-012
    const pool = getAdminPool();
    await pool.query(
      `INSERT INTO wait_intervals (id, studio_id, project_id, kind, reason, start_offset_minutes, end_offset_minutes)
       VALUES
         ('wi_c1', 'xperienz', 'XP-2611-012', 'critical_wait', 'Styleframe review wait 1', 0, 300),
         ('wi_c2', 'xperienz', 'XP-2611-012', 'critical_wait', 'Overlapping wait 2', 240, 380),
         ('wi_nc', 'xperienz', 'XP-2611-012', 'noncritical', 'Slack branch wait', 480, 720),
         ('wi_st', 'xperienz', 'XP-2611-012', 'studio', 'Render farm retry', 720, 1200)`
    );

    const arjunHeaders = await sessionHeader("arjun");
    const holdRes = await postHold(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012/hold", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: "Client awaiting legal clearance on packaging",
          startOffsetMinutes: 360,
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(holdRes.status).toBe(200);

    const resumeRes = await postResume(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012/resume", arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endOffsetMinutes: 480 }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    expect(resumeRes.status).toBe(200);
    const resumed = await resumeRes.json();
    expect(resumed.netCriticalDelayMinutes).toBe(480);
    expect(resumed.currentDueDate).toBe("2026-11-27");
  });

  it("CLOCK-03: Friday 16:00 share with Saturday holiday ends Monday 16:00; hold pauses remaining budget; client timeline redacts studio owner IDs", async () => {
    const rw = vectors.review_window;
    const endIso = computeReviewWindowEnd({
      startLocalIso: rw.start,
      workingMinutes: rw.working_minutes,
      calendar: {
        workingDays: ["mon", "tue", "wed", "thu", "fri", "sat"],
        holidays: rw.holidays,
        workStartHour: 9,
        workEndHour: 17,
        workingMinutesPerDay: 480,
      },
    });
    expect(endIso).toBe(rw.expected_end); // 2026-11-23T16:00

    // With a 2-hour hold Monday 10:00-12:00, remaining review budget pauses and ends Tuesday 10:00
    const pausedEnd = computeReviewWindowEnd({
      startLocalIso: rw.start,
      workingMinutes: rw.working_minutes,
      calendar: {
        workingDays: ["mon", "tue", "wed", "thu", "fri", "sat"],
        holidays: rw.holidays,
        workStartHour: 9,
        workEndHour: 17,
        workingMinutesPerDay: 480,
      },
      holdRanges: [{ startLocalIso: "2026-11-23T10:00", endLocalIso: "2026-11-23T12:00" }],
    });
    expect(pausedEnd).toBe("2026-11-24T10:00");

    // Client Owner (Riya) sees timeline with redacted internal ownerIds
    const riyaHeaders = await sessionHeader("riya");
    const tlRes = await getTimeline(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-009/timeline", riyaHeaders),
      { params: Promise.resolve({ id: "XP-2611-009" }) }
    );
    expect(tlRes.status).toBe(200);
    const tlData = await tlRes.json();
    expect(tlData.originalDueDate).toBe("2026-12-01");
    for (const m of tlData.milestones) {
      expect(m).not.toHaveProperty("ownerIds");
    }
  });
});
