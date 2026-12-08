import { Pool, PoolClient } from "pg";
import { getStudioDateString } from "@/lib/clock";

export type StudioRole = "admin" | "sales" | "design_head" | "artist";
export type ClientRole = "client_owner" | "client_reviewer";

export interface AuthContext {
  studioId: string;
  userId: string;
  userKey: string;
  userName: string;
  email: string;
  side: "studio" | "client";
  studioRoles: StudioRole[];
  clientCompanyId: string | null;
  isFreelance: boolean;
  accessEndsOn: string | null;
  isPreview: boolean;
  previewActorId: string | null;
}

const DEFAULT_APP_URL = "postgresql://pipeline_app:pipeline_app_dev@127.0.0.1:5433/pipeline";
const DEFAULT_ADMIN_URL = "postgresql://postgres@127.0.0.1:5433/pipeline";

const globalForDb = globalThis as unknown as {
  appPool?: Pool;
  adminPool?: Pool;
};

export function getAppPool(): Pool {
  if (!globalForDb.appPool) {
    globalForDb.appPool = new Pool({
      connectionString: process.env.DATABASE_URL || DEFAULT_APP_URL,
      max: 15,
    });
  }
  return globalForDb.appPool;
}

export function getAdminPool(): Pool {
  if (!globalForDb.adminPool) {
    globalForDb.adminPool = new Pool({
      connectionString: process.env.DATABASE_ADMIN_URL || DEFAULT_ADMIN_URL,
      max: 10,
    });
  }
  return globalForDb.adminPool;
}

/**
 * Executes a callback inside a transaction on the non-superuser `pipeline_app` pool
 * with transaction-local (`SET LOCAL`) RLS context variables.
 * Safe for pooled connections because PostgreSQL resets `SET LOCAL` on COMMIT/ROLLBACK.
 */
export async function withAuthContext<T>(
  ctx: AuthContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const nowDate = getStudioDateString();
    await client.query(
      `SELECT
        set_config('app.studio_id', $1, true),
        set_config('app.user_id', $2, true),
        set_config('app.side', $3, true),
        set_config('app.studio_roles', $4, true),
        set_config('app.now_date', $5, true)`,
      [ctx.studioId, ctx.userId, ctx.side, ctx.studioRoles.join(","), nowDate]
    );
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function closePools(): Promise<void> {
  if (globalForDb.appPool) {
    await globalForDb.appPool.end();
    globalForDb.appPool = undefined;
  }
  if (globalForDb.adminPool) {
    await globalForDb.adminPool.end();
    globalForDb.adminPool = undefined;
  }
}
