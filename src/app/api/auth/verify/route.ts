import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyMagicLinkToken } from "@/lib/auth/magic-link";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session";

const verifySchema = z.object({
  token: z.string().min(1),
});

/**
 * GET is intentionally rejected (405) so email security scanners prefetching links
 * can never burn a single-use magic-link token. Clients land on /auth/verify and POST here.
 */
export async function GET() {
  return NextResponse.json(
    { error: "Use the /auth/verify confirmation page (POST /api/auth/verify)" },
    { status: 405, headers: { Allow: "POST" } }
  );
}

export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = verifySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Missing sign-in token" }, { status: 400 });
  }

  const result = await verifyMagicLinkToken(parsed.data.token);
  if (!result.ok) {
    return NextResponse.json(
      { error: "Sign-in link invalid or expired", reason: result.reason },
      { status: 401 }
    );
  }

  const response = NextResponse.json({
    ok: true,
    returnTo: result.returnTo,
  });
  response.cookies.set(SESSION_COOKIE_NAME, result.sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: result.expiresAt,
  });
  return response;
}
