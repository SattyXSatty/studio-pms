"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader, type HeaderUser } from "@/components/PortalHeader";
import { formatMinorMoney } from "@/lib/policy/human-copy";
import { validateOptionalGstin } from "@/lib/validation/gstin";

interface CompanyDetail {
  id: string;
  key: string;
  name: string;
  defaultCurrency: "INR" | "USD";
  status: "active" | "archived";
  billingName?: string | null;
  gstin?: string | null;
  billingAddress?: string | null;
  billingContactEmail?: string | null;
}

interface ContactRow {
  id: string;
  companyId: string;
  fullName: string;
  email: string;
  phone: string | null;
  designation: string | null;
  tags: string[];
  status: "active" | "inactive";
  userId: string | null;
  portalUserStatus: string | null;
}

interface CompanyProjectRow {
  id: string;
  code: string;
  name: string;
  stage: string;
  currentDueDate: string | null;
  valueMinor?: number;
  currency?: string;
}

const TAG_LABELS: Record<string, string> = {
  client_owner: "Client Owner",
  reviewer: "Reviewer",
  billing_contact: "Billing",
};

export default function ClientDetailClient({ companyId }: { companyId: string }) {
  const [user, setUser] = useState<HeaderUser | null>(null);
  const [company, setCompany] = useState<CompanyDetail | null>(null);
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [projects, setProjects] = useState<CompanyProjectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Company edit form
  const [editingCompany, setEditingCompany] = useState(false);
  const [editName, setEditName] = useState("");
  const [editBillingName, setEditBillingName] = useState("");
  const [editGstin, setEditGstin] = useState("");
  const [editBillingAddress, setEditBillingAddress] = useState("");
  const [editBillingEmail, setEditBillingEmail] = useState("");
  const [editCurrency, setEditCurrency] = useState<"INR" | "USD">("INR");

  // Add contact form
  const [showAddContact, setShowAddContact] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newDesignation, setNewDesignation] = useState("");
  const [newTags, setNewTags] = useState<string[]>(["client_owner"]);

  // Edit contact inline
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [ctName, setCtName] = useState("");
  const [ctEmail, setCtEmail] = useState("");
  const [ctPhone, setCtPhone] = useState("");
  const [ctDesignation, setCtDesignation] = useState("");
  const [ctTags, setCtTags] = useState<string[]>([]);

  async function loadDetail() {
    const res = await fetch(`/api/clients/${encodeURIComponent(companyId)}`);
    if (res.status === 404) {
      setCompany(null);
      return;
    }
    if (res.ok) {
      const data = await res.json();
      setCompany(data.company);
      setContacts(data.contacts || []);
      setProjects(data.projects || []);
      setEditName(data.company.name || "");
      setEditBillingName(data.company.billingName || "");
      setEditGstin(data.company.gstin || "");
      setEditBillingAddress(data.company.billingAddress || "");
      setEditBillingEmail(data.company.billingContactEmail || "");
      setEditCurrency(data.company.defaultCurrency || "INR");
    }
  }

  useEffect(() => {
    async function init() {
      setLoading(true);
      const meRes = await fetch("/api/me");
      if (meRes.status === 401) {
        window.location.href = `/login?returnTo=${encodeURIComponent(`/clients/${companyId}`)}`;
        return;
      }
      const meData = await meRes.json();
      setUser(meData.user);
      await loadDetail();
      setLoading(false);
    }
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  const roles = user?.studioRoles || [];
  const isFinance = user?.side === "studio" && (roles.includes("admin") || roles.includes("sales"));
  const canAddContact = isFinance || (user?.side === "studio" && roles.includes("design_head"));

  function toggleTag(list: string[], tag: string, setter: (v: string[]) => void) {
    setter(list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag]);
  }

  async function handleSaveCompany(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const gstinCheck = validateOptionalGstin(editGstin);
    if (!gstinCheck.ok) {
      setError(gstinCheck.error);
      return;
    }
    const res = await fetch(`/api/clients/${encodeURIComponent(companyId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: editName.trim(),
        billingName: editBillingName.trim() || null,
        gstin: gstinCheck.value,
        billingAddress: editBillingAddress.trim() || null,
        billingContactEmail: editBillingEmail.trim() || null,
        defaultCurrency: editCurrency,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not update company.");
      return;
    }
    setEditingCompany(false);
    setNotice("Company details updated.");
    await loadDetail();
  }

  async function handleToggleArchive() {
    if (!company) return;
    setError(null);
    setNotice(null);
    const nextStatus = company.status === "active" ? "archived" : "active";
    const res = await fetch(`/api/clients/${encodeURIComponent(company.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not update status.");
      return;
    }
    setNotice(nextStatus === "archived" ? "Company archived." : "Company restored to active.");
    await loadDetail();
  }

  async function handleAddContact(e: React.FormEvent) {
    e.preventDefault();
    if (!company) return;
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/clients/${encodeURIComponent(company.id)}/contacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: newName.trim(),
        email: newEmail.trim(),
        phone: newPhone.trim() || null,
        designation: newDesignation.trim() || null,
        tags: isFinance ? newTags : newTags.filter((t) => t !== "billing_contact"),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not add contact.");
      return;
    }
    setNewName("");
    setNewEmail("");
    setNewPhone("");
    setNewDesignation("");
    setNewTags(["client_owner"]);
    setShowAddContact(false);
    setNotice(`Added contact ${data.contact.fullName}.`);
    await loadDetail();
  }

  async function handleSaveContact(contactId: string) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/contacts/${encodeURIComponent(contactId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: ctName.trim(),
        email: ctEmail.trim(),
        phone: ctPhone.trim() || null,
        designation: ctDesignation.trim() || null,
        tags: ctTags,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not update contact.");
      return;
    }
    setEditingContactId(null);
    setNotice("Contact updated.");
    await loadDetail();
  }

  async function handleToggleContactStatus(ct: ContactRow) {
    setError(null);
    setNotice(null);
    const nextStatus = ct.status === "active" ? "inactive" : "active";
    const res = await fetch(`/api/contacts/${encodeURIComponent(ct.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not update contact status.");
      return;
    }
    setNotice(nextStatus === "inactive" ? `${ct.fullName} marked inactive.` : `${ct.fullName} reactivated.`);
    await loadDetail();
  }

  return (
    <div className="min-h-screen bg-bg text-text font-body">
      <PreviewBanner isPreview={user?.isPreview} userName={user?.name} />
      <PortalHeader user={user} />

      <main className="px-4 md:px-8 py-8 pb-12">
        <div className="max-w-[1280px] mx-auto space-y-6">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <Link href="/clients" className="text-sm text-text-2 hover:text-text-strong">
              ← Back to Clients
            </Link>
            {isFinance && company && !user?.isPreview && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCompany((v) => !v)}
                  className="h-9 px-4 rounded-pill border border-border-strong text-xs font-display text-text-strong hover:bg-surface-2"
                >
                  {editingCompany ? "Cancel edit" : "Edit company"}
                </button>
                <button
                  type="button"
                  onClick={handleToggleArchive}
                  className="h-9 px-4 rounded-pill border border-border text-xs font-display text-text-2 hover:text-text-strong"
                >
                  {company.status === "active" ? "Archive company" : "Restore active"}
                </button>
              </div>
            )}
          </div>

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

          {loading ? (
            <div className="py-12 text-text-2">Loading client company…</div>
          ) : !company ? (
            <div className="rounded-card bg-surface-1 border border-border p-8 text-text-2">Company not found.</div>
          ) : (
            <>
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-4">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div>
                    <div className="t-eyebrow">CLIENT COMPANY · {company.defaultCurrency}</div>
                    <h1 className="mt-1 font-heading font-semibold text-[28px] text-text-strong">{company.name}</h1>
                  </div>
                  <span
                    className={`inline-flex items-center h-7 px-3 rounded-pill text-xs font-medium capitalize ${
                      company.status === "active" ? "bg-success-soft text-success" : "bg-surface-3 text-text-3"
                    }`}
                  >
                    {company.status}
                  </span>
                </div>

                {isFinance && editingCompany ? (
                  <form onSubmit={handleSaveCompany} className="space-y-3 pt-2 border-t border-border">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">Company name</span>
                        <input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          required
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">Legal billing name</span>
                        <input
                          value={editBillingName}
                          onChange={(e) => setEditBillingName(e.target.value)}
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">Default currency</span>
                        <select
                          value={editCurrency}
                          onChange={(e) => setEditCurrency(e.target.value as "INR" | "USD")}
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        >
                          <option value="INR">INR</option>
                          <option value="USD">USD</option>
                        </select>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">GSTIN</span>
                        <input
                          value={editGstin}
                          onChange={(e) => setEditGstin(e.target.value)}
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">Billing contact email</span>
                        <input
                          type="email"
                          value={editBillingEmail}
                          onChange={(e) => setEditBillingEmail(e.target.value)}
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-text-3">Billing address</span>
                        <input
                          value={editBillingAddress}
                          onChange={(e) => setEditBillingAddress(e.target.value)}
                          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="h-9 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                    >
                      Save changes
                    </button>
                  </form>
                ) : isFinance ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-white/[0.06] text-sm">
                    <div>
                      <div className="text-[11.5px] text-text-3">Billing name</div>
                      <div className="mt-0.5 text-text-strong">{company.billingName || "—"}</div>
                    </div>
                    <div>
                      <div className="text-[11.5px] text-text-3">GSTIN</div>
                      <div className="mt-0.5 text-text t-num">{company.gstin || "—"}</div>
                    </div>
                    <div>
                      <div className="text-[11.5px] text-text-3">Billing email</div>
                      <div className="mt-0.5 text-text">{company.billingContactEmail || "—"}</div>
                    </div>
                    <div>
                      <div className="text-[11.5px] text-text-3">Billing address</div>
                      <div className="mt-0.5 text-text-2 text-xs">{company.billingAddress || "—"}</div>
                    </div>
                  </div>
                ) : null}
              </section>

              {/* Contacts Section */}
              <section className="rounded-card bg-surface-1 border border-border overflow-hidden">
                <div className="flex items-center justify-between gap-3 flex-wrap px-6 py-4 border-b border-border">
                  <div>
                    <h2 className="font-heading font-semibold text-[18px] text-text-strong">
                      Contacts ({contacts.length})
                    </h2>
                    <p className="text-xs text-text-3">
                      Contacts do not have portal access until they accept a project-scoped invitation.
                    </p>
                  </div>
                  {canAddContact && company.status === "active" && !user?.isPreview && (
                    <button
                      type="button"
                      onClick={() => setShowAddContact((v) => !v)}
                      className="h-9 px-4 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-xs"
                    >
                      {showAddContact ? "Cancel" : "+ Add contact"}
                    </button>
                  )}
                </div>

                {showAddContact && (
                  <form onSubmit={handleAddContact} className="p-5 bg-surface-2/50 border-b border-border space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="Full name *"
                        required
                        className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                      />
                      <input
                        type="email"
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="Work email *"
                        required
                        className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                      />
                      <input
                        value={newPhone}
                        onChange={(e) => setNewPhone(e.target.value)}
                        placeholder="Phone"
                        className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                      />
                      <input
                        value={newDesignation}
                        onChange={(e) => setNewDesignation(e.target.value)}
                        placeholder="Designation"
                        className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                      />
                    </div>
                    <div className="flex items-center justify-between flex-wrap gap-3">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-text-2">
                        <span>Tags:</span>
                        {(["client_owner", "reviewer", ...(isFinance ? ["billing_contact"] : [])] as const).map((t) => (
                          <label key={t} className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newTags.includes(t)}
                              onChange={() => toggleTag(newTags, t, setNewTags)}
                            />
                            <span>{TAG_LABELS[t]}</span>
                          </label>
                        ))}
                      </div>
                      <button
                        type="submit"
                        className="h-9 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                      >
                        Save contact
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-white/[0.06]">
                  {contacts.map((ct) => (
                    <div key={ct.id} className="px-6 py-4 flex flex-wrap items-start justify-between gap-4">
                      {editingContactId === ct.id ? (
                        <div className="w-full space-y-3">
                          <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                            <input
                              value={ctName}
                              onChange={(e) => setCtName(e.target.value)}
                              className="rounded-input bg-surface-2 border border-border px-3 py-1.5 text-sm text-text"
                            />
                            <input
                              type="email"
                              value={ctEmail}
                              onChange={(e) => setCtEmail(e.target.value)}
                              className="rounded-input bg-surface-2 border border-border px-3 py-1.5 text-sm text-text"
                            />
                            <input
                              value={ctPhone}
                              onChange={(e) => setCtPhone(e.target.value)}
                              placeholder="Phone"
                              className="rounded-input bg-surface-2 border border-border px-3 py-1.5 text-sm text-text"
                            />
                            <input
                              value={ctDesignation}
                              onChange={(e) => setCtDesignation(e.target.value)}
                              placeholder="Designation"
                              className="rounded-input bg-surface-2 border border-border px-3 py-1.5 text-sm text-text"
                            />
                          </div>
                          <div className="flex items-center justify-between flex-wrap gap-3">
                            <div className="flex gap-3 text-xs text-text-2">
                              {(["client_owner", "reviewer", "billing_contact"] as const).map((t) => (
                                <label key={t} className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={ctTags.includes(t)}
                                    onChange={() => toggleTag(ctTags, t, setCtTags)}
                                  />
                                  <span>{TAG_LABELS[t]}</span>
                                </label>
                              ))}
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => handleSaveContact(ct.id)}
                                className="h-8 px-3.5 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingContactId(null)}
                                className="h-8 px-3 rounded-pill border border-border text-xs text-text-2"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-text-strong">{ct.fullName}</span>
                              {ct.designation && <span className="text-xs text-text-3">· {ct.designation}</span>}
                              <span
                                className={`inline-flex items-center h-5 px-2 rounded-pill text-[11px] font-medium ${
                                  ct.status === "active"
                                    ? "bg-success-soft text-success"
                                    : "bg-surface-3 text-text-3"
                                }`}
                              >
                                {ct.status}
                              </span>
                              {ct.userId ? (
                                <span className="inline-flex items-center h-5 px-2 rounded-pill text-[11px] bg-client-soft text-client">
                                  Portal active
                                </span>
                              ) : (
                                <span className="inline-flex items-center h-5 px-2 rounded-pill text-[11px] bg-surface-3 text-text-3">
                                  Contact only
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-text-2">
                              {ct.email}
                              {ct.phone ? ` · ${ct.phone}` : ""}
                            </div>
                            {ct.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {ct.tags.map((t) => (
                                  <span
                                    key={t}
                                    className="inline-flex items-center h-5 px-2 rounded-pill text-[11px] bg-surface-2 border border-border text-text-2"
                                  >
                                    {TAG_LABELS[t] || t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          {isFinance && !user?.isPreview && (
                            <div className="flex gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingContactId(ct.id);
                                  setCtName(ct.fullName);
                                  setCtEmail(ct.email);
                                  setCtPhone(ct.phone || "");
                                  setCtDesignation(ct.designation || "");
                                  setCtTags(ct.tags || []);
                                }}
                                className="h-8 px-3 rounded-pill border border-border text-xs text-text-2 hover:text-text-strong"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleContactStatus(ct)}
                                className="h-8 px-3 rounded-pill border border-border text-xs text-text-2 hover:text-text-strong"
                              >
                                {ct.status === "active" ? "Deactivate" : "Reactivate"}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                  {contacts.length === 0 && (
                    <div className="px-6 py-8 text-center text-sm text-text-2">No contacts added yet.</div>
                  )}
                </div>
              </section>

              {/* Projects Section */}
              <section className="rounded-card bg-surface-1 border border-border overflow-hidden">
                <div className="px-6 py-4 border-b border-border">
                  <h2 className="font-heading font-semibold text-[18px] text-text-strong">
                    Projects ({projects.length})
                  </h2>
                </div>
                <div className="divide-y divide-white/[0.06]">
                  {projects.map((p) => (
                    <Link
                      key={p.id}
                      href={`/projects/${encodeURIComponent(p.code)}`}
                      className="px-6 py-3.5 flex items-center justify-between gap-4 hover:bg-surface-2/60 transition"
                    >
                      <div>
                        <div className="font-medium text-text-strong">{p.name}</div>
                        <div className="text-xs text-text-3 t-num">
                          {p.code} · {p.stage.replace(/_/g, " ")}
                          {p.currentDueDate ? ` · Due ${p.currentDueDate}` : ""}
                        </div>
                      </div>
                      {isFinance && p.valueMinor !== undefined && (
                        <div className="text-sm font-medium text-accent t-num">
                          {formatMinorMoney(p.valueMinor, p.currency || company.defaultCurrency)}
                        </div>
                      )}
                    </Link>
                  ))}
                  {projects.length === 0 && (
                    <div className="px-6 py-8 text-center text-sm text-text-2">No projects for this company yet.</div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
