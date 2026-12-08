import { notFound, redirect } from "next/navigation";
import { withAuthContext } from "@/db";
import { getRequestAuthContext } from "@/lib/auth/session";
import ProjectWorkspaceClient from "./ProjectWorkspaceClient";

/**
 * Server Component wrapper for `/projects/[id]` (Round 11 #4):
 * - Resolves projects by `id`, canonical `code` (e.g. XP-2611-015), or `previous_code` (PROS-2611-002).
 * - Issues a real HTTP redirect from `/projects/PROS-...` to `/projects/XP-...` once a prospect is won.
 * - Returns HTTP 404 via `notFound()` if the project does not exist or is outside the caller's scope.
 */
export default async function ProjectWorkspacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await getRequestAuthContext();
  if (!ctx) {
    redirect(`/login?returnTo=${encodeURIComponent(`/projects/${id}`)}`);
  }

  const resolved = await withAuthContext(ctx, async (client) => {
    const res = await client.query<{ id: string; code: string }>(
      `SELECT id, code FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
      [id]
    );
    return res.rows[0] ?? null;
  });

  if (!resolved) {
    notFound();
  }

  if (resolved.code && id !== resolved.code) {
    redirect(`/projects/${encodeURIComponent(resolved.code)}`);
  }

  return <ProjectWorkspaceClient />;
}
