import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool, withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { hasStudioRole } from "@/lib/policy/roles";
import { getStorageRoot } from "@/lib/providers/storage";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const jsonFileItemSchema = z.object({
  filename: z.string().trim().min(1, "Filename is required"),
  mime: z.string().default("video/mp4"),
  sizeBytes: z.number().int().positive("File size must be greater than zero").default(159712),
  storageKey: z.string().min(1).default("public/media/frame-reference.mp4"),
});

const createVersionJsonSchema = z.object({
  deliverableId: z.string().min(1).optional(),
  filename: z.string().trim().min(1, "Filename is required").optional(),
  mime: z.string().default("video/mp4"),
  sizeBytes: z.number().int().positive("File size must be greater than zero").default(159712),
  storageKey: z.string().min(1).default("public/media/frame-reference.mp4"),
  files: z.array(jsonFileItemSchema).min(1).optional(),
  sourceFps: z.number().positive().default(25),
  frameCount: z.number().int().positive().default(375),
});

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 140) || "version.mp4";
}

function isAllowedStillFile(filename: string, mime: string): boolean {
  const lower = filename.toLowerCase();
  return (
    /\.(jpe?g|png|tiff?)$/.test(lower) ||
    ["image/jpeg", "image/png", "image/tiff"].includes(mime.toLowerCase())
  );
}

interface IncomingUploadAsset {
  filename: string;
  mime: string;
  sizeBytes: number;
  storageKey: string;
  buffer: Buffer | null;
}

