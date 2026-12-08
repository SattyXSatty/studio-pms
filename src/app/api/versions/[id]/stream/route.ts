import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStorageRoot } from "@/lib/providers/storage";

function contentTypeForKey(storageKey: string): string {
  const lower = storageKey.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".glb")) return "model/gltf-binary";
  if (lower.endsWith(".gltf")) return "model/gltf+json";
  return "video/mp4";
}

/**
 * Private session-checked rendition streaming gateway (PRD §13, M5, Part B).
 * Rechecks active session, RLS project membership, and `visibility = 'shared'` for clients
 * on EVERY request, including HTTP byte-range requests and multi-image stills `?assetId=...`.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: versionId } = await context.params;
  const url = new URL(request.url);
  const assetId = url.searchParams.get("assetId")?.trim() || null;

  const target = await withAuthContext(ctx, async (client) => {
    const r = await client.query(
      `SELECT id, visibility, proxy_status, proxy_storage_key
       FROM versions
       WHERE id = $1
         ${ctx.side === "client" ? "AND visibility = 'shared'" : ""}`,
      [versionId]
    );
    const version = r.rows[0];
    if (!version || version.proxy_status !== "ready") return null;

    if (assetId) {
      const aRes = await client.query(
        `SELECT COALESCE(va.preview_storage_key, fa.storage_key) AS storage_key
         FROM version_assets va
         LEFT JOIN file_assets fa ON fa.id = va.file_asset_id
         WHERE va.id = $1 AND va.version_id = $2`,
        [assetId, version.id]
      );
      const storageKey = aRes.rows[0]?.storage_key;
      if (!storageKey) return null;
      return { storageKey: String(storageKey) };
    }

    if (!version.proxy_storage_key) return null;
    return { storageKey: String(version.proxy_storage_key) };
  });

  if (!target) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const filePath = target.storageKey.startsWith("/media/")
    ? path.resolve(process.cwd(), "public", target.storageKey.slice(1))
    : target.storageKey.startsWith("public/")
      ? path.resolve(process.cwd(), target.storageKey)
      : path.join(getStorageRoot(), target.storageKey);

  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "Rendition file unavailable" }, { status: 404 });
  }

  const mime = contentTypeForKey(target.storageKey);
  const stat = fs.statSync(filePath);
  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    if (!match) return new NextResponse(null, { status: 416 });
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) return new NextResponse(null, { status: 416 });

    const chunk = Buffer.alloc(end - start + 1);
    const fd = fs.openSync(filePath, "r");
    try {
      fs.readSync(fd, chunk, 0, chunk.length, start);
    } finally {
      fs.closeSync(fd);
    }
    return new NextResponse(chunk, {
      status: 206,
      headers: {
        "Content-Type": mime,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunk.length),
        "Cache-Control": "private, no-store",
      },
    });
  }

  return new NextResponse(fs.readFileSync(filePath), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
      "Content-Length": String(stat.size),
      "Cache-Control": "private, no-store",
    },
  });
}
