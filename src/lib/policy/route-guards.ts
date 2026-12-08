import type { AuthContext } from "@/db";
import { hasStudioRole, isFinanceRole } from "@/lib/policy/roles";

export type PortalRouteDecision = "unauthenticated" | "not_found" | "access_card" | "allow";

/**
 * Route-level server access decision for /admin (Settings):
 * - Unauthenticated -> redirect to /login
 * - Client roles -> 404 not-found page (identical to /clients)
 * - Admin or Design Head -> allow Settings (Admin: full; Design Head: Milestone templates only)
 * - Other studio roles (Sales, Artist, Freelancer) -> studio access-required card only
 */
export function evaluateAdminRouteAccess(ctx: AuthContext | null): PortalRouteDecision {
  if (!ctx) return "unauthenticated";
  if (ctx.side === "client") return "not_found";
  if (hasStudioRole(ctx, "admin") || hasStudioRole(ctx, "design_head")) return "allow";
  return "access_card";
}

/**
 * Route-level server access decision for /revenue (Revenue & Receivables):
 * - Unauthenticated -> redirect to /login
 * - Client roles -> 404 not-found page (identical to /clients & /admin)
 * - Finance roles (Admin, Sales) -> allow Revenue & Receivables
 * - Other studio roles (Design Head, Artist, Freelancer) -> Finance access-required card
 */
export function evaluateRevenueRouteAccess(ctx: AuthContext | null): PortalRouteDecision {
  if (!ctx) return "unauthenticated";
  if (ctx.side === "client") return "not_found";
  if (isFinanceRole(ctx)) return "allow";
  return "access_card";
}
