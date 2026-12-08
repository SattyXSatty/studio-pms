"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

interface InvitePreview {
  valid: boolean;
  reason?: string;
  email?: string;
  side?: string;
  roles?: string[];
  projectName?: string | null;
  projectCode?: string | null;
  companyName?: string | null;
  expiresAt?: string;
}

function InviteAcceptContent() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") || "";
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!token) {
      setPreview({ valid: false, reason: "This invitation link is missing a token." });
      setLoadingPreview(false);
      return;
    }
    fetch(`/api/invitations/preview?token=${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((data) => {
        if (active) {
          setPreview(data);
          setLoadingPreview(false);
        }
      })
      .catch(() => {
        if (active) {
          setPreview({ valid: false, reason: "Could not verify this invitation link." });
          setLoadingPreview(false);
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function handleAccept() {
    if (!token) {
      setStatus("This invitation link is missing a token.");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Could not accept invitation.");
        return;
      }
      router.push(data.projectId ? `/projects/${data.projectId}` : "/projects");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-bg hero-glow flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-card bg-surface-1 border border-border p-6 space-y-4">
        <p className="t-eyebrow">XPERIENZ · PROJECT INVITATION</p>

        {loadingPreview ? (
          <p className="t-body text-text-2">Checking your invitation…</p>
        ) : preview && !preview.valid ? (
          <div className="space-y-4">
            <h1 className="t-page text-2xl">Invitation unavailable</h1>
            <p role="alert" className="t-body text-danger">
              {preview.reason || "This invitation link is invalid or has expired."}
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/login"
                className="inline-flex items-center justify-center rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-medium px-5 py-2.5 min-h-[44px]"
              >
                Request a new link
              </Link>
            </div>
          </div>
        ) : (
          <>
            <h1 className="t-page text-2xl">
              {preview?.projectName
                ? `Join ${preview.projectName}`
                : "Accept your Pipeline invitation"}
            </h1>
            {(preview?.companyName || preview?.projectCode) && (
              <div className="rounded-input bg-surface-2 border border-border px-4 py-3 space-y-1 text-sm">
                {preview.companyName && (
                  <div className="text-text-strong font-medium">{preview.companyName}</div>
                )}
                {preview.projectName && (
                  <div className="text-text-2">
                    Project: {preview.projectName}
                    {preview.projectCode ? ` (${preview.projectCode})` : ""}
                  </div>
                )}
                {preview.email && <div className="text-xs text-text-3">Invited as {preview.email}</div>}
              </div>
            )}
            <p className="t-body text-text-2">
              {preview?.side === "studio"
                ? "Accepting activates your studio team membership and opens your Pipeline workspace."
                : "Your access is scoped strictly to the project above. Accepting activates your membership and opens your workspace."}
            </p>
            <button
              type="button"
              disabled={busy || !token}
              onClick={handleAccept}
              className="w-full rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-medium px-5 py-3 min-h-[44px]"
            >
              {busy ? "Activating access…" : "Accept invitation & open workspace"}
            </button>
            {status && (
              <div className="rounded-input border border-danger/40 bg-danger-soft p-3.5 space-y-2.5">
                <p role="alert" className="t-meta text-danger">
                  {status}
                </p>
                <Link
                  href="/login"
                  className="inline-flex items-center justify-center rounded-pill border border-border-strong bg-surface-2 px-4 py-1.5 text-xs font-display font-medium text-text-strong"
                >
                  Request a new link
                </Link>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}

export default function InvitePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-bg" />}>
      <InviteAcceptContent />
    </Suspense>
  );
}
