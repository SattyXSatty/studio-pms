import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { addWorkingDays } from "../src/lib/calendar/working-days";
import {
  probeMediaDurationSeconds,
  transcodeWatermarkedProxy,
  transcodeWatermarkedStill,
} from "../src/lib/providers/media";
import { getStorageRoot } from "../src/lib/providers/storage";
import { createWatermarkPngBuffer } from "../src/lib/providers/watermark-png";

const execFileAsync = promisify(execFile);

interface DemoMediaEntry {
  storageKey: string;
  sizeBytes: number;
  durationSeconds: number | null;
}

interface DemoSeedMediaBundle {
  videosByVersionId: Record<string, DemoMediaEntry>;
  xp015Kv1: DemoMediaEntry;
  xp015Kv2: DemoMediaEntry;
  xp015Kv3: DemoMediaEntry;
  xp016Turntable: DemoMediaEntry;
}

interface SeedVideoSpec {
  versionId: string;
  projectCode: string;
  storageKey: string;
  filename: string;
  durationSec: number;
  bgHex: string;
  slateText: string;
  watermarkText: string;
}

const SEED_VIDEO_SPECS: SeedVideoSpec[] = [
  {
    versionId: "XP-2611-012-m1-v1",
    projectCode: "XP-2611-012",
    storageKey: "seed-media-v3/xp012-m1-v1.mp4",
    filename: "air-fryer-styleframes-v1.mp4",
    durationSec: 4.5,
    bgHex: "0x1f2937",
    slateText: "XP-2611-012 STYLEFRAMES V1",
    watermarkText: "XP-2611-012 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-012-m1-v2",
    projectCode: "XP-2611-012",
    storageKey: "seed-media-v3/xp012-m1-v2.mp4",
    filename: "air-fryer-styleframes-v2.mp4",
    durationSec: 4.8,
    bgHex: "0x243629",
    slateText: "XP-2611-012 STYLEFRAMES V2",
    watermarkText: "XP-2611-012 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-012-m4-v1",
    projectCode: "XP-2611-012",
    storageKey: "seed-media-v3/xp012-m4-v1.mp4",
    filename: "air-fryer-animation-v1.mp4",
    durationSec: 4.8,
    bgHex: "0x1b283b",
    slateText: "XP-2611-012 ANIMATION V1",
    watermarkText: "XP-2611-012 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-012-m4-v2",
    projectCode: "XP-2611-012",
    storageKey: "seed-media-v3/xp012-m4-v2.mp4",
    filename: "air-fryer-animation-v2.mp4",
    durationSec: 5.2,
    bgHex: "0x31203d",
    slateText: "XP-2611-012 ANIMATION V2 INTERNAL",
    watermarkText: "XP-2611-012 | Confidential review copy | Studio",
  },
  {
    versionId: "XP-2611-009-m3-v1",
    projectCode: "XP-2611-009",
    storageKey: "seed-media-v3/xp009-m3-v1.mp4",
    filename: "earbuds-lookdev-v1.mp4",
    durationSec: 5.0,
    bgHex: "0x1a2e3b",
    slateText: "XP-2611-009 LOOK-DEV V1",
    watermarkText: "XP-2611-009 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-009-m3-v2",
    projectCode: "XP-2611-009",
    storageKey: "seed-media-v3/xp009-m3-v2.mp4",
    filename: "earbuds-lookdev-v2.mp4",
    durationSec: 5.6,
    bgHex: "0x35271d",
    slateText: "XP-2611-009 LOOK-DEV V2",
    watermarkText: "XP-2611-009 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m1-v1",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m1-v1.mp4",
    filename: "smart-ac-styleframes-v1.mp4",
    durationSec: 4.4,
    bgHex: "0x1b2e2f",
    slateText: "XP-2611-006 STYLEFRAMES V1",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m1-v2",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m1-v2.mp4",
    filename: "smart-ac-styleframes-v2.mp4",
    durationSec: 4.8,
    bgHex: "0x2c233a",
    slateText: "XP-2611-006 STYLEFRAMES V2",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m3-v1",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m3-v1.mp4",
    filename: "smart-ac-lookdev-v1.mp4",
    durationSec: 5.0,
    bgHex: "0x30271e",
    slateText: "XP-2611-006 LOOK-DEV V1",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m3-v2",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m3-v2.mp4",
    filename: "smart-ac-lookdev-v2.mp4",
    durationSec: 5.4,
    bgHex: "0x1d3024",
    slateText: "XP-2611-006 LOOK-DEV V2",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m6-v1",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m6-v1.mp4",
    filename: "smart-ac-comp-v1.mp4",
    durationSec: 5.2,
    bgHex: "0x262035",
    slateText: "XP-2611-006 COMP V1",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-006-m6-v2",
    projectCode: "XP-2611-006",
    storageKey: "seed-media-v3/xp006-m6-v2.mp4",
    filename: "smart-ac-comp-v2.mp4",
    durationSec: 5.6,
    bgHex: "0x1c2a3c",
    slateText: "XP-2611-006 COMP V2",
    watermarkText: "XP-2611-006 | Confidential review copy | Client",
  },
  {
    versionId: "XP-2611-011-m2-v1",
    projectCode: "XP-2611-011",
    storageKey: "seed-media-v3/xp011-m2-v1.mp4",
    filename: "keyboard-3d-modeling-v1.mp4",
    durationSec: 4.6,
    bgHex: "0x2d211f",
    slateText: "XP-2611-011 3D MODELING V1",
    watermarkText: "XP-2611-011 | Confidential review copy | Studio",
  },
];

const SEED_VIDEO_SPEC_BY_ID = new Map(SEED_VIDEO_SPECS.map((s) => [s.versionId, s]));

let cachedDemoMediaPromise: Promise<DemoSeedMediaBundle> | null = null;

async function generateWatermarkedVideoClip(opts: {
  storageKey: string;
  durationSec: number;
  bgHex: string;
  slateText: string;
  watermarkText: string;
}): Promise<DemoMediaEntry> {
  const outPath = path.join(getStorageRoot(), opts.storageKey);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    const stat = fs.statSync(outPath);
    const durationSeconds = await probeMediaDurationSeconds(outPath);
    return { storageKey: opts.storageKey, sizeBytes: stat.size, durationSeconds };
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
  const rawPath = `${outPath}.raw.mp4`;
  const slatePath = `${outPath}.slate.png`;

  try {
    fs.writeFileSync(slatePath, createWatermarkPngBuffer(opts.slateText));
    await execFileAsync(ffmpegBin, [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${opts.bgHex}:s=1280x720:r=25:d=${opts.durationSec}`,
      "-i",
      slatePath,
      "-filter_complex",
      "[0:v]hue=h=t*12,drawbox=x=36:y=36:w=iw-72:h=ih-72:color=white@0.12:t=2[bg];[1:v][bg]scale2ref=h=round(ih*0.055):w=round(ih*0.055*mdar)[lbl][base];[base][lbl]overlay=(W-w)/2:(H-h)/2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "12",
      rawPath,
    ]);

    const res = await transcodeWatermarkedProxy({
      sourcePath: rawPath,
      outputPath: outPath,
      watermarkText: opts.watermarkText,
    });
    return {
      storageKey: opts.storageKey,
      sizeBytes: res.sizeBytes,
      durationSeconds: res.durationSeconds,
    };
  } finally {
    if (fs.existsSync(rawPath)) fs.rmSync(rawPath, { force: true });
    if (fs.existsSync(slatePath)) fs.rmSync(slatePath, { force: true });
  }
}

async function generateWatermarkedStillImage(opts: {
  storageKey: string;
  bgHex: string;
  slateText: string;
  watermarkText: string;
}): Promise<DemoMediaEntry> {
  const outPath = path.join(getStorageRoot(), opts.storageKey);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return {
      storageKey: opts.storageKey,
      sizeBytes: fs.statSync(outPath).size,
      durationSeconds: null,
    };
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const ffmpegBin = fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg";
  const rawPath = `${outPath}.raw.png`;
  const slatePath = `${outPath}.slate.png`;

  try {
    fs.writeFileSync(slatePath, createWatermarkPngBuffer(opts.slateText));
    await execFileAsync(ffmpegBin, [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${opts.bgHex}:s=1280x720:d=0.1`,
      "-i",
      slatePath,
      "-filter_complex",
      "[0:v]drawbox=x=40:y=40:w=iw-80:h=ih-80:color=black@0.12:t=2[bg];[1:v][bg]scale2ref=h=round(ih*0.055):w=round(ih*0.055*mdar)[lbl][base];[base][lbl]overlay=(W-w)/2:(H-h)/2",
      "-frames:v",
      "1",
      "-update",
      "1",
      rawPath,
    ]);

    const res = await transcodeWatermarkedStill({
      sourcePath: rawPath,
      outputPath: outPath,
      watermarkText: opts.watermarkText,
    });
    return {
      storageKey: opts.storageKey,
      sizeBytes: res.sizeBytes,
      durationSeconds: null,
    };
  } finally {
    if (fs.existsSync(rawPath)) fs.rmSync(rawPath, { force: true });
    if (fs.existsSync(slatePath)) fs.rmSync(slatePath, { force: true });
  }
}

