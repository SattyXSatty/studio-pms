import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, getAdminPool } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { dispatchQueuedNotification, enqueueNotificationDelivery } from "@/lib/outbox/writer";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/providers/email";
import { clearCapturedWhatsAppMessages, getCapturedWhatsAppMessages } from "@/lib/providers/whatsapp";
import { formatRedactedLog } from "@/lib/observability/logger";

import { POST as postConsent } from "@/app/api/notifications/consent/route";
import { POST as postReplay } from "@/app/api/admin/outbox/replay/route";
import { GET as getTimeline } from "@/app/api/projects/[id]/timeline/route";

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

describe("M9 Candidate Hardening: OPS-01 Notifications, Log Redaction & Performance Budget", () => {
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

  it("OPS-01: Deduplicates notifications, skips removed recipient while queued, honours WhatsApp opt-out & WA failure with email fallback, and replays cleanly", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const siddharthHeaders = await sessionHeader("siddharth");
    const pool = getAdminPool();

    // 1. Deduplication: enqueueing same (event_id, recipient, channel) twice inserts once and sends once
    const e1 = await enqueueNotificationDelivery({
      studioId: "xperienz",
      eventId: "evt_ops_dedup_1",
      recipientId: "usr_riya",
      channel: "email",
      payload: { subject: "V2 shared", text: "Review Look-dev V2" },
    });
    const e2 = await enqueueNotificationDelivery({
      studioId: "xperienz",
      eventId: "evt_ops_dedup_1",
      recipientId: "usr_riya",
      channel: "email",
      payload: { subject: "V2 shared", text: "Review Look-dev V2" },
    });
    expect(e1.inserted).toBe(true);
    expect(e2.inserted).toBe(false);
    expect(await dispatchQueuedNotification(e1.id)).toBe("sent");
    expect(await dispatchQueuedNotification(e1.id)).toBe("sent"); // Replay is idempotent
    expect(getCapturedEmails().length).toBe(1);

    // 2. Remove project member (Dev) while notification is queued -> skipped_revoked (zero sends)
    await pool.query(
      `INSERT INTO outbox_events (id, studio_id, event_id, event_type, project_id, payload)
       VALUES ('obx_ops_rev', 'xperienz', 'evt_ops_rev_1', 'version.shared', 'XP-2611-009', '{}'::jsonb)`
    );
    const devNotif = await enqueueNotificationDelivery({
      studioId: "xperienz",
      eventId: "evt_ops_rev_1",
      recipientId: "usr_dev",
      channel: "email",
      payload: { subject: "Should not send", text: "Removed before dispatch" },
    });
    await pool.query(`UPDATE project_members SET status = 'removed' WHERE project_id = 'XP-2611-009' AND user_id = 'usr_dev'`);
    expect(await dispatchQueuedNotification(devNotif.id)).toBe("skipped_revoked");
    expect(getCapturedEmails().length).toBe(1);

    // 3. WhatsApp opt-out -> skipped_opt_out + automatic email fallback
    clearCapturedEmails();
    await postConsent(
      makeReq("http://127.0.0.1:3000/api/notifications/consent", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: "whatsapp", optedIn: false }),
      })
    );
    const waOptOut = await enqueueNotificationDelivery({
      studioId: "xperienz",
      eventId: "evt_ops_wa_optout",
      recipientId: "usr_riya",
      channel: "whatsapp",
      payload: { subject: "Review reminder", url: "http://127.0.0.1:3000/projects/XP-2611-009" },
    });
    expect(await dispatchQueuedNotification(waOptOut.id)).toBe("skipped_opt_out");
    expect(getCapturedWhatsAppMessages().length).toBe(0);
    expect(getCapturedEmails().length).toBe(1); // Email fallback sent!

    // 4. WhatsApp opt-in + simulated WA failure -> failed + email fallback + Admin replay succeeds
    clearCapturedEmails();
    await postConsent(
      makeReq("http://127.0.0.1:3000/api/notifications/consent", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: "whatsapp", optedIn: true }),
      })
    );
    const waFail = await enqueueNotificationDelivery({
      studioId: "xperienz",
      eventId: "evt_ops_wa_fail",
      recipientId: "usr_riya",
      channel: "whatsapp",
      payload: { subject: "Finals released", url: "http://127.0.0.1:3000/projects/XP-2611-009" },
    });
    expect(await dispatchQueuedNotification(waFail.id, { simulateWaFailure: true })).toBe("failed");
    expect(getCapturedEmails().length).toBe(1); // Automatic email fallback

    const replayRes = await postReplay(
      makeReq("http://127.0.0.1:3000/api/admin/outbox/replay", siddharthHeaders, { method: "POST" })
    );
    expect(replayRes.status).toBe(200);
    const replayData = await replayRes.json();
    expect(replayData.replayedCount).toBe(1);
    expect(replayData.results[0].status).toBe("sent");
    expect(getCapturedWhatsAppMessages().length).toBe(1);
  });

  it("Redacts tokens, cookies, emails, phones, and private drafts from structured logs", () => {
    const line = formatRedactedLog("info", "auth.verify", {
      authorization: "Bearer super-secret-jwt-123",
      cookie: "pipeline_session=abc123",
      email: "riya@example.test",
      draftBody: "CONFIDENTIAL_BOARDROOM_NOTE",
      url: "http://127.0.0.1:3000/api/auth/verify?token=secret_magic_token_99",
    });
    expect(line).not.toContain("super-secret-jwt-123");
    expect(line).not.toContain("abc123");
    expect(line).not.toContain("riya@example.test");
    expect(line).not.toContain("CONFIDENTIAL_BOARDROOM_NOTE");
    expect(line).not.toContain("secret_magic_token_99");
  });

  it("Timeline recompute meets PRD §13 latency budget (< 300 ms)", async () => {
    const arjunHeaders = await sessionHeader("arjun");
    const t0 = performance.now();
    const res = await getTimeline(
      makeReq("http://127.0.0.1:3000/api/projects/XP-2611-012/timeline", arjunHeaders),
      { params: Promise.resolve({ id: "XP-2611-012" }) }
    );
    const elapsedMs = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(300);
  });
});
