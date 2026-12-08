import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/session";
import { evaluateAdminRouteAccess } from "@/lib/policy/route-guards";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader } from "@/components/PortalHeader";
import AdminSettingsClient from "./AdminSettingsClient";

/**
 * Server Component route-level gate for /admin (Settings).
 * - Unauthenticated -> /login?returnTo=/admin
 * - Client roles -> HTTP 404 branded not-found page (identical to /clients)
 * - Admin / Design Head -> AdminSettingsClient (Admin: full Settings; Design Head: Milestone templates only)
 * - Sales, Artists, Freelancers -> clean access-required card only (no tabs, no empty tables, no policy text)
 */
export default async function AdminSettingsPage() {
  const ctx = await getRequestAuthContext();
  const decision = evaluateAdminRouteAccess(ctx);

  if (decision === "unauthenticated") {
    redirect("/login?returnTo=/admin");
  }
  if (decision === "not_found") {
    notFound();
  }
  if (decision === "allow") {
    return <AdminSettingsClient />;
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

      <main className="px-4 md:px-8 py-10 pb-12">
        <div className="max-w-[1376px] mx-auto">
          <div className="rounded-card bg-surface-1 border border-border p-8 space-y-3">
            <h1 className="t-section text-text-strong">Settings access required</h1>
            <p className="t-body text-text-2">
              Settings are available to Admin and Design Head.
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