function ensureDemoSeedMedia(): Promise<DemoSeedMediaBundle> {
  if (!cachedDemoMediaPromise) {
    cachedDemoMediaPromise = (async () => {
      const videoEntries = await Promise.all(
        SEED_VIDEO_SPECS.map(async (spec) => {
          const entry = await generateWatermarkedVideoClip({
            storageKey: spec.storageKey,
            durationSec: spec.durationSec,
            bgHex: spec.bgHex,
            slateText: spec.slateText,
            watermarkText: spec.watermarkText,
          });
          return [spec.versionId, entry] as const;
        })
      );

      const [xp015Kv1, xp015Kv2, xp015Kv3, xp016Turntable] = await Promise.all([
        generateWatermarkedStillImage({
          storageKey: "seed-media-v3/xp015-kv-1.jpg",
          bgHex: "0xe8e4dc",
          slateText: "XP-2611-015 ESPRESSO HERO FRONT",
          watermarkText: "XP-2611-015 | Confidential review copy | Client",
        }),
        generateWatermarkedStillImage({
          storageKey: "seed-media-v3/xp015-kv-2.jpg",
          bgHex: "0x2b211b",
          slateText: "XP-2611-015 ESPRESSO STEAM DETAIL",
          watermarkText: "XP-2611-015 | Confidential review copy | Client",
        }),
        generateWatermarkedStillImage({
          storageKey: "seed-media-v3/xp015-kv-3.jpg",
          bgHex: "0x1e2b27",
          slateText: "XP-2611-015 ESPRESSO PORTAFILTER",
          watermarkText: "XP-2611-015 | Confidential review copy | Client",
        }),
        generateWatermarkedVideoClip({
          storageKey: "seed-media-v3/xp016-turntable-proxy.mp4",
          durationSec: 4.4,
          bgHex: "0x1a2536",
          slateText: "XP-2611-016 SMART SPEAKER 3D TURNTABLE",
          watermarkText: "XP-2611-016 | Confidential review copy | Client",
        }),
      ]);

      return {
        videosByVersionId: Object.fromEntries(videoEntries),
        xp015Kv1,
        xp015Kv2,
        xp015Kv3,
        xp016Turntable,
      };
    })().catch((err) => {
      cachedDemoMediaPromise = null;
      throw err;
    });
  }
  return cachedDemoMediaPromise;
}

interface SeedData {
  studio: {
    key: string;
    name: string;
    timezone: string;
    working_days: string[];
    holidays: string[];
    calendar_version: string;
    hours_local: [string, string];
    working_minutes_per_day: number;
  };
  studio_users: Array<{
    key: string;
    name: string;
    roles: string[];
    sign_in: string;
    status: string;
    email: string;
    is_freelance?: boolean;
    access_ends_on?: string;
    invite_expires_at?: string;
  }>;
  capability_settings: Array<{
    role: string;
    capability: string;
    enabled: boolean;
  }>;
  client_companies: Array<{
    key: string;
    name: string;
    currency: string;
    advance_required: boolean;
    finals_locked_until_paid: boolean;
    billing_contact_email: string;
    users: Array<{
      key: string;
      name: string;
      role: string;
      email: string;
      is_backup_approver?: boolean;
      invited?: boolean;
    }>;
  }>;
  projects: Array<{
    code: string;
    name: string;
    client: string;
    stage: string;
    value_minor: number;
    currency: string;
    schedule?: string;
    included_rounds?: number;
    brief_locked_at?: string;
    original_due_date?: string;
    current_due_date?: string;
    projected_finish?: string;
    won_at?: string;
    sales_owner?: string;
    campaign_key?: string;
    contract_days?: number;
    calendar_version?: string;
    backup_approver?: string;
    payment_terms?: { advance_required?: boolean; finals_locked_until_paid?: boolean };
    members: Record<string, string>;
    deliverables?: Array<{
      id: string;
      description: string;
      kind: string;
      scope_revision?: number;
      formats?: string[];
      aspect_ratio?: string;
      quantity?: number;
    }>;
  }>;
  prospects: Array<{
    name: string;
    client: string;
    stage: string;
    value_minor: number;
    currency: string;
    quote_sent_at?: string;
    sales_owner?: string;
  }>;
  milestones: Array<{
    id: string;
    project: string;
    name: string;
    ordinal: number;
    planned_days: number;
    status: string;
    planned_start?: string;
    planned_end?: string;
    actual_start?: string;
    actual_end?: string;
    projected_end?: string;
    owner_ids?: string[];
  }>;
  versions: Array<{
    id: string;
    milestone: string;
    deliverable_id?: string;
    number: number;
    visibility: string;
    asset_ids?: string[];
  }>;
  comments: Array<{
    id: string;
    version: string;
    revision?: number;
    author: string;
    asset_id?: string;
    anchor?: { type?: string; frame?: number; fps?: number; x_pct?: number; y_pct?: number };
    body: string;
    status: string;
  }>;
  invoices: Array<{
    number: string;
    project: string;
    label: string;
    obligation_id?: string;
    subtotal_minor: number;
    tax_minor: number;
    total_minor: number;
    currency: string;
    issue_date?: string;
    due_date?: string;
    status: string;
    payments?: Array<{
      id: string;
      received_on: string;
      amount_minor: number;
      tds_minor: number;
      mode: string;
      reference?: string;
    }>;
  }>;
  change_requests: Array<{
    id: string;
    project: string;
    type: string;
    description: string;
    amount_minor?: number;
    currency?: string;
    days_impact?: number;
    status: string;
  }>;
  obligations: Array<{
    id: string;
    project: string;
    principal_minor: number;
    currency: string;
    percent: number;
    release_required: boolean;
    trigger: string;
  }>;
  dated_bookings: Array<{
    artist: string;
    project: string;
    date: string;
    minutes: number;
  }>;
  review_rounds?: Array<{
    id: string;
    project: string;
    version: string;
    ordinal: number;
    counted: boolean;
    submitted_by: string;
  }>;
}

