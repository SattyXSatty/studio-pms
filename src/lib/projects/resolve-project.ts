import type { PoolClient } from "pg";

/**
 * Resolves a project route segment (`id`, current `code`, or `previous_code` like PROS-2611-001
 * after a prospect is marked won and assigned an XP-YYMM-NNN code) to the canonical row.
 */
export async function resolveVisibleProjectId(
  client: PoolClient,
  idOrCode: string
): Promise<{ id: string; code: string } | null> {
  const res = await client.query<{ id: string; code: string }>(
    `SELECT id, code FROM projects WHERE id = $1 OR code = $1 OR previous_code = $1 LIMIT 1`,
    [idOrCode]
  );
  return res.rows[0] ?? null;
}
