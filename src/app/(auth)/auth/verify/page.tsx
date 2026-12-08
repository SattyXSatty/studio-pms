"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

function VerifyMagicLinkContent() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") || "";
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Redirect to /login when opened without a token (P2)
  useEffect(() => {
    if (!token) {
      router.replace("/login");
    }
  }, [token, router]);

  async function handleContinue() {
    if (!token) {
      router.replace("/login");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "This sign-in link is invalid or has expired.");
        return;
      }
      router.push(data.returnTo || "/projects");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <main className="min-h-screen bg-bg hero-glow flex items-center justify-center px-4">
        <p className="t-body text-text-2">Redirecting to sign in…</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg hero-glow flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-card bg-surface-1 border border-border p-6 space-y-4">
        <p className="t-eyebrow">XPERIENZ · PIPELINE</p>
        <h1 className="t-page text-2xl">Continue to your workspace</h1>
        <p className="t-body text-text-2">
          Click below to complete your single-use sign-in. This confirmation step protects your link from automated corporate email scanners.
        </p>
        <button
          type="button"
          disabled={busy || !token}
          onClick={handleContinue}
          className="w-full rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold px-5 py-3 min-h-[44px]"
        >
          {busy ? "Signing you in…" : "Continue"}
        </button>
        {status && (
          <div className="rounded-input border border-danger/40 bg-danger-soft p-3.5 space-y-3">
            <p role="alert" className="t-meta text-danger">
              {status}
            </p>
            <Link
              href="/login"
              className="inline-flex items-center justify-center rounded-pill border border-border-strong bg-surface-2 px-4 py-2 text-xs font-display font-medium text-text-strong hover:bg-surface-3"
            >
              Request a new link
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

export default function VerifyMagicLinkPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-bg" />}>
      <VerifyMagicLinkContent />
    </Suspense>
  );
}