function inferMilestoneTemplateMeta(name: string): { kind: string; completionRule: string } {
  const lower = name.toLowerCase();
  if (lower.includes("brief")) {
    return { kind: "client_input", completionRule: "both" };
  }
  if (lower.includes("final delivery") || lower.includes("delivery")) {
    return { kind: "delivery", completionRule: "both" };
  }
  if (lower.includes("lighting") || lower.includes("rendering")) {
    return { kind: "internal", completionRule: "studio" };
  }
  return { kind: "client_review", completionRule: "client" };
}

export async function seedDatabase(adminUrl?: string) {
  const url = adminUrl || process.env.DATABASE_ADMIN_URL || "postgresql://postgres@127.0.0.1:5433/pipeline";
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();

  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), "docs/seed-data.json"), "utf8");
    const data = JSON.parse(raw) as SeedData;
    const studioId = data.studio.key;

    await client.query("BEGIN");

    // Clean existing demo data in reverse dependency order for deterministic re-seeding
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

    // 1. Studio
    await client.query(
      `INSERT INTO studios (id, name, timezone, working_days, holidays, calendar_version, hours_start, hours_end, working_minutes_per_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        studioId,
        data.studio.name,
        data.studio.timezone,
        data.studio.working_days,
        data.studio.holidays,
        data.studio.calendar_version,
        data.studio.hours_local[0],
        data.studio.hours_local[1],
        data.studio.working_minutes_per_day,
      ]
    );

    const userIdByKey = new Map<string, string>();
    const companyIdByKey = new Map<string, string>();

    // 2. Studio users + memberships
    for (const u of data.studio_users) {
      const uid = `usr_${u.key}`;
      userIdByKey.set(u.key, uid);
      await client.query(
        `INSERT INTO users (id, studio_id, key, name, email, side, client_company_id, status)
         VALUES ($1,$2,$3,$4,$5,'studio',NULL,$6)`,
        [uid, studioId, u.key, u.name, u.email, u.status]
      );
      const accessEndsOn = u.is_freelance ? (u.access_ends_on ?? "2026-12-31") : (u.access_ends_on ?? null);
      await client.query(
        `INSERT INTO studio_memberships (user_id, studio_id, roles, sign_in_method, is_freelance, access_ends_on, status, invite_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          uid,
          studioId,
          u.roles,
          u.sign_in,
          Boolean(u.is_freelance),
          accessEndsOn,
          u.status,
          u.invite_expires_at ?? null,
        ]
      );

      // Seed real pending invitation row for invited studio users (e.g. Tara) so Resend & Revoke work
      if (u.status === "invited") {
        const invTokenHash = crypto
          .createHmac("sha256", `${process.env.SESSION_SECRET || "dev-only-session-secret-change-in-production-32chars"}:invite`)
          .update(`seed-invite-${u.key}`)
          .digest("hex");
        const expIso = u.invite_expires_at
          ? `${u.invite_expires_at}T23:59:59+05:30`
          : "2026-12-03T23:59:59+05:30";
        await client.query(
          `INSERT INTO invitations (id, studio_id, email, side, roles, invited_by, expires_at, token_hash, is_freelance, access_ends_on)
           VALUES ($1,$2,$3,'studio',$4,$5,$6,$7,$8,$9)`,
          [
            `inv_seed_${u.key}`,
            studioId,
            u.email.toLowerCase(),
            u.roles,
            userIdByKey.get("siddharth") ?? null,
            expIso,
            invTokenHash,
            Boolean(u.is_freelance),
            accessEndsOn,
          ]
        );
      }
    }

    // 3. Capability settings (including artist team_load.view_all_artists default OFF)
    for (const cap of data.capability_settings) {
      await client.query(
        `INSERT INTO capability_settings (studio_id, role, capability, enabled, changed_by)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [studioId, cap.role, cap.capability, cap.enabled, userIdByKey.get("siddharth") ?? null]
      );
    }
    await client.query(
      `INSERT INTO capability_settings (studio_id, role, capability, enabled, changed_by)
       VALUES ($1,'artist','team_load.view_all_artists',false,$2) ON CONFLICT DO NOTHING`,
      [studioId, userIdByKey.get("siddharth") ?? null]
    );

    // 4. Client companies, client users, and client_contacts directory
    const COMPANY_BILLING_META: Record<string, { billingName: string; gstin: string | null; address: string }> = {
      lumen: { billingName: "Lumen Kitchens Pvt. Ltd.", gstin: "27AABCL1234F1Z5", address: "402 Crest Plaza, Lower Parel, Mumbai 400013" },
      kestrel: { billingName: "Kestrel Audio Technologies Pvt. Ltd.", gstin: "29AAECK8821K1Z2", address: "18 Indiranagar 100ft Rd, Bengaluru 560038" },
      sora: { billingName: "Sora Home Appliances LLP", gstin: "07AADCS5540M1Z8", address: "Tower B, Cyber Hub, Gurugram 122002" },
      arcus: { billingName: "Arcus Peripherals Inc.", gstin: null, address: "440 N Wolfe Rd, Sunnyvale, CA 94085, USA" },
      veda: { billingName: "Veda Cookware India Pvt. Ltd.", gstin: "27AACCV9123H1Z1", address: "Plot 19, MIDC Andheri East, Mumbai 400093" },
      northwind: { billingName: "Northwind Fans & Electricals Ltd.", gstin: "27AABCN4412P1Z9", address: "Northwind House, Worli, Mumbai 400018" },
      orbit: { billingName: "Orbit Mobility Pvt. Ltd.", gstin: "29AABCO7710Q1Z4", address: "88 Koramangala 4th Block, Bengaluru 560034" },
      brightlamps: { billingName: "Bright Lamps Lighting Pvt. Ltd.", gstin: "24AABCB2109R1Z6", address: "SG Highway, Ahmedabad 380054" },
    };
    const DESIGNATION_BY_ROLE: Record<string, string> = {
      client_owner: "Brand Lead",
      client_reviewer: "Creative Reviewer",
    };

    for (const c of data.client_companies) {
      const cid = `cmp_${c.key}`;
      companyIdByKey.set(c.key, cid);
      const bMeta = COMPANY_BILLING_META[c.key] ?? {
        billingName: c.name,
        gstin: null,
        address: "Mumbai, India",
      };
      await client.query(
        `INSERT INTO client_companies (id, studio_id, key, name, billing_name, gstin, billing_address, billing_contact_email, default_currency, advance_required, finals_locked_until_paid, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active')`,
        [
          cid,
          studioId,
          c.key,
          c.name,
          bMeta.billingName,
          bMeta.gstin,
          bMeta.address,
          c.billing_contact_email,
          c.currency,
          c.advance_required,
          c.finals_locked_until_paid,
        ]
      );

      const seededContactEmails = new Set<string>();
      for (const cu of c.users) {
        const uid = `usr_${cu.key}`;
        userIdByKey.set(cu.key, uid);
        const status = cu.invited === false ? "invited" : "active";
        const phone = `+91-98000-${cu.key.slice(0, 4)}`;
        const emailLower = cu.email.trim().toLowerCase();
        await client.query(
          `INSERT INTO users (id, studio_id, key, name, email, phone, side, client_company_id, status)
           VALUES ($1,$2,$3,$4,$5,$6,'client',$7,$8)`,
          [uid, studioId, cu.key, cu.name, emailLower, phone, cid, status]
        );

        const tags = cu.role === "client_owner" ? ["client_owner"] : ["reviewer"];
        await client.query(
          `INSERT INTO client_contacts (id, studio_id, client_company_id, full_name, email, phone, designation, tags, status, user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9)`,
          [
            `cnt_${cu.key}`,
            studioId,
            cid,
            cu.name,
            emailLower,
            phone,
            cu.is_backup_approver ? "Senior Brand Manager" : (DESIGNATION_BY_ROLE[cu.role] ?? "Brand Manager"),
            tags,
            status === "active" ? uid : null,
          ]
        );
        seededContactEmails.add(emailLower);
      }

      // Migrate each company's billing email into a billing contact
      const billingEmail = c.billing_contact_email?.trim().toLowerCase();
      if (billingEmail && !seededContactEmails.has(billingEmail)) {
        await client.query(
          `INSERT INTO client_contacts (id, studio_id, client_company_id, full_name, email, phone, designation, tags, status, user_id)
           VALUES ($1,$2,$3,$4,$5,$6,'Accounts & Billing',$7,'active',NULL)`,
          [
            `cnt_${c.key}_billing`,
            studioId,
            cid,
            `${c.name} Billing`,
            billingEmail,
            null,
            ["billing_contact"],
          ]
        );
      }
    }

    // 5. Projects
    const projectIdByCode = new Map<string, string>();
    for (const p of data.projects) {
      const pid = p.code;
      projectIdByCode.set(p.code, pid);
      const cid = companyIdByKey.get(p.client)!;
      await client.query(
        `INSERT INTO projects (
          id, studio_id, code, name, client_company_id, stage, sales_owner_id, campaign_key,
          value_minor, currency, schedule_label, included_rounds, contract_days, calendar_version,
          advance_required, finals_locked_until_paid, proof_on_file, won_at, brief_locked_at,
          original_due_date, current_due_date, projected_finish
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [
          pid,
          studioId,
          p.code,
          p.name,
          cid,
          p.stage,
          p.sales_owner ? userIdByKey.get(p.sales_owner) ?? null : null,
          p.campaign_key ?? null,
          p.value_minor,
          p.currency,
          p.schedule ?? "50/50",
          p.included_rounds ?? 3,
          p.contract_days ?? 12,
          p.calendar_version ?? "cal-1",
          p.payment_terms?.advance_required ?? true,
          p.payment_terms?.finals_locked_until_paid ?? true,
          true,
          p.won_at ?? null,
          p.brief_locked_at ?? null,
          p.original_due_date ?? null,
          p.current_due_date ?? null,
          p.projected_finish ?? null,
        ]
      );

      // Project members
      for (const [memberKey, memberRole] of Object.entries(p.members || {})) {
        const uid = userIdByKey.get(memberKey);
        if (!uid) continue;
        const isBackup = p.backup_approver === memberKey;
        await client.query(
          `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
           VALUES ($1,$2,$3,$4,$5,$6,'active',now())`,
          [`pm_${pid}_${memberKey}`, studioId, pid, uid, memberRole, isBackup]
        );
      }

      // Deliverables
      for (const d of p.deliverables || []) {
        await client.query(
          `INSERT INTO deliverables (id, studio_id, project_id, description, kind, scope_revision, formats, aspect_ratio, quantity, creative_approved, master_storage_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            d.id,
            studioId,
            pid,
            d.description,
            d.kind,
            d.scope_revision ?? 1,
            d.formats ?? ["MP4"],
            d.aspect_ratio ?? "16:9",
            d.quantity ?? 1,
            p.stage === "delivered" || p.stage === "closed",
            `masters/${pid}/${d.id}.mp4`,
          ]
        );
      }

      // Create client + internal threads for kickoff+ projects
      if (p.stage !== "won") {
        await client.query(
          `INSERT INTO threads (id, studio_id, project_id, kind) VALUES ($1,$2,$3,'client'), ($4,$2,$3,'internal')`,
          [`thr_${pid}_client`, studioId, pid, `thr_${pid}_internal`]
        );
        await client.query(
          `INSERT INTO messages (id, studio_id, project_id, thread_id, author_id, body)
           VALUES ($1,$2,$3,$4,$5,$6), ($7,$2,$3,$8,$9,$10)`,
          [
            `msg_${pid}_c1`,
            studioId,
            pid,
            `thr_${pid}_client`,
            userIdByKey.get("arjun")!,
            `Welcome to ${p.name}. All shared versions and approvals live here.`,
            `msg_${pid}_i1`,
            `thr_${pid}_internal`,
            userIdByKey.get("arjun")!,
            `Internal production notes for ${p.name}: check lighting passes before sharing.`,
          ]
        );
      }

      // Deal note (studio admin/sales/dh only)
      await client.query(
        `INSERT INTO deal_notes (id, studio_id, project_id, author_id, body)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          `dn_${pid}`,
          studioId,
          pid,
          userIdByKey.get("meera")!,
          `Negotiated ${p.schedule ?? "50/50"} terms with ${p.client} procurement. Keep extra-round pricing firm.`,
        ]
      );

      // Commercial PO file asset for XP-2611-014 (Admin/Sales only, hidden from DH/Artist/Client)
      if (p.code === "XP-2611-014") {
        await client.query(
          `INSERT INTO file_assets (id, studio_id, project_id, section, filename, mime, size_bytes, storage_key)
           VALUES ($1,$2,$3,'commercial','PO-Northwind-XP-2611-014.pdf','application/pdf',245120,'commercial/XP-2611-014/po.pdf')`,
          [`file_${pid}_po`, studioId, pid]
        );
      }
    }

    // 6. Prospects (stored in projects with stage lead/quoted/lost)
    let pIdx = 1;
    for (const pr of data.prospects) {
      const pid = `PROS-2611-00${pIdx++}`;
      const cid = companyIdByKey.get(pr.client)!;
      await client.query(
        `INSERT INTO projects (
          id, studio_id, code, name, client_company_id, stage, sales_owner_id,
          value_minor, currency, quote_sent_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          pid,
          studioId,
          pid,
          pr.name,
          cid,
          pr.stage,
          pr.sales_owner ? userIdByKey.get(pr.sales_owner) ?? null : null,
          pr.value_minor,
          pr.currency,
          pr.quote_sent_at ?? null,
        ]
      );
    }

    // 7. Milestones (with template kind, completion_rule, owner_id, and deterministic dates for brief-locked projects)
    const milestoneProjectMap = new Map<string, string>();
    const projectLockDateMap = new Map<string, string>();
    const projectArtistsMap = new Map<string, string[]>();
    const projectHeadMap = new Map<string, string>();
    for (const p of data.projects) {
      if (p.brief_locked_at) projectLockDateMap.set(p.code, p.brief_locked_at.slice(0, 10));
      const artists: string[] = [];
      for (const [mKey, mRole] of Object.entries(p.members || {})) {
        const uid = userIdByKey.get(mKey);
        if (!uid) continue;
        if (mRole === "artist") artists.push(uid);
        if (mRole === "design_head") projectHeadMap.set(p.code, uid);
      }
      projectArtistsMap.set(p.code, artists);
    }
    const cursorByProject = new Map<string, string>();

    for (const m of data.milestones) {
      milestoneProjectMap.set(m.id, m.project);
      const { kind, completionRule } = inferMilestoneTemplateMeta(m.name);

      let plannedStart = m.planned_start ?? null;
      let plannedEnd = m.planned_end ?? null;
      let actualEnd = m.actual_end ?? null;

      const lockDate = projectLockDateMap.get(m.project);
      if (!plannedEnd && lockDate) {
        const prevCursor = cursorByProject.get(m.project) ?? lockDate;
        plannedStart = plannedStart ?? prevCursor;
        plannedEnd =
          m.planned_days > 0
            ? addWorkingDays(prevCursor, m.planned_days, data.studio.working_days, data.studio.holidays)
            : prevCursor;
      }
      if (plannedEnd) {
        cursorByProject.set(m.project, plannedEnd);
      }
      if (m.status === "done" && !actualEnd && plannedEnd) {
        actualEnd = plannedEnd;
      }

      let resolvedOwnerIds = (m.owner_ids ?? []).map((k) => userIdByKey.get(k) ?? k);
      if (resolvedOwnerIds.length === 0) {
        const artists = projectArtistsMap.get(m.project) ?? [];
        const dh = projectHeadMap.get(m.project) ?? userIdByKey.get("arjun")!;
        const lowerName = m.name.toLowerCase();
        if (kind === "client_input" || kind === "delivery") {
          resolvedOwnerIds = [dh];
        } else if (lowerName.includes("3d model") && artists.includes(userIdByKey.get("kavya")!)) {
          resolvedOwnerIds = [userIdByKey.get("kavya")!];
        } else if (artists.length > 0) {
          resolvedOwnerIds = [artists[(m.ordinal - 1) % artists.length]];
        } else {
          resolvedOwnerIds = [dh];
        }
      }
      const primaryOwnerId = resolvedOwnerIds[0] ?? null;

      await client.query(
        `INSERT INTO milestones (id, studio_id, project_id, name, ordinal, kind, planned_days, completion_rule, status, planned_start, planned_end, actual_start, actual_end, projected_end, owner_id, owner_ids)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          m.id,
          studioId,
          m.project,
          m.name,
          m.ordinal,
          kind,
          m.planned_days,
          completionRule,
          m.status,
          plannedStart,
          plannedEnd,
          m.actual_start ?? null,
          actualEnd,
          m.projected_end ?? null,
          primaryOwnerId,
          resolvedOwnerIds,
        ]
      );
    }

    // 8. Versions (unique 4–6 s ffmpeg-generated clip per version with project-coded watermark)
    const demoMedia = await ensureDemoSeedMedia();
    const versionProjectMap = new Map<string, string>();
    const versionMilestoneMap = new Map<string, string>();
    const versionDurationMap = new Map<string, number>();
    const defaultUploaderUid = userIdByKey.get("rohan") ?? userIdByKey.get("arjun")!;
    const kavyaUid = userIdByKey.get("kavya") ?? defaultUploaderUid;
    for (const v of data.versions) {
      const projectId = milestoneProjectMap.get(v.milestone);
      if (!projectId) continue;
      versionProjectMap.set(v.id, projectId);
      versionMilestoneMap.set(v.id, v.milestone);

      const spec = SEED_VIDEO_SPEC_BY_ID.get(v.id);
      const media =
        demoMedia.videosByVersionId[v.id] ??
        (await generateWatermarkedVideoClip({
          storageKey: `seed-media-v3/${v.id.toLowerCase()}.mp4`,
          durationSec: 4.8,
          bgHex: "0x1f2937",
          slateText: `${projectId} V${v.number}`,
          watermarkText: `${projectId} | Confidential review copy | ${v.visibility === "shared" ? "Client" : "Studio"}`,
        }));
      const filename = spec?.filename ?? `${v.id.toLowerCase()}.mp4`;
      const uploaderUid = projectId === "XP-2611-012" ? kavyaUid : defaultUploaderUid;
      const fileVisibility = v.visibility === "shared" ? "client" : "studio";
      if (media.durationSeconds) {
        versionDurationMap.set(v.id, media.durationSeconds);
      }

      await client.query(
        `INSERT INTO versions (id, studio_id, project_id, milestone_id, deliverable_id, number, visibility, proxy_status, proxy_storage_key, source_fps, duration_seconds, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'ready',$8,25,$9,$10)`,
        [
          v.id,
          studioId,
          projectId,
          v.milestone,
          v.deliverable_id ?? null,
          v.number,
          v.visibility,
          media.storageKey,
          media.durationSeconds,
          uploaderUid,
        ]
      );

      const faId = `fa_${v.id}`;
      await client.query(
        `INSERT INTO file_assets (id, studio_id, project_id, section, visibility, uploaded_by, version_id, filename, mime, size_bytes, storage_key, status)
         VALUES ($1,$2,$3,'wip',$4,$5,$6,$7,'video/mp4',$8,$9,'ready')`,
        [faId, studioId, projectId, fileVisibility, uploaderUid, v.id, filename, media.sizeBytes, media.storageKey]
      );
      await client.query(
        `INSERT INTO version_assets (id, studio_id, project_id, version_id, file_asset_id, ordinal, preview_storage_key)
         VALUES ($1,$2,$3,$4,$5,1,$6)`,
        [`va_${v.id}`, studioId, projectId, v.id, faId, media.storageKey]
      );
    }

    // 8b. Review rounds (from docs/seed-data.json)
    for (const rr of data.review_rounds || []) {
      const milestoneId = versionMilestoneMap.get(rr.version);
      const submitterId = userIdByKey.get(rr.submitted_by);
      if (!milestoneId || !submitterId) continue;
      await client.query(
        `INSERT INTO rounds (id, studio_id, project_id, milestone_id, version_id, number, ordinal, submitted_by, counted)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8)
         ON CONFLICT DO NOTHING`,
        [rr.id, studioId, rr.project, milestoneId, rr.version, rr.ordinal, submitterId, rr.counted]
      );
    }

    // 9. Comments on video versions: ALWAYS real frame anchors inside the clip's duration, NEVER image1/image2 asset_ids
    const studioUserKeys = new Set(data.studio_users.map((u) => u.key));
    const fallbackIndexByVersion = new Map<string, number>();
    for (const c of data.comments) {
      const projectId = versionProjectMap.get(c.version);
      if (!projectId) continue;
      const authorId = userIdByKey.get(c.author);
      if (!authorId) continue;

      const durSec = versionDurationMap.get(c.version) ?? 4.8;
      const maxFrame = Math.max(10, Math.round(durSec * 25) - 1);
      const rawAnchor = c.anchor as
        | { type?: string; frame?: number; source_frame?: number; fps?: number; fps_num?: number; x_pct?: number; y_pct?: number }
        | undefined;
      const rawFrame = rawAnchor?.frame ?? rawAnchor?.source_frame;

      let resolvedFrame: number;
      if (typeof rawFrame === "number" && Number.isFinite(rawFrame)) {
        if (rawFrame <= maxFrame) {
          resolvedFrame = Math.max(0, Math.round(rawFrame));
        } else {
          // Proportionally scale legacy 15s (374-frame) anchors into the 4–6 s clip while keeping colliding frames identical
          resolvedFrame = Math.max(8, Math.min(maxFrame - 6, Math.round((rawFrame / 374) * (maxFrame - 12))));
        }
      } else {
        const idx = fallbackIndexByVersion.get(c.version) ?? 0;
        fallbackIndexByVersion.set(c.version, idx + 1);
        resolvedFrame = Math.min(maxFrame - 8, 18 + idx * 22);
      }

      const anchorType = rawAnchor?.type === "pin" && rawAnchor?.x_pct !== undefined && rawAnchor?.y_pct !== undefined ? "pin" : "frame";
      const audience = studioUserKeys.has(c.author) ? "studio" : "client";

      await client.query(
        `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, asset_id, anchor_type, frame, fps, x_pct, y_pct, body, status, revision)
         VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,25,$9,$10,$11,$12,$13)`,
        [
          c.id,
          studioId,
          projectId,
          c.version,
          authorId,
          audience,
          anchorType,
          resolvedFrame,
          anchorType === "pin" ? rawAnchor?.x_pct ?? null : null,
          anchorType === "pin" ? rawAnchor?.y_pct ?? null : null,
          c.body,
          c.status,
          c.revision ?? 1,
        ]
      );
    }

    // Seed 2 pinned client comments on XP-2611-012 Animation V1 (frames well inside real 4.8s / 120-frame duration)
    if (userIdByKey.get("priya")) {
      const xp012Pins = [
        {
          id: "pin_xp012_1",
          frame: 38,
          xPct: 42.5,
          yPct: 48.0,
          body: "Soften the specular highlight on the handle during the turn.",
        },
        {
          id: "pin_xp012_2",
          frame: 82,
          xPct: 64.0,
          yPct: 36.5,
          body: "Hold the hero angle 12 frames longer before cutting to the basket.",
        },
      ];
      for (const p of xp012Pins) {
        await client.query(
          `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, anchor_type, frame, fps, x_pct, y_pct, body, status, revision)
           VALUES ($1,$2,'XP-2611-012','XP-2611-012-m4-v1',$3,'client','pin',$4,25,$5,$6,$7,'open',1)
           ON CONFLICT DO NOTHING`,
          [p.id, studioId, userIdByKey.get("priya")!, p.frame, p.xPct, p.yPct, p.body]
        );
      }
    }

    // Seed Kestrel Look-dev private client drafts (frames inside 5.0 s / 125-frame clip; draft_kestrel_3/4 conflict on frame 96)
    const kestrelV2 = data.versions.find((v) => v.id.startsWith("XP-2611-009") && v.visibility === "shared")?.id;
    if (kestrelV2) {
      const drafts = [
        { id: "draft_kestrel_1", author: "riya", frame: 24, body: "Match the matte finish.", conflict: false },
        { id: "draft_kestrel_2", author: "dev", frame: 58, body: "Enlarge the logo slightly.", conflict: false },
        { id: "draft_kestrel_3", author: "dev", frame: 96, body: "Make the LED warmer.", conflict: true },
        { id: "draft_kestrel_4", author: "anika", frame: 96, body: "Keep the LED cool white.", conflict: false },
      ];
      for (const dr of drafts) {
        await client.query(
          `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, anchor_type, frame, fps, body, status, conflict_flagged)
           VALUES ($1,$2,'XP-2611-009',$3,$4,'frame',$5,25,$6,'draft',$7)
           ON CONFLICT DO NOTHING`,
          [dr.id, studioId, kestrelV2, userIdByKey.get(dr.author)!, dr.frame, dr.body, dr.conflict]
        );
      }
    }

    // 10. Invoices & Payments
    for (const inv of data.invoices) {
      const invId = inv.number;
      await client.query(
        `INSERT INTO invoices (id, studio_id, project_id, number, label, currency, subtotal_minor, tax_minor, total_minor, issue_date, due_date, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          invId,
          studioId,
          inv.project,
          inv.number,
          inv.label,
          inv.currency,
          inv.subtotal_minor,
          inv.tax_minor,
          inv.total_minor,
          inv.issue_date ?? null,
          inv.due_date ?? null,
          inv.status,
        ]
      );
      for (const pay of inv.payments || []) {
        await client.query(
          `INSERT INTO payments (id, studio_id, project_id, invoice_id, received_on, amount_minor, tds_minor, mode, reference, recorded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            pay.id,
            studioId,
            inv.project,
            invId,
            pay.received_on,
            pay.amount_minor,
            pay.tds_minor,
            pay.mode,
            pay.reference ?? null,
            userIdByKey.get("siddharth")!,
          ]
        );
      }
    }

    // 11. Change requests (plus a priced CR on Kestrel XP-2611-009 for AUTH-02/AUTH-03 verification)
    for (const cr of data.change_requests) {
      await client.query(
        `INSERT INTO change_requests (id, studio_id, project_id, type, description, amount_minor, currency, days_impact, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          cr.id,
          studioId,
          cr.project,
          cr.type,
          cr.description,
          cr.amount_minor ?? null,
          cr.currency ?? "INR",
          cr.days_impact ?? 0,
          cr.status,
        ]
      );
    }
    await client.query(
      `INSERT INTO change_requests (id, studio_id, project_id, type, description, amount_minor, currency, days_impact, status)
       VALUES ('kestrel-portrait-cutdown', $1, 'XP-2611-009', 'out_of_scope', 'Add 9:16 social cutdown for earbuds launch', 4500000, 'INR', 2, 'pending_approval')
       ON CONFLICT DO NOTHING`,
      [studioId]
    );

    // 12. Obligations (M2) + link existing invoices to obligations (M3)
    for (const ob of data.obligations || []) {
      await client.query(
        `INSERT INTO obligations (id, studio_id, project_id, label, percent, principal_minor, currency, trigger, release_required, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unbilled')
         ON CONFLICT DO NOTHING`,
        [
          ob.id,
          studioId,
          ob.project,
          `${ob.percent}% (${ob.trigger})`,
          ob.percent,
          ob.principal_minor,
          ob.currency,
          ob.trigger,
          ob.release_required,
        ]
      );
    }

    for (const inv of data.invoices || []) {
      if (inv.obligation_id) {
        await client.query(
          `UPDATE invoices SET obligation_id = $1 WHERE id = $2`,
          [inv.obligation_id, inv.number]
        );
        const obStatus = inv.status === "paid" ? "settled" : inv.status === "void" ? "unbilled" : "invoiced";
        await client.query(
          `UPDATE obligations SET status = $1 WHERE id = $2`,
          [obStatus, inv.obligation_id]
        );
      }
    }

    // Seed default brief checklist items for kickoff projects (e.g. XP-2611-013 Veda Mixer Grinder)
    for (const p of data.projects) {
      if (p.stage === "kickoff") {
        const items = [
          ["cad_files", "Product CAD / 3D reference files uploaded"],
          ["brand_guidelines", "Brand guidelines, logo & colour codes uploaded"],
          ["script_notes", "Shot list / key product features confirmed"],
        ];
        for (const [k, label] of items) {
          await client.query(
            `INSERT INTO brief_checklist_items (id, studio_id, project_id, item_key, label, required, completed)
             VALUES ($1,$2,$3,$4,$5,true,false) ON CONFLICT DO NOTHING`,
            [`bci_${p.code}_${k}`, studioId, p.code, k, label]
          );
        }
      }
    }

    // 13. Dated artist bookings (M2)
    let bkIdx = 1;
    for (const bk of data.dated_bookings || []) {
      const artistUid = userIdByKey.get(bk.artist);
      if (!artistUid) continue;
      await client.query(
        `INSERT INTO dated_bookings (id, studio_id, project_id, artist_id, booking_date, minutes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [`bk_seed_${bkIdx++}`, studioId, bk.project, artistUid, bk.date, bk.minutes, userIdByKey.get("arjun")!]
      );
    }

    // 14. Seed 3 milestone templates: Product film (default), Key visuals, 3D model
    const seededTemplates: Array<{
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

    for (const tpl of seededTemplates) {
      await client.query(
        `INSERT INTO milestone_templates (id, studio_id, name, is_default)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [tpl.id, studioId, tpl.name, tpl.isDefault]
      );
      for (const [ord, name, kind, days, rule, deliverableKind, parallelWithPrev] of tpl.items) {
        await client.query(
          `INSERT INTO milestone_template_items (id, template_id, ordinal, name, kind, planned_days, completion_rule, deliverable_kind, parallel_with_prev)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT DO NOTHING`,
          [`tpli_${tpl.id}_${ord}`, tpl.id, ord, name, kind, days, rule, deliverableKind, parallelWithPrev]
        );
      }
    }

    // 14b. Seed one Key visuals project (XP-2611-015) and one 3D-model project (XP-2611-016)
    // Won on 2026-11-25 (outside Nov 1–24 FIN-01 window) and assigned to rohan/ishaan (keeping Kavya/Lakshmi/Riya RLS assertions exact).
    const arjunUid = userIdByKey.get("arjun")!;
    const rohanUid = userIdByKey.get("rohan")!;
    const ishaanUid = userIdByKey.get("ishaan")!;
    const meeraUid = userIdByKey.get("meera")!;
    const priyaUid = userIdByKey.get("priya")!;
    const neelUid = userIdByKey.get("neel")!;

    // Key visuals project: XP-2611-015
    await client.query(
      `INSERT INTO projects (
        id, studio_id, code, name, client_company_id, stage, project_type, sales_owner_id, campaign_key,
        value_minor, currency, schedule_label, included_rounds, contract_days, calendar_version,
        advance_required, finals_locked_until_paid, proof_on_file, won_at, brief_locked_at,
        original_due_date, current_due_date, projected_finish, milestone_template_id
      ) VALUES (
        'XP-2611-015', $1, 'XP-2611-015', 'Espresso machine key visuals', $2, 'in_production', 'stills', $3, 'lumen-kv-26',
        16000000, 'INR', '50/50', 3, 8, 'cal-1',
        true, true, true, '2026-11-25T10:00:00+05:30', '2026-11-21',
        '2026-12-01', '2026-12-01', '2026-12-01', 'tpl_key_visuals'
      )`,
      [studioId, companyIdByKey.get("lumen")!, meeraUid]
    );
    await client.query(
      `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
       VALUES
         ('pm_XP-2611-015_arjun', $1, 'XP-2611-015', $2, 'design_head', false, 'active', now()),
         ('pm_XP-2611-015_rohan', $1, 'XP-2611-015', $3, 'artist', false, 'active', now()),
         ('pm_XP-2611-015_priya', $1, 'XP-2611-015', $4, 'client_owner', false, 'active', now())`,
      [studioId, arjunUid, rohanUid, priyaUid]
    );
    await client.query(
      `INSERT INTO deliverables (id, studio_id, project_id, description, kind, scope_revision, formats, aspect_ratio, quantity, creative_approved)
       VALUES ('XP-2611-015-kv', $1, 'XP-2611-015', 'Hero key visual set (4 angles)', 'stills', 1, ARRAY['PNG','TIFF'], '16:9', 4, false)`,
      [studioId]
    );
    await client.query(
      `INSERT INTO threads (id, studio_id, project_id, kind)
       VALUES ('thr_XP-2611-015_client', $1, 'XP-2611-015', 'client'), ('thr_XP-2611-015_internal', $1, 'XP-2611-015', 'internal')`,
      [studioId]
    );
    const kvMilestones: Array<[string, number, string, string, number, string, string, string, string, string | null, string]> = [
      ["XP-2611-015-m0", 1, "Brief and assets locked", "client_input", 0, "both", "done", "2026-11-21", "2026-11-21", "2026-11-21", arjunUid],
      ["XP-2611-015-m1", 2, "Look-dev frame", "client_review", 2, "client", "done", "2026-11-21", "2026-11-24", "2026-11-24", rohanUid],
      ["XP-2611-015-m2", 3, "KV drafts", "client_review", 3, "client", "with_client", "2026-11-24", "2026-11-27", null, rohanUid],
      ["XP-2611-015-m3", 4, "KV finals", "client_review", 2, "client", "not_started", "2026-11-27", "2026-11-30", null, rohanUid],
      ["XP-2611-015-m4", 5, "Final delivery", "delivery", 1, "both", "not_started", "2026-11-30", "2026-12-01", null, arjunUid],
    ];
    for (const [id, ord, name, kind, days, rule, st, pStart, pEnd, aEnd, owner] of kvMilestones) {
      await client.query(
        `INSERT INTO milestones (id, studio_id, project_id, name, ordinal, kind, planned_days, completion_rule, deliverable_kind, status, planned_start, planned_end, actual_end, owner_id, owner_ids)
         VALUES ($1,$2,'XP-2611-015',$3,$4,$5,$6,$7,'stills',$8,$9,$10,$11,$12,ARRAY[$12])`,
        [id, studioId, name, ord, kind, days, rule, st, pStart, pEnd, aEnd, owner]
      );
    }
    await client.query(
      `INSERT INTO versions (id, studio_id, project_id, milestone_id, deliverable_id, number, visibility, proxy_status, proxy_storage_key, source_fps, uploaded_by)
       VALUES ('XP-2611-015-m2-v1', $1, 'XP-2611-015', 'XP-2611-015-m2', 'XP-2611-015-kv', 1, 'shared', 'ready', $2, 25, $3)`,
      [studioId, demoMedia.xp015Kv1.storageKey, rohanUid]
    );
    await client.query(
      `INSERT INTO file_assets (id, studio_id, project_id, section, visibility, uploaded_by, version_id, filename, mime, size_bytes, storage_key, status)
       VALUES
         ('fa_kv_1', $1, 'XP-2611-015', 'wip', 'client', $2, 'XP-2611-015-m2-v1', 'espresso-hero-front.jpg', 'image/jpeg', $3, $4, 'ready'),
         ('fa_kv_2', $1, 'XP-2611-015', 'wip', 'client', $2, 'XP-2611-015-m2-v1', 'espresso-detail-steam.jpg', 'image/jpeg', $5, $6, 'ready'),
         ('fa_kv_3', $1, 'XP-2611-015', 'wip', 'client', $2, 'XP-2611-015-m2-v1', 'espresso-portafilter-angle.jpg', 'image/jpeg', $7, $8, 'ready')`,
      [
        studioId,
        rohanUid,
        demoMedia.xp015Kv1.sizeBytes,
        demoMedia.xp015Kv1.storageKey,
        demoMedia.xp015Kv2.sizeBytes,
        demoMedia.xp015Kv2.storageKey,
        demoMedia.xp015Kv3.sizeBytes,
        demoMedia.xp015Kv3.storageKey,
      ]
    );
    await client.query(
      `INSERT INTO version_assets (id, studio_id, project_id, version_id, file_asset_id, ordinal, preview_storage_key)
       VALUES
         ('va_kv_1', $1, 'XP-2611-015', 'XP-2611-015-m2-v1', 'fa_kv_1', 1, $2),
         ('va_kv_2', $1, 'XP-2611-015', 'XP-2611-015-m2-v1', 'fa_kv_2', 2, $3),
         ('va_kv_3', $1, 'XP-2611-015', 'XP-2611-015-m2-v1', 'fa_kv_3', 3, $4)`,
      [studioId, demoMedia.xp015Kv1.storageKey, demoMedia.xp015Kv2.storageKey, demoMedia.xp015Kv3.storageKey]
    );
    await client.query(
      `INSERT INTO comments (id, studio_id, project_id, version_id, author_id, audience, asset_id, anchor_type, frame, fps, x_pct, y_pct, body, status, revision)
       VALUES ('pin_xp015_kv2', $1, 'XP-2611-015', 'XP-2611-015-m2-v1', $2, 'client', 'va_kv_2', 'pin', NULL, NULL, 58.0, 42.0, 'Warm up the metallic sheen on the steam wand.', 'open', 1)`,
      [studioId, priyaUid]
    );

    // 3D-model project: XP-2611-016
    await client.query(
      `INSERT INTO projects (
        id, studio_id, code, name, client_company_id, stage, project_type, sales_owner_id, campaign_key,
        value_minor, currency, schedule_label, included_rounds, contract_days, calendar_version,
        advance_required, finals_locked_until_paid, proof_on_file, won_at, brief_locked_at,
        original_due_date, current_due_date, projected_finish, milestone_template_id
      ) VALUES (
        'XP-2611-016', $1, 'XP-2611-016', 'Smart speaker 3D asset pack', $2, 'in_production', '3d', $3, 'sora-3d-26',
        12500000, 'INR', '50/50', 3, 8, 'cal-1',
        false, false, true, '2026-11-25T10:30:00+05:30', '2026-11-20',
        '2026-11-30', '2026-11-30', '2026-11-30', 'tpl_3d_model'
      )`,
      [studioId, companyIdByKey.get("sora")!, meeraUid]
    );
    await client.query(
      `INSERT INTO project_members (id, studio_id, project_id, user_id, role, is_backup_approver, status, accepted_at)
       VALUES
         ('pm_XP-2611-016_arjun', $1, 'XP-2611-016', $2, 'design_head', false, 'active', now()),
         ('pm_XP-2611-016_ishaan', $1, 'XP-2611-016', $3, 'artist', false, 'active', now()),
         ('pm_XP-2611-016_neel', $1, 'XP-2611-016', $4, 'client_owner', false, 'active', now())`,
      [studioId, arjunUid, ishaanUid, neelUid]
    );
    await client.query(
      `INSERT INTO deliverables (id, studio_id, project_id, description, kind, scope_revision, formats, aspect_ratio, quantity, creative_approved)
       VALUES ('XP-2611-016-3d', $1, 'XP-2611-016', 'Smart speaker hero 3D model + turntable', '3d', 1, ARRAY['GLB','FBX','MP4'], '16:9', 1, false)`,
      [studioId]
    );
    await client.query(
      `INSERT INTO threads (id, studio_id, project_id, kind)
       VALUES ('thr_XP-2611-016_client', $1, 'XP-2611-016', 'client'), ('thr_XP-2611-016_internal', $1, 'XP-2611-016', 'internal')`,
      [studioId]
    );
    const modelMilestones: Array<[string, number, string, string, number, string, string, string, string, string | null, string]> = [
      ["XP-2611-016-m0", 1, "Brief and assets locked", "client_input", 0, "both", "done", "2026-11-20", "2026-11-20", "2026-11-20", arjunUid],
      ["XP-2611-016-m1", 2, "Blockout", "client_review", 2, "client", "with_client", "2026-11-20", "2026-11-23", null, ishaanUid],
      ["XP-2611-016-m2", 3, "Detailed model", "client_review", 3, "client", "not_started", "2026-11-23", "2026-11-26", null, ishaanUid],
      ["XP-2611-016-m3", 4, "Texturing / look-dev", "client_review", 2, "client", "not_started", "2026-11-26", "2026-11-28", null, ishaanUid],
      ["XP-2611-016-m4", 5, "Final delivery (model files)", "delivery", 1, "both", "not_started", "2026-11-28", "2026-11-30", null, arjunUid],
    ];
    for (const [id, ord, name, kind, days, rule, st, pStart, pEnd, aEnd, owner] of modelMilestones) {
      await client.query(
        `INSERT INTO milestones (id, studio_id, project_id, name, ordinal, kind, planned_days, completion_rule, deliverable_kind, status, planned_start, planned_end, actual_end, owner_id, owner_ids)
         VALUES ($1,$2,'XP-2611-016',$3,$4,$5,$6,$7,'3d',$8,$9,$10,$11,$12,ARRAY[$12])`,
        [id, studioId, name, ord, kind, days, rule, st, pStart, pEnd, aEnd, owner]
      );
    }
    await client.query(
      `INSERT INTO versions (id, studio_id, project_id, milestone_id, deliverable_id, number, visibility, proxy_status, proxy_storage_key, source_fps, duration_seconds, uploaded_by)
       VALUES ('XP-2611-016-m1-v1', $1, 'XP-2611-016', 'XP-2611-016-m1', 'XP-2611-016-3d', 1, 'shared', 'ready', $2, 25, $3, $4)`,
      [studioId, demoMedia.xp016Turntable.storageKey, demoMedia.xp016Turntable.durationSeconds, ishaanUid]
    );
    await client.query(
      `INSERT INTO file_assets (id, studio_id, project_id, section, visibility, uploaded_by, version_id, filename, mime, size_bytes, storage_key, status)
       VALUES ('fa_xp016_m1_v1', $1, 'XP-2611-016', 'wip', 'client', $2, 'XP-2611-016-m1-v1', 'smart-speaker-blockout-turntable.mp4', 'video/mp4', $3, $4, 'ready')`,
      [studioId, ishaanUid, demoMedia.xp016Turntable.sizeBytes, demoMedia.xp016Turntable.storageKey]
    );
    await client.query(
      `INSERT INTO version_assets (id, studio_id, project_id, version_id, file_asset_id, ordinal, preview_storage_key)
       VALUES ('va_xp016_m1_v1', $1, 'XP-2611-016', 'XP-2611-016-m1-v1', 'fa_xp016_m1_v1', 1, $2)`,
      [studioId, demoMedia.xp016Turntable.storageKey]
    );

    // 15. Initial activity events
    await client.query(
      `INSERT INTO activity_events (id, studio_id, project_id, actor_id, verb, object_type, object_id, visibility_scope, data, created_at)
       VALUES
         ('act_seed_1', $1, 'XP-2611-012', $2, 'version.uploaded', 'version', 'XP-2611-012-m4-v1', 'studio_production', '{"note":"Animation V1 uploaded"}'::jsonb, '2026-11-23T14:00:00+05:30'),
         ('act_seed_2', $1, 'XP-2611-009', $3, 'invoice.recorded', 'invoice', 'INV-2611-044', 'studio_finance', '{"amount_minor":12000000}'::jsonb, '2026-11-23T16:00:00+05:30'),
         ('act_seed_3', $1, 'XP-2611-009', $4, 'version.shared', 'version', $5, 'client_safe', '{"label":"Look-dev V2 shared"}'::jsonb, '2026-11-24T09:15:00+05:30'),
         ('act_seed_4', $1, 'XP-2611-014', $3, 'deal.won', 'project', 'XP-2611-014', 'studio_production', '{"code":"XP-2611-014","name":"Ceiling fan hero film","clientCompanyName":"Northwind Fans"}'::jsonb, '2026-11-24T09:40:00+05:30')`,
      [
        studioId,
        userIdByKey.get("kavya")!,
        userIdByKey.get("meera")!,
        userIdByKey.get("arjun")!,
        kestrelV2 ?? "XP-2611-009-m1-v1",
      ]
    );

    await client.query("COMMIT");
    console.log("Deterministic seed complete (studio: xperienz, 9 studio users, 8 client companies, 7 projects, 4 prospects).");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  seedDatabase().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
