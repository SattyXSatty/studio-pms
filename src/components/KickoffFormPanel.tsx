"use client";

import { useEffect, useState } from "react";
import { addWorkingDays } from "@/lib/calendar/working-days";
import { computeParallelGroupDays, groupMilestonesByParallelism } from "@/lib/scheduler/engine";

export interface KickoffStudioMember {
  id: string;
  name: string;
  email: string;
  roles: string[];
  isFreelance: boolean;
  accessEndsOn: string | null;
  bookedMinutes: number;
  capacityMinutes: number;
  bookedDays: number;
  overbooked: boolean;
}

interface CompanyContact {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  designation: string | null;
  tags: string[];
  status: string;
}

interface CustomMilestoneRow {
  uid: string;
  name: string;
  kind: "client_input" | "client_review" | "internal" | "delivery";
  plannedDays: number;
  completionRule: "client" | "studio" | "both";
  ownerId: string;
  parallelWithPrev: boolean;
  deliverableKind: "video" | "stills" | "3d";
}

interface TemplateOption {
  id: string;
  name: string;
  isDefault: boolean;
  items: Array<{
    id: string;
    ordinal: number;
    name: string;
    kind: "client_input" | "client_review" | "internal" | "delivery";
    plannedDays: number;
    completionRule: "client" | "studio" | "both";
    parallelWithPrev: boolean;
    deliverableKind: "video" | "stills" | "3d";
  }>;
}

function todayStudioIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return m && d ? `${MONTHS[m - 1]} ${d}` : iso;
}

