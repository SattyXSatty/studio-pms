"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader } from "@/components/PortalHeader";
import { MilestoneTemplatesPanel } from "@/components/MilestoneTemplatesPanel";
import { formatRoleName, formatStudioRoles } from "@/lib/policy/role-labels";
import { humanizeActivityVerb, humanizeObjectType } from "@/lib/policy/human-copy";

interface MeUser {
  id: string;
  name: string;
  email: string;
  side: string;
  studioRoles: string[];
  isPreview: boolean;
}

interface AdminUserRow {
  id: string;
  key: string;
  name: string;
  email: string;
  side: string;
  status: string;
  client_company_id: string | null;
  client_company_name: string | null;
  studio_roles: string[] | null;
  is_freelance: boolean | null;
  access_ends_on: string | null;
}

interface CapabilityRow {
  role: "design_head" | "artist";
  capability: "prospects.view_without_amounts" | "finals.download" | "team_load.view_all_artists";
  enabled: boolean;
}

interface InvitationRow {
  id: string;
  email: string;
  side: string;
  roles: string[];
  project_id: string | null;
  is_freelance?: boolean;
  access_ends_on?: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
  invited_by_name: string | null;
}

interface AuditEventRow {
  id: string;
  project_id: string | null;
  project_code?: string | null;
  project_name?: string | null;
  actor_name: string | null;
  target_name?: string | null;
  reassigned_to_name?: string | null;
  verb: string;
  object_type: string;
  object_id: string;
  visibility_scope: string;
  data?: Record<string, unknown> | null;
  created_at: string;
}

function summarizeAuditChange(ev: AuditEventRow): string {
  const parts: string[] = [];
  const d = ev.data || {};
  if (ev.target_name) {
    parts.push(`Target: ${ev.target_name}`);
  } else if (ev.project_code) {
    parts.push(`Project: ${ev.project_code}`);
  }
  if (Array.isArray(d.beforeRoles) && Array.isArray(d.afterRoles)) {
    parts.push(
      `Role: ${formatStudioRoles(d.beforeRoles as string[])} → ${formatStudioRoles(d.afterRoles as string[])}`
    );
  }
  if (d.beforeStatus && d.afterStatus) {
    parts.push(`Status: ${String(d.beforeStatus)} → ${String(d.afterStatus)}`);
  } else if (d.status && ev.object_type === "user") {
    parts.push(`Status: ${String(d.status)}`);
  }
  if (d.afterAccessEndsOn !== undefined) {
    const beforeEnd = d.beforeAccessEndsOn ? String(d.beforeAccessEndsOn) : "None";
    const afterEnd = d.afterAccessEndsOn ? String(d.afterAccessEndsOn) : "None";
    parts.push(`Access end date: ${beforeEnd} → ${afterEnd}`);
  } else if (d.accessEndsOn !== undefined && d.accessEndsOn !== null) {
    parts.push(`Access ends: ${String(d.accessEndsOn)}`);
  }
  if (ev.reassigned_to_name) {
    parts.push(`Reassigned to ${ev.reassigned_to_name}`);
  }
  if (d.capability && d.role !== undefined) {
    const beforeVal = d.beforeEnabled !== undefined ? (d.beforeEnabled ? "On" : "Off") : null;
    const afterVal = (d.afterEnabled ?? d.enabled) ? "On" : "Off";
    parts.push(
      `${formatRoleName(String(d.role))} · ${String(d.capability)}: ${beforeVal ? `${beforeVal} → ${afterVal}` : afterVal}`
    );
  }
  if (d.email && ev.object_type === "invitation") {
    parts.push(`Email: ${String(d.email)}`);
  }
  if (d.milestoneName) {
    const dateChange =
      d.beforePlannedEnd && d.afterPlannedEnd && d.beforePlannedEnd !== d.afterPlannedEnd
        ? `: ${String(d.beforePlannedEnd)} → ${String(d.afterPlannedEnd)}`
        : d.plannedEnd
          ? ` → ${String(d.plannedEnd)}`
          : d.beforeStatus && d.afterStatus && d.beforeStatus !== d.afterStatus
            ? `: ${String(d.beforeStatus)} → ${String(d.afterStatus)}`
            : "";
    const why = d.reason ? ` (${String(d.reason)})` : "";
    parts.push(`${String(d.milestoneName)}${dateChange}${why}`);
  }
  if (d.previousCode && d.code && d.previousCode !== d.code) {
    parts.push(`Code: ${String(d.previousCode)} → ${String(d.code)}`);
  }
  if (d.beforeStage && d.afterStage && d.beforeStage !== d.afterStage) {
    parts.push(`Stage: ${String(d.beforeStage)} → ${String(d.afterStage)}`);
  }
  if (d.filename) {
    parts.push(String(d.filename));
  }
  return parts.join(" · ");
}

interface PreviewLogRow {
  id: string;
  admin_name: string | null;
  target_name: string | null;
  started_at: string;
  ended_at: string | null;
}

