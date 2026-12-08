"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

const IS_PROD = process.env.NODE_ENV === "production";

const DEMO_IDENTITIES = [
  { label: "Siddharth Jain · Admin + Sales", email: "siddharth@example.test", method: "google", badge: "Studio" },
  { label: "Meera Pillai · Sales / Accounts", email: "meera@example.test", method: "google", badge: "Studio" },
  { label: "Arjun Khanna · Design Head", email: "arjun@example.test", method: "google", badge: "Studio" },
  { label: "Kavya Menon · Artist (3 assigned)", email: "kavya@example.test", method: "google", badge: "Studio" },
  { label: "Aman Gill · Freelance Artist (ends 2026-12-15)", email: "aman@example.test", method: "google", badge: "Freelance" },
  { label: "Priya Lal · Client Owner (Lumen Kitchens)", email: "priya@example.test", method: "magic", badge: "Client" },
  { label: "Riya Kapoor · Client Owner (Kestrel)", email: "riya@example.test", method: "magic", badge: "Client" },
  { label: "Anika Rao · Backup Approver (Kestrel)", email: "anika@example.test", method: "magic", badge: "Backup" },
  { label: "Dev Malhotra · Client Reviewer (Kestrel)", email: "dev@example.test", method: "magic", badge: "Reviewer" },
  { label: "Lakshmi Iyer · Client Owner (Veda #1 only)", email: "lakshmi@example.test", method: "magic", badge: "Isolated" },
] as const;

function LoginContent() {
  const router = useRouter();
  const params = useSearchParams();
  const returnTo = params.get("returnTo") || "/projects";

  const [email, setEmail] = useState("");
  const [devVerifyUrl, setDevVerifyUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  // Redirect already signed-in users away from /login
  useEffect(() => {
    let active = true;
    fetch("/api/me")
      .then((res) => {
        if (active && res.ok) {
          router.replace(returnTo || "/projects");
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [router, returnTo]);

  async function handleMagicLink(targetEmail: string) {
    if (!targetEmail.trim()) {
      setStatus("Please enter your work email address.");
      setStatusIsError(true);
      return;
    }
    setBusy(true);
    setStatus(null);
    setStatusIsError(false);
    setDevVerifyUrl(null);
    try {
      const res = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: targetEmail.trim(), returnTo }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Sign-in request failed.");
        setStatusIsError(true);
      } else {
        setStatus(data.message);
        setStatusIsError(false);
        if (data.devVerifyUrl) setDevVerifyUrl(data.devVerifyUrl);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleStub(targetEmail: string) {
    if (!targetEmail.trim()) {
      setStatus("Please enter your studio email address.");
      setStatusIsError(true);
      return;
    }
    setBusy(true);
    setStatus(null);
    setStatusIsError(false);
    setDevVerifyUrl(null);
    try {
      const res = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: targetEmail.trim(), returnTo }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Sign-in failed.");
        setStatusIsError(true);
      } else {
        router.push(data.returnTo || "/projects");
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen hero-glow flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-xl space-y-6">
        <header className="space-y-2">
          <p className="t-eyebrow">XPERIENZ · PIPELINE</p>
          <h1 className="t-page">Sign in to your project portal</h1>
          <p className="t-body text-text-2">
            Enterprise client teams sign in with a single-use 15-minute email link. Studio staff use Google Workspace.
          </p>
          {returnTo !== "/projects" && (
            <p className="t-meta text-client">After sign-in, you will return directly to {returnTo}</p>
          )}
        </header>

        <section className="rounded-card bg-surface-1 border border-border p-6 space-y-4">
          <label htmlFor="email" className="block t-ui text-text-strong">
            Work email
          </label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
            className="w-full rounded-input bg-surface-2 border border-border px-4 py-3 text-text placeholder:text-text-3"
          />
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleMagicLink(email)}
              className="rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-medium px-5 py-2.5 min-h-[44px]"
            >
              Send email sign-in link
            </button>
            {!IS_PROD && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleGoogleStub(email)}
                className="rounded-pill bg-transparent border border-border-strong text-text-strong font-display font-medium px-5 py-2.5 min-h-[44px]"
              >
                Studio Google sign-in (local)
              </button>
            )}
          </div>

          {status && (
            <p
              role={statusIsError ? "alert" : "status"}
              className={`t-body ${statusIsError ? "text-danger" : "text-text-2"}`}
            >
              {status}
            </p>
          )}

          {devVerifyUrl && (
            <div className="rounded-input bg-surface-2 border border-client p-4 space-y-2">
              <p className="t-meta text-client">Local email capture (no real email sent)</p>
              <a
                href={devVerifyUrl}
                className="inline-flex items-center justify-center rounded-pill bg-accent text-accent-on font-display font-medium px-4 py-2 min-h-[44px]"
              >
                Continue to sign in
              </a>
            </div>
          )}
        </section>

        {!IS_PROD && (
          <section className="rounded-card bg-surface-1 border border-border p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="t-card">Local Role Demo Identities</h2>
              <span className="t-meta">Seeded example.test accounts</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DEMO_IDENTITIES.map((item) => (
                <button
                  key={item.email}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    item.method === "google" ? handleGoogleStub(item.email) : handleMagicLink(item.email)
                  }
                  className="text-left rounded-input bg-surface-2 hover:bg-surface-3 border border-border px-3 py-2.5 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="t-ui text-text-strong text-xs">{item.label}</span>
                    <span className="rounded-pill bg-accent-soft text-accent px-2 py-0.5 text-[11px] font-display">
                      {item.badge}
                    </span>
                  </div>
                  <p className="t-meta mt-0.5">{item.email}</p>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-bg" />}>
      <LoginContent />
    </Suspense>
  );
}
