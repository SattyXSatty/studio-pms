import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import { getStorageRoot } from "@/lib/providers/storage";

/**
 * Authenticated, RLS-checked project file download (P0 #2).
 * Clients receive 404 for studio-only or commercial files.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id: fileId } = await context.params;
  const file = await withAuthContext(ctx, async (client) => {
    const r = await client.query(
      `SELECT id, filename, mime, storage_key, visibility, section
       FROM file_assets
       WHERE id = $1
         ${ctx.side === "client" ? "AND visibility = 'client' AND section <> 'commercial'" : ""}`,
      [fileId]
    );
    return r.rows[0] ?? null;
  });

  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const fullPath = path.join(getStorageRoot(), file.storage_key);
  const body = fs.existsSync(fullPath)
    ? fs.readFileSync(fullPath)
    : Buffer.from(`File placeholder: ${file.filename}\n`, "utf8");

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": file.mime || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${String(file.filename).replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
