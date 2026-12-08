"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader } from "@/components/PortalHeader";
import { formatMinorMoney, humanizeStage } from "@/lib/policy/human-copy";

function formatStudioTodayHeading(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(new Date());
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  return `STUDIO · ${weekday}, ${day} ${month}`.toUpperCase();
}

interface UserInfo {
  id: string;
  name: string;
  email: string;
  side: "studio" | "client";
  studioRoles: string[];
  isPreview: boolean;
}

interface ProjectSummary {
  id: string;
  code: string;
  name: string;
  clientName: string;
  stage: string;
  currentDueDate: string | null;
  originalDueDate?: string | null;
  approvedExtensionDays?: number;
  quoteSentAt?: string | null;
  wonAt?: string | null;
  salesOwnerName?: string | null;
  advanceStatus?: string | null;
  includedRounds: number;
  extraRoundsGranted?: number;
  roundsUsed?: number;
  milestonesDone?: number;
  milestonesTotal?: number;
  valueMinor?: number;
  currency?: string;
  paymentStatus?: string;
  memberRole?: string;
  isBackupApprover?: boolean;
}

interface ArtistLoadRow {
  artistId: string;
  artistKey: string;
  artistName: string;
  totalMinutes: number;
  bookedDays: number;
  capacityMinutes: number;
  overbooked: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "Set at brief lock";
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return m && d ? `${MONTHS[m - 1]} ${d}` : iso;
}

