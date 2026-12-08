import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { z } from "zod";
import { isValidStudioRoleCombination } from "../src/lib/policy/roles";
import { getStorageRoot } from "../src/lib/providers/storage";

const teamMemberSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z0-9_-]+$/, "Member key must be lowercase letters, numbers, hyphens, or underscores"),
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email(),
    roles: z.array(z.enum(["admin", "sales", "design_head", "artist"])).min(1).max(2),
    sign_in: z.enum(["google", "magic_link"]).default("google"),
    is_freelance: z.boolean().default(false),
    access_ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .strict();

const studioTeamConfigSchema = z
  .object({
    studio: z
      .object({
        id: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .regex(/^[a-z0-9_-]+$/)
          .default("xperienz"),
        name: z.string().trim().min(1).max(120),
        timezone: z.string().trim().min(1).default("Asia/Kolkata"),
        working_days: z
          .array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]))
          .min(1)
          .default(["mon", "tue", "wed", "thu", "fri", "sat"]),
        holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
        calendar_version: z.string().trim().min(1).default("cal-1"),
        hours_local: z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/)]).default(["09:00", "17:00"]),
        working_minutes_per_day: z.number().int().min(60).max(1440).default(480),
      })
      .strict(),
    team: z.array(teamMemberSchema).min(1, "At least one studio team member is required"),
  })
  .strict();

export type StudioTeamConfig = z.infer<typeof studioTeamConfigSchema>;

export interface GoLiveResult {
  studioId: string;
  studioName: string;
  teamCount: number;
  templateCount: number;
  createdUsers: Array<{ id: string; name: string; email: string; roles: string[] }>;
}

/**
 * Go-live bootstrap script:
 * - Wipes ALL demo projects, prospects, clients, contacts, milestones, versions, comments,
 *   files, invoices, payments, obligations, notifications, sessions, and demo users.
 * - Creates ONLY the real studio record, real studio team from the JSON config file,
 *   default capability settings, and the 3 standard milestone templates.
 * - Keeps `npm run db:seed` completely separate for demo/testing.
 */
