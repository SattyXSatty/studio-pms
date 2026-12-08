"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { formatUserRoleSummary } from "@/lib/policy/role-labels";

export interface HeaderUser {
  id: string;
  name: string;
  email: string;
  side: "studio" | "client" | string;
  studioRoles?: string[];
  isPreview?: boolean;
}

interface PortalHeaderProps {
  user: HeaderUser | null;
  searchSlot?: React.ReactNode;
}

function initialsOf(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

/**
 * Unified top navigation bar shared across every portal page (/projects, /projects/[id], /revenue, /admin).
 */
export function PortalHeader({ user, searchSlot }: PortalHeaderProps) {
  const pathname = usePathname() || "";
  const router = useRouter();

  const roles = user?.studioRoles || [];
  const isAdmin = user?.side === "studio" && roles.includes("admin");
  const isFinance = user?.side === "studio" && (roles.includes("admin") || roles.includes("sales"));
  const isDesignHead = user?.side === "studio" && roles.includes("design_head");
  const canSeeClients = isFinance || isDesignHead;
  const canSeeSettings = isAdmin || isDesignHead;

  const isProjectsActive = pathname === "/projects" || pathname.startsWith("/projects/");
  const isClientsActive = pathname === "/clients" || pathname.startsWith("/clients/");
  const isRevenueActive = pathname === "/revenue" || pathname.startsWith("/revenue/");
  const isAdminActive = pathname === "/admin" || pathname.startsWith("/admin/");

  async function handleSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-4 flex-wrap px-4 md:px-8 py-3 min-h-[64px] bg-surface-1/95 backdrop-blur-md border-b border-border">
      <div className="flex items-center gap-4 md:gap-6 flex-wrap">
        <Link href="/projects" className="flex items-center gap-2.5 shrink-0">
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5l14 14M19 5L5 19" stroke="#E26F26" strokeWidth="3.4" strokeLinecap="round" />
          </svg>
          <span className="font-display font-semibold text-[17px] tracking-[-0.02em] text-text-strong">
            XPERIENZ
          </span>
          <span className="text-text-disabled">/</span>
          <span className="font-display font-medium text-[15px] text-text-2">Pipeline</span>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-1 p-1 rounded-pill bg-bg border border-border">
          <Link
            href="/projects"
            className={`h-8 px-3.5 rounded-pill font-display font-medium text-[13px] inline-flex items-center transition ${
              isProjectsActive
                ? "bg-surface-3 text-text-strong"
                : "text-text-2 hover:text-text-strong"
            }`}
          >
            Projects
          </Link>
          {canSeeClients && (
            <Link
              href="/clients"
              className={`h-8 px-3.5 rounded-pill font-display font-medium text-[13px] inline-flex items-center transition ${
                isClientsActive
                  ? "bg-surface-3 text-text-strong"
                  : "text-text-2 hover:text-text-strong"
              }`}
            >
              Clients
            </Link>
          )}
          {isFinance && (
            <Link
              href="/revenue"
              className={`h-8 px-3.5 rounded-pill font-display font-medium text-[13px] inline-flex items-center transition ${
                isRevenueActive
                  ? "bg-surface-3 text-text-strong"
                  : "text-text-2 hover:text-text-strong"
              }`}
            >
              Revenue
            </Link>
          )}
          {canSeeSettings && (
            <Link
              href={isAdmin ? "/admin" : "/admin?tab=templates"}
              className={`h-8 px-3.5 rounded-pill font-display font-medium text-[13px] inline-flex items-center transition ${
                isAdminActive
                  ? "bg-surface-3 text-text-strong"
                  : "text-text-2 hover:text-text-strong"
              }`}
            >
              Settings
            </Link>
          )}
        </nav>
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap w-full md:w-auto">
        {searchSlot}

        <div className="flex items-center justify-between gap-3 w-full sm:w-auto">
          {user && (
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="shrink-0 w-9 h-9 rounded-full bg-surface-3 flex items-center justify-center font-display font-semibold text-[13px] text-text-strong">
                {initialsOf(user.name)}
              </span>
              <span className="flex flex-col leading-4 min-w-0">
                <span className="text-text-strong font-medium text-[13.5px] truncate">{user.name}</span>
                <span className="text-[12px] text-text-3 truncate">
                  {formatUserRoleSummary({
                    side: user.side,
                    studioRoles: user.studioRoles ?? [],
                  })}
                </span>
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={handleSignOut}
            className="shrink-0 rounded-pill border border-border-strong px-3.5 py-1.5 text-xs font-display text-text-strong hover:bg-surface-2 transition"
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
