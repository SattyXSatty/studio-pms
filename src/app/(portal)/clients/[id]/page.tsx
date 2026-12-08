import { notFound, redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/session";
import { can } from "@/lib/policy/can";
import ClientDetailClient from "./ClientDetailClient";

/**
 * Server Component gate for /clients/[id].
 * Artists and ALL Client users receive HTTP 404.
 */
export default async function ClientCompanyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await getRequestAuthContext();
  if (!ctx) {
    redirect(`/login?returnTo=${encodeURIComponent(`/clients/${id}`)}`);
  }
  if (!can(ctx, "clients.view")) {
    notFound();
  }
  return <ClientDetailClient companyId={id} />;
}
