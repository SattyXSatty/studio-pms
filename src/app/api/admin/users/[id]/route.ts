import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getRequestAuthContext, revokeUserSessions } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import { hasStudioRole } from "@/lib/policy/roles";
import { isValidStudioRoleCombination } from "@/lib/policy/roles";
import { getStudioDateString } from "@/lib/clock";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const patchSchema = z
  .object({
    roles: z.array(z.string()).optional(),
    accessEndsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    status: z.enum(["active", "deactivated"]).optional(),
    reassignToUserId: z.string().min(1).nullable().optional(),
  })
  .strict();

/**
 * Maps Postgres trigger/constraint errors to safe, user-friendly 400 messages
 * without ever exposing internal table, column, or constraint identifiers.
 */
function mapDbUserUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  const lower = raw.toLowerCase();
  if (lower.includes("last active admin") || lower.includes("at least one active admin")) {
    return "Cannot downgrade or deactivate the last active Admin.";
  }
  if (lower.includes("freelance_requires_end_date")) {
    return "Freelancers must have an access end date.";
  }
  if (lower.includes("freelance") || lower.includes("freelancer")) {
    return "Freelancers can only have the Artist role.";
  }
  if (lower.includes("studio_role") || lower.includes("role_combination")) {
    return "Invalid studio role combination. Allowed: single role or Admin + Sales only.";
  }
  if (lower.includes("foreign key")) {
    return "Referenced user or record is invalid.";
  }
  if (lower.includes("unique") || lower.includes("duplicate")) {
    return "This update conflicts with an existing record.";
  }
  if (lower.includes("check constraint") || lower.includes("violates")) {
    return "One or more fields have an invalid value.";
  }
  return "Could not update user. Please verify the selected values.";
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  }

  const isAdmin = can(ctx, "admin.users.manage");
  const isSales = ctx.side === "studio" && hasStudioRole(ctx, "sales");
  if (!isAdmin && !isSales) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: targetUserId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    const unrecognizedIssue = parsed.error.issues.find((i) => i.code === "unrecognized_keys");
    const msg =
      unrecognizedIssue && "keys" in unrecognizedIssue && Array.isArray(unrecognizedIssue.keys)
        ? `Unrecognized key(s): ${unrecognizedIssue.keys.join(", ")}`
        : "Invalid payload";
    return NextResponse.json(
      { error: msg, details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { roles, accessEndsOn, status, reassignToUserId } = parsed.data;
  if (roles === undefined && accessEndsOn === undefined && status === undefined) {
    return NextResponse.json({ error: "At least one updatable field is required" }, { status: 400 });
  }

  const todayStudio = getStudioDateString();
  if (accessEndsOn && accessEndsOn < todayStudio) {
    return NextResponse.json(
      { error: "Freelancer access end date cannot be in the past. Use Deactivate to end access now." },
      { status: 400 }
    );
  }

  if (roles && !isValidStudioRoleCombination(roles)) {
    return NextResponse.json(
      { error: "Invalid studio role combination. Allowed: single role or Admin + Sales only." },
      { status: 400 }
    );
  }

  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const uRes = await client.query(
      `SELECT u.id, u.side, u.name, u.status AS current_status,
              sm.is_freelance, sm.roles AS current_roles, sm.access_ends_on::text AS current_access_ends_on
       FROM users u
       LEFT JOIN studio_memberships sm ON sm.user_id = u.id
       WHERE u.id = $1 AND u.studio_id = $2`,
      [targetUserId, ctx.studioId]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const beforeRoles: string[] = Array.isArray(user.current_roles) ? user.current_roles : [];
    const beforeStatus: string = String(user.current_status || "active");
    const beforeAccessEndsOn: string | null = user.current_access_ends_on ?? null;

    if (user.is_freelance && roles && (roles.length !== 1 || roles[0] !== "artist")) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Freelancers can only have the Artist role." }, { status: 400 });
    }
    if (user.is_freelance && accessEndsOn === null) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Freelancers must have an access end date." }, { status: 400 });
    }

    // PRD §10.5: Sales (without Admin) may ONLY deactivate client users — never modify studio users or other fields
    if (!isAdmin) {
      const onlyDeactivatingClient =
        user.side === "client" &&
        status === "deactivated" &&
        roles === undefined &&
        accessEndsOn === undefined &&
        reassignToUserId === undefined;
      if (!onlyDeactivatingClient) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }

    let reassignedProjects = 0;
    let reassignedMilestones = 0;
    let reassignedBookings = 0;
    let reassignedComments = 0;

    // Check if changing role away from Artist/Design Head OR deactivating a studio user with open milestones (P1 #11)
    const leavingProductionRole =
      Boolean(roles) &&
      user.side === "studio" &&
      (beforeRoles.includes("artist") || beforeRoles.includes("design_head")) &&
      !roles!.includes("artist") &&
      !roles!.includes("design_head");
    const needsReassignmentCheck =
      user.side === "studio" && (status === "deactivated" || leavingProductionRole);

    if (needsReassignmentCheck) {
      const openMsCheck = await client.query(
        `SELECT COUNT(*)::int AS cnt,
                MAX(COALESCE(projected_end, planned_end))::text AS latest_date
         FROM milestones
         WHERE studio_id = $1 AND archived_at IS NULL AND status <> 'done'
           AND (owner_id = $2 OR $2 = ANY(owner_ids))`,
        [ctx.studioId, targetUserId]
      );
      const openMsCount = openMsCheck.rows[0]?.cnt ?? 0;
      const latestMsDate: string =
        openMsCheck.rows[0]?.latest_date && openMsCheck.rows[0].latest_date > todayStudio
          ? openMsCheck.rows[0].latest_date
          : todayStudio;

      if (openMsCount > 0 && !reassignToUserId) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          {
            error: leavingProductionRole
              ? "Open milestones must be reassigned to an active Artist or Design Head before changing role."
              : "Open milestones must be reassigned to an active Artist or Design Head before deactivation.",
          },
          { status: 400 }
        );
      }

      if (reassignToUserId) {
        if (reassignToUserId === targetUserId) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Cannot reassign open work to the same user" }, { status: 400 });
        }
        const targetAssignee = await client.query(
          `SELECT u.id
           FROM users u
           JOIN studio_memberships sm ON sm.user_id = u.id
           WHERE u.id = $1 AND u.studio_id = $2 AND u.side = 'studio' AND u.status = 'active' AND sm.status = 'active'
             AND ('artist' = ANY(sm.roles) OR 'design_head' = ANY(sm.roles))
             AND (sm.access_ends_on IS NULL OR sm.access_ends_on >= $3::date)`,
          [reassignToUserId, ctx.studioId, latestMsDate]
        );
        if (targetAssignee.rowCount === 0) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Reassignment target must be an active Artist or Design Head whose access covers the open milestone dates." },
            { status: 400 }
          );
        }
      }
    }

    if (needsReassignmentCheck && reassignToUserId) {

      // 1. Reassign active project memberships for open projects
      const activeMemberships = await client.query(
        `SELECT pm.project_id, pm.role
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         WHERE pm.user_id = $1 AND pm.status = 'active' AND p.stage NOT IN ('delivered','closed','lost')`,
        [targetUserId]
      );
      for (const row of activeMemberships.rows) {
        await client.query(
          `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
           VALUES ($1,$2,$3,$4,$5,false,'active',now())
           ON CONFLICT (studio_id, project_id, user_id) DO UPDATE SET status = 'active'`,
          [`pm_${row.project_id}_${reassignToUserId}_${crypto.randomUUID().slice(0, 4)}`, ctx.studioId, row.project_id, reassignToUserId, row.role]
        );
        await client.query(
          `UPDATE project_members SET status = 'removed', removed_at = now() WHERE project_id = $1 AND user_id = $2`,
          [row.project_id, targetUserId]
        );
        reassignedProjects++;
      }

      // 2. Reassign unfinished milestone owners (both owner_id and owner_ids)
      const msUpd = await client.query(
        `UPDATE milestones
         SET owner_id = CASE WHEN owner_id = $1 THEN $2 ELSE owner_id END,
             owner_ids = CASE WHEN $1 = ANY(owner_ids) THEN array_replace(owner_ids, $1, $2) ELSE owner_ids END
         WHERE studio_id = $3 AND status <> 'done' AND (owner_id = $1 OR $1 = ANY(owner_ids))`,
        [targetUserId, reassignToUserId, ctx.studioId]
      );
      reassignedMilestones = msUpd.rowCount ?? 0;

      // 3. Reassign future / today dated bookings
      const bkUpd = await client.query(
        `UPDATE dated_bookings
         SET artist_id = $1
         WHERE studio_id = $2 AND artist_id = $3 AND booking_date >= $4`,
        [reassignToUserId, ctx.studioId, targetUserId, todayStudio]
      );
      reassignedBookings = bkUpd.rowCount ?? 0;

      // 4. Reassign open assigned comments
      const cmtUpd = await client.query(
        `UPDATE comments
         SET assignee_id = $1
         WHERE studio_id = $2 AND assignee_id = $3 AND status IN ('open','in_progress','reopened')`,
        [reassignToUserId, ctx.studioId, targetUserId]
      );
      reassignedComments = cmtUpd.rowCount ?? 0;
    }

    if (user.side === "studio") {
      if (roles) {
        await client.query(
          `UPDATE studio_memberships SET roles = $1, updated_at = now() WHERE user_id = $2`,
          [roles, targetUserId]
        );
      }
      if (accessEndsOn !== undefined) {
        await client.query(
          `UPDATE studio_memberships SET access_ends_on = $1, updated_at = now() WHERE user_id = $2`,
          [accessEndsOn, targetUserId]
        );
      }
      if (status) {
        await client.query(
          `UPDATE studio_memberships SET status = $1, updated_at = now() WHERE user_id = $2`,
          [status, targetUserId]
        );
      }
    } else if (status === "deactivated") {
      // Revoke active project memberships for deactivated client user
      await client.query(
        `UPDATE project_members SET status = 'removed', removed_at = now()
         WHERE studio_id = $1 AND user_id = $2 AND status = 'active'`,
        [ctx.studioId, targetUserId]
      );
    }

    if (status) {
      await client.query(
        `UPDATE users SET status = $1, deactivated_at = CASE WHEN $1 = 'deactivated' THEN now() ELSE NULL END, deactivated_by = $2 WHERE id = $3`,
        [status, status === "deactivated" ? ctx.userId : null, targetUserId]
      );
    }

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: null,
      actorId: ctx.userId,
      verb: status === "deactivated" ? "user.deactivated" : "user.updated",
      objectType: "user",
      objectId: targetUserId,
      visibilityScope: "studio_admin",
      data: {
        beforeRoles: roles ? beforeRoles : undefined,
        afterRoles: roles ?? undefined,
        roles: roles ?? undefined,
        beforeAccessEndsOn: accessEndsOn !== undefined ? beforeAccessEndsOn : undefined,
        afterAccessEndsOn: accessEndsOn !== undefined ? accessEndsOn : undefined,
        accessEndsOn: accessEndsOn ?? undefined,
        beforeStatus: status ? beforeStatus : undefined,
        afterStatus: status ?? undefined,
        status: status ?? undefined,
        reassignToUserId: reassignToUserId ?? undefined,
        reassignedProjects,
        reassignedMilestones,
        reassignedBookings,
        reassignedComments,
      },
    });

    await client.query("COMMIT");

    if (status === "deactivated") {
      await revokeUserSessions(targetUserId);
    }

    return NextResponse.json({
      ok: true,
      userId: targetUserId,
      reassigned: {
        projects: reassignedProjects,
        milestones: reassignedMilestones,
        bookings: reassignedBookings,
        comments: reassignedComments,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json({ error: mapDbUserUpdateError(err) }, { status: 400 });
  } finally {
    client.release();
  }
}