/**
 * Studio staff (Admin, Design Head, or assigned Artist) uploads a new INTERNAL version
 * for a milestone. Supports:
 * - video: MP4 / MOV
 * - stills: 1 or more JPG / PNG / TIFF images (`files` or `file` multipart fields)
 * - 3d: turntable MP4 / MOV or GLB / GLTF
 * Clients ALWAYS receive 404 (PRD §10.6, Round 10 #1, Part B).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.side !== "studio") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (ctx.isPreview) {
    return NextResponse.json({ error: "Read-only preview" }, { status: 403 });
  }
  if (!hasStudioRole(ctx, "admin") && !hasStudioRole(ctx, "design_head") && !hasStudioRole(ctx, "artist")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { id: milestoneId } = await context.params;

  // Verify caller can see milestone's project via RLS (blocks unassigned artists -> 404)
  const msInfo = await withAuthContext(ctx, async (client) => {
    const r = await client.query(
      `SELECT id, project_id, deliverable_kind FROM milestones WHERE id = $1 AND archived_at IS NULL`,
      [milestoneId]
    );
    return r.rows[0] ?? null;
  });
  if (!msInfo) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const deliverableKind: string = msInfo.deliverable_kind || "video";
  const contentType = request.headers.get("content-type") || "";
  const incomingAssets: IncomingUploadAsset[] = [];
  let deliverableId: string | undefined;
  let sourceFps = 25;
  let frameCount = 375;

  if (contentType.includes("multipart/form-data")) {
    const fd = await request.formData().catch(() => null);
    if (!fd) {
      return NextResponse.json({ error: "Invalid multipart form submission." }, { status: 400 });
    }
    const rawEntries = [...fd.getAll("files"), ...fd.getAll("file")];
    const files = rawEntries.filter((f): f is File => f instanceof File && Boolean(f.name.trim()) && f.size > 0);
    if (files.length === 0) {
      return NextResponse.json(
        {
          error:
            deliverableKind === "stills"
              ? "Please select at least one non-empty image file (JPG, PNG, or TIFF) to upload."
              : "Please select a non-empty file to upload.",
        },
        { status: 400 }
      );
    }

    if (deliverableKind === "stills") {
      for (const f of files) {
        if (!isAllowedStillFile(f.name, f.type || "")) {
          return NextResponse.json(
            { error: "Stills milestones accept JPG, PNG, or TIFF images." },
            { status: 400 }
          );
        }
      }
    }

    for (const f of files) {
      incomingAssets.push({
        filename: f.name.trim(),
        mime: f.type || (deliverableKind === "stills" ? "image/png" : "video/mp4"),
        sizeBytes: f.size,
        storageKey: "",
        buffer: Buffer.from(await f.arrayBuffer()),
      });
    }

    deliverableId =
      typeof fd.get("deliverableId") === "string" && String(fd.get("deliverableId")).trim()
        ? String(fd.get("deliverableId")).trim()
        : undefined;
    const rawFps = Number(fd.get("sourceFps"));
    if (Number.isFinite(rawFps) && rawFps > 0) sourceFps = rawFps;
  } else {
    const raw = await request.json().catch(() => null);
    const parsed = createVersionJsonSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Please provide a valid version file." },
        { status: 400 }
      );
    }
    deliverableId = parsed.data.deliverableId;
    sourceFps = parsed.data.sourceFps;
    frameCount = parsed.data.frameCount;

    if (parsed.data.files && parsed.data.files.length > 0) {
      for (const f of parsed.data.files) {
        incomingAssets.push({
          filename: f.filename,
          mime: f.mime,
          sizeBytes: f.sizeBytes,
          storageKey: f.storageKey,
          buffer: null,
        });
      }
    } else if (parsed.data.filename) {
      incomingAssets.push({
        filename: parsed.data.filename,
        mime: parsed.data.mime,
        sizeBytes: parsed.data.sizeBytes,
        storageKey: parsed.data.storageKey,
        buffer: null,
      });
    } else {
      return NextResponse.json({ error: "Filename or files list is required." }, { status: 400 });
    }
  }

  const nowIso = getStudioNow().toISOString();
  const pool = getAdminPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const versionId = `${milestoneId}-up-${crypto.randomUUID().slice(0, 8)}`;
    const jobId = `rjob_${crypto.randomUUID().slice(0, 10)}`;
    const proxyStatus = "processing";

    await client.query(
      `INSERT INTO versions (id, studio_id, project_id, milestone_id, deliverable_id, number, visibility, proxy_status, proxy_storage_key, source_fps, uploaded_by, created_at)
       VALUES ($1,$2,$3,$4,$5,NULL,'internal',$6,NULL,$7,$8,$9)`,
      [
        versionId,
        ctx.studioId,
        msInfo.project_id,
        milestoneId,
        deliverableId ?? null,
        proxyStatus,
        sourceFps,
        ctx.userId,
        nowIso,
      ]
    );

    const createdAssetIds: string[] = [];
    const createdFileAssetIds: string[] = [];
    let totalSizeBytes = 0;

    for (let idx = 0; idx < incomingAssets.length; idx++) {
      const asset = incomingAssets[idx];
      const fileAssetId = `fa_${crypto.randomUUID().slice(0, 10)}`;
      const versionAssetId = `va_${crypto.randomUUID().slice(0, 10)}`;
      let storageKey = asset.storageKey;

      if (asset.buffer) {
        const safeName = sanitizeFilename(asset.filename);
        storageKey = `versions/${msInfo.project_id}/${versionId}_${idx + 1}_${safeName}`;
        const absPath = path.join(getStorageRoot(), storageKey);
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, asset.buffer);
      }

      totalSizeBytes += asset.sizeBytes;
      createdFileAssetIds.push(fileAssetId);
      createdAssetIds.push(versionAssetId);

      await client.query(
        `INSERT INTO file_assets (id, studio_id, project_id, section, visibility, uploaded_by, version_id, filename, mime, size_bytes, storage_key, status, created_at)
         VALUES ($1,$2,$3,'wip','studio',$4,$5,$6,$7,$8,$9,'ready',$10)`,
        [
          fileAssetId,
          ctx.studioId,
          msInfo.project_id,
          ctx.userId,
          versionId,
          asset.filename,
          asset.mime,
          asset.sizeBytes,
          storageKey,
          nowIso,
        ]
      );

      await client.query(
        `INSERT INTO version_assets (id, studio_id, project_id, version_id, file_asset_id, ordinal, source_fps, frame_count)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          versionAssetId,
          ctx.studioId,
          msInfo.project_id,
          versionId,
          fileAssetId,
          idx + 1,
          deliverableKind === "stills" ? null : sourceFps,
          deliverableKind === "stills" ? null : frameCount,
        ]
      );
    }

    await client.query(
      `INSERT INTO rendition_jobs (id, studio_id, project_id, version_id, file_asset_id, status, idempotency_key, created_at)
       VALUES ($1,$2,$3,$4,$5,'queued',$6,$7)`,
      [jobId, ctx.studioId, msInfo.project_id, versionId, createdFileAssetIds[0], `rend_${versionId}`, nowIso]
    );

    const primaryFilename =
      incomingAssets.length > 1
        ? `${incomingAssets[0].filename} (+${incomingAssets.length - 1} more)`
        : incomingAssets[0].filename;

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId: msInfo.project_id,
      actorId: ctx.userId,
      verb: "version.uploaded",
      objectType: "version",
      objectId: versionId,
      visibilityScope: "studio_production",
      data: {
        milestoneId,
        jobId,
        filename: primaryFilename,
        assetCount: incomingAssets.length,
        deliverableKind,
        sizeBytes: totalSizeBytes,
      },
    });

    await client.query("COMMIT");
    return NextResponse.json(
      {
        ok: true,
        version: {
          id: versionId,
          number: null,
          visibility: "internal",
          proxyStatus,
          deliverableKind,
          filename: primaryFilename,
          assetCount: incomingAssets.length,
          sizeBytes: totalSizeBytes,
          uploaderName: ctx.userName,
        },
        fileAssetId: createdFileAssetIds[0],
        assetIds: createdAssetIds,
        renditionJobId: jobId,
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    const msg = err instanceof Error ? err.message : "Could not create version";
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    client.release();
  }
}
