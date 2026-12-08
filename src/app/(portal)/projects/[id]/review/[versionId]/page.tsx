import { notFound, redirect } from "next/navigation";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import ReviewClient from "./ReviewClient";

/**
 * Server Component gate for the Review page (PRD §10.6).
 * Loads the project + version through the exact same RLS-scoped query as `/api/projects/:code`
 * and calls `notFound()` (HTTP 404) whenever the project or version is outside the caller's scope
 * (e.g. a client requesting an internal version by URL).
 */
export default async function ReviewVersionPage({
  params,
}: {
  params: Promise<{ id: string; versionId: string }>;
}) {
  const { id, versionId } = await params;
  const ctx = await getRequestAuthContext();
  if (!ctx) {
    redirect(`/login?returnTo=${encodeURIComponent(`/projects/${id}/review/${versionId}`)}`);
  }

  const visibleVersion = await withAuthContext(ctx, async (client) => {
    const res = await client.query(
      `SELECT v.id, v.visibility, p.code AS project_code
       FROM versions v
       JOIN projects p ON p.id = v.project_id
       WHERE v.id = $1 AND (p.id = $2 OR p.code = $2 OR p.previous_code = $2)
         ${ctx.side === "client" ? "AND v.visibility = 'shared' AND v.proxy_status = 'ready'" : ""}`,
      [versionId, id]
    );
    return res.rows[0] ?? null;
  });

  if (!visibleVersion) {
    notFound();
  }

  if (visibleVersion.project_code && id !== visibleVersion.project_code) {
    redirect(`/projects/${encodeURIComponent(visibleVersion.project_code)}/review/${encodeURIComponent(versionId)}`);
  }

  const streamUrl = `/api/versions/${encodeURIComponent(versionId)}/stream`;
  return <ReviewClient projectId={visibleVersion.project_code || id} versionId={versionId} streamUrl={streamUrl} />;
}
