import { redirect } from "next/navigation";
import { getRequestAuthContext } from "@/lib/auth/session";

export default async function HomePage() {
  const ctx = await getRequestAuthContext();
  if (ctx) {
    redirect("/projects");
  }
  redirect("/login");
}