function initialsOf(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

/** 132px 8-dot Mini Pipeline SVG matching design/screens/01-projects-design-head.html */
function MiniPipeline({ stage, done, total }: { stage: string; done?: number; total?: number }) {
  const doneDots =
    done !== undefined && total && total > 0
      ? Math.round((done / total) * 8)
      : stage === "delivered" || stage === "closed"
        ? 8
        : stage === "in_production"
          ? 4
          : 0;
  const activeIdx =
    stage === "delivered" || stage === "closed"
      ? -1
      : stage === "in_production"
        ? Math.min(7, doneDots)
        : stage === "kickoff"
          ? 0
          : -1;
  const xs = [6, 23, 40, 57, 74, 91, 108, 125];
  const fillEnd = doneDots > 0 ? xs[Math.min(7, doneDots)] : 6;

  return (
    <svg width="132" height="14" viewBox="0 0 132 14" role="img" aria-label={`Stage: ${stage}`}>
      <path d="M6 7H125" stroke="rgba(255,255,255,0.12)" strokeWidth="2" />
      {doneDots > 0 && <path d={`M6 7H${fillEnd}`} stroke="#E26F26" strokeWidth="2" />}
      {xs.map((cx, i) => {
        if (i < doneDots) {
          return <circle key={cx} cx={cx} cy="7" r="4" fill="#E26F26" />;
        }
        if (i === activeIdx) {
          return (
            <circle
              key={cx}
              cx={cx}
              cy="7"
              r="5"
              fill="#0E0E11"
              stroke={stage === "kickoff" ? "#B0A5A0" : "#E26F26"}
              strokeWidth="2"
            />
          );
        }
        return <circle key={cx} cx={cx} cy="7" r="3.5" fill="#0E0E11" stroke="#4A4750" strokeWidth="1.5" />;
      })}
    </svg>
  );
}

export default function ProjectsPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [teamLoad, setTeamLoad] = useState<ArtistLoadRow[]>([]);
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [showDealDrawer, setShowDealDrawer] = useState(false);
  const [dealStage, setDealStage] = useState<"won" | "quoted" | "lead">("won");
  const [dealProjectType, setDealProjectType] = useState<"video" | "stills" | "3d">("video");
  const [directoryCompanies, setDirectoryCompanies] = useState<
    Array<{ id: string; name: string; defaultCurrency: "INR" | "USD"; billingContactEmail?: string | null }>
  >([]);
  const [companySearch, setCompanySearch] = useState("");
  const [selectedCompanyId, setSelectedCompanyId] = useState("");
  const [companyContacts, setCompanyContacts] = useState<
    Array<{ id: string; fullName: string; email: string; designation: string | null; tags: string[] }>
  >([]);
  const [showInlineNewClient, setShowInlineNewClient] = useState(false);
  const [inlineClientName, setInlineClientName] = useState("");
  const [inlineContactName, setInlineContactName] = useState("");
  const [inlineContactEmail, setInlineContactEmail] = useState("");
  const [showInlineNewContact, setShowInlineNewContact] = useState(false);
  const [inlineAddContactName, setInlineAddContactName] = useState("");
  const [inlineAddContactEmail, setInlineAddContactEmail] = useState("");
  const [dealName, setDealName] = useState("");
  const [dealValue, setDealValue] = useState("");
  const [dealCurrency, setDealCurrency] = useState<"INR" | "USD">("INR");
  const [dealPoNumber, setDealPoNumber] = useState("");
  const [dealBillingEmail, setDealBillingEmail] = useState("");
  const [dealProofType, setDealProofType] = useState<"written" | "call_only">("written");
  const [dealNote, setDealNote] = useState("");
  const [dealStatus, setDealStatus] = useState<string | null>(null);
  const [dealError, setDealError] = useState<string | null>(null);

  async function loadActiveCompanies() {
    const res = await fetch("/api/clients?status=active");
    if (res.ok) {
      const data = await res.json();
      setDirectoryCompanies(data.companies || []);
    }
  }

  async function loadContactsForCompany(cid: string) {
    if (!cid) {
      setCompanyContacts([]);
      return;
    }
    const res = await fetch(`/api/clients/${encodeURIComponent(cid)}/contacts?status=active`);
    if (res.ok) {
      const data = await res.json();
      const list = data.contacts || [];
      setCompanyContacts(list);
      const billingCt = list.find((c: { tags: string[] }) => c.tags.includes("billing_contact"));
      if (billingCt) setDealBillingEmail(billingCt.email);
      else if (list[0]) setDealBillingEmail(list[0].email);
      else setDealBillingEmail("");
    }
  }

  async function refreshProjects() {
    const pRes = await fetch("/api/projects");
    if (pRes.ok) {
      const pData = await pRes.json();
      setProjects(pData.projects || []);
      setCounts(pData.counts || {});
    }
  }

  useEffect(() => {
    async function load() {
      const meRes = await fetch("/api/me");
      if (meRes.status === 401) {
        router.push("/login");
        return;
      }
      const meData = await meRes.json();
      setUser(meData.user);
      await refreshProjects();

      const roles: string[] = meData.user?.studioRoles || [];
      if (meData.user?.side === "studio" && (roles.includes("admin") || roles.includes("sales"))) {
        await loadActiveCompanies();
      }
      if (
        meData.user?.side === "studio" &&
        (roles.includes("admin") || roles.includes("design_head") || roles.includes("artist"))
      ) {
        const nowIst = new Date(
          new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) + "T00:00:00Z"
        );
        const dow = nowIst.getUTCDay();
        const monOffset = dow === 0 ? -6 : 1 - dow;
        const mon = new Date(nowIst.getTime() + monOffset * 86400000);
        const sat = new Date(mon.getTime() + 5 * 86400000);
        const ws = mon.toISOString().slice(0, 10);
        const we = sat.toISOString().slice(0, 10);
        const tlRes = await fetch(`/api/team-load?weekStart=${ws}&weekEnd=${we}`);
        if (tlRes.ok) {
          const tlData = await tlRes.json();
          setTeamLoad(tlData.artists || []);
        }
      }
      setLoading(false);
    }
    load();
  }, [router]);

  async function handleSearch(q: string) {
    setQuery(q);
    if (!q.trim()) {
      await refreshProjects();
      return;
    }
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    if (res.ok) {
      const data = await res.json();
      setProjects(data.projects || []);
    }
  }

  async function handleInlineCreateClient() {
    setDealError(null);
    if (!inlineClientName.trim()) {
      setDealError("Enter the new company name.");
      return;
    }
    const payload: Record<string, unknown> = {
      name: inlineClientName.trim(),
      defaultCurrency: dealCurrency,
    };
    if (inlineContactName.trim() || inlineContactEmail.trim()) {
      if (!inlineContactName.trim() || !inlineContactEmail.trim()) {
        setDealError("Provide both name and email for the first contact.");
        return;
      }
      payload.firstContact = {
        fullName: inlineContactName.trim(),
        email: inlineContactEmail.trim(),
        tags: ["client_owner", "billing_contact"],
      };
    }
    const res = await fetch("/api/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setDealError(data.error || "Could not create client company.");
      return;
    }
    await loadActiveCompanies();
    setSelectedCompanyId(data.company.id);
    setDealCurrency(data.company.defaultCurrency || dealCurrency);
    await loadContactsForCompany(data.company.id);
    setInlineClientName("");
    setInlineContactName("");
    setInlineContactEmail("");
    setShowInlineNewClient(false);
  }

  async function handleInlineAddContact() {
    setDealError(null);
    if (!selectedCompanyId) {
      setDealError("Select a company first.");
      return;
    }
    if (!inlineAddContactName.trim() || !inlineAddContactEmail.trim()) {
      setDealError("Enter both contact name and email.");
      return;
    }
    const res = await fetch(`/api/clients/${encodeURIComponent(selectedCompanyId)}/contacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: inlineAddContactName.trim(),
        email: inlineAddContactEmail.trim(),
        tags: ["billing_contact"],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setDealError(data.error || "Could not add contact.");
      return;
    }
    await loadContactsForCompany(selectedCompanyId);
    setDealBillingEmail(data.contact.email);
    setInlineAddContactName("");
    setInlineAddContactEmail("");
    setShowInlineNewContact(false);
  }

  async function handleLogDeal(e: React.FormEvent) {
    e.preventDefault();
    setDealStatus(null);
    setDealError(null);
    const trimmedName = dealName.trim();
    const parsedVal = Number(dealValue);
    if (!selectedCompanyId) {
      setDealError("Please select a client company (or click + New client).");
      return;
    }
    if (!trimmedName) {
      setDealError("Please enter the project name.");
      return;
    }
    if (!dealValue || !Number.isFinite(parsedVal) || parsedVal <= 0) {
      setDealError("Please enter a positive deal value before tax.");
      return;
    }
    const res = await fetch("/api/deals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: dealStage,
        projectType: dealProjectType,
        name: trimmedName,
        clientCompanyId: selectedCompanyId,
        valueMinor: Math.round(parsedVal * 100),
        currency: dealCurrency,
        schedulePreset: "50/50",
        proofType: dealProofType,
        poNumber: dealPoNumber.trim() || undefined,
        billingContactEmail: dealBillingEmail.trim() || undefined,
        callConfirmationNote: dealProofType === "call_only" ? dealNote.trim() || undefined : undefined,
        dealNote: dealNote.trim() || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setDealError(data.error || "Could not log deal. Please check the required fields.");
      return;
    }
    setDealStatus(
      dealStage === "won"
        ? `Logged ${data.project.code} (${data.project.proofPending ? "Proof pending" : "Proof on file"}). Design Head notified.`
        : `Logged prospect ${data.project.code} (${dealStage}).`
    );
    setSelectedCompanyId("");
    setCompanySearch("");
    setCompanyContacts([]);
    setDealName("");
    setDealValue("");
    setDealPoNumber("");
    setDealBillingEmail("");
    setDealNote("");
    setShowDealDrawer(false);
    await refreshProjects();
  }

  if (loading) {
    return <main className="min-h-screen bg-bg p-8 text-text-2">Loading workspace…</main>;
  }

  const isAdmin = user?.side === "studio" && user.studioRoles.includes("admin");
  const isFinance =
    user?.side === "studio" &&
    (user.studioRoles.includes("admin") || user.studioRoles.includes("sales"));
  const isDesignHead = user?.side === "studio" && user.studioRoles.includes("design_head");
  const isArtist = user?.side === "studio" && user.studioRoles.includes("artist");
  const isClient = user?.side === "client";

  const PROSPECT_STAGES = ["lead", "quoted", "lost"];
  const prospectItems = projects.filter((p) => PROSPECT_STAGES.includes(p.stage));
  const nonProspectProjects = projects.filter((p) => !PROSPECT_STAGES.includes(p.stage));
  const wonDeals = nonProspectProjects
    .filter((p) => p.stage === "won")
    .sort((a, b) => (a.wonAt || "").localeCompare(b.wonAt || "") || a.code.localeCompare(b.code));
  const activeCount = nonProspectProjects.filter((p) => ["kickoff", "in_production"].includes(p.stage)).length;
  const deliveredCount = nonProspectProjects.filter((p) => ["delivered", "closed"].includes(p.stage)).length;

  const filteredProjects = nonProspectProjects.filter((p) => {
    if (stageFilter === "all") return true;
    if (stageFilter === "active") return ["kickoff", "in_production"].includes(p.stage);
    if (stageFilter === "won") return p.stage === "won";
    if (stageFilter === "delivered") return ["delivered", "closed"].includes(p.stage);
    return true;
  });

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
              value={query}
              onChange={(e) => handleSearch(e.target.value)}
              placeholder="Search projects, clients"
              aria-label="Search projects and clients"
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-text text-[14px] placeholder:text-text-3"
            />
          </label>
        }
      />

      {/* Hero Glow Title Section */}
      <section className="px-4 md:px-8 pt-9 pb-2 hero-glow">
        <div className="max-w-[1376px] mx-auto flex items-end justify-between gap-6 flex-wrap">
          <div>
            <div className="t-eyebrow">
              {isClient ? "CLIENT PORTAL" : isArtist ? "MY WORK" : formatStudioTodayHeading()}
            </div>
            <h1 className="mt-2 font-heading font-semibold text-[32px] leading-[40px] tracking-[-0.03em] text-text-strong">
              {isClient ? "Your projects" : isArtist ? "Assigned production work" : "Projects"}
            </h1>
            <p className="mt-1 text-text-2">
              {activeCount} active {activeCount === 1 ? "project" : "projects"}
              {wonDeals.length > 0 ? ` · ${wonDeals.length} ready to kick off` : ""}
              {prospectItems.length > 0
                ? ` · ${prospectItems.length} ${prospectItems.length === 1 ? "prospect" : "prospects"}`
                : ""}
            </p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {isFinance && !user?.isPreview && (
              <button
                type="button"
                onClick={() => setShowDealDrawer((v) => !v)}
                className="h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
              >
                {showDealDrawer ? "Close deal form" : "Log confirmed deal"}
              </button>
            )}
          </div>
        </div>
      </section>

      <main className="px-4 md:px-8 py-6 pb-12">
        <div className="max-w-[1376px] mx-auto flex flex-col gap-6">
          {dealStatus && (
            <p role="status" className="rounded-input bg-success-soft text-success px-4 py-2.5 text-sm">
              {dealStatus}
            </p>
          )}

          {isFinance && showDealDrawer && (
            <form onSubmit={handleLogDeal} noValidate className="rounded-card bg-surface-1 border border-border p-6 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="t-section">{dealStage === "won" ? "Log confirmed deal" : "Log prospect"}</h2>
                  <p className="t-meta mt-0.5">Select an active client company from the directory or add a new one inline.</p>
                </div>
                <div className="flex gap-1.5">
                  {(
                    [
                      ["won", "Confirmed deal"],
                      ["quoted", "Quoted prospect"],
                      ["lead", "Lead"],
                    ] as const
                  ).map(([st, lbl]) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setDealStage(st)}
                      className={`h-8 px-3 rounded-pill text-xs font-display ${
                        dealStage === st
                          ? "bg-accent-soft text-accent-hover"
                          : "border border-border text-text-2"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              {dealError && (
                <div
                  role="alert"
                  className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger"
                >
                  {dealError}
                </div>
              )}

              {/* Searchable Company Picker + Inline "+ New client" */}
              <div className="rounded-input bg-surface-2/50 border border-border p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-medium text-text-2">Brand / client company *</span>
                  <button
                    type="button"
                    onClick={() => setShowInlineNewClient((v) => !v)}
                    className="text-xs font-medium text-accent hover:text-accent-hover"
                  >
                    {showInlineNewClient ? "Cancel new client" : "+ New client"}
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <input
                    type="search"
                    value={companySearch}
                    onChange={(e) => setCompanySearch(e.target.value)}
                    placeholder="Filter companies…"
                    aria-label="Filter client companies"
                    className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                  />
                  <select
                    aria-label="Brand / company"
                    value={selectedCompanyId}
                    onChange={(e) => {
                      const cid = e.target.value;
                      setSelectedCompanyId(cid);
                      const comp = directoryCompanies.find((c) => c.id === cid);
                      if (comp) setDealCurrency(comp.defaultCurrency);
                      loadContactsForCompany(cid);
                    }}
                    className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                  >
                    <option value="">Select client company…</option>
                    {directoryCompanies
                      .filter((c) => !companySearch.trim() || c.name.toLowerCase().includes(companySearch.trim().toLowerCase()))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.defaultCurrency})
                        </option>
                      ))}
                  </select>
                </div>

                {showInlineNewClient && (
                  <div className="pt-2 border-t border-border grid grid-cols-1 md:grid-cols-4 gap-2.5 items-center">
                    <input
                      value={inlineClientName}
                      onChange={(e) => setInlineClientName(e.target.value)}
                      placeholder="New company name *"
                      className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                    />
                    <input
                      value={inlineContactName}
                      onChange={(e) => setInlineContactName(e.target.value)}
                      placeholder="First contact name"
                      className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                    />
                    <input
                      type="email"
                      value={inlineContactEmail}
                      onChange={(e) => setInlineContactEmail(e.target.value)}
                      placeholder="First contact email"
                      className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                    />
                    <button
                      type="button"
                      onClick={handleInlineCreateClient}
                      className="h-9 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                    >
                      Save &amp; select client
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  value={dealName}
                  onChange={(e) => setDealName(e.target.value)}
                  placeholder="Project name *"
                  required
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                />
                <select
                  value={dealProjectType}
                  onChange={(e) => setDealProjectType(e.target.value as "video" | "stills" | "3d")}
                  aria-label="Project type"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                >
                  <option value="video">Product film (Video)</option>
                  <option value="stills">Key visuals (Stills)</option>
                  <option value="3d">3D model (Files + turntable)</option>
                </select>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={dealValue}
                  onChange={(e) => setDealValue(e.target.value)}
                  placeholder="Value before tax *"
                  required
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text t-num"
                />
                <select
                  value={dealCurrency}
                  onChange={(e) => setDealCurrency(e.target.value as "INR" | "USD")}
                  aria-label="Currency"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
                >
                  <option value="INR">INR (₹)</option>
                  <option value="USD">USD ($)</option>
                </select>
              </div>

              {/* Billing contact dropdown + Inline "+ Add contact" */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-start">
                <div className="md:col-span-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-text-3">Client billing contact</span>
                    {selectedCompanyId && (
                      <button
                        type="button"
                        onClick={() => setShowInlineNewContact((v) => !v)}
                        className="text-xs font-medium text-accent hover:text-accent-hover"
                      >
                        {showInlineNewContact ? "Cancel" : "+ Add contact"}
                      </button>
                    )}
                  </div>
                  <select
                    aria-label="Client billing contact"
                    value={dealBillingEmail}
                    onChange={(e) => setDealBillingEmail(e.target.value)}
                    disabled={!selectedCompanyId}
                    className="w-full rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text disabled:opacity-50"
                  >
                    <option value="">
                      {selectedCompanyId ? "Select billing contact (optional)…" : "Select a company first…"}
                    </option>
                    {companyContacts.map((ct) => (
                      <option key={ct.id} value={ct.email}>
                        {ct.fullName} · {ct.email}
                        {ct.designation ? ` · ${ct.designation}` : ""}
                      </option>
                    ))}
                  </select>
                  {showInlineNewContact && selectedCompanyId && (
                    <div className="flex flex-wrap gap-2">
                      <input
                        value={inlineAddContactName}
                        onChange={(e) => setInlineAddContactName(e.target.value)}
                        placeholder="Contact name *"
                        className="flex-1 min-w-[130px] rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                      />
                      <input
                        type="email"
                        value={inlineAddContactEmail}
                        onChange={(e) => setInlineAddContactEmail(e.target.value)}
                        placeholder="Work email *"
                        className="flex-1 min-w-[160px] rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                      />
                      <button
                        type="button"
                        onClick={handleInlineAddContact}
                        className="h-8 px-3 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                      >
                        Add
                      </button>
                    </div>
                  )}
                </div>

                <input
                  value={dealPoNumber}
                  onChange={(e) => setDealPoNumber(e.target.value)}
                  placeholder="PO number (optional)"
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text md:mt-6"
                />
                <select
                  value={dealProofType}
                  onChange={(e) => setDealProofType(e.target.value as "written" | "call_only")}
                  className="rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text md:mt-6"
                >
                  <option value="written">Written confirmation / PO on file</option>
                  <option value="call_only">Call-only confirmation (flags Proof pending)</option>
                </select>
              </div>
              <input
                value={dealNote}
                onChange={(e) => setDealNote(e.target.value)}
                placeholder="Deal notes (optional — Sales/Admin only)"
                className="w-full rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
              />
              <button
                type="submit"
                className="h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
              >
                {dealStage === "won" ? "Confirm Won & Notify Design Head" : "Save Prospect"}
              </button>
            </form>
          )}

          {/* 4-Card KPI Action Strip (Leadership only, matching 01-projects-design-head.html) */}
          {!isArtist && !isClient && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <button
                type="button"
                onClick={() => setStageFilter(stageFilter === "won" ? "all" : "won")}
                className="text-left p-5 rounded-card bg-surface-1 border border-accent/45 hover:bg-surface-2 transition"
              >
                <div className="flex items-center gap-2 text-text-2 text-[13.5px]">
                  <span className="w-2 h-2 rounded-full bg-accent" />
                  Ready to kick off
                </div>
                <div className="mt-2 font-display font-semibold text-[32px] leading-[36px] tracking-[-0.03em] text-accent t-num">
                  {wonDeals.length}
                </div>
                <div className="mt-1 text-[12px] text-text-3">Confirmed deals awaiting producer</div>
              </button>

              <button
                type="button"
                onClick={() => setStageFilter(stageFilter === "active" ? "all" : "active")}
                className="text-left p-5 rounded-card bg-surface-1 border border-border hover:bg-surface-2 transition"
              >
                <div className="flex items-center gap-2 text-text-2 text-[13.5px]">
                  <span className="w-2 h-2 rounded-full bg-client" />
                  Active production
                </div>
                <div className="mt-2 font-display font-semibold text-[32px] leading-[36px] tracking-[-0.03em] text-text-strong t-num">
                  {activeCount}
                </div>
                <div className="mt-1 text-[12px] text-text-3">Kickoff & in-production jobs</div>
              </button>

              <button
                type="button"
                onClick={() => setStageFilter(stageFilter === "delivered" ? "all" : "delivered")}
                className="text-left p-5 rounded-card bg-surface-1 border border-border hover:bg-surface-2 transition"
              >
                <div className="flex items-center gap-2 text-text-2 text-[13.5px]">
                  <span className="w-2 h-2 rounded-full bg-success" />
                  Delivered
                </div>
                <div className="mt-2 font-display font-semibold text-[32px] leading-[36px] tracking-[-0.03em] text-text-strong t-num">
                  {deliveredCount}
                </div>
                <div className="mt-1 text-[12px] text-text-3">Approved & awaiting settlement</div>
              </button>

              <button
                type="button"
                onClick={() => setStageFilter("all")}
                className="text-left p-5 rounded-card bg-surface-1 border border-border hover:bg-surface-2 transition"
              >
                <div className="flex items-center gap-2 text-text-2 text-[13.5px]">
                  <span className="w-2 h-2 rounded-full bg-taupe" />
                  Total projects
                </div>
                <div className="mt-2 font-display font-semibold text-[32px] leading-[36px] tracking-[-0.03em] text-text-strong t-num">
                  {nonProspectProjects.length}
                </div>
                <div className="mt-1 text-[12px] text-text-3">
                  {prospectItems.length > 0 ? `+ ${prospectItems.length} prospects below` : "Role-scoped portfolio"}
                </div>
              </button>
            </div>
          )}

          {/* Ready-to-Kickoff Banner (every Won project, oldest first, up to 3 rows + View all N, role-aware) */}
          {(isDesignHead || isFinance) && wonDeals.length > 0 && (
            <section
              aria-label="Ready to kick off"
              className="rounded-card bg-accent/[0.08] border border-accent/35 overflow-hidden"
            >
              <div className="flex items-center justify-between gap-3 flex-wrap px-6 py-4 border-b border-accent/20">
                <div className="flex items-center gap-3">
                  <span className="shrink-0 w-9 h-9 rounded-full bg-success-soft flex items-center justify-center">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4CC38A" strokeWidth="2.2" aria-hidden="true">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  <div>
                    <h2 className="font-heading font-semibold text-[16px] text-text-strong">
                      Ready to kick off ({wonDeals.length})
                    </h2>
                    <p className="text-[12.5px] text-text-2">
                      {isDesignHead
                        ? "Confirmed deals waiting for team assignment and Client Owner invite (oldest first)."
                        : "Confirmed deals waiting for the Design Head to kick off (oldest first)."}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStageFilter("won");
                    const listEl = document.getElementById("projects-list-section");
                    if (listEl) listEl.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  className="text-[13px] font-display font-medium text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  View all {wonDeals.length}
                </button>
              </div>

              <div className="divide-y divide-accent/15">
                {wonDeals.slice(0, 3).map((deal) => {
                  const confirmedDate = deal.wonAt ? fmtDate(deal.wonAt) : null;
                  const confirmedBy = deal.salesOwnerName ? ` by ${deal.salesOwnerName}` : "";
                  const advanceLabel = deal.advanceStatus || "not raised";
                  return (
                    <div
                      key={deal.id}
                      className="flex items-center justify-between gap-4 flex-wrap px-6 py-3.5"
                    >
                      <div className="min-w-0 text-[13.5px] text-text-2 leading-[21px]">
                        <span className="font-heading font-medium text-text-strong">{deal.name}</span>
                        {" · "}
                        <span>{deal.clientName}</span>
                        {" · "}
                        <span className="t-num text-text-strong">{deal.code}</span>
                        {confirmedDate && (
                          <>
                            {" · confirmed "}
                            <span className="t-num">{confirmedDate}</span>
                            {confirmedBy}
                          </>
                        )}
                        {" · advance "}
                        <span
                          className={
                            advanceLabel === "paid"
                              ? "text-success font-medium"
                              : advanceLabel === "invoiced"
                                ? "text-client font-medium"
                                : "text-warning font-medium"
                          }
                        >
                          {advanceLabel}
                        </span>
                      </div>

                      {!user?.isPreview && (
                        <div className="flex items-center gap-3 shrink-0 flex-wrap">
                          {isDesignHead ? (
                            <Link
                              href={`/projects/${deal.code}`}
                              className="inline-flex items-center h-9 px-4 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[13px]"
                            >
                              Accept and assign team
                            </Link>
                          ) : (
                            <>
                              <span className="inline-flex items-center h-7 px-3 rounded-pill bg-surface-2 border border-border text-[12px] text-text-2">
                                Waiting for Design Head
                              </span>
                              <Link
                                href={`/projects/${deal.code}`}
                                className="inline-flex items-center h-9 px-4 rounded-pill border border-border-strong bg-surface-1 hover:bg-surface-2 text-text-strong font-display font-medium text-[13px]"
                              >
                                View project
                              </Link>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Main 2-column layout: Projects Table + Team Load Sidebar */}
          <div id="projects-list-section" className="flex flex-wrap gap-6 items-start">
            <section className="flex-[999_1_760px] min-w-0 rounded-card bg-surface-1 border border-border">
              <div className="flex items-center justify-between gap-3 flex-wrap px-6 py-5">
                <h2 className="font-heading font-semibold text-[20px] leading-[28px] tracking-[-0.02em] text-text-strong">
                  {isClient ? "Active projects" : "Projects"}
                </h2>
                <div className="flex gap-2 flex-wrap">
                  {(
                    [
                      ["all", `All ${nonProspectProjects.length}`],
                      ["active", `Active ${activeCount}`],
                      ...(!isArtist && !isClient ? [["won", `Won ${wonDeals.length}`] as const] : []),
                      ...(deliveredCount > 0 ? [["delivered", `Delivered ${deliveredCount}`] as const] : []),
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setStageFilter(k)}
                      className={`h-8 px-3.5 rounded-pill font-display text-[13px] ${
                        stageFilter === k
                          ? "bg-surface-3 text-text-strong"
                          : "border border-border text-text-2 hover:text-text-strong"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Mobile project cards (< 768 px, no sideways scrolling) */}
              <div className="md:hidden divide-y divide-white/[0.06]">
                {filteredProjects.map((p) => (
                  <Link
                    key={p.id}
                    href={`/projects/${p.code}`}
                    className="block px-4 py-4 space-y-2.5 hover:bg-surface-2/60 transition"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[15px] text-text-strong truncate">{p.name}</div>
                        <div className="text-[12px] text-text-3">
                          {p.clientName} · {p.code}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center h-6 px-2.5 rounded-pill text-[11.5px] font-medium capitalize ${
                          p.stage === "won"
                            ? "bg-accent-soft text-accent-hover"
                            : p.stage === "kickoff"
                              ? "bg-client-soft text-client"
                              : p.stage === "delivered"
                                ? "bg-success-soft text-success"
                                : "bg-surface-3 text-text"
                        }`}
                      >
                        {p.stage.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="pt-0.5">
                      <MiniPipeline stage={p.stage} done={p.milestonesDone} total={p.milestonesTotal} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-text-2 t-num">
                      <span>
                        Round {p.roundsUsed ?? 0} of {p.includedRounds + (p.extraRoundsGranted ?? 0)}
                        {p.extraRoundsGranted ? ` · ${p.extraRoundsGranted} extra` : ""}
                      </span>
                      <span>
                        Due {fmtDate(p.currentDueDate)}
                        {p.approvedExtensionDays && p.approvedExtensionDays > 0 ? (
                          <span className="ml-1.5 text-success">+{p.approvedExtensionDays}d approved</span>
                        ) : p.originalDueDate && p.currentDueDate && p.currentDueDate > p.originalDueDate ? (
                          <span className="ml-1.5 text-client">+1d client</span>
                        ) : null}
                      </span>
                    </div>
                    {isFinance && p.valueMinor !== undefined && (
                      <div className="text-[12.5px] t-num text-accent font-medium">
                        {p.currency} {(p.valueMinor / 100).toLocaleString()}
                      </div>
                    )}
                  </Link>
                ))}
                {filteredProjects.length === 0 && (
                  <div className="py-8 text-center text-text-2 text-sm">No projects match this filter.</div>
                )}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse">
                  <thead>
                    <tr className="text-left text-[12px] text-text-3 border-y border-border">
                      <th className="py-2.5 px-6 font-medium">Project</th>
                      <th className="py-2.5 px-3 font-medium">Pipeline</th>
                      <th className="py-2.5 px-3 font-medium">Stage</th>
                      <th className="py-2.5 px-3 font-medium">Rounds</th>
                      <th className="py-2.5 px-3 font-medium">Due</th>
                      {isFinance && <th className="py-2.5 pl-3 pr-6 font-medium">Value</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProjects.map((p) => (
                      <tr
                        key={p.id}
                        className="border-b border-white/[0.06] last:border-b-0 hover:bg-surface-2/60 transition"
                      >
                        <td className="py-3.5 px-6">
                          <Link href={`/projects/${p.code}`} className="font-semibold text-text-strong hover:text-accent-hover">
                            {p.name}
                          </Link>
                          <div className="text-[12px] text-text-3">
                            {p.clientName} · {p.code}
                          </div>
                        </td>
                        <td className="py-3.5 px-3">
                          <MiniPipeline stage={p.stage} done={p.milestonesDone} total={p.milestonesTotal} />
                        </td>
                        <td className="py-3.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-pill text-[12px] font-medium capitalize ${
                              p.stage === "won"
                                ? "bg-accent-soft text-accent-hover"
                                : p.stage === "kickoff"
                                  ? "bg-client-soft text-client"
                                  : p.stage === "delivered"
                                    ? "bg-success-soft text-success"
                                    : "bg-surface-3 text-text"
                            }`}
                          >
                            {p.stage.replace(/_/g, " ")}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 t-num text-text-2">
                          Round {p.roundsUsed ?? 0} of {p.includedRounds + (p.extraRoundsGranted ?? 0)}
                          {p.extraRoundsGranted ? ` · ${p.extraRoundsGranted} extra` : ""}
                        </td>
                        <td className="py-3.5 px-3 t-num text-text-2">
                          {fmtDate(p.currentDueDate)}
                          {p.approvedExtensionDays && p.approvedExtensionDays > 0 ? (
                            <div className="text-[12px] text-success">+{p.approvedExtensionDays}d approved</div>
                          ) : p.originalDueDate && p.currentDueDate && p.currentDueDate > p.originalDueDate ? (
                            <div className="text-[12px] text-client">+1d client</div>
                          ) : null}
                        </td>
                        {isFinance && (
                          <td className="py-3.5 pl-3 pr-6 t-num text-accent font-medium">
                            {p.valueMinor !== undefined ? `${p.currency} ${(p.valueMinor / 100).toLocaleString()}` : "—"}
                          </td>
                        )}
                      </tr>
                    ))}
                    {filteredProjects.length === 0 && (
                      <tr>
                        <td colSpan={isFinance ? 6 : 5} className="py-8 text-center text-text-2">
                          No projects match this filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Right Sidebar: Team Load matching 01-projects-design-head.html */}
            {teamLoad.length > 0 && (
              <aside className="flex-[1_1_300px] min-w-0 flex flex-col gap-4">
                <section className="rounded-card bg-surface-1 border border-border px-6 py-5" aria-label="Team load">
                  <div className="t-eyebrow">Team load</div>
                  <h2 className="mt-1 mb-4 font-heading font-medium text-[16px] text-text-strong">
                    Days booked this week
                  </h2>
                  <div className="flex flex-col gap-4">
                    {teamLoad.map((a) => {
                      const pct = Math.min(100, Math.round((a.totalMinutes / a.capacityMinutes) * 100));
                      const isFull = a.totalMinutes >= a.capacityMinutes;
                      return (
                        <div key={a.artistId}>
                          <div className="flex justify-between text-[13.5px]">
                            <span className="text-text-strong">{a.artistName}</span>
                            <span className={`text-[12px] t-num ${isFull ? "text-warning" : "text-text-2"}`}>
                              {a.bookedDays} / 6{isFull ? " · Full" : ""}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 rounded-pill bg-surface-3 overflow-hidden">
                            <div
                              className={`h-1.5 rounded-pill ${isFull ? "bg-warning" : "bg-accent"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </aside>
            )}
          </div>

          {/* Dedicated Prospects Section (never mixed into Active Projects) */}
          {prospectItems.length > 0 && (
            <section
              aria-label="Pipeline prospects"
              className="rounded-card bg-surface-1 border border-border overflow-hidden"
            >
              <div className="flex items-center justify-between gap-3 flex-wrap px-6 py-5 border-b border-border">
                <div>
                  <div className="t-eyebrow">Sales Pipeline</div>
                  <h2 className="mt-1 font-heading font-semibold text-[20px] leading-[28px] tracking-[-0.02em] text-text-strong">
                    Prospects ({prospectItems.length})
                  </h2>
                </div>
                {!isFinance && (
                  <span className="text-[12px] text-text-3">Status only — amounts visible to Sales / Admin</span>
                )}
              </div>
              {/* Mobile prospect cards (< 768 px) */}
              <div className="md:hidden divide-y divide-white/[0.06]">
                {prospectItems.map((pr) => (
                  <Link
                    key={pr.id}
                    href={`/projects/${pr.code}`}
                    className="block px-4 py-3.5 space-y-2 hover:bg-surface-2/60 transition"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[14.5px] text-text-strong truncate">{pr.name}</div>
                        <div className="text-[12px] text-text-3">
                          {pr.clientName} · {pr.code}
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center h-6 px-2.5 rounded-pill text-[11.5px] font-medium capitalize bg-surface-3 text-text-2">
                        {pr.stage.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-text-2 t-num">
                      <span>Quote: {pr.quoteSentAt ? fmtDate(pr.quoteSentAt) : "Not sent"}</span>
                      {isFinance && pr.valueMinor !== undefined && (
                        <span className="text-accent font-medium">
                          {pr.currency} {(pr.valueMinor / 100).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </Link>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse">
                  <thead>
                    <tr className="text-left text-[12px] text-text-3 border-b border-border">
                      <th className="py-2.5 px-6 font-medium">Prospect</th>
                      <th className="py-2.5 px-3 font-medium">Stage</th>
                      <th className="py-2.5 px-3 font-medium">Quote sent</th>
                      {isFinance && <th className="py-2.5 pl-3 pr-6 font-medium">Estimated value</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {prospectItems.map((pr) => (
                      <tr key={pr.id} className="border-b border-white/[0.06] last:border-b-0 hover:bg-surface-2/60">
                        <td className="py-3.5 px-6">
                          <Link href={`/projects/${pr.code}`} className="font-semibold text-text-strong hover:text-accent-hover">
                            {pr.name}
                          </Link>
                          <div className="text-[12px] text-text-3">
                            {pr.clientName} · {pr.code}
                          </div>
                        </td>
                        <td className="py-3.5 px-3">
                          <span className="inline-flex items-center h-6 px-2.5 rounded-pill text-[12px] font-medium capitalize bg-surface-3 text-text-2">
                            {pr.stage.replace(/_/g, " ")}
                          </span>
                        </td>
                        <td className="py-3.5 px-3 t-num text-text-2">
                          {pr.quoteSentAt ? fmtDate(pr.quoteSentAt) : "Not sent"}
                        </td>
                        {isFinance && (
                          <td className="py-3.5 pl-3 pr-6 t-num text-accent font-medium">
                            {pr.valueMinor !== undefined ? `${pr.currency} ${(pr.valueMinor / 100).toLocaleString()}` : "—"}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
