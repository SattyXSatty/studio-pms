import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/session";
import { evaluateRevenueRouteAccess } from "@/lib/policy/route-guards";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader } from "@/components/PortalHeader";
import RevenueClient from "./RevenueClient";

/**
 * Server Component route-level gate for /revenue (Revenue & Receivables).
 * - Unauthenticated -> /login?returnTo=/revenue
 * - Client roles -> HTTP 404 branded not-found page (identical to /clients & /admin)
 * - Admin / Sales -> RevenueClient (unchanged)
 * - Non-finance studio roles (Design Head, Artists, Freelancers) -> Finance access required card
 */
export default async function RevenuePage() {
  const ctx = await getRequestAuthContext();
  const decision = evaluateRevenueRouteAccess(ctx);

  if (decision === "unauthenticated") {
    redirect("/login?returnTo=/revenue");
  }
  if (decision === "not_found") {
    notFound();
  }
  if (decision === "allow") {
    return <RevenueClient />;
  }

  const headerUser = {
    id: ctx!.userId,
    name: ctx!.userName,
    email: ctx!.email,
    side: ctx!.side,
    studioRoles: ctx!.studioRoles,
    isPreview: ctx!.isPreview,
  };

  return (
    <div className="min-h-screen bg-bg text-text font-body">
      <PreviewBanner isPreview={headerUser.isPreview} userName={headerUser.name} />
      <PortalHeader user={headerUser} />

      <section className="px-4 md:px-8 pt-9 pb-3 hero-glow">
        <div className="max-w-[1376px] mx-auto">
          <div className="t-eyebrow">FINANCE · REVENUE &amp; RECEIVABLES</div>
          <h1 className="mt-2 font-heading font-semibold text-[32px] leading-[40px] tracking-[-0.03em] text-text-strong">
            Revenue &amp; Receivables
          </h1>
          <p className="mt-1 text-text-2">
            Per-currency reconciliation keeping cash collected, TDS deducted, and open receivables strictly separate.
          </p>
        </div>
      </section>

      <main className="px-4 md:px-8 py-6 pb-12">
        <div className="max-w-[1376px] mx-auto">
          <div className="rounded-card bg-surface-1 border border-border p-8 space-y-3">
            <h2 className="t-section text-text-strong">Finance access required</h2>
            <p className="t-body text-text-2">
              Revenue and receivables are available only to Admin and Sales / Accounts roles.
            </p>
            <Link
              href="/projects"
              className="inline-flex items-center h-10 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-sm"
            >
              Back to projects
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
