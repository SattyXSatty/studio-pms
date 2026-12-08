import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStudioNow } from "@/lib/clock";
import { getStorageRoot } from "@/lib/providers/storage";
import { recordActivityAndOutbox } from "@/lib/outbox/writer";

const ALLOWED_CATEGORIES = new Set(["brief", "references", "assets"]);

/**
 * Client & Studio project file upload (P0 #2).
 * Supports multipart/form-data (actual file bytes stored locally) or JSON metadata.
 * - Clients: forced to visibility = 'client', section = 'brief' (RLS enforced).
 * - Studio: may select visibility = 'client' or 'studio' (never visible to clients when 'studio').
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.isPreview) return NextResponse.json({ error: "Read-only preview" }, { status: 403 });

  const { id: projectId } = await context.params;
  const contentType = request.headers.get("content-type") || "";

  let filename = "";
  let mime = "application/octet-stream";
  let sizeBytes = 0;
  let category = "brief";
  let requestedVisibility: "client" | "studio" = "client";
  let fileBuffer: Buffer | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "Please choose a file to upload." }, { status: 400 });
    }
    filename = file.name || "uploaded-file";
    mime = file.type || "application/octet-stream";
    fileBuffer = Buffer.from(await file.arrayBuffer());
    sizeBytes = fileBuffer.length;
    const catRaw = String(form.get("category") || "brief");
    category = ALLOWED_CATEGORIES.has(catRaw) ? catRaw : "brief";
    const visRaw = String(form.get("visibility") || "client");
    requestedVisibility = visRaw === "studio" ? "studio" : "client";
  } else {
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw.filename !== "string" || !raw.filename.trim()) {
      return NextResponse.json({ error: "Filename is required." }, { status: 400 });
    }
    filename = raw.filename.trim();
    mime = typeof raw.mime === "string" && raw.mime ? raw.mime : "application/octet-stream";
    sizeBytes = Number.isFinite(Number(raw.sizeBytes)) ? Math.max(0, Math.round(Number(raw.sizeBytes))) : 0;
    const catRaw = String(raw.category || "brief");
    category = ALLOWED_CATEGORIES.has(catRaw) ? catRaw : "brief";
    requestedVisibility = raw.visibility === "studio" ? "studio" : "client";
    if (typeof raw.contentText === "string") {
      fileBuffer = Buffer.from(raw.contentText, "utf8");
      sizeBytes = fileBuffer.length;
    }
  }

  // Clients can ONLY upload client-visible files in the brief/assets area
  const visibility: "client" | "studio" = ctx.side === "client" ? "client" : requestedVisibility;
  const section = "brief";
  const fileId = `fa_${crypto.randomUUID().slice(0, 10)}`;
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storageKey = `files/${projectId}/${fileId}_${safeName}`;
  const nowIso = getStudioNow().toISOString();

  const created = await withAuthContext(ctx, async (client) => {
    const pRes = await client.query(
      `SELECT id FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [projectId]
    );
    if (pRes.rowCount === 0) return null;
    const pid: string = pRes.rows[0].id;

    if (fileBuffer) {
      const dest = path.join(getStorageRoot(), storageKey);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, fileBuffer);
    }

    await client.query(
      `INSERT INTO file_assets (id, studio_id, project_id, section, category, visibility, uploaded_by, filename, mime, size_bytes, storage_key, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ready',$12)`,
      [
        fileId,
        ctx.studioId,
        pid,
        section,
        category,
        visibility,
        ctx.userId,
        filename,
        mime,
        sizeBytes,
        storageKey,
        nowIso,
      ]
    );

    await recordActivityAndOutbox(client, {
      studioId: ctx.studioId,
      projectId,
      actorId: ctx.userId,
      verb: "file.uploaded",
      objectType: "file",
      objectId: fileId,
      visibilityScope: visibility === "studio" ? "studio_production" : "client_safe",
      data: { filename, category, visibility },
    });

    return {
      id: fileId,
      section,
      category,
      visibility,
      filename,
      mime,
      size_bytes: sizeBytes,
      status: "ready",
      created_at: nowIso,
      uploader_name: ctx.userName,
    };
  });

  if (!created) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, file: created }, { status: 201 });
}
