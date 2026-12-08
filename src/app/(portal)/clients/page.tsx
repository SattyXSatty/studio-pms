import { notFound, redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import ClientsListClient from "./ClientsListClient";

/**
 * Server Component gate for /clients directory.
 * Artists and ALL Client users receive HTTP 404.
 */
export default async function ClientsDirectoryPage() {
  const ctx = await getRequestAuthContext();
  if (!ctx) {
    redirect("/login?returnTo=/clients");
  }
  if (!can(ctx, "clients.view")) {
    notFound();
  }
  return <ClientsListClient />;
}
