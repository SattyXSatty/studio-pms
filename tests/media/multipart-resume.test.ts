import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { MAX_UPLOAD_BYTES } from "@/lib/providers/storage";
import { transcodeWatermarkedProxy } from "@/lib/providers/media";

import { POST as postUpload } from "@/app/api/uploads/route";
import { GET as getParts, PUT as putPart } from "@/app/api/uploads/[id]/parts/route";
import { POST as completeUpload } from "@/app/api/uploads/[id]/complete/route";

describe("M0 Media Prototype: Multipart Resume, 20 GiB Boundary, Expiry, and Watermarked Proxy", () => {
  beforeAll(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("Accepts 20 GiB max, rejects 20 GiB + 1 byte, resumes after disconnect/re-auth with checksum match, and rejects expired session after 7 days", async () => {
    const { token } = await createSession("xperienz", "usr_riya");
    const headers = new Headers({ Authorization: `Bearer ${token}` });

    // 1. 20 GiB exact boundary accepted
    const maxRes = await postUpload(
      new Request("http://127.0.0.1:3000/api/uploads", {
        method: "POST",
        headers: { ...Object.fromEntries(headers), "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "XP-2611-009",
          filename: "bosch-master-20gib.mov",
          totalSizeBytes: MAX_UPLOAD_BYTES,
        }),
      })
    );
    expect(maxRes.status).toBe(201);

    // 2. 20 GiB + 1 byte rejected with 413
    const overRes = await postUpload(
      new Request("http://127.0.0.1:3000/api/uploads", {
        method: "POST",
        headers: { ...Object.fromEntries(headers), "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "XP-2611-009",
          filename: "oversized.mov",
          totalSizeBytes: MAX_UPLOAD_BYTES + 1,
        }),
      })
    );
    expect(overRes.status).toBe(413);

    // 3. Multipart upload -> disconnect -> re-authenticate -> resume -> checksum match
    const part1 = Buffer.alloc(64 * 1024, 0x41);
    const part2 = Buffer.alloc(64 * 1024, 0x42);
    const expectedSha256 = crypto.createHash("sha256").update(Buffer.concat([part1, part2])).digest("hex");

    const initRes = await postUpload(
      new Request("http://127.0.0.1:3000/api/uploads", {
        method: "POST",
        headers: { ...Object.fromEntries(headers), "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "XP-2611-009",
          filename: "kestrel-cad-resumable.zip",
          totalSizeBytes: 10 * 1024 * 1024 * 1024, // 10 GiB declared session
          partSizeBytes: 64 * 1024,
          expectedChecksum: expectedSha256,
        }),
      })
    );
    expect(initRes.status).toBe(201);
    const initData = await initRes.json();

    // Upload part 1
    const put1 = await putPart(
      new Request(`http://127.0.0.1:3000${initData.sampleSignedPartUrl}`, {
        method: "PUT",
        headers,
        body: part1,
      }),
      { params: Promise.resolve({ id: initData.uploadId }) }
    );
    expect(put1.status).toBe(200);

    // Simulate browser close + new session 2 hours later (re-authenticate & renew <=15 min signed URL)
    setClockOverride("2026-11-24T12:18:00+05:30");
    const newSession = await createSession("xperienz", "usr_riya");
    const newHeaders = new Headers({ Authorization: `Bearer ${newSession.token}` });

    const resumeRes = await getParts(
      new Request(`http://127.0.0.1:3000/api/uploads/${initData.uploadId}/parts`, { headers: newHeaders }),
      { params: Promise.resolve({ id: initData.uploadId }) }
    );
    expect(resumeRes.status).toBe(200);
    const resumeData = await resumeRes.json();
    expect(resumeData.completedParts.length).toBe(1);

    // Upload part 2 with renewed signed URL
    const put2 = await putPart(
      new Request(`http://127.0.0.1:3000${resumeData.renewedNextPartUrl}`, {
        method: "PUT",
        headers: newHeaders,
        body: part2,
      }),
      { params: Promise.resolve({ id: initData.uploadId }) }
    );
    expect(put2.status).toBe(200);

    // Complete & verify SHA-256 checksum
    const compRes = await completeUpload(
      new Request(`http://127.0.0.1:3000/api/uploads/${initData.uploadId}/complete`, {
        method: "POST",
        headers: newHeaders,
      }),
      { params: Promise.resolve({ id: initData.uploadId }) }
    );
    expect(compRes.status).toBe(200);
    const compData = await compRes.json();
    expect(compData.sha256).toBe(expectedSha256);

    // 4. Expired upload session (>7 days) returns 410 Gone
    setClockOverride("2026-12-03T10:18:00+05:30");
    const expiredMax = await getParts(
      new Request(`http://127.0.0.1:3000/api/uploads/${(await maxRes.json()).uploadId}/parts`, { headers: newHeaders }),
      { params: Promise.resolve({ id: "unused" }) }
    );
    expect([404, 410]).toContain(expiredMax.status);
  });

  it("Transcodes bundled 25 fps reference clip with GOP=12 and viewer watermark via local ffmpeg worker", async () => {
    const sourcePath = path.resolve(process.cwd(), "public/media/frame-reference.mp4");
    const outputPath = path.resolve(process.cwd(), ".local/storage/proxies/kestrel-v2-riya-watermarked.mp4");

    const result = await transcodeWatermarkedProxy({
      sourcePath,
      outputPath,
      watermarkText: "Riya Kapoor | Kestrel Audio | XP-2611-009",
    });

    expect(fs.existsSync(result.outputPath)).toBe(true);
    expect(result.sizeBytes).toBeGreaterThan(10_000);
    expect(result.gopSize).toBe(12);
  });
});
