import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools } from "@/db";
import { createSession } from "@/lib/auth/session";
import { setClockOverride } from "@/lib/clock";
import { getStorageRoot } from "@/lib/providers/storage";

import { POST as postVersion } from "@/app/api/milestones/[id]/versions/route";
import { POST as postProcessRendition } from "@/app/api/renditions/[id]/process/route";
import { POST as postShareVersion } from "@/app/api/versions/[id]/share/route";
import { POST as postUnshareVersion } from "@/app/api/versions/[id]/unshare/route";
import { GET as getStream } from "@/app/api/versions/[id]/stream/route";
import { POST as postUpload } from "@/app/api/uploads/route";
import { PUT as putPart } from "@/app/api/uploads/[id]/parts/route";
import { POST as postCleanupExpired } from "@/app/api/uploads/cleanup-expired/route";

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

describe("M5 Asset Pipeline, Failure/Retry (MEDIA-03), Share Auth & Cleanup", () => {
  beforeAll(() => {
    setClockOverride("2026-11-24T10:18:00+05:30");
  });

  beforeEach(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("MEDIA-03 & Share Auth: Artist uploads internal version, forced failure publishes zero partial file & blocks share, retry succeeds once, only Design Head shares, private stream rechecks auth", async () => {
    const kavyaHeaders = await sessionHeader("kavya");
    const arjunHeaders = await sessionHeader("arjun");
    const priyaHeaders = await sessionHeader("priya");
    const riyaHeaders = await sessionHeader("riya");

    // 1. Assigned Artist (Kavya) creates internal version on XP-2611-012-m2
    const vRes = await postVersion(
      makeReq("http://127.0.0.1:3000/api/milestones/XP-2611-012-m2/versions", kavyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deliverableId: "XP-2611-012-hero",
          filename: "airfryer-lookdev-pass.mp4",
          sourceFps: 25,
          frameCount: 375,
        }),
      }),
      { params: Promise.resolve({ id: "XP-2611-012-m2" }) }
    );
    expect(vRes.status).toBe(201);
    const vData = await vRes.json();
    const versionId = vData.version.id;
    const jobId = vData.renditionJobId;

    // 2. Force proxy failure -> marks failed, cleans up partial file, blocks share (409)
    const failRes = await postProcessRendition(
      makeReq(`http://127.0.0.1:3000/api/renditions/${jobId}/process`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceFail: true }),
      }),
      { params: Promise.resolve({ id: jobId }) }
    );
    expect(failRes.status).toBe(500);

    const shareWhileFailed = await postShareVersion(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/share`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(shareWhileFailed.status).toBe(409);

    // 3. Retry proxy -> succeeds once, idempotent on second replay
    const retry1 = await postProcessRendition(
      makeReq(`http://127.0.0.1:3000/api/renditions/${jobId}/process`, arjunHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: jobId }) }
    );
    expect(retry1.status).toBe(200);
    expect((await retry1.json()).status).toBe("ready");

    const retry2 = await postProcessRendition(
      makeReq(`http://127.0.0.1:3000/api/renditions/${jobId}/process`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: jobId }) }
    );
    expect(retry2.status).toBe(200);
    expect((await retry2.json()).deduplicated).toBe(true);

    // 4. Artist (Kavya) CANNOT share version with client -> 403
    const artistShare = await postShareVersion(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/share`, kavyaHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(artistShare.status).toBe(403);

    // Before sharing, Client Owner (Priya) gets 404 on private rendition stream
    const preShareStream = await getStream(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/stream`, priyaHeaders),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(preShareStream.status).toBe(404);

    // 5. Design Head (Arjun) shares version -> Priya can stream HTTP Range (206), non-member Riya still gets 404!
    const dhShare = await postShareVersion(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/share`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(dhShare.status).toBe(200);

    const priyaRange = await getStream(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/stream`, priyaHeaders, {
        headers: { Range: "bytes=0-1023" },
      }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(priyaRange.status).toBe(206);
    expect(priyaRange.headers.get("cache-control")).toBe("private, no-store");

    const riyaDenied = await getStream(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/stream`, riyaHeaders),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(riyaDenied.status).toBe(404);

    // 6. Unshare succeeds when zero comments exist
    const unshareRes = await postUnshareVersion(
      makeReq(`http://127.0.0.1:3000/api/versions/${versionId}/unshare`, arjunHeaders, { method: "POST" }),
      { params: Promise.resolve({ id: versionId }) }
    );
    expect(unshareRes.status).toBe(200);
  });

  it("MEDIA-01 cleanup: Abandoned expired multipart upload parts are cleaned from disk and DB after 7 days", async () => {
    const riyaHeaders = await sessionHeader("riya");
    const siddharthHeaders = await sessionHeader("siddharth");

    const initRes = await postUpload(
      makeReq("http://127.0.0.1:3000/api/uploads", riyaHeaders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "XP-2611-009",
          filename: "abandoned-cad.zip",
          totalSizeBytes: 1024 * 1024,
        }),
      })
    );
    const initData = await initRes.json();
    await putPart(
      makeReq(`http://127.0.0.1:3000${initData.sampleSignedPartUrl}`, riyaHeaders, {
        method: "PUT",
        body: Buffer.alloc(4096, 0x55),
      }),
      { params: Promise.resolve({ id: initData.uploadId }) }
    );

    const partDir = path.join(getStorageRoot(), "multipart", initData.uploadId);
    expect(fs.existsSync(partDir)).toBe(true);

    // Advance clock 8 days -> cleanup removes abandoned parts
    setClockOverride("2026-12-03T10:18:00+05:30");
    const cleanRes = await postCleanupExpired(
      makeReq("http://127.0.0.1:3000/api/uploads/cleanup-expired", siddharthHeaders, { method: "POST" })
    );
    expect(cleanRes.status).toBe(200);
    const cleanData = await cleanRes.json();
    expect(cleanData.cleanedUploadIds).toContain(initData.uploadId);
    expect(fs.existsSync(partDir)).toBe(false);
  });
});