interface OpenWorkSummary {
  latestMilestoneDate?: string;
  openMilestones: Array<{ id: string; name: string; status: string; project_code: string; project_name?: string; target_date?: string | null }>;
  openComments: Array<{ id: string; body: string; status: string; project_code: string }>;
  pendingApprovals: Array<{ id: string; kind: string; project_code: string }>;
  futureBookings: Array<{ id: string; booking_date: string; project_code: string }>;
  eligibleReassignees: Array<{ id: string; name: string; roles: string[]; is_freelance: boolean; access_ends_on: string | null }>;
}

const OPTIONAL_CAPABILITY_DESCRIPTIONS: Record<string, { title: string; detail: string }> = {
  "design_head:prospects.view_without_amounts": {
    title: "Design Head can view prospects (without amounts)",
    detail: "Allows Design Head to plan upcoming capacity on leads and quoted deals without seeing deal values or POs.",
  },
  "artist:finals.download": {
    title: "Artists can download final masters",
    detail: "Allows assigned artists to download final master files on their assigned projects.",
  },
  "artist:team_load.view_all_artists": {
    title: "Artists can see other artists' load",
    detail: "Off by default. When enabled, artists can view the studio weekly capacity summary alongside their own load.",
  },
};

function roleKeyOf(roles: string[] | null): string {
  if (!roles || roles.length === 0) return "artist";
  if (roles.includes("admin") && roles.includes("sales")) return "admin+sales";
  return roles[0];
}

function rolesFromKey(key: string): string[] {
  return key === "admin+sales" ? ["admin", "sales"] : [key];
}

function todayStudioIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export default function AdminSettingsPage() {
  const [me, setMe] = useState<MeUser | null>(null);
  const [tab, setTab] = useState<"people" | "invitations" | "templates" | "audit">("people");
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [capabilities, setCapabilities] = useState<CapabilityRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEventRow[]>([]);
  const [previewLogs, setPreviewLogs] = useState<PreviewLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // People inline edit states (updated in-place without full reload)
  const [editingRoleUserId, setEditingRoleUserId] = useState<string | null>(null);
  const [pendingRoleKey, setPendingRoleKey] = useState<string>("artist");
  const [roleOpenWork, setRoleOpenWork] = useState<OpenWorkSummary | null>(null);
  const [roleReassignToUserId, setRoleReassignToUserId] = useState<string>("");
  const [loadingRoleOpenWork, setLoadingRoleOpenWork] = useState(false);
  const [editingEndUserId, setEditingEndUserId] = useState<string | null>(null);
  const [pendingEndDate, setPendingEndDate] = useState<string>("");
  const [deactivatingUserId, setDeactivatingUserId] = useState<string | null>(null);
  const [reassignToUserId, setReassignToUserId] = useState<string>("");
  const [openWork, setOpenWork] = useState<OpenWorkSummary | null>(null);
  const [loadingOpenWork, setLoadingOpenWork] = useState(false);
  const [confirmRevokeInviteId, setConfirmRevokeInviteId] = useState<string | null>(null);

  async function refreshAuditLog() {
    const aRes = await fetch("/api/admin/audit-log?limit=40");
    if (aRes.ok) {
      const aData = await aRes.json();
      setAuditEvents(aData.events || []);
      setPreviewLogs(aData.previewLogs || []);
    }
  }

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState("artist");
  const [inviteFreelance, setInviteFreelance] = useState(false);
  const [inviteAccessEndsOn, setInviteAccessEndsOn] = useState("");
  const [inviting, setInviting] = useState(false);

  const todayMin = todayStudioIso();

  async function loadAll() {
    setLoading(true);
    setError(null);
    const meRes = await fetch("/api/me");
    if (meRes.status === 401) {
      window.location.href = "/login";
      return;
    }
    const meData = await meRes.json();
    setMe(meData.user);

    const roles: string[] = meData.user?.studioRoles || [];
    const isAdminUser = meData.user?.side === "studio" && roles.includes("admin");
    const isDesignHeadUser = meData.user?.side === "studio" && roles.includes("design_head");

    if (!isAdminUser && isDesignHeadUser) {
      setTab("templates");
      setLoading(false);
      return;
    }

    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("tab") === "templates") setTab("templates");
    }

    const [uRes, cRes, iRes, aRes] = await Promise.all([
      fetch("/api/admin/users"),
      fetch("/api/admin/capabilities"),
      fetch("/api/admin/invitations"),
      fetch("/api/admin/audit-log?limit=40"),
    ]);

    if (uRes.status === 404) {
      setError("Admin access is required to view Team and permissions.");
      setLoading(false);
      return;
    }

    if (uRes.ok) setUsers((await uRes.json()).users || []);
    if (cRes.ok) setCapabilities((await cRes.json()).capabilities || []);
    if (iRes.ok) setInvitations((await iRes.json()).invitations || []);
    if (aRes.ok) {
      const aData = await aRes.json();
      setAuditEvents(aData.events || []);
      setPreviewLogs(aData.previewLogs || []);
    }
    setLoading(false);
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handlePreviewAs(userId: string) {
    setNotice(null);
    setError(null);
    const res = await fetch(`/api/admin/preview-as/${encodeURIComponent(userId)}`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not start preview");
      return;
    }
    window.location.href = "/projects";
  }

  async function openRoleEditor(u: AdminUserRow) {
    setEditingRoleUserId(u.id);
    setPendingRoleKey(roleKeyOf(u.studio_roles));
    setRoleOpenWork(null);
    setRoleReassignToUserId("");
    const currentRoles = u.studio_roles || [];
    if (currentRoles.includes("artist") || currentRoles.includes("design_head")) {
      setLoadingRoleOpenWork(true);
      try {
        const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}/open-work`);
        if (res.ok) setRoleOpenWork(await res.json());
      } finally {
        setLoadingRoleOpenWork(false);
      }
    }
  }

  async function handleSaveRole(userId: string) {
    setError(null);
    setNotice(null);
    const nextRoles = rolesFromKey(pendingRoleKey);
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        roles: nextRoles,
        ...(roleReassignToUserId ? { reassignToUserId: roleReassignToUserId } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Failed to update role");
      return;
    }
    // Update changed row in place
    setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, studio_roles: nextRoles } : u)));
    setEditingRoleUserId(null);
    setRoleOpenWork(null);
    setRoleReassignToUserId("");
    setNotice("Role updated.");
    refreshAuditLog();
  }

  async function handleSaveEndDate(userId: string) {
    setError(null);
    setNotice(null);
    const nextDate = pendingEndDate || null;
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accessEndsOn: nextDate }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Failed to update freelancer end date");
      return;
    }
    // Update changed row in place
    setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, access_ends_on: nextDate } : u)));
    setEditingEndUserId(null);
    setNotice("Freelancer access end date updated.");
    refreshAuditLog();
  }

  async function openDeactivateDialog(u: AdminUserRow) {
    setDeactivatingUserId(u.id);
    setOpenWork(null);
    // No default reassignment selection — Admin must explicitly choose an eligible assignee
    setReassignToUserId("");
    setLoadingOpenWork(true);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}/open-work`);
      if (res.ok) {
        setOpenWork(await res.json());
      }
    } finally {
      setLoadingOpenWork(false);
    }
  }

  async function handleDeactivate(u: AdminUserRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status: "deactivated",
        ...(u.side === "studio" && reassignToUserId ? { reassignToUserId } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Failed to deactivate user");
      return;
    }
    // Update changed row in place
    setUsers((prev) => prev.map((row) => (row.id === u.id ? { ...row, status: "deactivated" } : row)));
    setDeactivatingUserId(null);
    setOpenWork(null);
    setReassignToUserId("");
    const r = data.reassigned;
    setNotice(
      r && (r.projects > 0 || r.milestones > 0 || r.bookings > 0 || r.comments > 0)
        ? `User deactivated and open work reassigned (${r.projects} projects, ${r.milestones} milestones, ${r.comments} comments, ${r.bookings} bookings).`
        : `${u.name} deactivated and sessions revoked.`
    );
    refreshAuditLog();
  }

  async function handleToggleCapability(cap: CapabilityRow) {
    setNotice(null);
    setError(null);
    const res = await fetch("/api/admin/capabilities", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: cap.role, capability: cap.capability, enabled: !cap.enabled }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Failed to update capability");
      return;
    }
    setCapabilities((prev) =>
      prev.map((c) =>
        c.role === cap.role && c.capability === cap.capability ? { ...c, enabled: !cap.enabled } : c
      )
    );
    setNotice("Capability setting updated.");
    refreshAuditLog();
  }

  async function handleSendInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviting(true);
    setError(null);
    setNotice(null);
    const roles = rolesFromKey(inviteRole);
    const res = await fetch("/api/admin/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: inviteEmail,
        name: inviteName || undefined,
        side: "studio",
        roles,
        isFreelance: inviteFreelance,
        accessEndsOn: inviteFreelance ? inviteAccessEndsOn || null : null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setInviting(false);
    if (!res.ok) {
      setError(data.error || "Could not send invitation");
      return;
    }
    const created = data.invitation;
    setInvitations((prev) => [
      {
        id: created.id,
        email: created.email,
        side: created.side,
        roles: created.roles,
        project_id: created.projectId ?? null,
        is_freelance: created.isFreelance,
        access_ends_on: created.accessEndsOn,
        expires_at: created.expiresAt,
        accepted_at: null,
        revoked_at: null,
        created_at: new Date().toISOString(),
        invited_by_name: me?.name ?? null,
      },
      ...prev,
    ]);
    setInviteEmail("");
    setInviteName("");
    setInviteFreelance(false);
    setInviteAccessEndsOn("");
    setNotice(`Invitation sent to ${created.email} (expires in 7 days).`);
    refreshAuditLog();
  }

  async function handleInviteAction(inviteId: string, action: "revoke" | "resend") {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/admin/invitations/${encodeURIComponent(inviteId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || `Failed to ${action} invitation`);
      return;
    }
    setInvitations((prev) =>
      prev.map((inv) => {
        if (inv.id !== inviteId) return inv;
        return action === "revoke"
          ? { ...inv, revoked_at: data.revokedAt || new Date().toISOString() }
          : { ...inv, revoked_at: null, expires_at: data.expiresAt || inv.expires_at };
      })
    );
    if (action === "revoke") setConfirmRevokeInviteId(null);
    setNotice(action === "revoke" ? "Invitation revoked." : "Invitation resent with a fresh 7-day link.");
    refreshAuditLog();
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const studioUsers = users.filter((u) => u.side === "studio");
  const activeStudioUsers = studioUsers.filter((u) => u.status === "active");
  const clientUsers = users.filter((u) => u.side === "client");
  const pendingInviteByEmail = new Map(
    invitations
      .filter((i) => !i.accepted_at && !i.revoked_at)
      .map((i) => [i.email.toLowerCase(), i])
  );

  return (
    <div className="min-h-screen bg-[#0a0a0b] text-[#f5f5f5]">
      <PreviewBanner isPreview={me?.isPreview} userName={me?.name} />
      <PortalHeader user={me} />

      <main className="mx-auto max-w-[1280px] px-4 py-8 md:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#ff6b2b]">
              Settings · Studio Administration
            </div>
            <h1 className="mt-1 font-display text-[28px] font-semibold tracking-[-0.02em]">
              Team and permissions
            </h1>
            <p className="mt-1 text-[13px] text-[#a1a1a8]">
              Fixed role rules, optional studio capabilities, invitations, read-only preview, and audit log.
            </p>
          </div>
          <Link
            href="/projects"
            className="rounded-full border border-white/[0.14] px-4 py-2 text-[13px] text-[#f5f5f5] hover:bg-[#1a1a1e]"
          >
            Back to projects
          </Link>
        </div>

        {/* Sub-tabs */}
        <div className="mb-6 flex flex-wrap gap-6 border-b border-white/[0.08] text-[13px]">
          {(
            me?.studioRoles?.includes("admin")
              ? ([
                  ["people", `People (${users.length})`],
                  ["invitations", `Invitations (${invitations.length})`],
                  ["templates", "Milestone templates"],
                  ["audit", `Audit log (${auditEvents.length})`],
                ] as const)
              : ([["templates", "Milestone templates"]] as const)
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`border-b-2 pb-3 font-medium transition ${
                tab === key
                  ? "border-[#ff6b2b] text-[#f5f5f5]"
                  : "border-transparent text-[#737378] hover:text-[#a1a1a8]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-[rgba(239,68,68,0.3)] bg-[rgba(239,68,68,0.1)] px-4 py-3 text-[13px] text-[#fca5a5]">
            {error}
          </div>
        )}
        {notice && (
          <div className="mb-4 rounded-xl border border-[rgba(34,197,94,0.3)] bg-[rgba(34,197,94,0.1)] px-4 py-3 text-[13px] text-[#86efac]">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="py-12 text-[14px] text-[#737378]">Loading settings…</div>
        ) : tab === "templates" ? (
          <MilestoneTemplatesPanel isPreview={me?.isPreview} />
        ) : tab === "people" ? (
          <div className="space-y-6">
            {/* Optional studio capabilities */}
            <section className="rounded-2xl border border-white/[0.08] bg-[#121214] p-5">
              <div className="mb-4">
                <h2 className="font-display text-[17px] font-semibold">Optional studio capabilities</h2>
                <p className="mt-0.5 text-[12px] text-[#737378]">
                  Hard security boundaries (money isolation, client privacy, Admin + Sales pairing) cannot be weakened.
                </p>
              </div>
              <div className="divide-y divide-white/[0.06]">
                {capabilities.map((cap) => {
                  const key = `${cap.role}:${cap.capability}`;
                  const meta = OPTIONAL_CAPABILITY_DESCRIPTIONS[key] || {
                    title: `${formatRoleName(cap.role)} · ${cap.capability}`,
                    detail: "",
                  };
                  return (
                    <div key={key} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
                      <div>
                        <div className="text-[14px] font-medium text-[#f5f5f5]">{meta.title}</div>
                        {meta.detail && <div className="mt-0.5 text-[12px] text-[#737378]">{meta.detail}</div>}
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cap.enabled}
                        onClick={() => handleToggleCapability(cap)}
                        disabled={me?.isPreview}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                          cap.enabled
                            ? "border-[#ff6b2b] bg-[#ff6b2b]"
                            : "border-white/[0.16] bg-[#1a1a1e]"
                        } disabled:opacity-50`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                            cap.enabled ? "translate-x-6" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Studio members */}
            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121214]">
              <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
                <h2 className="font-display text-[17px] font-semibold">Studio team ({studioUsers.length})</h2>
                <span className="text-[12px] text-[#737378]">Single role or Admin + Sales only</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-white/[0.06] text-[11px] uppercase tracking-[0.06em] text-[#737378]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Person</th>
                      <th className="px-4 py-3 font-medium">Role</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Freelance / Expiry</th>
                      <th className="px-5 py-3 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {studioUsers.map((u) => {
                      const pendingInv = pendingInviteByEmail.get(u.email.toLowerCase());
                      return (
                        <tr key={u.id} className="hover:bg-[#1a1a1e]/60 align-top">
                          <td className="px-5 py-3.5">
                            <div className="font-medium text-[#f5f5f5]">{u.name}</div>
                            <div className="text-[12px] text-[#737378]">{u.email}</div>
                          </td>
                          <td className="px-4 py-3.5 text-[#a1a1a8]">
                            {editingRoleUserId === u.id ? (() => {
                              const nextRoles = rolesFromKey(pendingRoleKey);
                              const leavesProduction =
                                ((u.studio_roles || []).includes("artist") ||
                                  (u.studio_roles || []).includes("design_head")) &&
                                !nextRoles.includes("artist") &&
                                !nextRoles.includes("design_head");
                              const hasOpenMs = (roleOpenWork?.openMilestones.length ?? 0) > 0;
                              const needsReassign = leavesProduction && hasOpenMs;
                              return (
                                <div className="space-y-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <select
                                      value={pendingRoleKey}
                                      onChange={(e) => setPendingRoleKey(e.target.value)}
                                      className="rounded-lg border border-white/[0.16] bg-[#0a0a0b] px-2.5 py-1 text-[12px] text-[#f5f5f5]"
                                    >
                                      <option value="artist">Artist</option>
                                      <option value="design_head">Design Head</option>
                                      <option value="sales">Sales / Accounts</option>
                                      <option value="admin">Admin</option>
                                      <option value="admin+sales">Admin + Sales / Accounts</option>
                                    </select>
                                    <button
                                      type="button"
                                      disabled={loadingRoleOpenWork || (needsReassign && !roleReassignToUserId)}
                                      onClick={() => handleSaveRole(u.id)}
                                      className="rounded-full bg-[#ff6b2b] px-2.5 py-1 text-[11px] font-semibold text-[#0a0a0b] disabled:opacity-40"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingRoleUserId(null);
                                        setRoleOpenWork(null);
                                        setRoleReassignToUserId("");
                                      }}
                                      className="text-[11px] text-[#737378] hover:text-[#f5f5f5]"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                  {needsReassign && (
                                    <div className="rounded-lg border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] p-2.5 space-y-1.5 text-[11.5px]">
                                      <div className="text-[#fcd34d] font-medium">
                                        Reassign {roleOpenWork?.openMilestones.length} open milestone(s) before changing role:
                                      </div>
                                      <select
                                        value={roleReassignToUserId}
                                        onChange={(e) => setRoleReassignToUserId(e.target.value)}
                                        className="w-full rounded-lg border border-white/[0.16] bg-[#0a0a0b] px-2 py-1 text-[12px] text-[#f5f5f5]"
                                      >
                                        <option value="">Select active Artist or Design Head…</option>
                                        {(roleOpenWork?.eligibleReassignees || []).map((cand) => (
                                          <option key={cand.id} value={cand.id}>
                                            {cand.name} ({formatStudioRoles(cand.roles)})
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )}
                                </div>
                              );
                            })() : (
                              formatStudioRoles(u.studio_roles)
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                u.status === "active"
                                  ? "bg-[rgba(34,197,94,0.12)] text-[#86efac]"
                                  : u.status === "invited"
                                    ? "bg-[rgba(245,158,11,0.12)] text-[#fcd34d]"
                                    : "bg-white/[0.06] text-[#a1a1a8]"
                              }`}
                            >
                              {u.status.replace(/_/g, " ")}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-[#a1a1a8]">
                            {editingEndUserId === u.id ? (
                              <div className="flex items-center gap-2">
                                <input
                                  type="date"
                                  min={todayMin}
                                  value={pendingEndDate}
                                  onChange={(e) => setPendingEndDate(e.target.value)}
                                  className="rounded-lg border border-white/[0.16] bg-[#0a0a0b] px-2 py-1 text-[12px] text-[#f5f5f5]"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEndDate(u.id)}
                                  className="rounded-full bg-[#ff6b2b] px-2.5 py-1 text-[11px] font-semibold text-[#0a0a0b]"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingEndUserId(null)}
                                  className="text-[11px] text-[#737378] hover:text-[#f5f5f5]"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : u.is_freelance ? (
                              `Freelance · ends ${u.access_ends_on || "—"}`
                            ) : (
                              "Permanent"
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            {u.id !== me?.id && !me?.isPreview && (
                              <div className="flex flex-wrap justify-end gap-2">
                                {u.status === "active" && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openRoleEditor(u)}
                                      className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-white/30"
                                    >
                                      Change role
                                    </button>
                                    {u.is_freelance && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingEndUserId(u.id);
                                          setPendingEndDate(u.access_ends_on || todayMin);
                                        }}
                                        className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-white/30"
                                      >
                                        Edit end date
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handlePreviewAs(u.id)}
                                      className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#f5f5f5] hover:border-[#ff6b2b] hover:text-[#ff6b2b]"
                                    >
                                      Preview as
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openDeactivateDialog(u)}
                                      className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5] hover:bg-[rgba(239,68,68,0.12)]"
                                    >
                                      Deactivate
                                    </button>
                                  </>
                                )}
                                {u.status === "invited" && (
                                  <>
                                    {u.is_freelance && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingEndUserId(u.id);
                                          setPendingEndDate(u.access_ends_on || todayMin);
                                        }}
                                        className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-white/30"
                                      >
                                        Edit end date
                                      </button>
                                    )}
                                    {pendingInv && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => handleInviteAction(pendingInv.id, "resend")}
                                          className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-[#ff6b2b]"
                                        >
                                          Resend invite
                                        </button>
                                        {confirmRevokeInviteId === pendingInv.id ? (
                                          <span className="inline-flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              onClick={() => handleInviteAction(pendingInv.id, "revoke")}
                                              className="rounded-full bg-[#ef4444] px-2.5 py-1 text-[11px] font-semibold text-white"
                                            >
                                              Confirm revoke
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setConfirmRevokeInviteId(null)}
                                              className="text-[11px] text-[#a1a1a8]"
                                            >
                                              Cancel
                                            </button>
                                          </span>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmRevokeInviteId(pendingInv.id)}
                                            className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5]"
                                          >
                                            Revoke invite
                                          </button>
                                        )}
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => openDeactivateDialog(u)}
                                      className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5] hover:bg-[rgba(239,68,68,0.12)]"
                                    >
                                      Deactivate
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                            {deactivatingUserId === u.id && (() => {
                              const hasOpenMilestones = (openWork?.openMilestones.length ?? 0) > 0;
                              const groupedByProject = new Map<string, { projectName: string; items: Array<{ name: string; target_date?: string | null }> }>();
                              for (const m of openWork?.openMilestones ?? []) {
                                const cur = groupedByProject.get(m.project_code) ?? {
                                  projectName: m.project_name || m.project_code,
                                  items: [],
                                };
                                cur.items.push({ name: m.name, target_date: m.target_date });
                                groupedByProject.set(m.project_code, cur);
                              }
                              const eligible = openWork?.eligibleReassignees ?? [];
                              const confirmDisabled = loadingOpenWork || (hasOpenMilestones && !reassignToUserId);
                              return (
                                <div className="mt-3 rounded-xl border border-[rgba(239,68,68,0.3)] bg-[#1a1112] p-3 text-left space-y-2.5">
                                  <div className="text-[12px] font-medium text-[#fca5a5]">
                                    Deactivate {u.name} & reassign open work
                                  </div>
                                  {loadingOpenWork ? (
                                    <div className="text-[11.5px] text-[#a1a1a8]">Checking open work…</div>
                                  ) : openWork ? (
                                    <div className="space-y-1.5 text-[11.5px] text-[#d4d4d8]">
                                      <div>
                                        <strong className="text-[#f5f5f5]">Open milestones ({openWork.openMilestones.length}):</strong>
                                        {groupedByProject.size > 0 ? (
                                          <ul className="mt-1 space-y-1 pl-3 list-disc text-[#d4d4d8]">
                                            {Array.from(groupedByProject.entries()).map(([code, grp]) => (
                                              <li key={code}>
                                                <span className="font-medium text-[#f5f5f5]">{code}</span> ({grp.projectName}):{" "}
                                                {grp.items
                                                  .map((it) => (it.target_date ? `${it.name} (${it.target_date})` : it.name))
                                                  .join(", ")}
                                              </li>
                                            ))}
                                          </ul>
                                        ) : (
                                          " None"
                                        )}
                                      </div>
                                      <div>
                                        <strong className="text-[#f5f5f5]">Open comments ({openWork.openComments.length}):</strong>{" "}
                                        {openWork.openComments.length > 0
                                          ? openWork.openComments.map((c) => `${c.project_code}`).join(", ")
                                          : "None"}
                                      </div>
                                      <div>
                                        <strong className="text-[#f5f5f5]">Pending approvals ({openWork.pendingApprovals.length}):</strong>{" "}
                                        {openWork.pendingApprovals.length > 0
                                          ? openWork.pendingApprovals.map((a) => `${a.project_code} (${a.kind})`).join(", ")
                                          : "None"}
                                      </div>
                                      <div>
                                        <strong className="text-[#f5f5f5]">Future bookings ({openWork.futureBookings.length})</strong>
                                      </div>
                                    </div>
                                  ) : null}
                                  <div className="flex flex-wrap items-center gap-2">
                                    <select
                                      value={reassignToUserId}
                                      onChange={(e) => setReassignToUserId(e.target.value)}
                                      className="rounded-lg border border-white/[0.16] bg-[#0a0a0b] px-2.5 py-1 text-[12px] text-[#f5f5f5]"
                                    >
                                      <option value="">
                                        {hasOpenMilestones
                                          ? "Select active Artist or Design Head…"
                                          : "Optional: reassign to Artist or Design Head…"}
                                      </option>
                                      {eligible.map((cand) => (
                                        <option key={cand.id} value={cand.id}>
                                          {cand.name} ({formatStudioRoles(cand.roles)}
                                          {cand.is_freelance && cand.access_ends_on ? ` · until ${cand.access_ends_on}` : ""})
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      disabled={confirmDisabled}
                                      onClick={() => handleDeactivate(u)}
                                      className="rounded-full bg-[#ef4444] px-3 py-1 text-[11.5px] font-semibold text-white disabled:opacity-40"
                                    >
                                      Confirm deactivate
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setDeactivatingUserId(null);
                                        setOpenWork(null);
                                      }}
                                      className="text-[11.5px] text-[#a1a1a8]"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Client contacts */}
            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121214]">
              <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
                <h2 className="font-display text-[17px] font-semibold">Client portal users ({clientUsers.length})</h2>
                <span className="text-[12px] text-[#737378]">Strictly project-scoped membership</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-white/[0.06] text-[11px] uppercase tracking-[0.06em] text-[#737378]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Person</th>
                      <th className="px-4 py-3 font-medium">Company</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {clientUsers.map((u) => {
                      const pendingInv = pendingInviteByEmail.get(u.email.toLowerCase());
                      return (
                        <tr key={u.id} className="hover:bg-[#1a1a1e]/60 align-top">
                          <td className="px-5 py-3.5">
                            <div className="font-medium text-[#f5f5f5]">{u.name}</div>
                            <div className="text-[12px] text-[#737378]">{u.email}</div>
                          </td>
                          <td className="px-4 py-3.5 text-[#a1a1a8]">{u.client_company_name || "—"}</td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                u.status === "active"
                                  ? "bg-[rgba(34,197,94,0.12)] text-[#86efac]"
                                  : u.status === "invited"
                                    ? "bg-[rgba(245,158,11,0.12)] text-[#fcd34d]"
                                    : "bg-white/[0.06] text-[#a1a1a8]"
                              }`}
                            >
                              {u.status.replace(/_/g, " ")}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            {!me?.isPreview && (
                              <div className="flex flex-wrap justify-end gap-2">
                                {u.status === "active" && (
                                  <button
                                    type="button"
                                    onClick={() => handlePreviewAs(u.id)}
                                    className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#f5f5f5] hover:border-[#ff6b2b] hover:text-[#ff6b2b]"
                                  >
                                    Preview as
                                  </button>
                                )}
                                {u.status === "invited" && pendingInv && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleInviteAction(pendingInv.id, "resend")}
                                      className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-[#ff6b2b]"
                                    >
                                      Resend invite
                                    </button>
                                    {confirmRevokeInviteId === pendingInv.id ? (
                                      <span className="inline-flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => handleInviteAction(pendingInv.id, "revoke")}
                                          className="rounded-full bg-[#ef4444] px-2.5 py-1 text-[11px] font-semibold text-white"
                                        >
                                          Confirm revoke
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmRevokeInviteId(null)}
                                          className="text-[11px] text-[#a1a1a8]"
                                        >
                                          Cancel
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRevokeInviteId(pendingInv.id)}
                                        className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5]"
                                      >
                                        Revoke invite
                                      </button>
                                    )}
                                  </>
                                )}
                                {u.status === "not_invited" && (
                                  <span className="inline-flex items-center rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-[11.5px] text-[#a1a1a8]">
                                    Invited at kickoff
                                  </span>
                                )}
                                {u.status !== "deactivated" && (
                                  <button
                                    type="button"
                                    onClick={() => openDeactivateDialog(u)}
                                    className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5] hover:bg-[rgba(239,68,68,0.12)]"
                                  >
                                    Deactivate
                                  </button>
                                )}
                              </div>
                            )}
                            {deactivatingUserId === u.id && (
                              <div className="mt-3 rounded-xl border border-[rgba(239,68,68,0.3)] bg-[#1a1112] p-3 text-left space-y-2">
                                <div className="text-[12px] font-medium text-[#fca5a5]">
                                  Deactivate client user {u.name}
                                </div>
                                {openWork && (
                                  <div className="text-[11.5px] text-[#d4d4d8]">
                                    Pending approvals: {openWork.pendingApprovals.length} · Active project access will be revoked immediately.
                                  </div>
                                )}
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleDeactivate(u)}
                                    className="rounded-full bg-[#ef4444] px-3 py-1 text-[11.5px] font-semibold text-white"
                                  >
                                    Confirm deactivate
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDeactivatingUserId(null);
                                      setOpenWork(null);
                                    }}
                                    className="text-[11.5px] text-[#a1a1a8]"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : tab === "invitations" ? (
          <div className="space-y-6">
            <form
              onSubmit={handleSendInvite}
              className="rounded-2xl border border-white/[0.08] bg-[#121214] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-[17px] font-semibold">Invite studio team member</h2>
                <span className="text-[12px] text-[#737378]">Invitations expire in 7 days</span>
              </div>
              <div className="grid gap-3 md:grid-cols-4">
                <input
                  type="text"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="Full name"
                  className="rounded-xl border border-white/[0.12] bg-[#0a0a0b] px-3.5 py-2.5 text-[13px] text-[#f5f5f5]"
                />
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="name@xperienz.studio"
                  className="rounded-xl border border-white/[0.12] bg-[#0a0a0b] px-3.5 py-2.5 text-[13px] text-[#f5f5f5]"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value)}
                  className="rounded-xl border border-white/[0.12] bg-[#0a0a0b] px-3.5 py-2.5 text-[13px] text-[#f5f5f5]"
                >
                  <option value="artist">Artist</option>
                  <option value="design_head">Design Head</option>
                  <option value="sales">Sales / Accounts</option>
                  <option value="admin">Admin</option>
                  <option value="admin+sales">Admin + Sales / Accounts</option>
                </select>
                <button
                  type="submit"
                  disabled={inviting || me?.isPreview}
                  className="rounded-full bg-[#ff6b2b] px-4 py-2.5 text-[13px] font-semibold text-[#0a0a0b] hover:bg-[#ff7f45] disabled:opacity-50"
                >
                  {inviting ? "Sending..." : "Send invitation"}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[13px] text-[#a1a1a8]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={inviteFreelance}
                    onChange={(e) => setInviteFreelance(e.target.checked)}
                    className="h-4 w-4 rounded border-white/20 bg-[#0a0a0b]"
                  />
                  <span>Freelance contractor (time-boxed access)</span>
                </label>
                {inviteFreelance && (
                  <label className="inline-flex items-center gap-2">
                    <span className="text-[12px] text-[#737378]">Access end date</span>
                    <input
                      type="date"
                      required
                      min={todayMin}
                      value={inviteAccessEndsOn}
                      onChange={(e) => setInviteAccessEndsOn(e.target.value)}
                      className="rounded-lg border border-white/[0.12] bg-[#0a0a0b] px-3 py-1.5 text-[12.5px] text-[#f5f5f5]"
                    />
                  </label>
                )}
              </div>
            </form>

            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121214]">
              <div className="border-b border-white/[0.08] px-5 py-4">
                <h2 className="font-display text-[17px] font-semibold">Recent invitations</h2>
              </div>
              {invitations.length === 0 ? (
                <div className="p-6 text-[13px] text-[#737378]">No invitations recorded yet.</div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {invitations.map((inv) => {
                    const isPending = !inv.accepted_at && !inv.revoked_at;
                    return (
                      <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-[13px]">
                        <div>
                          <div className="font-medium text-[#f5f5f5]">{inv.email}</div>
                          <div className="text-[12px] text-[#737378]">
                            {inv.roles.map(formatRoleName).join(" + ")}
                            {inv.project_id ? ` · Project ${inv.project_id}` : " · Studio"}
                            {inv.is_freelance ? ` · Freelance (ends ${inv.access_ends_on || "—"})` : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-right text-[12px] text-[#a1a1a8]">
                            <div>{inv.accepted_at ? "Accepted" : inv.revoked_at ? "Revoked" : "Pending"}</div>
                            <div className="text-[11px] text-[#737378]">
                              Expires {inv.expires_at ? inv.expires_at.slice(0, 10) : "in 7 days"}
                            </div>
                          </div>
                          {isPending && !me?.isPreview && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleInviteAction(inv.id, "resend")}
                                className="rounded-full border border-white/[0.14] px-2.5 py-1 text-[11.5px] text-[#d4d4d8] hover:border-[#ff6b2b]"
                              >
                                Resend
                              </button>
                              {confirmRevokeInviteId === inv.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleInviteAction(inv.id, "revoke")}
                                    className="rounded-full bg-[#ef4444] px-2.5 py-1 text-[11px] font-semibold text-white"
                                  >
                                    Confirm revoke
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRevokeInviteId(null)}
                                    className="text-[11px] text-[#a1a1a8]"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevokeInviteId(inv.id)}
                                  className="rounded-full border border-[rgba(239,68,68,0.35)] px-2.5 py-1 text-[11.5px] text-[#fca5a5]"
                                >
                                  Revoke
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="space-y-6">
            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121214]">
              <div className="border-b border-white/[0.08] px-5 py-4">
                <h2 className="font-display text-[17px] font-semibold">Preview-as sessions</h2>
              </div>
              {previewLogs.length === 0 ? (
                <div className="p-6 text-[13px] text-[#737378]">No preview sessions logged yet.</div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {previewLogs.map((pl) => (
                    <div key={pl.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[13px]">
                      <div>
                        <span className="font-medium text-[#f5f5f5]">{pl.admin_name || "Admin"}</span>{" "}
                        <span className="text-[#737378]">previewed as</span>{" "}
                        <span className="font-medium text-[#ff6b2b]">{pl.target_name || "User"}</span>
                      </div>
                      <div className="text-[12px] text-[#737378]">
                        {new Date(pl.started_at).toLocaleString()} {pl.ended_at ? "· Ended" : "· Active"}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121214]">
              <div className="border-b border-white/[0.08] px-5 py-4">
                <h2 className="font-display text-[17px] font-semibold">Activity audit log</h2>
              </div>
              <div className="divide-y divide-white/[0.06]">
                {auditEvents.map((ev) => {
                  const changeDetail = summarizeAuditChange(ev);
                  return (
                    <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[13px]">
                      <div>
                        <span className="font-medium text-[#f5f5f5]">{humanizeActivityVerb(ev.verb)}</span>
                        <span className="mx-2 text-[#737378]">·</span>
                        <span className="text-[#a1a1a8]">
                          by {ev.actor_name || "System"}
                          {changeDetail ? ` · ${changeDetail}` : ` (${humanizeObjectType(ev.object_type)})`}
                        </span>
                      </div>
                      <div className="text-[12px] text-[#737378]">
                        {ev.visibility_scope === "client" || ev.visibility_scope === "client_safe" ? "Client visible" : "Studio only"} ·{" "}
                        {new Date(ev.created_at).toLocaleString()}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
