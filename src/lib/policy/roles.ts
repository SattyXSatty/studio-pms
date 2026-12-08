import type { AuthContext, StudioRole } from "@/db";

export const ALLOWED_STUDIO_ROLES: readonly StudioRole[] = [
  "admin",
  "sales",
  "design_head",
  "artist",
] as const;

/**
 * Validates studio role combinations per PRD §10.1 and DECISIONS.md:
 * Only a single studio role OR `admin + sales` is permitted.
 */
export function isValidStudioRoleCombination(roles: string[]): roles is StudioRole[] {
  if (!Array.isArray(roles) || roles.length === 0) return false;
  const unique = Array.from(new Set(roles));
  if (unique.length !== roles.length) return false;
  if (!unique.every((r) => (ALLOWED_STUDIO_ROLES as readonly string[]).includes(r))) {
    return false;
  }
  if (unique.length === 1) return true;
  if (unique.length === 2 && unique.includes("admin") && unique.includes("sales")) {
    return true;
  }
  return false;
}

export function hasStudioRole(ctx: AuthContext, role: StudioRole): boolean {
  return ctx.side === "studio" && ctx.studioRoles.includes(role);
}

export function isFinanceRole(ctx: AuthContext): boolean {
  return hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "sales");
}

export function isStudioLeadership(ctx: AuthContext): boolean {
  return hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "sales") || hasStudioRole(ctx, "design_head");
}
