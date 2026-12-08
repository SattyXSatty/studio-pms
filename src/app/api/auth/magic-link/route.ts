import { NextResponse } from "next/server";
import { z } from "zod";
import { requestMagicLink } from "@/lib/auth/magic-link";

const schema = z.object({
  email: z.string().email(),
  returnTo: z.string().optional(),
});

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }

  const result = await requestMagicLink(parsed.data.email, parsed.data.returnTo);
  if (result.reason === "rate_limited") {
    return NextResponse.json({ error: "Too many sign-in requests. Please wait." }, { status: 429 });
  }

  return NextResponse.json({
    ok: true,
    message: "If your email is invited and active, a single-use sign-in link has been sent.",
    ...(result.devVerifyUrl ? { devVerifyUrl: result.devVerifyUrl } : {}),
  });
}
