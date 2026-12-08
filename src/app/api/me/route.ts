import { NextResponse } from "next/server";
import { getRequestAuthContext } from "@/lib/auth/session";

export async function GET(request: Request) {
  const ctx = await getRequestAuthContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    user: {
      id: ctx.userId,
      key: ctx.userKey,
      name: ctx.userName,
      email: ctx.email,
      side: ctx.side,
      studioRoles: ctx.studioRoles,
      isFreelance: ctx.isFreelance,
      accessEndsOn: ctx.accessEndsOn,
      isPreview: ctx.isPreview,
      previewActorId: ctx.previewActorId,
    },
  });
}
