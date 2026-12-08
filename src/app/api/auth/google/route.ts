import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminPool } from "@/db";
import { getStudioDateString } from "@/lib/clock";
import { createSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { sanitizeReturnRoute } from "@/lib/auth/return-route";

const schema = z.object({
  email: z.string().email(),
  returnTo: z.string().optional(),
});

/**
 * Local Workspace Google sign-in stub for studio staff ONLY.
 * - Compiled out / disabled in production builds (NODE_ENV === 'production' -> 404).
 * - Accepts ONLY active studio users (user.side === 'studio'); rejects client emails.
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (process.env.GOOGLE_OAUTH_MODE && process.env.GOOGLE_OAUTH_MODE !== "local-stub") {
    return NextResponse.json({ error: "Local Google stub disabled in this environment" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }

  const pool = getAdminPool();
  const nowDate = getStudioDateString();
  const res = await pool.query(
    `SELECT u.id, u.studio_id, u.name, u.email, u.side, u.status,
            sm.roles, sm.sign_in_method, sm.status AS membership_status, sm.access_ends_on::text AS access_ends_on
     FROM users u
     LEFT JOIN studio_memberships sm ON sm.user_id = u.id
     WHERE lower(u.email) = $1`,
    [parsed.data.email.trim().toLowerCase()]
  );

  const user = res.rows[0];
  if (!user || user.status !== "active") {
    return NextResponse.json({ error: "Account not active" }, { status: 401 });
  }
  if (user.side !== "studio") {
    return NextResponse.json(
      { error: "Studio Google sign-in is restricted to studio staff; clients must use email sign-in links" },
      { status: 403 }
    );
  }
  if (user.membership_status !== "active" || (user.access_ends_on && user.access_ends_on < nowDate)) {
    return NextResponse.json({ error: "Studio access expired or inactive" }, { status: 401 });
  }

  const session = await createSession(user.studio_id, user.id);
  const returnTo = sanitizeReturnRoute(parsed.data.returnTo);
  const response = NextResponse.json({
    ok: true,
    userId: user.id,
    name: user.name,
    side: user.side,
    returnTo,
  });
  response.cookies.set(SESSION_COOKIE_NAME, session.token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: session.expiresAt,
  });
  return response;
}