export async function runGoLiveBootstrap(options?: {
  configPath?: string;
  adminUrl?: string;
  cleanDemoMedia?: boolean;
}): Promise<GoLiveResult> {
  const resolvedConfigPath = path.resolve(
    process.cwd(),
    options?.configPath || process.env.STUDIO_TEAM_CONFIG || "config/studio-team.json"
  );

  if (!fs.existsSync(resolvedConfigPath)) {
    throw new Error(
      `Studio team config not found at ${resolvedConfigPath}. Copy config/studio-team.example.json to config/studio-team.json, fill in your real studio team, and re-run.`
    );
  }

  const rawJson = JSON.parse(fs.readFileSync(resolvedConfigPath, "utf8"));
  const parsed = studioTeamConfigSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error(`Invalid studio team config: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const cfg = parsed.data;

  // Validate role combinations, unique keys/emails, freelance end dates, and at least 1 Admin
  const seenKeys = new Set<string>();
  const seenEmails = new Set<string>();
  let adminCount = 0;

  for (const m of cfg.team) {
    if (!isValidStudioRoleCombination(m.roles)) {
      throw new Error(
        `Invalid roles for ${m.name} (${m.email}): allowed studio roles are a single role (admin, sales, design_head, artist) or Admin + Sales.`
      );
    }
    if (m.roles.includes("admin")) adminCount += 1;

    if (m.is_freelance && !m.access_ends_on) {
      throw new Error(`Freelancer ${m.name} (${m.email}) requires access_ends_on (YYYY-MM-DD).`);
    }

    const emailLower = m.email.toLowerCase();
    if (seenKeys.has(m.key)) throw new Error(`Duplicate team member key: ${m.key}`);
    if (seenEmails.has(emailLower)) throw new Error(`Duplicate team member email: ${emailLower}`);
    seenKeys.add(m.key);
    seenEmails.add(emailLower);
  }

  if (adminCount < 1) {
    throw new Error("Studio team config must include at least one active Admin.");
  }

  const url = options?.adminUrl || process.env.DATABASE_ADMIN_URL || "postgresql://postgres@127.0.0.1:5433/pipeline";
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Wipe all demo projects, clients, versions, comments, invoices, and demo users
    await client.query(`
      TRUNCATE TABLE
        upload_parts, upload_sessions, admin_preview_logs, notification_consents,
        notification_deliveries, outbox_events, activity_events,
        master_download_audits, release_overrides, invoice_adjustments,
        round_adjustments, rendition_jobs, version_assets,
        approved_date_adjustments, wait_intervals,
        advance_overrides, brief_snapshots, approvals, brief_checklist_items,
        dated_bookings, obligations, milestone_template_items, milestone_templates,
        change_requests, payments, invoices, comments, rounds, file_assets, versions,
        messages, threads, deliverables, milestones, deal_notes, project_members, projects,
        magic_link_tokens, sessions, invitations, capability_settings, studio_memberships,
        client_contacts, users, client_companies, studios
      CASCADE
    `);

    const studioId = cfg.studio.id;

    // 2. Create real studio
    await client.query(
      `INSERT INTO studios (id, name, timezone, working_days, holidays, calendar_version, hours_start, hours_end, working_minutes_per_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        studioId,
        cfg.studio.name,
        cfg.studio.timezone,
        cfg.studio.working_days,
        cfg.studio.holidays,
        cfg.studio.calendar_version,
        cfg.studio.hours_local[0],
        cfg.studio.hours_local[1],
        cfg.studio.working_minutes_per_day,
      ]
    );

    // 3. Create real studio team members ONLY
    const createdUsers: GoLiveResult["createdUsers"] = [];
    let firstAdminId: string | null = null;

    for (const m of cfg.team) {
      const uid = `usr_${m.key}`;
      const emailLower = m.email.toLowerCase();
      if (!firstAdminId && m.roles.includes("admin")) {
        firstAdminId = uid;
      }

      await client.query(
        `INSERT INTO users (id, studio_id, key, name, email, side, client_company_id, status)
         VALUES ($1,$2,$3,$4,$5,'studio',NULL,'active')`,
        [uid, studioId, m.key, m.name, emailLower]
      );
      await client.query(
        `INSERT INTO studio_memberships (user_id, studio_id, roles, sign_in_method, is_freelance, access_ends_on, status)
         VALUES ($1,$2,$3,$4,$5,$6,'active')`,
        [uid, studioId, m.roles, m.sign_in, Boolean(m.is_freelance), m.access_ends_on ?? null]
      );

      createdUsers.push({ id: uid, name: m.name, email: emailLower, roles: m.roles });
    }

    // 4. Default studio capability settings (safe pilot defaults per DECISIONS.md)
    const defaultCapabilities: Array<[string, string, boolean]> = [
      ["design_head", "prospects.view_without_amounts", true],
      ["artist", "finals.download", false],
      ["artist", "team_load.view_all_artists", false],
    ];
    for (const [role, capability, enabled] of defaultCapabilities) {
      await client.query(
        `INSERT INTO capability_settings (studio_id, role, capability, enabled, changed_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [studioId, role, capability, enabled, firstAdminId]
      );
    }

    // 5. Standard milestone templates so kickoff works on day 1 (zero demo projects/clients)
    const standardTemplates: Array<{
      id: string;
      name: string;
      isDefault: boolean;
      items: Array<[number, string, string, number, string, string, boolean]>;
    }> = [
      {
        id: "tpl_default_cgi_film",
        name: "Product film",
        isDefault: true,
        items: [
          [1, "Brief and assets locked", "client_input", 0, "both", "video", false],
          [2, "Styleframes / storyboard", "client_review", 2, "client", "video", false],
          [3, "3D modeling", "client_review", 2, "client", "video", false],
          [4, "Look-dev and materials", "client_review", 2, "client", "video", false],
          [5, "Animation", "client_review", 2, "client", "video", false],
          [6, "Lighting and rendering", "internal", 2, "studio", "video", false],
          [7, "Comp, edit and sound", "client_review", 1, "client", "video", false],
          [8, "Final delivery", "delivery", 1, "both", "video", false],
        ],
      },
      {
        id: "tpl_key_visuals",
        name: "Key visuals",
        isDefault: false,
        items: [
          [1, "Brief and assets locked", "client_input", 0, "both", "stills", false],
          [2, "Look-dev frame", "client_review", 2, "client", "stills", false],
          [3, "KV drafts", "client_review", 3, "client", "stills", false],
          [4, "KV finals", "client_review", 2, "client", "stills", false],
          [5, "Final delivery", "delivery", 1, "both", "stills", false],
        ],
      },
      {
        id: "tpl_3d_model",
        name: "3D model",
        isDefault: false,
        items: [
          [1, "Brief and assets locked", "client_input", 0, "both", "3d", false],
          [2, "Blockout", "client_review", 2, "client", "3d", false],
          [3, "Detailed model", "client_review", 3, "client", "3d", false],
          [4, "Texturing / look-dev", "client_review", 2, "client", "3d", false],
          [5, "Final delivery (model files)", "delivery", 1, "both", "3d", false],
        ],
      },
    ];

    for (const tpl of standardTemplates) {
      await client.query(
        `INSERT INTO milestone_templates (id, studio_id, name, is_default)
         VALUES ($1,$2,$3,$4)`,
        [tpl.id, studioId, tpl.name, tpl.isDefault]
      );
      for (const [ord, name, kind, days, rule, deliverableKind, parallelWithPrev] of tpl.items) {
        await client.query(
          `INSERT INTO milestone_template_items (id, template_id, ordinal, name, kind, planned_days, completion_rule, deliverable_kind, parallel_with_prev)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [`tpli_${tpl.id}_${ord}`, tpl.id, ord, name, kind, days, rule, deliverableKind, parallelWithPrev]
        );
      }
    }

    await client.query("COMMIT");

    if (options?.cleanDemoMedia) {
      const storageRoot = getStorageRoot();
      for (const entry of fs.readdirSync(storageRoot)) {
        if (entry.startsWith("seed-media-")) {
          fs.rmSync(path.join(storageRoot, entry), { recursive: true, force: true });
        }
      }
    }

    return {
      studioId,
      studioName: cfg.studio.name,
      teamCount: createdUsers.length,
      templateCount: standardTemplates.length,
      createdUsers,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let configPath: string | undefined;
  let cleanDemoMedia = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--config" && args[i + 1]) {
      configPath = args[++i];
    } else if (arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length);
    } else if (arg === "--keep-media") {
      cleanDemoMedia = false;
    }
  }

  runGoLiveBootstrap({ configPath, cleanDemoMedia })
    .then((res) => {
      console.log(`Go-live bootstrap complete for studio "${res.studioName}" (${res.studioId}).`);
      console.log(`All demo projects, clients, versions, comments, invoices, and demo users were wiped.`);
      console.log(`Created ${res.teamCount} studio team member(s) and ${res.templateCount} milestone templates:`);
      for (const u of res.createdUsers) {
        console.log(`  - ${u.name} <${u.email}> [${u.roles.join(", ")}]`);
      }
      console.log(`Note: Demo seed remains available separately via "npm run db:seed".`);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