export function KickoffFormPanel({
  projectId,
  clientCompanyId,
  clientCompanyName,
  contractDays,
  projectType,
  studioTeam,
  onAccepted,
}: {
  projectId: string;
  clientCompanyId: string;
  clientCompanyName: string;
  contractDays: number;
  projectType?: string;
  studioTeam: KickoffStudioMember[];
  onAccepted: () => Promise<void>;
}) {
  const [selectedArtistIds, setSelectedArtistIds] = useState<string[]>([]);
  const [bookingHoursByArtist, setBookingHoursByArtist] = useState<Record<string, number>>({});

  // Templates & customizable milestone list
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("tpl_default_cgi_film");
  const [milestones, setMilestones] = useState<CustomMilestoneRow[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Company contacts (ONLY this company's active contacts!)
  const [contacts, setContacts] = useState<CompanyContact[]>([]);
  const [ownerContactId, setOwnerContactId] = useState("");
  const [showOtherOwnerContacts, setShowOtherOwnerContacts] = useState(false);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [backupContactId, setBackupContactId] = useState("");

  // Inline "+ Add contact" on kickoff
  const [showAddContact, setShowAddContact] = useState(false);
  const [newCtName, setNewCtName] = useState("");
  const [newCtEmail, setNewCtEmail] = useState("");
  const [newCtPhone, setNewCtPhone] = useState("");
  const [newCtDesignation, setNewCtDesignation] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  function applyTemplate(tpl: TemplateOption) {
    setSelectedTemplateId(tpl.id);
    setMilestones(
      tpl.items.map((it, idx) => ({
        uid: `ms_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        name: it.name,
        kind: it.kind,
        plannedDays: it.plannedDays,
        completionRule: it.completionRule,
        ownerId: "",
        parallelWithPrev: idx === 0 ? false : it.parallelWithPrev,
        deliverableKind: it.deliverableKind,
      }))
    );
  }

  async function loadContacts() {
    if (!clientCompanyId) return;
    const res = await fetch(`/api/clients/${encodeURIComponent(clientCompanyId)}/contacts?status=active`);
    if (res.ok) {
      const data = await res.json();
      setContacts(data.contacts || []);
    }
  }

  useEffect(() => {
    async function init() {
      const [tRes] = await Promise.all([fetch("/api/milestone-templates"), loadContacts()]);
      if (tRes.ok) {
        const tData = await tRes.json();
        const list: TemplateOption[] = tData.templates || [];
        setTemplates(list);
        const preferredId =
          projectType === "stills"
            ? "tpl_key_visuals"
            : projectType === "3d"
              ? "tpl_3d_model"
              : "tpl_default_cgi_film";
        const def = list.find((t) => t.id === preferredId) || list.find((t) => t.isDefault) || list[0];
        if (def) applyTemplate(def);
      }
    }
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientCompanyId]);

  function updateMilestone(idx: number, patch: Partial<CustomMilestoneRow>) {
    setMilestones((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  }

  function addMilestoneBeforeFinal() {
    setMilestones((prev) => {
      if (prev.length < 2) return prev;
      const last = prev[prev.length - 1];
      const next: CustomMilestoneRow = {
        uid: `ms_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: "Additional review",
        kind: "client_review",
        plannedDays: 2,
        completionRule: "client",
        ownerId: "",
        parallelWithPrev: false,
        deliverableKind: last.deliverableKind,
      };
      return [...prev.slice(0, prev.length - 1), next, last];
    });
  }

  function removeMilestone(idx: number) {
    if (idx === 0 || idx === milestones.length - 1) return;
    setMilestones((prev) => prev.filter((_, i) => i !== idx));
  }

  function moveMilestone(fromIdx: number, toIdx: number) {
    if (fromIdx <= 0 || fromIdx >= milestones.length - 1) return;
    if (toIdx <= 0 || toIdx >= milestones.length - 1) return;
    if (fromIdx === toIdx) return;
    setMilestones((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  }

  async function handleAddContactInline() {
    setErr(null);
    if (!newCtName.trim() || !newCtEmail.trim()) {
      setErr("Enter both name and work email for the new contact.");
      return;
    }
    const res = await fetch(`/api/clients/${encodeURIComponent(clientCompanyId)}/contacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: newCtName.trim(),
        email: newCtEmail.trim(),
        phone: newCtPhone.trim() || null,
        designation: newCtDesignation.trim() || null,
        tags: ["client_owner"],
        projectId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErr(data.error || "Could not add contact.");
      return;
    }
    await loadContacts();
    setOwnerContactId(data.contact.id);
    setNewCtName("");
    setNewCtEmail("");
    setNewCtPhone("");
    setNewCtDesignation("");
    setShowAddContact(false);
    setMsg(`Added ${data.contact.fullName} to ${clientCompanyName}.`);
  }

  // Live timeline preview calculation
  const groups = groupMilestonesByParallelism(
    milestones.map((m) => ({
      id: m.uid,
      plannedDays: m.plannedDays,
      parallelWithPrev: m.parallelWithPrev,
      status: "not_started",
    }))
  );
  const totalPlannedDays = computeParallelGroupDays(groups.map((g) => g.map((x) => x.plannedDays)));
  const todayIst = todayStudioIso();
  const previewDeliveryDate = addWorkingDays(todayIst, totalPlannedDays);
  const contractTargetDate = addWorkingDays(todayIst, contractDays);
  const exceedsContract = totalPlannedDays > contractDays;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);

    const ownerContact = contacts.find((c) => c.id === ownerContactId);
    if (!ownerContact) {
      setErr("Please select a Client Owner from this company's contacts (or click + Add contact).");
      return;
    }
    if (milestones.length < 2) {
      setErr("Project needs at least Brief lock and Final delivery milestones.");
      return;
    }

    const clientInvites: Array<{
      contactId: string;
      email: string;
      name: string;
      role: "client_owner" | "client_reviewer";
      isBackupApprover?: boolean;
    }> = [
      {
        contactId: ownerContact.id,
        email: ownerContact.email,
        name: ownerContact.fullName,
        role: "client_owner",
      },
    ];

    for (const rId of reviewerIds) {
      if (rId === ownerContact.id) continue;
      const rc = contacts.find((c) => c.id === rId);
      if (!rc) continue;
      clientInvites.push({
        contactId: rc.id,
        email: rc.email,
        name: rc.fullName,
        role: "client_reviewer",
        isBackupApprover: backupContactId === rc.id,
      });
    }

    const bookings = selectedArtistIds
      .map((artistUserId) => ({
        artistUserId,
        bookingDate: todayIst,
        minutes: Math.round((bookingHoursByArtist[artistUserId] ?? 8) * 60),
      }))
      .filter((b) => b.minutes >= 30);

    setSubmitting(true);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        templateId: selectedTemplateId,
        artistUserIds: selectedArtistIds,
        bookings,
        clientInvites,
        customMilestones: milestones.map((m, idx) => ({
          name: m.name.trim(),
          kind: m.kind,
          plannedDays: m.plannedDays,
          completionRule: m.completionRule,
          ownerId: m.ownerId || null,
          parallelWithPrev: idx === 0 ? false : m.parallelWithPrev,
          deliverableKind: m.deliverableKind,
        })),
      }),
    });
    const out = await res.json().catch(() => ({}));
    setSubmitting(false);
    if (!res.ok) {
      setErr(out.error || "Could not complete kickoff.");
      return;
    }
    setMsg("Project accepted, custom milestones created, and project-scoped invitations sent.");
    await onAccepted();
  }

  const ownerTaggedContacts = contacts.filter((c) => c.tags.includes("client_owner"));
  const otherContacts = contacts.filter((c) => !c.tags.includes("client_owner"));
  const eligibleReviewers = contacts.filter((c) => c.id !== ownerContactId);

  return (
    <form onSubmit={handleSubmit} className="rounded-card bg-surface-1 border border-accent p-6 space-y-6">
      <div>
        <p className="t-eyebrow">READY TO KICK OFF</p>
        <h2 className="mt-1 t-section">Accept project, customize milestones &amp; invite client team</h2>
        <p className="t-meta mt-0.5">
          Assign artists, tailor the milestone schedule, and pick the Client Owner from {clientCompanyName}&apos;s contacts.
        </p>
      </div>

      {err && (
        <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
          {err}
        </div>
      )}
      {msg && (
        <div role="status" className="rounded-input bg-success-soft px-4 py-2.5 text-sm text-success">
          {msg}
        </div>
      )}

      {/* 1. Production team picker */}
      <div className="space-y-2.5">
        <h3 className="text-sm font-medium text-text-strong">1. Production team &amp; weekly capacity</h3>
        {studioTeam.length === 0 ? (
          <p className="text-xs text-text-3">Loading available team…</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {studioTeam.map((member) => {
              const checked = selectedArtistIds.includes(member.id);
              const addHours = bookingHoursByArtist[member.id] ?? 8;
              const projectedTotal = member.bookedMinutes + (checked ? Math.round(addHours * 60) : 0);
              const willOverbook = projectedTotal > member.capacityMinutes;
              return (
                <div
                  key={member.id}
                  className={`rounded-input border p-3 flex flex-wrap items-center justify-between gap-2 ${
                    checked ? "border-accent bg-accent/[0.06]" : "border-border bg-surface-2"
                  }`}
                >
                  <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedArtistIds((prev) => [...prev, member.id]);
                        else setSelectedArtistIds((prev) => prev.filter((id) => id !== member.id));
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-text-strong truncate">{member.name}</span>
                      <span className="block text-xs text-text-3">
                        {member.roles.includes("design_head") ? "Design Head" : "Artist"}
                        {member.isFreelance && member.accessEndsOn ? ` · ends ${member.accessEndsOn}` : ""} ·{" "}
                        {member.bookedDays}/6 days booked
                      </span>
                    </span>
                  </label>
                  <div className="flex items-center gap-2">
                    {checked && (
                      <label className="flex items-center gap-1.5 text-xs text-text-2">
                        <input
                          type="number"
                          min={1}
                          max={16}
                          step={1}
                          value={addHours}
                          onChange={(e) =>
                            setBookingHoursByArtist((prev) => ({
                              ...prev,
                              [member.id]: Math.max(1, Math.min(16, Number(e.target.value) || 8)),
                            }))
                          }
                          aria-label={`Booking hours for ${member.name}`}
                          className="w-16 rounded-input bg-bg border border-border px-2 py-1 text-xs text-text t-num"
                        />
                        <span>hrs</span>
                      </label>
                    )}
                    {willOverbook && (
                      <span className="rounded-pill bg-warning-soft text-warning px-2 py-0.5 text-[11px] font-medium">
                        Overbooked
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Template selector + editable milestones + live timeline preview */}
      <div className="space-y-3 pt-2 border-t border-border">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-text-strong">2. Milestone plan &amp; live timeline preview</h3>
            <p className="text-xs text-text-3">
              Pick a template and customize steps (drag rows or use arrows to reorder). Brief lock stays first and Final delivery stays last.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Milestone template"
              value={selectedTemplateId}
              onChange={(e) => {
                const tpl = templates.find((t) => t.id === e.target.value);
                if (tpl) applyTemplate(tpl);
              }}
              className="rounded-input bg-surface-2 border border-border px-3 py-1.5 text-xs text-text"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.items.length} steps)
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={addMilestoneBeforeFinal}
              className="h-8 px-3 rounded-pill border border-border-strong text-xs font-display text-text-strong hover:border-accent"
            >
              + Add milestone
            </button>
          </div>
        </div>

        {/* Live preview summary bar */}
        <div
          className={`rounded-input border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
            exceedsContract
              ? "border-warning/50 bg-warning-soft text-warning"
              : "border-border bg-surface-2 text-text-2"
          }`}
        >
          <div className="space-y-0.5">
            <div className="font-medium text-sm">
              Planned duration: <span className="t-num">{totalPlannedDays}</span> working days (contracted:{" "}
              <span className="t-num">{contractDays}</span> days)
            </div>
            {exceedsContract && (
              <div>
                Warning: This plan exceeds the contracted {contractDays} working days by{" "}
                {totalPlannedDays - contractDays} day{totalPlannedDays - contractDays === 1 ? "" : "s"}. You can still
                proceed — Sales will see an overrun warning on the project.
              </div>
            )}
          </div>
          <div className="text-right t-num">
            <div className="font-semibold text-text-strong">Est. finish: {fmtDate(previewDeliveryDate)}</div>
            <div className="text-text-3">Contract target: {fmtDate(contractTargetDate)}</div>
          </div>
        </div>

        <div className="space-y-2">
          {milestones.map((m, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === milestones.length - 1;
            const isAnchor = isFirst || isLast;
            return (
              <div
                key={m.uid}
                draggable={!isAnchor}
                onDragStart={() => !isAnchor && setDragIdx(idx)}
                onDragOver={(e) => {
                  if (!isAnchor) e.preventDefault();
                }}
                onDrop={() => {
                  if (dragIdx !== null && !isAnchor) moveMilestone(dragIdx, idx);
                  setDragIdx(null);
                }}
                className="rounded-input border border-border bg-surface-2 p-2.5 grid grid-cols-1 md:grid-cols-12 gap-2 items-center text-xs"
              >
                <div className="md:col-span-3 flex items-center gap-1.5">
                  <span className="text-text-3 w-5 text-center t-num cursor-grab" title={isAnchor ? "Anchor milestone" : "Drag to reorder"}>
                    {idx + 1}
                  </span>
                  <input
                    value={m.name}
                    onChange={(e) => updateMilestone(idx, { name: e.target.value })}
                    required
                    aria-label={`Milestone ${idx + 1} name`}
                    className="flex-1 min-w-0 rounded-input bg-bg border border-border px-2 py-1 text-text"
                  />
                </div>
                <div className="md:col-span-1">
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={m.plannedDays}
                    onChange={(e) => updateMilestone(idx, { plannedDays: Math.max(0, Number(e.target.value) || 0) })}
                    aria-label={`Working days for ${m.name}`}
                    className="w-full rounded-input bg-bg border border-border px-2 py-1 text-text t-num"
                  />
                </div>
                <div className="md:col-span-2">
                  <select
                    value={m.completionRule}
                    onChange={(e) =>
                      updateMilestone(idx, { completionRule: e.target.value as "client" | "studio" | "both" })
                    }
                    className="w-full rounded-input bg-bg border border-border px-2 py-1 text-text"
                  >
                    <option value="client">Client sign-off</option>
                    <option value="studio">Studio sign-off</option>
                    <option value="both">Both sign-off</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <select
                    value={m.ownerId}
                    onChange={(e) => updateMilestone(idx, { ownerId: e.target.value })}
                    className="w-full rounded-input bg-bg border border-border px-2 py-1 text-text"
                  >
                    <option value="">Auto owner</option>
                    {studioTeam.map((tm) => (
                      <option key={tm.id} value={tm.id}>
                        {tm.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-1">
                  <select
                    value={m.deliverableKind}
                    onChange={(e) =>
                      updateMilestone(idx, { deliverableKind: e.target.value as "video" | "stills" | "3d" })
                    }
                    className="w-full rounded-input bg-bg border border-border px-1.5 py-1 text-text"
                  >
                    <option value="video">Video</option>
                    <option value="stills">Stills</option>
                    <option value="3d">3D</option>
                  </select>
                </div>
                <div className="md:col-span-1">
                  {!isFirst && (
                    <label className="inline-flex items-center gap-1 text-[11px] text-text-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={m.parallelWithPrev}
                        onChange={(e) => updateMilestone(idx, { parallelWithPrev: e.target.checked })}
                      />
                      <span>Parallel</span>
                    </label>
                  )}
                </div>
                <div className="md:col-span-2 flex items-center justify-end gap-1">
                  {!isAnchor ? (
                    <>
                      <button
                        type="button"
                        disabled={idx <= 1}
                        onClick={() => moveMilestone(idx, idx - 1)}
                        aria-label="Move up"
                        className="rounded border border-border px-1.5 py-0.5 text-text-2 disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={idx >= milestones.length - 2}
                        onClick={() => moveMilestone(idx, idx + 1)}
                        aria-label="Move down"
                        className="rounded border border-border px-1.5 py-0.5 text-text-2 disabled:opacity-30"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => removeMilestone(idx)}
                        className="rounded border border-danger/40 px-2 py-0.5 text-danger"
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <span className="text-[11px] text-text-3">{isFirst ? "Start anchor" : "End anchor"}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Client Owner & Reviewers invitation (strictly scoped to this project's company contacts!) */}
      <div className="space-y-3 pt-2 border-t border-border">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-sm font-medium text-text-strong">
              3. Client Owner invitation ({clientCompanyName})
            </h3>
            <p className="text-xs text-text-3">
              Only active contacts at {clientCompanyName} can be invited to this project.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddContact((v) => !v)}
            className="text-xs font-medium text-accent hover:text-accent-hover"
          >
            {showAddContact ? "Cancel new contact" : "+ Add contact"}
          </button>
        </div>

        <select
          aria-label="Client Owner contact"
          value={ownerContactId}
          onChange={(e) => {
            const nextOwner = e.target.value;
            setOwnerContactId(nextOwner);
            setReviewerIds((prev) => prev.filter((id) => id !== nextOwner));
            if (backupContactId === nextOwner) setBackupContactId("");
          }}
          className="w-full rounded-input bg-surface-2 border border-border px-3 py-2.5 text-sm text-text"
        >
          <option value="">Select Client Owner from {clientCompanyName}…</option>
          {ownerTaggedContacts.map((ct) => (
            <option key={ct.id} value={ct.id}>
              {ct.fullName} · {ct.email}
              {ct.designation ? ` · ${ct.designation}` : ""}
            </option>
          ))}
          {showOtherOwnerContacts && otherContacts.length > 0 && (
            <optgroup label="Other contacts">
              {otherContacts.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  {ct.fullName} · {ct.email}
                  {ct.designation ? ` · ${ct.designation}` : ""}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        {otherContacts.length > 0 && (
          <button
            type="button"
            onClick={() => setShowOtherOwnerContacts((v) => !v)}
            className="text-xs text-text-3 hover:text-text-strong"
          >
            {showOtherOwnerContacts
              ? `Hide other contacts (${otherContacts.length})`
              : `Show other contacts (${otherContacts.length})`}
          </button>
        )}

        {showAddContact && (
          <div className="rounded-input bg-surface-2 border border-border p-3.5 space-y-2.5">
            <div className="text-xs font-medium text-text-strong">Add contact to {clientCompanyName}</div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <input
                value={newCtName}
                onChange={(e) => setNewCtName(e.target.value)}
                placeholder="Full name *"
                className="rounded-input bg-bg border border-border px-2.5 py-2 text-xs text-text"
              />
              <input
                type="email"
                value={newCtEmail}
                onChange={(e) => setNewCtEmail(e.target.value)}
                placeholder="Work email *"
                className="rounded-input bg-bg border border-border px-2.5 py-2 text-xs text-text"
              />
              <input
                value={newCtPhone}
                onChange={(e) => setNewCtPhone(e.target.value)}
                placeholder="Phone (optional)"
                className="rounded-input bg-bg border border-border px-2.5 py-2 text-xs text-text"
              />
              <input
                value={newCtDesignation}
                onChange={(e) => setNewCtDesignation(e.target.value)}
                placeholder="Designation (optional)"
                className="rounded-input bg-bg border border-border px-2.5 py-2 text-xs text-text"
              />
            </div>
            <button
              type="button"
              onClick={handleAddContactInline}
              className="h-8 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
            >
              Add contact &amp; select as Owner
            </button>
          </div>
        )}

        {/* Optional Reviewers & single Backup Approver from the same company */}
        {eligibleReviewers.length > 0 && (
          <div className="rounded-input bg-surface-2/60 border border-border p-3.5 space-y-2">
            <div className="text-xs font-medium text-text-2">Optional client reviewers &amp; backup approver</div>
            <div className="space-y-1.5">
              {eligibleReviewers.map((ct) => {
                const isRev = reviewerIds.includes(ct.id);
                const isBackup = backupContactId === ct.id;
                return (
                  <div key={ct.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isRev}
                        onChange={(e) => {
                          if (e.target.checked) setReviewerIds((prev) => [...prev, ct.id]);
                          else {
                            setReviewerIds((prev) => prev.filter((id) => id !== ct.id));
                            if (backupContactId === ct.id) setBackupContactId("");
                          }
                        }}
                      />
                      <span className="text-text-strong">{ct.fullName}</span>
                      <span className="text-text-3">· {ct.email}</span>
                    </label>
                    {isRev && (
                      <label className="inline-flex items-center gap-1.5 text-client cursor-pointer">
                        <input
                          type="radio"
                          name="kickoff_backup_approver"
                          checked={isBackup}
                          onChange={() => setBackupContactId(ct.id)}
                        />
                        <span>Backup approver</span>
                      </label>
                    )}
                  </div>
                );
              })}
              {backupContactId && (
                <button
                  type="button"
                  onClick={() => setBackupContactId("")}
                  className="text-[11px] text-text-3 hover:text-text"
                >
                  Clear backup approver
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold px-5 py-2.5 min-h-[44px] disabled:opacity-50"
      >
        {submitting ? "Starting kickoff…" : "Accept & Send Project-Scoped Invites"}
      </button>
    </form>
  );
}
