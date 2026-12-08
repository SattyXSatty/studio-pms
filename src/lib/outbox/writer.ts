import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getAdminPool } from "@/db";
import { getStudioDateString, getStudioNow } from "@/lib/clock";
import { sendEmail } from "@/lib/providers/email";
import { sendWhatsAppNotification } from "@/lib/providers/whatsapp";

export type ActivityVisibilityScope =
  | "studio_admin"
  | "studio_finance"
  | "studio_production"
  | "client_safe"
  | "client_private_draft";

/**
 * Atomically writes an append-only activity_event and (unless it is a private client draft)
 * a transactional outbox_event inside the caller's DB transaction.
 * Private client draft events NEVER emit studio-facing outbox events (AUTH-05, PRD §12.1).
 */
export async function recordActivityAndOutbox(
  client: PoolClient,
  input: {
    studioId: string;
    projectId: string | null;
    actorId: string | null;
    verb: string;
    objectType: string;
    objectId: string;
    visibilityScope: ActivityVisibilityScope;
    data?: Record<string, unknown>;
    eventId?: string;
  }
): Promise<{ activityId: string; eventId: string | null }> {
  const now = getStudioNow().toISOString();
  const activityId = `act_${crypto.randomUUID()}`;
  const dataJson = JSON.stringify(input.data ?? {});

  await client.query(
    `INSERT INTO activity_events (id, studio_id, project_id, actor_id, verb, object_type, object_id, visibility_scope, data, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
    [
      activityId,
      input.studioId,
      input.projectId,
      input.actorId,
      input.verb,
      input.objectType,
      input.objectId,
      input.visibilityScope,
      dataJson,
      now,
    ]
  );

  if (input.visibilityScope === "client_private_draft") {
    return { activityId, eventId: null };
  }

  const eventId = input.eventId ?? `evt_${crypto.randomUUID()}`;
  await client.query(
    `INSERT INTO outbox_events (id, studio_id, event_id, event_type, project_id, payload, status, created_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7)
     ON CONFLICT (event_id) DO NOTHING`,
    [
      `obx_${crypto.randomUUID()}`,
      input.studioId,
      eventId,
      input.verb,
      input.projectId,
      dataJson,
      now,
    ]
  );

  return { activityId, eventId };
}

/**
 * Enqueues a deduplicated notification delivery per (event_id, recipient_id, channel) (OPS-01).
 */
export async function enqueueNotificationDelivery(input: {
  studioId: string;
  eventId: string;
  recipientId: string;
  channel: "in_app" | "email" | "whatsapp";
  payload: Record<string, unknown>;
}): Promise<{ id: string; inserted: boolean }> {
  const pool = getAdminPool();
  const id = `nd_${crypto.randomUUID().slice(0, 12)}`;
  const res = await pool.query(
    `INSERT INTO notification_deliveries (id, studio_id, event_id, recipient_id, channel, status, payload)
     VALUES ($1,$2,$3,$4,$5,'queued',$6::jsonb)
     ON CONFLICT (event_id, recipient_id, channel) DO NOTHING
     RETURNING id`,
    [id, input.studioId, input.eventId, input.recipientId, input.channel, JSON.stringify(input.payload)]
  );
  if ((res.rowCount ?? 0) > 0) {
    return { id: res.rows[0].id, inserted: true };
  }
  const existing = await pool.query(
    `SELECT id FROM notification_deliveries WHERE event_id = $1 AND recipient_id = $2 AND channel = $3`,
    [input.eventId, input.recipientId, input.channel]
  );
  return { id: existing.rows[0].id, inserted: false };
}

/**
 * Dispatches a queued or failed notification delivery with live access & opt-out recheck (AUTH-04, OPS-01).
 * On WhatsApp opt-out or delivery failure, automatically enqueues and dispatches an eligible email fallback.
 */
export async function dispatchQueuedNotification(
  deliveryId: string,
  options?: { simulateWaFailure?: boolean }
): Promise<string> {
  const pool = getAdminPool();
  const now = getStudioNow();
  const nowDate = getStudioDateString(now);

  const res = await pool.query(
    `SELECT nd.*, u.email, u.phone, u.side, u.status AS user_status,
            sm.status AS membership_status, sm.access_ends_on::text AS access_ends_on,
            ob.project_id
     FROM notification_deliveries nd
     JOIN users u ON u.id = nd.recipient_id
     LEFT JOIN studio_memberships sm ON sm.user_id = u.id
     LEFT JOIN outbox_events ob ON ob.event_id = nd.event_id
     WHERE nd.id = $1`,
    [deliveryId]
  );
  const row = res.rows[0];
  if (!row) return "missing";
  if (row.status === "sent") return "sent"; // Idempotent: already sent -> never duplicate

  // Recheck active user & studio membership / freelancer expiry
  let hasAccess = row.user_status === "active";
  if (hasAccess && row.side === "studio") {
    hasAccess =
      row.membership_status === "active" &&
      (!row.access_ends_on || row.access_ends_on >= nowDate);
  }
  // Recheck active project membership for project-scoped events
  if (hasAccess && row.project_id) {
    const pmRes = await pool.query(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
      [row.project_id, row.recipient_id]
    );
    if (row.side === "client" && pmRes.rowCount === 0) {
      hasAccess = false;
    }
  }

  if (!hasAccess) {
    await pool.query(
      `UPDATE notification_deliveries SET status = 'skipped_revoked' WHERE id = $1`,
      [deliveryId]
    );
    return "skipped_revoked";
  }

  if (row.channel === "whatsapp") {
    const consentRes = await pool.query(
      `SELECT opted_in FROM notification_consents WHERE studio_id = $1 AND user_id = $2 AND channel = 'whatsapp'`,
      [row.studio_id, row.recipient_id]
    );
    if (!consentRes.rows[0]?.opted_in) {
      await pool.query(
        `UPDATE notification_deliveries SET status = 'skipped_opt_out' WHERE id = $1`,
        [deliveryId]
      );
      // Eligible email fallback on WhatsApp opt-out (OPS-01)
      const fb = await enqueueNotificationDelivery({
        studioId: row.studio_id,
        eventId: row.event_id,
        recipientId: row.recipient_id,
        channel: "email",
        payload: {
          subject: String(row.payload?.subject || "Pipeline update (email fallback)"),
          text: String(row.payload?.text || `Open in Pipeline: ${row.payload?.url || "/projects"}`),
          fallbackFrom: "whatsapp_opt_out",
        },
      });
      if (fb.inserted) {
        await dispatchQueuedNotification(fb.id);
      }
      return "skipped_opt_out";
    }

    try {
      if (options?.simulateWaFailure && process.env.NODE_ENV !== "production") {
        throw new Error("Simulated WhatsApp provider 503 failure");
      }
      const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
      await sendWhatsAppNotification({
        toUserId: row.recipient_id,
        phone: row.phone || "+910000000000",
        template: String(row.payload?.template || "project_update"),
        url: String(row.payload?.url || `${appUrl}/projects`),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "WhatsApp delivery failed";
      await pool.query(
        `UPDATE notification_deliveries SET status = 'failed', error = $1 WHERE id = $2`,
        [errMsg, deliveryId]
      );
      // Automatic email fallback on WhatsApp delivery failure (PRD §9, OPS-01)
      const fb = await enqueueNotificationDelivery({
        studioId: row.studio_id,
        eventId: row.event_id,
        recipientId: row.recipient_id,
        channel: "email",
        payload: {
          subject: String(row.payload?.subject || "Pipeline update (email fallback)"),
          text: String(row.payload?.text || `Open in Pipeline: ${row.payload?.url || "/projects"}`),
          fallbackFrom: "whatsapp_failure",
        },
      });
      if (fb.inserted) {
        await dispatchQueuedNotification(fb.id);
      }
      return "failed";
    }
  } else if (row.channel === "email") {
    await sendEmail({
      to: row.email,
      subject: String(row.payload?.subject || "Pipeline update"),
      text: String(row.payload?.text || "You have a new update in Pipeline."),
    });
  }

  await pool.query(
    `UPDATE notification_deliveries SET status = 'sent', sent_at = $1, error = NULL WHERE id = $2`,
    [now.toISOString(), deliveryId]
  );
  return "sent";
}
