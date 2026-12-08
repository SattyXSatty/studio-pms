"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader, type HeaderUser } from "@/components/PortalHeader";
import { validateOptionalGstin } from "@/lib/validation/gstin";

interface ClientCompanyRow {
  id: string;
  key: string;
  name: string;
  defaultCurrency: "INR" | "USD";
  status: "active" | "archived";
  activeContacts: number;
  totalContacts: number;
  projectCount: number;
  prospectCount: number;
  billingName?: string | null;
  gstin?: string | null;
  billingAddress?: string | null;
  billingContactEmail?: string | null;
}

export default function ClientsListClient() {
  const [user, setUser] = useState<HeaderUser | null>(null);
  const [companies, setCompanies] = useState<ClientCompanyRow[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"active" | "archived" | "all">("active");
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New company form
  const [name, setName] = useState("");
  const [billingName, setBillingName] = useState("");
  const [gstin, setGstin] = useState("");
  const [billingAddress, setBillingAddress] = useState("");
  const [defaultCurrency, setDefaultCurrency] = useState<"INR" | "USD">("INR");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactDesignation, setContactDesignation] = useState("");
  const [saving, setSaving] = useState(false);

  async function loadCompanies(qVal = search, stVal = statusFilter) {
    const params = new URLSearchParams();
    if (qVal.trim()) params.set("q", qVal.trim());
    params.set("status", stVal);
    const res = await fetch(`/api/clients?${params.toString()}`);
    if (res.ok) {
      const data = await res.json();
      setCompanies(data.companies || []);
    }
  }

  useEffect(() => {
    async function init() {
      setLoading(true);
      const meRes = await fetch("/api/me");
      if (meRes.status === 401) {
        window.location.href = "/login?returnTo=/clients";
        return;
      }
      const meData = await meRes.json();
      setUser(meData.user);
      await loadCompanies("", "active");
      setLoading(false);
    }
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const roles = user?.studioRoles || [];
  const isFinance = user?.side === "studio" && (roles.includes("admin") || roles.includes("sales"));

  async function handleCreateCompany(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!name.trim()) {
      setError("Company name is required.");
      return;
    }
    const gstinCheck = validateOptionalGstin(gstin);
    if (!gstinCheck.ok) {
      setError(gstinCheck.error);
      return;
    }
    if ((contactName.trim() && !contactEmail.trim()) || (!contactName.trim() && contactEmail.trim())) {
      setError("Provide both full name and email for the first contact, or leave both blank.");
      return;
    }
    setSaving(true);
    const payload: Record<string, unknown> = {
      name: name.trim(),
      billingName: billingName.trim() || null,
      gstin: gstinCheck.value,
      billingAddress: billingAddress.trim() || null,
      defaultCurrency,
    };
    if (contactName.trim() && contactEmail.trim()) {
      payload.firstContact = {
        fullName: contactName.trim(),
        email: contactEmail.trim(),
        phone: contactPhone.trim() || null,
        designation: contactDesignation.trim() || null,
        tags: ["client_owner"],
      };
    }

    const res = await fetch("/api/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setError(data.error || "Could not create client company.");
      return;
    }
    setNotice(`Created client company "${data.company.name}".`);
    setName("");
    setBillingName("");
    setGstin("");
    setBillingAddress("");
    setContactName("");
    setContactEmail("");
    setContactPhone("");
    setContactDesignation("");
    setShowCreate(false);
    await loadCompanies(search, statusFilter);
  }

  return (
    <div className="min-h-screen bg-bg text-text font-body">
      <PreviewBanner isPreview={user?.isPreview} userName={user?.name} />
      <PortalHeader
        user={user}
        searchSlot={
          <label className="flex items-center gap-2 h-10 px-4 rounded-pill bg-surface-2 border border-border w-full sm:w-64">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8A8590" strokeWidth="1.8" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                loadCompanies(e.target.value, statusFilter);
              }}
              placeholder="Search companies or contacts"
              aria-label="Search companies or contacts"
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-text text-[14px] placeholder:text-text-3"
            />
          </label>
        }
      />

      <section className="px-4 md:px-8 pt-9 pb-3 hero-glow">
        <div className="max-w-[1376px] mx-auto flex items-end justify-between gap-6 flex-wrap">
          <div>
            <div className="t-eyebrow">DIRECTORY · CLIENT COMPANIES &amp; CONTACTS</div>
            <h1 className="mt-2 font-heading font-semibold text-[32px] leading-[40px] tracking-[-0.03em] text-text-strong">
              Clients
            </h1>
            <p className="mt-1 text-text-2">
              {isFinance
                ? "Manage client organizations, billing details, and contacts. Contacts see nothing until invited to a specific project."
                : "Read-only client company & contact directory for kickoff planning. Billing details are restricted to Sales and Admin."}
            </p>
          </div>
          {isFinance && !user?.isPreview && (
            <button
              type="button"
              onClick={() => {
                setShowCreate((v) => !v);
                setError(null);
              }}
              className="h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
            >
              {showCreate ? "Close form" : "+ New client"}
            </button>
          )}
        </div>
      </section>

      <main className="px-4 md:px-8 py-6 pb-12">
        <div className="max-w-[1376px] mx-auto space-y-6">
          {error && (
            <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">
              {error}
            </div>
          )}
          {notice && (
            <div role="status" className="rounded-input border border-success/40 bg-success-soft px-4 py-3 text-sm text-success">
              {notice}
            </div>
          )}

          {isFinance && showCreate && (
            <form onSubmit={handleCreateCompany} noValidate className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
              <div>
                <h2 className="t-section text-text-strong">New client company</h2>
                <p className="t-meta mt-0.5">Add a brand to the directory along with an optional primary contact.</p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Company / brand name *"
                  required
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                />
                <input
                  value={billingName}
                  onChange={(e) => setBillingName(e.target.value)}
                  placeholder="Legal billing name"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                />
                <input
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value)}
                  placeholder="GSTIN (optional)"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                />
                <select
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value as "INR" | "USD")}
                  aria-label="Default currency"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                >
                  <option value="INR">INR (₹)</option>
                  <option value="USD">USD ($)</option>
                </select>
              </div>
              <input
                value={billingAddress}
                onChange={(e) => setBillingAddress(e.target.value)}
                placeholder="Billing address (optional)"
                className="w-full rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
              />
              <div className="pt-2 border-t border-border space-y-2.5">
                <div className="text-xs font-medium uppercase tracking-wider text-text-3">First contact (optional)</div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <input
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    placeholder="Full name"
                    className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                  />
                  <input
                    type="email"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder="Work email"
                    className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                  />
                  <input
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                    placeholder="Phone"
                    className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                  />
                  <input
                    value={contactDesignation}
                    onChange={(e) => setContactDesignation(e.target.value)}
                    placeholder="Designation (e.g. Brand Lead)"
                    className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                  />
                </div>
              </div>
              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={saving}
                  className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm disabled:opacity-50"
                >
                  {saving ? "Creating…" : "Create client"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="h-10 px-4 rounded-pill border border-border text-sm text-text-2 hover:text-text-strong"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex gap-2">
              {(["active", "archived", "all"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStatusFilter(st);
                    loadCompanies(search, st);
                  }}
                  className={`h-8 px-3.5 rounded-pill text-xs font-display capitalize ${
                    statusFilter === st
                      ? "bg-surface-3 text-text-strong"
                      : "border border-border text-text-2 hover:text-text-strong"
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
            <div className="text-xs text-text-3 t-num">
              {companies.length} {companies.length === 1 ? "company" : "companies"}
            </div>
          </div>

          {loading ? (
            <div className="py-12 text-text-2">Loading client directory…</div>
          ) : companies.length === 0 ? (
            <div className="rounded-card bg-surface-1 border border-border p-8 text-center text-sm text-text-2">
              No client companies match your filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {companies.map((c) => (
                <Link
                  key={c.id}
                  href={`/clients/${encodeURIComponent(c.id)}`}
                  className="rounded-card bg-surface-1 border border-border hover:border-border-strong hover:bg-surface-2/60 p-5 flex flex-col justify-between gap-4 transition"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-heading font-semibold text-[17px] text-text-strong">{c.name}</h2>
                      <span
                        className={`shrink-0 inline-flex items-center h-6 px-2.5 rounded-pill text-[11px] font-medium capitalize ${
                          c.status === "active"
                            ? "bg-success-soft text-success"
                            : "bg-surface-3 text-text-3"
                        }`}
                      >
                        {c.status}
                      </span>
                    </div>
                    {isFinance && c.billingName && c.billingName !== c.name && (
                      <div className="text-xs text-text-3 truncate">{c.billingName}</div>
                    )}
                    {isFinance && c.gstin && (
                      <div className="text-[11.5px] text-text-3 t-num">GSTIN: {c.gstin}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/[0.06] text-xs text-text-2 t-num">
                    <span>
                      {c.activeContacts} {c.activeContacts === 1 ? "contact" : "contacts"}
                    </span>
                    <span>
                      {c.projectCount} {c.projectCount === 1 ? "project" : "projects"}
                      {c.prospectCount > 0 ? ` · ${c.prospectCount} prospect` : ""}
                    </span>
                    <span className="rounded-pill bg-surface-3 px-2 py-0.5 text-[11px] text-text-2">
                      {c.defaultCurrency}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
