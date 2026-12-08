"use client";

import { useState } from "react";

interface PreviewBannerProps {
  isPreview?: boolean;
  userName?: string;
}

/**
 * Persistent read-only preview banner shown whenever an Admin is previewing the app
 * as another user (PRD §10.4). Clicking "Exit preview" calls POST /api/admin/preview-as/exit
 * to revoke the preview session and restore the Admin's original session cookie.
 */
export function PreviewBanner({ isPreview, userName }: PreviewBannerProps) {
  const [exiting, setExiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isPreview) return null;

  async function handleExit() {
    setExiting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/preview-as/exit", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Could not exit preview");
        setExiting(false);
        return;
      }
      window.location.href = "/admin";
    } catch {
      setError("Network error while exiting preview");
      setExiting(false);
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="preview-banner"
      className="sticky top-0 z-50 border-b border-[rgba(245,158,11,0.35)] bg-[#23190b] px-4 py-2 text-[13px] text-[#fbbf24]"
    >
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[#f59e0b]" />
          <span className="font-medium">
            Previewing as <strong className="text-[#fef3c7]">{userName || "user"}</strong>
          </span>
          <span className="text-[#d97706]">·</span>
          <span className="text-[#fcd34d]">read-only</span>
          {error && <span className="ml-2 text-[#fca5a5]">{error}</span>}
        </div>
        <button
          type="button"
          onClick={handleExit}
          disabled={exiting}
          className="rounded-full border border-[rgba(245,158,11,0.45)] bg-[rgba(245,158,11,0.16)] px-3 py-1 text-[12px] font-semibold text-[#fef3c7] transition hover:bg-[rgba(245,158,11,0.28)] disabled:opacity-50"
        >
          {exiting ? "Exiting..." : "Exit preview"}
        </button>
      </div>
    </div>
  );
}
