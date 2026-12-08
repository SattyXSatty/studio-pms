"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { TimelineGraph, type TimelineGraphProps } from "@/components/TimelineGraph";
import { KickoffFormPanel } from "@/components/KickoffFormPanel";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader } from "@/components/PortalHeader";
import {
  formatMinorMoney,
  humanizeActivityVerb,
  humanizeCode,
  humanizeMilestoneStatus,
  humanizeStage,
} from "@/lib/policy/human-copy";

interface ProjectDetailPayload {
  project: Record<string, unknown>;
  milestones: Array<{
    id: string;
    name: string;
    ordinal?: number;
    status: string;
    planned_days?: number;
    completion_rule?: string;
    planned_start?: string | null;
    planned_end: string | null;
    actual_end?: string | null;
    projected_end?: string | null;
    owner_id?: string | null;
    owner_name?: string | null;
  }>;
  threads: Array<{
    id: string;
    kind: string;
    messages: Array<{ id: string; body: string; authorName: string; createdAt?: string }>;
  }>;
  versions: Array<{
    id: string;
    milestone_id?: string;
    milestone_name?: string | null;
    deliverable_kind?: string;
    number: number | null;
    visibility: string;
    proxy_status: string;
    duration_seconds?: number | null;
    filename?: string | null;
    size_bytes?: number | null;
    assets?: Array<{ id: string; ordinal: number; filename: string; mime: string; previewUrl: string }>;
    rendition_job_id?: string | null;
    error_message?: string | null;
    created_at?: string;
    uploader_name?: string | null;
    approved_at?: string | null;
    approved_by_name?: string | null;
  }>;
  comments?: Array<{ id: string; status: string; body: string }>;
  files?: Array<{
    id: string;
    section: string;
    category?: string;
    visibility?: string;
    filename: string;
    size_bytes: number;
    created_at?: string;
    uploader_name?: string | null;
  }>;
  dealNotes?: Array<{ id: string; body: string; created_at?: string; author_name?: string | null }>;
  invoices?: Array<{
    id: string;
    number: string;
    label: string;
    obligation_id?: string | null;
    total_minor: number;
    subtotal_minor?: number;
    tax_minor?: number;
    paid_minor?: number;
    tds_minor?: number;
    currency: string;
    issue_date?: string | null;
    due_date?: string | null;
    status: string;
  }>;
  obligations?: Array<{
    id: string;
    label: string;
    percent: number;
    principal_minor: number;
    currency: string;
    trigger: string;
    status: string;
  }>;
  changeRequests: Array<{
    id: string;
    type?: string;
    description: string;
    status: string;
    amountMinor?: number | null;
    currency?: string;
    daysImpact?: number;
  }>;
  extraRoundsGranted?: number;
  activity?: Array<{
    id: string;
    verb: string;
    object_type: string;
    actor_name?: string | null;
    created_at: string;
    data?: Record<string, unknown>;
  }>;
}

interface BriefStatePayload {
  checklist: Array<{ id: string; item_key: string; label: string; required: boolean; completed: boolean }>;
  approvals: Array<{ id: string; status: string; terms_snapshot: Record<string, unknown> }>;
  snapshots: Array<{ id: string; revision: number; accepted_on: string; contract_days: number }>;
  deliverables?: Array<{ id: string; description: string; kind: string; aspect_ratio: string | null }>;
  advanceGate?: { allowed: boolean; reason: string };
}

interface StudioTeamMember {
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

interface UserInfo {
  id: string;
  name: string;
  email: string;
  side: "studio" | "client";
  studioRoles: string[];
  isPreview?: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return m && d ? `${MONTHS[m - 1]} ${d}` : iso;
}

function todayStudioIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusPillClass(status: string): string {
  switch (status) {
    case "done":
      return "bg-success-soft text-success";
    case "changes_requested":
    case "in_progress":
      return "bg-accent-soft text-accent-hover";
    case "with_client":
      return "bg-client-soft text-client";
    default:
      return "border border-white/15 text-text-2";
  }
}

export default function ProjectWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [me, setMe] = useState<UserInfo | null>(null);
  const [data, setData] = useState<ProjectDetailPayload | null>(null);
  const [brief, setBrief] = useState<BriefStatePayload | null>(null);
  const [timeline, setTimeline] = useState<TimelineGraphProps | null>(null);
  const [studioTeam, setStudioTeam] = useState<StudioTeamMember[]>([]);
  const [activeTab, setActiveTab] = useState<"overview" | "files" | "messages" | "billing">("overview");
  const [notFound, setNotFound] = useState(false);

  // Kickoff state (NO hardcoded prefill; bookings entered in hours)
  const [selectedArtistIds, setSelectedArtistIds] = useState<string[]>([]);
  const [bookingHoursByArtist, setBookingHoursByArtist] = useState<Record<string, number>>({});
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [kickoffMsg, setKickoffMsg] = useState<string | null>(null);
  const [kickoffErr, setKickoffErr] = useState<string | null>(null);

  // Prospect edit state
  const [editingProspect, setEditingProspect] = useState(false);
  const [prospectName, setProspectName] = useState("");
  const [prospectValue, setProspectValue] = useState("");
  const [prospectCurrency, setProspectCurrency] = useState<"INR" | "USD">("INR");
  const [prospectQuoteDate, setProspectQuoteDate] = useState("");
  const [prospectPo, setProspectPo] = useState("");
  const [prospectMsg, setProspectMsg] = useState<string | null>(null);
  const [prospectErr, setProspectErr] = useState<string | null>(null);

  // Brief lock state
  const [briefMsg, setBriefMsg] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");

  // Milestone inline edit, add, delete, reorder state
  const [editingMsId, setEditingMsId] = useState<string | null>(null);
  const [msEditName, setMsEditName] = useState("");
  const [msEditDays, setMsEditDays] = useState("2");
  const [msEditDate, setMsEditDate] = useState("");
  const [msEditReason, setMsEditReason] = useState("");
  const [showAddMs, setShowAddMs] = useState(false);
  const [newMsName, setNewMsName] = useState("");
  const [newMsDays, setNewMsDays] = useState("2");
  const [newMsRule, setNewMsRule] = useState<"client" | "studio" | "both">("client");
  const [newMsKind, setNewMsKind] = useState<"video" | "stills" | "3d">("video");
  const [newMsReason, setNewMsReason] = useState("");
  const [deletingMsId, setDeletingMsId] = useState<string | null>(null);
  const [deleteMsReason, setDeleteMsReason] = useState("");
  const [reorderReason, setReorderReason] = useState("");
  const [msStatusMsg, setMsStatusMsg] = useState<string | null>(null);
  const [msErrorMsg, setMsErrorMsg] = useState<string | null>(null);

  // Version & file upload state
  const versionFileInputRef = useRef<HTMLInputElement | null>(null);
  const projectFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadMsId, setUploadMsId] = useState("");
  const [uploadVersionFiles, setUploadVersionFiles] = useState<File[]>([]);
  const [uploadFileObj, setUploadFileObj] = useState<File | null>(null);
  const [uploadFileCategory, setUploadFileCategory] = useState<"brief" | "references" | "assets">("references");
  const [uploadFileVisibility, setUploadFileVisibility] = useState<"client" | "studio">("client");
  const [filesMsg, setFilesMsg] = useState<string | null>(null);
  const [filesErr, setFilesErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [retryingVersionId, setRetryingVersionId] = useState<string | null>(null);

  // Messages & deal notes composer state
  const [threadDrafts, setThreadDrafts] = useState<Record<string, string>>({});
  const [dealNoteDraft, setDealNoteDraft] = useState("");
  const [msgNotice, setMsgNotice] = useState<string | null>(null);
  const [msgErr, setMsgErr] = useState<string | null>(null);

  // Billing forms state
  const [invNumber, setInvNumber] = useState("");
  const [invLabel, setInvLabel] = useState("");
  const [invObligationId, setInvObligationId] = useState("");
  const [invSubtotal, setInvSubtotal] = useState("");
  const [invTax, setInvTax] = useState("0");
  const [invIssueDate, setInvIssueDate] = useState(todayStudioIso());
  const [invDueDate, setInvDueDate] = useState(todayStudioIso());
  const [payingInvId, setPayingInvId] = useState<string | null>(null);
  const [payCash, setPayCash] = useState("");
  const [payTds, setPayTds] = useState("0");
  const [payDate, setPayDate] = useState(todayStudioIso());
  const [payMode, setPayMode] = useState("NEFT");
  const [payRef, setPayRef] = useState("");
  const [crType, setCrType] = useState<"extra_round" | "out_of_scope" | "timeline">("extra_round");
  const [crDesc, setCrDesc] = useState("");
  const [crDays, setCrDays] = useState("0");
  const [crAmount, setCrAmount] = useState("");
  const [pricingCrId, setPricingCrId] = useState<string | null>(null);
  const [confirmingCrId, setConfirmingCrId] = useState<string | null>(null);
  const [priceCrAmount, setPriceCrAmount] = useState("");
  const [priceCrDays, setPriceCrDays] = useState("0");
  const [billingMsg, setBillingMsg] = useState<string | null>(null);
  const [billingErr, setBillingErr] = useState<string | null>(null);

  async function loadProject() {
    const [meRes, res] = await Promise.all([
      fetch("/api/me"),
      fetch(`/api/projects/${encodeURIComponent(params.id)}`),
    ]);
    if (res.status === 401 || meRes.status === 401) {
      router.push(`/login?returnTo=${encodeURIComponent(`/projects/${params.id}`)}`);
      return;
    }
    if (res.status === 404) {
      setNotFound(true);
      return;
    }
    let meUser: UserInfo | null = null;
    if (meRes.ok) {
      const m = await meRes.json();
      meUser = m.user;
      setMe(meUser);
    }
    const projData: ProjectDetailPayload = await res.json();
    setData(projData);

    const stage = String(projData.project.stage || "");
    const isProspect = ["lead", "quoted", "lost"].includes(stage);

    // Sync prospect edit fields
    setProspectName(String(projData.project.name || ""));
    setProspectValue(
      projData.project.valueMinor !== undefined && projData.project.valueMinor !== null
        ? String(Number(projData.project.valueMinor) / 100)
        : ""
    );
    setProspectCurrency((projData.project.currency as "INR" | "USD") || "INR");
    setProspectQuoteDate(projData.project.quoteSentAt ? String(projData.project.quoteSentAt).slice(0, 10) : "");
    setProspectPo(projData.project.poNumber ? String(projData.project.poNumber) : "");

    if (!isProspect) {
      const [bRes, tRes] = await Promise.all([
        fetch(`/api/projects/${encodeURIComponent(params.id)}/brief`),
        fetch(`/api/projects/${encodeURIComponent(params.id)}/timeline`),
      ]);
      if (bRes.ok) setBrief(await bRes.json());
      if (tRes.ok) {
        const tl: TimelineGraphProps = await tRes.json();
        setTimeline(tl);
        if (!uploadMsId && tl.milestones.length > 0) {
          const active =
            tl.milestones.find((m) => ["in_progress", "changes_requested", "with_client"].includes(m.status)) ||
            tl.milestones[0];
          setUploadMsId(active.id);
        }
      }
    }

    const roles = meUser?.studioRoles || [];
    if (meUser?.side === "studio" && (roles.includes("admin") || roles.includes("design_head"))) {
      const teamRes = await fetch("/api/studio/team");
      if (teamRes.ok) {
        const td = await teamRes.json();
        setStudioTeam(td.members || td.team || []);
      }
    }
  }

  useEffect(() => {
    loadProject();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id, router]);

  async function handleToggleChecklist(itemKey: string, completed: boolean) {
    await fetch(`/api/projects/${encodeURIComponent(params.id)}/brief`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemKey, completed }),
    });
    await loadProject();
  }

  async function handleRaiseBriefLock() {
    setBriefMsg(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/brief`, { method: "POST" });
    const out = await res.json();
    setBriefMsg(res.ok ? "Brief lock card sent to Client Owner." : out.error || "Could not raise brief lock.");
    await loadProject();
  }

  async function handleConfirmBriefLock(approvalId: string) {
    setBriefMsg(null);
    const res = await fetch(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    const out = await res.json();
    setBriefMsg(
      res.ok
        ? `Brief locked! Delivery clock started — baseline due ${out.project?.originalDueDate}.`
        : out.error || "Could not confirm brief lock."
    );
    await loadProject();
  }

  async function handleAdvanceOverride() {
    if (!overrideReason.trim()) return;
    setBriefMsg(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/overrides`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "advance", reason: overrideReason.trim() }),
    });
    const out = await res.json();
    setBriefMsg(res.ok ? "Audited advance override recorded (unblocks brief lock only)." : out.error || "Override denied.");
    setOverrideReason("");
    await loadProject();
  }

  async function handleAcceptKickoff(e: React.FormEvent) {
    e.preventDefault();
    setKickoffMsg(null);
    setKickoffErr(null);
    if (!ownerName.trim() || !ownerEmail.trim()) {
      setKickoffErr("Please enter the Client Owner's name and email address.");
      return;
    }
    const todayIst = todayStudioIso();
    const bookings = selectedArtistIds
      .map((artistUserId) => ({
        artistUserId,
        bookingDate: todayIst,
        minutes: Math.round((bookingHoursByArtist[artistUserId] ?? 8) * 60),
      }))
      .filter((b) => b.minutes >= 30);

    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        artistUserIds: selectedArtistIds,
        bookings,
        clientInvites: [{ email: ownerEmail.trim(), name: ownerName.trim(), role: "client_owner" }],
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setKickoffErr(out.error || "Could not accept project. Check the Client Owner email and team selection.");
      return;
    }
    setKickoffMsg("Project accepted, milestones created, and project-scoped invitation sent.");
    setOwnerName("");
    setOwnerEmail("");
    setSelectedArtistIds([]);
    await loadProject();
  }

  async function handleProspectPatch(payload: Record<string, unknown>, successText: string) {
    setProspectMsg(null);
    setProspectErr(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setProspectErr(out.error || "Could not update prospect.");
      return;
    }
    setProspectMsg(successText);
    setEditingProspect(false);
    if (out.project?.code && out.project.code !== params.id) {
      router.replace(`/projects/${encodeURIComponent(out.project.code)}`);
      return;
    }
    await loadProject();
  }

  async function handleMarkMilestoneDone(msId: string) {
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    const res = await fetch(`/api/milestones/${encodeURIComponent(msId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not mark milestone done.");
      return;
    }
    setMsStatusMsg("Milestone marked done.");
    await loadProject();
  }

  async function handleSaveMilestoneEdits(msId: string, briefLocked: boolean) {
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    if (briefLocked && !msEditReason.trim()) {
      setMsErrorMsg("A reason is required when changing milestones after the brief is locked.");
      return;
    }
    const payload: Record<string, unknown> = {
      name: msEditName.trim() || undefined,
      plannedDays: Math.max(0, parseInt(msEditDays || "0", 10) || 0),
    };
    if (msEditDate) {
      payload.plannedEnd = msEditDate;
      payload.projectedEnd = msEditDate;
    }
    if (msEditReason.trim()) {
      payload.reason = msEditReason.trim();
    }
    const res = await fetch(`/api/milestones/${encodeURIComponent(msId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not update milestone.");
      return;
    }
    setEditingMsId(null);
    setMsEditName("");
    setMsEditDate("");
    setMsEditReason("");
    setMsStatusMsg(
      out.timelineChangeRequest
        ? `Milestone updated. Pending timeline change request (+${out.timelineChangeRequest.daysImpact}d) raised for Client Owner.`
        : "Milestone updated and logged."
    );
    await loadProject();
  }

  async function handleAddMilestone(e: React.FormEvent, briefLocked: boolean) {
    e.preventDefault();
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    if (!newMsName.trim()) {
      setMsErrorMsg("Milestone name is required.");
      return;
    }
    if (briefLocked && !newMsReason.trim()) {
      setMsErrorMsg("A reason is required when adding a milestone after brief lock.");
      return;
    }
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/milestones`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newMsName.trim(),
        kind: newMsRule === "studio" ? "internal" : "client_review",
        plannedDays: Math.max(0, parseInt(newMsDays || "2", 10) || 0),
        completionRule: newMsRule,
        deliverableKind: newMsKind,
        ...(newMsReason.trim() ? { reason: newMsReason.trim() } : {}),
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not add milestone.");
      return;
    }
    setShowAddMs(false);
    setNewMsName("");
    setNewMsDays("2");
    setNewMsReason("");
    setMsStatusMsg(
      out.timelineChangeRequest
        ? `Milestone added. Pending timeline change request (+${out.timelineChangeRequest.daysImpact}d) raised for Client Owner.`
        : "Milestone added."
    );
    await loadProject();
  }

  async function handleDeleteMilestone(msId: string, briefLocked: boolean) {
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    if (briefLocked && !deleteMsReason.trim()) {
      setMsErrorMsg("A reason is required when removing a milestone after brief lock.");
      return;
    }
    const res = await fetch(`/api/milestones/${encodeURIComponent(msId)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(deleteMsReason.trim() ? { reason: deleteMsReason.trim() } : {}),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not remove milestone.");
      return;
    }
    setDeletingMsId(null);
    setDeleteMsReason("");
    setMsStatusMsg("Milestone removed.");
    await loadProject();
  }

  async function handleReorderMilestone(idx: number, delta: -1 | 1, briefLocked: boolean) {
    const list = timeline?.milestones || [];
    const nextIdx = idx + delta;
    if (idx <= 0 || idx >= list.length - 1 || nextIdx <= 0 || nextIdx >= list.length - 1) return;
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    if (briefLocked && !reorderReason.trim()) {
      setMsErrorMsg("Enter a reorder reason above the table before reordering milestones after brief lock.");
      return;
    }
    const copy = list.map((m) => m.id);
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/milestones/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderedIds: copy,
        ...(reorderReason.trim() ? { reason: reorderReason.trim() } : {}),
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not reorder milestones.");
      return;
    }
    setReorderReason("");
    setMsStatusMsg("Milestone order updated.");
    await loadProject();
  }

  async function handleReassignMilestoneOwner(msId: string, ownerId: string) {
    if (!ownerId) return;
    setMsStatusMsg(null);
    setMsErrorMsg(null);
    const res = await fetch(`/api/milestones/${encodeURIComponent(msId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerId }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsErrorMsg(out.error || "Could not reassign milestone owner.");
      return;
    }
    setMsStatusMsg("Milestone owner reassigned.");
    await loadProject();
  }

  async function handleUploadVersion(e: React.FormEvent) {
    e.preventDefault();
    setFilesMsg(null);
    setFilesErr(null);
    if (!uploadMsId) {
      setFilesErr("Select a milestone first.");
      return;
    }
    if (uploadVersionFiles.length === 0 || uploadVersionFiles.some((f) => f.size <= 0)) {
      setFilesErr("Please choose at least one non-empty file to upload.");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      if (uploadVersionFiles.length === 1) {
        fd.append("file", uploadVersionFiles[0]);
      } else {
        for (const f of uploadVersionFiles) {
          fd.append("files", f);
        }
      }
      const res = await fetch(`/api/milestones/${encodeURIComponent(uploadMsId)}/versions`, {
        method: "POST",
        body: fd,
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFilesErr(out.error || "Could not upload version.");
        return;
      }
      setUploadVersionFiles([]);
      if (versionFileInputRef.current) versionFileInputRef.current.value = "";
      setFilesMsg(`Uploaded ${out.version?.filename || "files"} — processing watermarked preview…`);
      await loadProject();

      if (out.renditionJobId) {
        const procRes = await fetch(`/api/renditions/${encodeURIComponent(out.renditionJobId)}/process`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const procData = await procRes.json().catch(() => ({}));
        if (procRes.ok) {
          setFilesErr(null);
          setFilesMsg(
            `V${procData.versionNumber ?? ""} preview is ready for internal review. Share with client when ready.`
          );
        } else {
          setFilesMsg(null);
          setFilesErr(procData.error || "This file couldn't be processed — upload an MP4 or MOV (H.264)");
        }
        await loadProject();
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleRetryVersion(versionId: string, jobId: string) {
    setFilesMsg(null);
    setFilesErr(null);
    setRetryingVersionId(versionId);
    try {
      const procRes = await fetch(`/api/renditions/${encodeURIComponent(jobId)}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const procData = await procRes.json().catch(() => ({}));
      if (procRes.ok) {
        setFilesMsg(`V${procData.versionNumber ?? ""} proxy is ready for internal review.`);
      } else {
        setFilesErr(procData.error || "This file couldn't be processed — upload an MP4 or MOV (H.264)");
      }
      await loadProject();
    } finally {
      setRetryingVersionId(null);
    }
  }

  async function handleRemoveFailedVersion(versionId: string) {
    setFilesMsg(null);
    setFilesErr(null);
    const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}`, { method: "DELETE" });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setFilesErr(out.error || "Could not remove failed version.");
      return;
    }
    setFilesMsg("Failed upload removed.");
    await loadProject();
  }

  async function handleUploadProjectFile(e: React.FormEvent) {
    e.preventDefault();
    setFilesMsg(null);
    setFilesErr(null);
    if (!uploadFileObj) {
      setFilesErr("Please choose a file to upload.");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", uploadFileObj);
      fd.append("category", uploadFileCategory);
      fd.append("visibility", me?.side === "client" ? "client" : uploadFileVisibility);
      const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/files`, {
        method: "POST",
        body: fd,
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFilesErr(out.error || "Could not upload file.");
        return;
      }
      setUploadFileObj(null);
      if (projectFileInputRef.current) projectFileInputRef.current.value = "";
      setFilesMsg(`Uploaded ${out.file?.filename || "file"}.`);
      await loadProject();
    } finally {
      setUploading(false);
    }
  }

  async function handlePostThreadMessage(threadId: string) {
    const body = (threadDrafts[threadId] || "").trim();
    if (!body) return;
    setMsgNotice(null);
    setMsgErr(null);
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsgErr(out.error || "Could not post message.");
      return;
    }
    setThreadDrafts((prev) => ({ ...prev, [threadId]: "" }));
    setMsgNotice("Message posted.");
    await loadProject();
  }

  async function handlePostDealNote(e: React.FormEvent) {
    e.preventDefault();
    if (!dealNoteDraft.trim()) return;
    setMsgNotice(null);
    setMsgErr(null);
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/deal-notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: dealNoteDraft.trim() }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsgErr(out.error || "Could not add deal note.");
      return;
    }
    setDealNoteDraft("");
    setMsgNotice("Deal note saved.");
    await loadProject();
  }

  async function handleRecordInvoice(e: React.FormEvent, projectCurrency: string) {
    e.preventDefault();
    setBillingMsg(null);
    setBillingErr(null);
    const subVal = Number(invSubtotal);
    const taxVal = Number(invTax || "0");
    if (!invNumber.trim() || !invLabel.trim() || !Number.isFinite(subVal) || subVal <= 0) {
      setBillingErr("Enter invoice number, label, and a positive subtotal.");
      return;
    }
    const subtotalMinor = Math.round(subVal * 100);
    const taxMinor = Math.round(Math.max(0, taxVal) * 100);
    const totalMinor = subtotalMinor + taxMinor;
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        number: invNumber.trim(),
        label: invLabel.trim(),
        obligationId: invObligationId || undefined,
        currency: projectCurrency === "USD" ? "USD" : "INR",
        subtotalMinor,
        taxMinor,
        totalMinor,
        issueDate: invIssueDate,
        dueDate: invDueDate,
        status: "sent",
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not record invoice.");
      return;
    }
    setInvNumber("");
    setInvLabel("");
    setInvSubtotal("");
    setInvTax("0");
    setInvObligationId("");
    setBillingMsg(`Invoice ${out.invoice?.number} recorded.`);
    await loadProject();
  }

  async function handleRecordPayment(invoiceId: string) {
    setBillingMsg(null);
    setBillingErr(null);
    const cashMinor = Math.round(Math.max(0, Number(payCash || "0")) * 100);
    const tdsMinor = Math.round(Math.max(0, Number(payTds || "0")) * 100);
    if (cashMinor + tdsMinor <= 0) {
      setBillingErr("Enter a positive cash amount or TDS deduction.");
      return;
    }
    const res = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        receivedOn: payDate,
        amountMinor: cashMinor,
        tdsMinor,
        mode: payMode,
        reference: payRef.trim() || undefined,
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not record payment.");
      return;
    }
    setPayingInvId(null);
    setPayCash("");
    setPayTds("0");
    setPayRef("");
    setBillingMsg(`Receipt recorded. Invoice status: ${out.invoiceStatus}.`);
    await loadProject();
  }

  async function handleMarkInvoiceOverdue(invoiceId: string) {
    setBillingMsg(null);
    setBillingErr(null);
    const res = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "overdue" }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not mark invoice overdue.");
      return;
    }
    setBillingMsg("Invoice marked overdue.");
    await loadProject();
  }

  async function handleRaiseChangeRequest(e: React.FormEvent, canSetPrice: boolean) {
    e.preventDefault();
    setBillingMsg(null);
    setBillingErr(null);
    if (crDesc.trim().length < 3) {
      setBillingErr("Enter a short description for the change request.");
      return;
    }
    const payload: Record<string, unknown> = {
      type: crType,
      description: crDesc.trim(),
      daysImpact: Math.max(0, parseInt(crDays || "0", 10) || 0),
    };
    if (canSetPrice && crAmount.trim() !== "") {
      payload.amountMinor = Math.round(Math.max(0, Number(crAmount)) * 100);
    }
    const res = await fetch(`/api/projects/${encodeURIComponent(params.id)}/change-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not raise change request.");
      return;
    }
    setCrDesc("");
    setCrDays("0");
    setCrAmount("");
    setBillingMsg("Change request recorded.");
    await loadProject();
  }

  async function handlePriceChangeRequest(crId: string) {
    setBillingMsg(null);
    setBillingErr(null);
    const amt = Number(priceCrAmount);
    if (!Number.isFinite(amt) || amt < 0) {
      setBillingErr("Enter a valid non-negative amount.");
      return;
    }
    const res = await fetch(`/api/change-requests/${encodeURIComponent(crId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amountMinor: Math.round(amt * 100),
        daysImpact: Math.max(0, parseInt(priceCrDays || "0", 10) || 0),
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not price change request.");
      return;
    }
    setPricingCrId(null);
    setPriceCrAmount("");
    setPriceCrDays("0");
    setBillingMsg("Change request priced and sent to Client Owner for approval.");
    await loadProject();
  }

  async function handleDecideChangeRequest(crId: string, decision: "approve" | "decline") {
    setBillingMsg(null);
    setBillingErr(null);
    const res = await fetch(`/api/change-requests/${encodeURIComponent(crId)}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBillingErr(out.error || "Could not submit decision.");
      return;
    }
    setBillingMsg(
      decision === "approve"
        ? "Change request approved."
        : "Change request declined."
    );
    await loadProject();
  }

  if (notFound) {
    return (
      <main className="min-h-screen bg-bg p-8 space-y-4">
        <h1 className="t-page">Project not found</h1>
        <p className="t-body text-text-2">This project does not exist or is outside your access scope.</p>
        <Link href="/projects" className="text-client underline">
          Back to projects
        </Link>
      </main>
    );
  }

  if (!data) return <main className="min-h-screen bg-bg p-8 text-text-2">Loading project…</main>;

  const proj = data.project;
  const stageStr = String(proj.stage || "");
  const isProspect = ["lead", "quoted", "lost"].includes(stageStr);
  const isAdmin = me?.side === "studio" && me.studioRoles.includes("admin");
  const isFinance = me?.side === "studio" && (me.studioRoles.includes("admin") || me.studioRoles.includes("sales"));
  const isDesignHead = me?.side === "studio" && me.studioRoles.includes("design_head");
  const isArtist = me?.side === "studio" && me.studioRoles.includes("artist");
  const isClientOwner = me?.side === "client" && proj.memberRole === "client_owner";
  const isClientViewer = me?.side === "client";
  const showBillingTab = isFinance || isDesignHead || isClientOwner;
  const projectCurrency = String(proj.currency || "INR");

  // P1 #15: Dedicated Prospect view (no production chips, timeline, or tabs)
  if (isProspect) {
    return (
      <div className="min-h-screen bg-bg text-text font-body">
        <PreviewBanner isPreview={me?.isPreview} userName={me?.name} />
        <PortalHeader user={me} />

        <main className="px-4 md:px-8 py-8 pb-12">
          <div className="max-w-[980px] mx-auto space-y-6">
            <nav aria-label="Breadcrumb" className="text-[13px] text-text-3">
              <Link href="/projects" className="text-text-2 hover:text-accent-hover">
                Projects
              </Link>{" "}
              <span>/</span> {String(proj.clientName)} <span>/</span> {String(proj.code)}
            </nav>

            <section className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="t-eyebrow">SALES PROSPECT</p>
                  <h1 className="mt-1 font-heading font-semibold text-[28px] leading-[36px] text-text-strong">
                    {String(proj.name)}
                  </h1>
                  <p className="mt-1 text-sm text-text-2">
                    {String(proj.clientName)} · {String(proj.code)}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center h-7 px-3 rounded-pill text-xs font-medium ${
                    stageStr === "lost"
                      ? "bg-danger-soft text-danger"
                      : "bg-client-soft text-client"
                  }`}
                >
                  {humanizeStage(stageStr)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="rounded-input bg-surface-2 p-4">
                  <div className="text-xs text-text-3">Quote value</div>
                  <div className="mt-1 font-display font-semibold text-[18px] text-text-strong t-num">
                    {isFinance && proj.valueMinor !== undefined
                      ? formatMinorMoney(Number(proj.valueMinor), projectCurrency)
                      : "Sales / Admin only"}
                  </div>
                </div>
                <div className="rounded-input bg-surface-2 p-4">
                  <div className="text-xs text-text-3">Quote sent</div>
                  <div className="mt-1 font-display font-medium text-[16px] text-text-strong t-num">
                    {proj.quoteSentAt ? fmtDate(String(proj.quoteSentAt)) : "Not sent yet"}
                  </div>
                </div>
                <div className="rounded-input bg-surface-2 p-4">
                  <div className="text-xs text-text-3">Status</div>
                  <div className="mt-1 font-display font-medium text-[16px] text-text-strong">
                    {humanizeStage(stageStr)}
                  </div>
                </div>
              </div>

              {prospectErr && (
                <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
                  {prospectErr}
                </div>
              )}
              {prospectMsg && (
                <div role="status" className="rounded-input bg-success-soft px-4 py-2.5 text-sm text-success">
                  {prospectMsg}
                </div>
              )}

              {isFinance && !me?.isPreview && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-border">
                  <button
                    type="button"
                    onClick={() => handleProspectPatch({ stage: "won" }, "Prospect marked won! Ready for kickoff.")}
                    className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm"
                  >
                    Mark won
                  </button>
                  {stageStr !== "lost" && (
                    <button
                      type="button"
                      onClick={() => handleProspectPatch({ stage: "lost" }, "Prospect marked lost.")}
                      className="h-10 px-4 rounded-pill border border-danger/40 text-danger font-display font-medium text-sm hover:bg-danger-soft"
                    >
                      Mark lost
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEditingProspect((v) => !v)}
                    className="h-10 px-4 rounded-pill border border-border-strong text-text-strong font-display font-medium text-sm hover:bg-surface-2"
                  >
                    {editingProspect ? "Cancel edit" : "Edit prospect"}
                  </button>
                </div>
              )}

              {isFinance && editingProspect && !me?.isPreview && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsedVal = Number(prospectValue);
                    if (!prospectName.trim() || !Number.isFinite(parsedVal) || parsedVal <= 0) {
                      setProspectErr("Enter a valid prospect name and positive quote value.");
                      return;
                    }
                    handleProspectPatch(
                      {
                        name: prospectName.trim(),
                        valueMinor: Math.round(parsedVal * 100),
                        currency: prospectCurrency,
                        quoteSentAt: prospectQuoteDate || null,
                        poNumber: prospectPo.trim() || null,
                      },
                      "Prospect details updated."
                    );
                  }}
                  className="rounded-input bg-surface-2 border border-border p-4 space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="text-xs text-text-3">Project name</span>
                      <input
                        value={prospectName}
                        onChange={(e) => setProspectName(e.target.value)}
                        required
                        className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-text-3">Quote value before tax</span>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          min="1"
                          step="any"
                          value={prospectValue}
                          onChange={(e) => setProspectValue(e.target.value)}
                          required
                          className="flex-1 rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                        />
                        <select
                          value={prospectCurrency}
                          onChange={(e) => setProspectCurrency(e.target.value as "INR" | "USD")}
                          className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                        >
                          <option value="INR">INR</option>
                          <option value="USD">USD</option>
                        </select>
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-text-3">Quote sent date</span>
                      <input
                        type="date"
                        value={prospectQuoteDate}
                        onChange={(e) => setProspectQuoteDate(e.target.value)}
                        className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-text-3">PO number (optional)</span>
                      <input
                        value={prospectPo}
                        onChange={(e) => setProspectPo(e.target.value)}
                        className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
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
              )}
            </section>

            {/* Sales / Admin deal notes on prospects */}
            {isFinance && (
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-4">
                <p className="t-eyebrow">DEAL NOTES (SALES &amp; ADMIN ONLY)</p>
                <div className="space-y-2">
                  {(data.dealNotes || []).map((dn) => (
                    <div key={dn.id} className="rounded-input bg-surface-2 p-3 text-sm">
                      <span className="font-medium text-text-strong">{dn.author_name || "Sales"}: </span>
                      <span className="text-text-2">{dn.body}</span>
                    </div>
                  ))}
                  {(data.dealNotes || []).length === 0 && (
                    <p className="text-sm text-text-3">No deal notes recorded yet.</p>
                  )}
                </div>
                {!me?.isPreview && (
                  <form onSubmit={handlePostDealNote} className="flex gap-2">
                    <input
                      value={dealNoteDraft}
                      onChange={(e) => setDealNoteDraft(e.target.value)}
                      placeholder="Add a private deal note…"
                      className="flex-1 rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                    />
                    <button
                      type="submit"
                      className="h-10 px-4 rounded-pill bg-surface-3 hover:bg-accent hover:text-accent-on text-text-strong font-display text-xs font-semibold transition"
                    >
                      Add note
                    </button>
                  </form>
                )}
              </section>
            )}
          </div>
        </main>
      </div>
    );
  }

  const includedRounds = Number(proj.includedRounds || 3);
  const extraRoundsGranted = Number(proj.extraRoundsGranted ?? data.extraRoundsGranted ?? 0);
  const totalAllowedRounds = includedRounds + extraRoundsGranted;
  const roundsUsed = Number(proj.roundsUsed || 0);
  const isBriefLocked = Boolean(proj.briefLockedAt);
  const totalMessages = data.threads.reduce((acc, t) => acc + t.messages.length, 0);
  const allMilestones = timeline?.milestones || [];
  const activeMs =
    allMilestones.find((m) => ["in_progress", "changes_requested", "with_client"].includes(m.status)) ??
    allMilestones.find((m) => m.status !== "done");

  const activeMsVersions = activeMs
    ? [...data.versions]
        .filter((v) => v.milestone_id === activeMs.id && v.proxy_status === "ready" && v.number !== null)
        .sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0))
    : [];
  const activeMsSharedVersions = activeMsVersions.filter((v) => v.visibility === "shared");
  const activeMsLatestShared = activeMsSharedVersions[activeMsSharedVersions.length - 1] ?? null;
  const activeMsLatestAny = activeMsVersions[activeMsVersions.length - 1] ?? null;
  const clientAwaitingStudioFixes = Boolean(isClientViewer && activeMs && activeMs.status !== "with_client");
  const clientHasNewVersionReady = Boolean(isClientViewer && activeMs?.status === "with_client" && activeMsLatestShared);
  const openReviewTarget = isClientViewer ? activeMsLatestShared : activeMsLatestShared ?? activeMsLatestAny;
  const studioPrimaryTarget = activeMsLatestAny ?? activeMsLatestShared;
  const canEditMilestones = !me?.isPreview && (isDesignHead || isAdmin);
  const canUploadVersion = !me?.isPreview && (isDesignHead || isAdmin || isArtist);

  // Dominant deliverable kind for defaulting "+ Add milestone" (Item #6)
  const dominantDeliverableKind: "video" | "stills" | "3d" = (() => {
    const counts = { video: 0, stills: 0, "3d": 0 };
    for (const m of allMilestones) {
      if (m.deliverableKind === "stills") counts.stills += 1;
      else if (m.deliverableKind === "3d") counts["3d"] += 1;
      else counts.video += 1;
    }
    if (counts.stills > counts.video && counts.stills >= counts["3d"]) return "stills";
    if (counts["3d"] > counts.video && counts["3d"] > counts.stills) return "3d";
    const pt = String(proj.projectType || "video");
    return pt === "stills" || pt === "3d" ? pt : "video";
  })();

  // Timeline overrun banner logic (Item #3):
  // After brief lock, compare projectedFinish vs currentDueDate (contract + approved timeline CRs)
  // OR show while a pending timeline CR exists. Hide immediately when projected <= currentDueDate & no pending CR!
  const hasPendingTimelineCr = data.changeRequests.some(
    (cr) => cr.type === "timeline" && cr.status === "pending_approval"
  );
  const projectedExceedsDue = Boolean(
    timeline?.projectedFinish && timeline?.currentDueDate && timeline.projectedFinish > timeline.currentDueDate
  );
  const showTimelineOverrunBanner = isBriefLocked
    ? projectedExceedsDue || hasPendingTimelineCr
    : Boolean(proj.planExceedsContractDays);

  return (
    <div className="min-h-screen bg-bg text-text font-body">
      <PreviewBanner isPreview={me?.isPreview} userName={me?.name} />
      <PortalHeader user={me} />

      {/* Project Header + Status Chips + Tabs */}
      <section className="px-4 md:px-8 pt-7 border-b border-border">
        <div className="max-w-[1376px] mx-auto">
          <nav aria-label="Breadcrumb" className="text-[13px] text-text-3">
            <Link href="/projects" className="text-text-2 hover:text-accent-hover">
              Projects
            </Link>{" "}
            <span>/</span> {String(proj.clientName)} <span>/</span> {String(proj.code)}
          </nav>

          <div className="flex items-start justify-between gap-6 flex-wrap mt-2">
            <div className="min-w-0">
              <h1 className="font-heading font-semibold text-[28px] md:text-[30px] leading-[38px] tracking-[-0.03em] text-text-strong">
                {String(proj.name)}
              </h1>
              <div className="flex items-center gap-2 flex-wrap mt-3">
                <span className="inline-flex items-center h-7 px-3 rounded-pill border border-white/15 text-[12.5px] text-text">
                  {humanizeStage(stageStr)}
                </span>
                {timeline?.currentDueDate && (() => {
                  const approvedExtDays = Number(timeline.approvedExtensionDays ?? 0);
                  const clientExtDays =
                    timeline.clientDelayDays !== undefined && timeline.clientDelayDays > 0
                      ? timeline.clientDelayDays
                      : timeline.originalDueDate && timeline.currentDueDate > timeline.originalDueDate && approvedExtDays === 0
                        ? 1
                        : 0;
                  return (
                    <span className="inline-flex items-center gap-1.5 h-7 px-3 rounded-pill border border-white/15 text-[12.5px] text-text t-num">
                      Due {fmtDate(timeline.currentDueDate)}
                      {approvedExtDays > 0 && (
                        <span className="text-success">+{approvedExtDays}d approved</span>
                      )}
                      {clientExtDays > 0 && (
                        <span className="text-client">+{clientExtDays}d client</span>
                      )}
                    </span>
                  );
                })()}
                {timeline && allMilestones.length > 0 && (
                  <span
                    className={`inline-flex items-center h-7 px-3 rounded-pill text-[12.5px] font-medium ${
                      timeline.health === "on_track"
                        ? "bg-success-soft text-success"
                        : timeline.health === "at_risk"
                          ? "bg-warning-soft text-warning"
                          : "bg-danger-soft text-danger"
                    }`}
                  >
                    {timeline.health === "on_track"
                      ? "On track"
                      : timeline.health === "at_risk"
                        ? "At risk"
                        : "Delayed"}
                    {timeline.projectedFinish && timeline.projectedFinish !== timeline.currentDueDate
                      ? ` · projected ${fmtDate(timeline.projectedFinish)}`
                      : ""}
                  </span>
                )}
                {timeline && allMilestones.length > 0 && (
                  <span
                    className={`inline-flex items-center gap-1.5 h-7 px-3 rounded-pill text-[12.5px] font-medium ${
                      timeline.ballInCourt === "client"
                        ? "bg-client-soft text-client"
                        : "bg-accent-soft text-accent-hover"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        timeline.ballInCourt === "client" ? "bg-client" : "bg-accent"
                      }`}
                    />
                    {timeline.ballInCourt === "client" ? "With client" : "With studio"}
                  </span>
                )}
                {(isFinance || isDesignHead || isClientOwner) && Boolean(proj.paymentStatus) && (
                  <span className="inline-flex items-center h-7 px-3 rounded-pill bg-success-soft text-success text-[12.5px] font-medium">
                    {String(proj.paymentStatus)}
                  </span>
                )}
                <span className="inline-flex items-center gap-2 h-7 px-3 rounded-pill border border-white/15 text-[12.5px] text-text t-num">
                  Round {roundsUsed} of {totalAllowedRounds}
                  {extraRoundsGranted > 0 ? ` · ${extraRoundsGranted} extra` : ""}
                  <span className="inline-flex gap-1" aria-hidden="true">
                    {Array.from({ length: totalAllowedRounds }).map((_, i) => (
                      <span
                        key={i}
                        className={
                          i < roundsUsed
                            ? "w-[7px] h-[7px] rounded-full bg-accent"
                            : "w-[7px] h-[7px] rounded-full border-[1.5px] border-text-disabled"
                        }
                      />
                    ))}
                  </span>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              {openReviewTarget && (
                <Link
                  href={`/projects/${params.id}/review/${openReviewTarget.id}`}
                  className="inline-flex items-center h-11 px-5 rounded-pill border border-border-strong text-text-strong font-display font-medium text-[14px] hover:border-accent"
                >
                  Open review
                </Link>
              )}
              {clientHasNewVersionReady && activeMsLatestShared && activeMs && (
                <Link
                  href={`/projects/${params.id}/review/${activeMsLatestShared.id}`}
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
                >
                  Review {activeMs.name} V{activeMsLatestShared.number}
                </Link>
              )}
              {!isClientViewer && studioPrimaryTarget && activeMs && (
                <Link
                  href={`/projects/${params.id}/review/${studioPrimaryTarget.id}`}
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
                >
                  Review {activeMs.name} V{studioPrimaryTarget.number}
                  {studioPrimaryTarget.visibility === "internal" ? " (internal)" : ""}
                </Link>
              )}
            </div>
          </div>

          <nav aria-label="Project sections" className="flex gap-1 mt-5 overflow-x-auto">
            {(
              [
                ["overview", "Overview", null],
                ["files", "Files", data.versions.length + (data.files?.length || 0)],
                ["messages", "Messages", totalMessages],
                ...(showBillingTab ? [["billing", "Billing", data.invoices?.length ?? null] as const] : []),
              ] as const
            ).map(([key, label, badge]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`px-4 py-2.5 font-display font-medium text-[14px] border-b-2 transition ${
                  activeTab === key
                    ? "text-text-strong border-accent"
                    : "text-text-2 border-transparent hover:text-text-strong"
                }`}
              >
                {label}
                {badge !== null && (
                  <span className={`ml-1.5 ${key === "messages" ? "text-accent" : "text-text-3"}`}>{badge}</span>
                )}
              </button>
            ))}
          </nav>
        </div>
      </section>

      <main className="px-4 md:px-8 py-6 pb-12">
        <div className="max-w-[1376px] mx-auto flex flex-col gap-6">
          {/* Round 10 #5: Kickoff form shown ONLY to Design Head / Admin; Sales sees Waiting banner */}
          {stageStr === "won" && isFinance && !isAdmin && !isDesignHead && (
            <section className="rounded-card bg-surface-1 border border-border p-6 space-y-2">
              <p className="t-eyebrow">AWAITING KICKOFF</p>
              <h2 className="t-section">Waiting for Design Head to kick off</h2>
              <p className="t-body text-sm text-text-2">
                This deal is confirmed. Once the Design Head accepts the project, assigns the production team, and invites the Client Owner, milestones and production tracking will begin.
              </p>
            </section>
          )}

          {/* Timeline overrun banner: hides once projected <= currentDueDate and no pending timeline CR exists */}
          {(isFinance || isDesignHead) && showTimelineOverrunBanner && (
            <div className="rounded-card border border-warning/40 bg-warning-soft px-5 py-3.5 text-sm text-warning">
              <strong>Timeline overrun warning:</strong>{" "}
              {hasPendingTimelineCr
                ? "A timeline change request is pending Client Owner approval to cover the projected finish."
                : isBriefLocked && timeline?.projectedFinish && timeline?.currentDueDate
                  ? `Projected finish (${fmtDate(timeline.projectedFinish)}) exceeds the current due date (${fmtDate(timeline.currentDueDate)}).`
                  : `The planned milestone schedule exceeds the contracted ${Number(proj.contractDays || 12)} working days.`}
            </div>
          )}

          {stageStr === "won" && (isDesignHead || isAdmin) && !me?.isPreview && (
            <KickoffFormPanel
              projectId={params.id}
              clientCompanyId={String(proj.clientCompanyId || "")}
              clientCompanyName={String(proj.clientName || "Client")}
              contractDays={Number(proj.contractDays || 12)}
              projectType={String(proj.projectType || "video")}
              studioTeam={studioTeam}
              onAccepted={loadProject}
            />
          )}

          {/* P1 #10 & #16 Kickoff Brief Lock card */}
          {stageStr === "kickoff" && brief && (
            <section className="rounded-card bg-surface-1 border border-border p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="t-eyebrow">BRIEF LOCK &amp; DELIVERY CLOCK</p>
                  <h2 className="t-section">Required brief checklist</h2>
                </div>
                {/* NEVER show advance-gate details to clients (P1 #10) */}
                {!isClientViewer && brief.advanceGate && (
                  <span
                    className={`rounded-pill px-3 py-1 text-xs font-display ${
                      brief.advanceGate.allowed ? "bg-success-soft text-success" : "bg-warning-soft text-warning"
                    }`}
                  >
                    {humanizeCode(brief.advanceGate.reason)}
                  </span>
                )}
              </div>

              {/* Terms snapshot shown before Confirm (P1 #16) */}
              <div className="rounded-input bg-surface-2 border border-border p-4 space-y-2 text-sm">
                <div className="text-xs font-semibold uppercase tracking-[0.08em] text-text-3">
                  Project terms snapshot
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                  <div>
                    <span className="text-text-3">Delivery timeline: </span>
                    <span className="text-text-strong font-medium">
                      {Number(proj.contractDays || 12)} working days (Mon–Sat) from brief lock
                    </span>
                  </div>
                  <div>
                    <span className="text-text-3">Included revisions: </span>
                    <span className="text-text-strong font-medium">{includedRounds} feedback rounds</span>
                  </div>
                  <div>
                    <span className="text-text-3">Payment terms: </span>
                    <span className="text-text-strong font-medium">
                      {String(proj.scheduleLabel || "50/50 split")}
                    </span>
                  </div>
                </div>
                {brief.deliverables && brief.deliverables.length > 0 && (
                  <div className="pt-1 text-[13px]">
                    <span className="text-text-3">Deliverables: </span>
                    <span className="text-text-strong">
                      {brief.deliverables
                        .map((d) => (d.aspect_ratio ? `${d.description} (${d.aspect_ratio})` : d.description))
                        .join(" · ")}
                    </span>
                  </div>
                )}
                {allMilestones.length > 0 && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                    <div className="text-[11.5px] font-medium uppercase tracking-wider text-text-3">
                      Planned milestones ({allMilestones.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {allMilestones.map((m, i) => (
                        <span
                          key={m.id}
                          className="inline-flex items-center gap-1 rounded-pill bg-bg border border-border px-2.5 py-0.5 text-[11.5px] text-text-2 t-num"
                        >
                          <span className="text-text-3">{i + 1}.</span>
                          <span className="text-text-strong">{m.name}</span>
                          <span>({m.plannedDays}d)</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <ul className="space-y-2">
                {brief.checklist.map((item) => (
                  <li key={item.id} className="flex items-center gap-3 rounded-input bg-surface-2 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={item.completed}
                      disabled={Boolean(me?.isPreview)}
                      onChange={(e) => handleToggleChecklist(item.item_key, e.target.checked)}
                      aria-label={item.label}
                    />
                    <span className="t-body text-sm">{item.label}</span>
                  </li>
                ))}
              </ul>

              {!me?.isPreview && (
                <div className="flex flex-wrap items-center gap-3">
                  {(isDesignHead || isFinance) && (
                    <button
                      type="button"
                      onClick={handleRaiseBriefLock}
                      className="rounded-pill border border-border-strong px-4 py-2 text-sm font-display text-text-strong min-h-[44px]"
                    >
                      Studio Ready: Raise Brief Lock
                    </button>
                  )}

                  {/* P1 #16: Show Confirm button ONLY to Client Owner; show "Waiting for client" to studio */}
                  {brief.approvals
                    .filter((a) => a.status === "pending")
                    .map((a) =>
                      isClientOwner ? (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => handleConfirmBriefLock(a.id)}
                          className="rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold px-5 py-2 min-h-[44px]"
                        >
                          Confirm Brief &amp; Start Clock
                        </button>
                      ) : !isClientViewer ? (
                        <span
                          key={a.id}
                          className="inline-flex items-center rounded-pill bg-client-soft text-client px-3.5 py-2 text-xs font-medium"
                        >
                          Waiting for client confirmation
                        </span>
                      ) : null
                    )}
                </div>
              )}

              {/* Advance override strictly for Sales/Admin studio users */}
              {!isClientViewer && brief.advanceGate && !brief.advanceGate.allowed && isFinance && !me?.isPreview && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                  <input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Audited advance override reason (Sales / Admin only)"
                    className="flex-1 min-w-[240px] rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                  />
                  <button
                    type="button"
                    onClick={handleAdvanceOverride}
                    className="rounded-pill border border-warning text-warning px-4 py-2 text-xs font-display min-h-[44px]"
                  >
                    Record Advance Override
                  </button>
                </div>
              )}
              {briefMsg && (
                <p role="status" className="t-meta text-client">
                  {briefMsg}
                </p>
              )}
            </section>
          )}

          {activeTab === "overview" && (
            <>
              {timeline && allMilestones.length > 0 && <TimelineGraph {...timeline} />}

              <div className="flex flex-wrap gap-6 items-start">
                {/* Left main column: Milestones table with P0 #4 studio controls */}
                <section className="flex-[999_1_720px] min-w-0 rounded-card bg-surface-1 border border-border">
                  <div className="flex items-center justify-between gap-3 flex-wrap px-6 py-5">
                    <div className="flex items-center gap-3 flex-wrap">
                      <h2 className="font-heading font-semibold text-[20px] leading-[28px] tracking-[-0.02em] text-text-strong">
                        Milestones
                      </h2>
                      {msStatusMsg && <span className="text-xs text-success">{msStatusMsg}</span>}
                      {msErrorMsg && <span className="text-xs text-danger">{msErrorMsg}</span>}
                    </div>
                    {canEditMilestones && allMilestones.length >= 2 && (
                      <div className="flex items-center gap-2 flex-wrap">
                        {isBriefLocked && (
                          <div className="flex items-center gap-2">
                            <input
                              value={reorderReason}
                              onChange={(e) => setReorderReason(e.target.value)}
                              placeholder="Internal reason to reorder *"
                              aria-label="Internal reason to reorder milestones"
                              className="rounded-input bg-surface-2 border border-border px-2.5 py-1 text-xs text-text w-52"
                            />
                            {!reorderReason.trim() && (
                              <span className="text-[11px] text-text-3">Add an internal reason first</span>
                            )}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (!showAddMs) setNewMsKind(dominantDeliverableKind);
                            setShowAddMs((v) => !v);
                          }}
                          className="h-8 px-3.5 rounded-pill border border-border-strong text-xs font-display text-text-strong hover:border-accent"
                        >
                          {showAddMs ? "Cancel" : "+ Add milestone"}
                        </button>
                      </div>
                    )}
                  </div>

                  {canEditMilestones && showAddMs && (
                    <form
                      onSubmit={(e) => handleAddMilestone(e, isBriefLocked)}
                      className="mx-6 mb-4 rounded-input bg-surface-2 border border-border p-4 space-y-3"
                    >
                      <div className="text-xs font-medium text-text-strong">
                        Add milestone (inserted before Final delivery)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                        <input
                          value={newMsName}
                          onChange={(e) => setNewMsName(e.target.value)}
                          placeholder="Milestone name *"
                          required
                          className="rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                        />
                        <input
                          type="number"
                          min={0}
                          max={60}
                          value={newMsDays}
                          onChange={(e) => setNewMsDays(e.target.value)}
                          placeholder="Working days"
                          className="rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text t-num"
                        />
                        <select
                          value={newMsRule}
                          onChange={(e) => setNewMsRule(e.target.value as "client" | "studio" | "both")}
                          className="rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                        >
                          <option value="client">Sign-off: Client</option>
                          <option value="studio">Sign-off: Studio</option>
                          <option value="both">Sign-off: Both</option>
                        </select>
                        <select
                          value={newMsKind}
                          onChange={(e) => setNewMsKind(e.target.value as "video" | "stills" | "3d")}
                          className="rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                        >
                          <option value="video">Video</option>
                          <option value="stills">Stills</option>
                          <option value="3d">3D</option>
                        </select>
                      </div>
                      {isBriefLocked && (
                        <input
                          value={newMsReason}
                          onChange={(e) => setNewMsReason(e.target.value)}
                          placeholder="Internal reason for adding this milestone (required after brief lock; never shown to client) *"
                          required
                          className="w-full rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                        />
                      )}
                      <div className="flex items-center gap-3 flex-wrap">
                        <button
                          type="submit"
                          disabled={!newMsName.trim() || (isBriefLocked && !newMsReason.trim())}
                          title={isBriefLocked && !newMsReason.trim() ? "Add an internal reason first" : undefined}
                          className="h-8 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Add milestone
                        </button>
                        {isBriefLocked && !newMsReason.trim() && (
                          <span className="text-[11.5px] text-warning">Add an internal reason first</span>
                        )}
                      </div>
                    </form>
                  )}

                  {allMilestones.length === 0 ? (
                    <div className="px-6 pb-6 text-sm text-text-2">
                      Milestones will be created once the project is accepted at kickoff.
                    </div>
                  ) : (
                    <>
                      {/* Mobile milestone cards (< 768 px) */}
                      <div className="md:hidden divide-y divide-white/[0.06]">
                        {allMilestones.map((m, idx) => {
                          const isCurrent = activeMs?.id === m.id;
                          const isBriefMs = m.kind === "client_input" || m.name.toLowerCase().startsWith("brief");
                          const studioCanComplete =
                            canEditMilestones &&
                            isBriefLocked &&
                            !isBriefMs &&
                            m.status !== "done" &&
                            m.completionRule === "studio";
                          return (
                            <div
                              key={m.id}
                              className={`px-4 py-3.5 space-y-2 ${isCurrent ? "bg-accent/[0.06]" : ""}`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <span
                                    className={`mr-2 text-[12px] t-num ${
                                      isCurrent ? "text-accent-hover font-semibold" : "text-text-3"
                                    }`}
                                  >
                                    #{m.ordinal || idx + 1}
                                  </span>
                                  <span
                                    className={`text-[14px] ${
                                      isCurrent ? "text-text-strong font-semibold" : "text-text"
                                    }`}
                                  >
                                    {m.name}
                                  </span>
                                </div>
                                <span
                                  className={`shrink-0 inline-flex items-center h-6 px-2.5 rounded-pill text-[11.5px] font-medium ${statusPillClass(
                                    m.status
                                  )}`}
                                >
                                  {humanizeMilestoneStatus(m.status)}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-text-2">
                                <span className="t-num">
                                  {fmtDate(m.actualEnd || m.projectedEnd || m.plannedEnd)}
                                </span>
                                {me?.side === "studio" && <span>Owner: {m.ownerName || "—"}</span>}
                                <span>
                                  Signed off by:{" "}
                                  {m.completionRule === "both"
                                    ? "Both"
                                    : m.completionRule === "studio"
                                      ? "Studio"
                                      : "Client"}
                                </span>
                              </div>
                              {canEditMilestones && (
                                <div className="flex flex-wrap gap-2 pt-1">
                                  {studioCanComplete && (
                                    <button
                                      type="button"
                                      onClick={() => handleMarkMilestoneDone(m.id)}
                                      className="rounded-pill bg-success-soft text-success px-2.5 py-1 text-[11.5px] font-medium"
                                    >
                                      Mark done
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingMsId(m.id);
                                      setMsEditDate((m.projectedEnd || m.plannedEnd || todayStudioIso()).slice(0, 10));
                                      setMsEditReason("");
                                    }}
                                    className="rounded-pill border border-border px-2.5 py-1 text-[11.5px] text-text-2"
                                  >
                                    Edit dates
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full min-w-[720px] border-collapse text-[13.5px]">
                          <thead>
                            <tr className="text-left text-[12px] text-text-3 border-y border-border">
                              <th className="py-2.5 px-6 font-medium">#</th>
                              <th className="py-2.5 px-3 font-medium">Milestone</th>
                              {me?.side === "studio" && <th className="py-2.5 px-3 font-medium">Owner</th>}
                              <th className="py-2.5 px-3 font-medium">Dates</th>
                              <th className="py-2.5 px-3 font-medium">Signed off by</th>
                              <th className="py-2.5 px-3 font-medium">Status</th>
                              {canEditMilestones && <th className="py-2.5 pl-3 pr-6 text-right font-medium">Actions</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {allMilestones.map((m, idx) => {
                              const isCurrent = activeMs?.id === m.id;
                              const isBriefMs = m.kind === "client_input" || m.name.toLowerCase().startsWith("brief");
                              const studioCanComplete =
                                canEditMilestones &&
                                isBriefLocked &&
                                !isBriefMs &&
                                m.status !== "done" &&
                                m.completionRule === "studio";
                              return (
                                <tr
                                  key={m.id}
                                  className={`border-b border-white/[0.06] last:border-b-0 align-top ${
                                    isCurrent ? "bg-accent/[0.06]" : ""
                                  }`}
                                >
                                  <td
                                    className={`py-3 px-6 t-num ${
                                      isCurrent ? "text-accent-hover font-semibold" : "text-text-3"
                                    }`}
                                  >
                                    {m.ordinal || idx + 1}
                                  </td>
                                  <td
                                    className={`py-3 px-3 ${
                                      isCurrent ? "text-text-strong font-semibold" : "text-text"
                                    }`}
                                  >
                                    {m.name}
                                    {editingMsId === m.id && (
                                      <div className="mt-2 rounded-input bg-surface-2 border border-border p-2.5 space-y-2">
                                        <div className="flex flex-wrap gap-2">
                                          <input
                                            value={msEditName}
                                            onChange={(e) => setMsEditName(e.target.value)}
                                            placeholder="Milestone name"
                                            className="flex-1 min-w-[140px] rounded-input bg-bg border border-border px-2 py-1 text-xs text-text"
                                          />
                                          <input
                                            type="number"
                                            min={0}
                                            max={60}
                                            value={msEditDays}
                                            onChange={(e) => setMsEditDays(e.target.value)}
                                            aria-label="Working days"
                                            className="w-16 rounded-input bg-bg border border-border px-2 py-1 text-xs text-text t-num"
                                          />
                                          <input
                                            type="date"
                                            value={msEditDate}
                                            onChange={(e) => setMsEditDate(e.target.value)}
                                            className="rounded-input bg-bg border border-border px-2 py-1 text-xs text-text t-num"
                                          />
                                        </div>
                                        <input
                                          value={msEditReason}
                                          onChange={(e) => setMsEditReason(e.target.value)}
                                          placeholder={
                                            isBriefLocked
                                              ? "Internal reason (required after brief lock; studio only) *"
                                              : "Optional note"
                                          }
                                          className="w-full rounded-input bg-bg border border-border px-2 py-1 text-xs text-text"
                                        />
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            disabled={isBriefLocked && !msEditReason.trim()}
                                            title={isBriefLocked && !msEditReason.trim() ? "Add an internal reason first" : undefined}
                                            onClick={() => handleSaveMilestoneEdits(m.id, isBriefLocked)}
                                            className="rounded-pill bg-accent text-accent-on px-3 py-1 text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                                          >
                                            Save
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setEditingMsId(null)}
                                            className="text-[11px] text-text-3"
                                          >
                                            Cancel
                                          </button>
                                          {isBriefLocked && !msEditReason.trim() && (
                                            <span className="text-[11px] text-warning">Add an internal reason first</span>
                                          )}
                                        </div>
                                      </div>
                                    )}
                                    {deletingMsId === m.id && (
                                      <div className="mt-2 rounded-input bg-danger-soft/40 border border-danger/40 p-2.5 space-y-2">
                                        <div className="text-[11.5px] text-danger font-medium">
                                          Remove milestone &ldquo;{m.name}&rdquo;?
                                        </div>
                                        {isBriefLocked && (
                                          <input
                                            value={deleteMsReason}
                                            onChange={(e) => setDeleteMsReason(e.target.value)}
                                            placeholder="Internal reason for removal (required after brief lock) *"
                                            className="w-full rounded-input bg-bg border border-border px-2 py-1 text-xs text-text"
                                          />
                                        )}
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            disabled={isBriefLocked && !deleteMsReason.trim()}
                                            title={isBriefLocked && !deleteMsReason.trim() ? "Add an internal reason first" : undefined}
                                            onClick={() => handleDeleteMilestone(m.id, isBriefLocked)}
                                            className="rounded-pill bg-danger text-white px-3 py-1 text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                                          >
                                            Confirm remove
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setDeletingMsId(null);
                                              setDeleteMsReason("");
                                            }}
                                            className="text-[11px] text-text-3"
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </td>
                                  {me?.side === "studio" && (
                                    <td className="py-3 px-3 text-text-2">
                                      {canEditMilestones && studioTeam.length > 0 ? (
                                        <select
                                          aria-label={`Owner for ${m.name}`}
                                          value={m.ownerId || ""}
                                          onChange={(e) => handleReassignMilestoneOwner(m.id, e.target.value)}
                                          className="rounded-input bg-surface-2 border border-border px-2 py-1 text-xs text-text"
                                        >
                                          {!m.ownerId && (
                                            <option value="" disabled>
                                              Select owner…
                                            </option>
                                          )}
                                          {studioTeam.map((tm) => (
                                            <option key={tm.id} value={tm.id}>
                                              {tm.name}
                                            </option>
                                          ))}
                                        </select>
                                      ) : (
                                        m.ownerName || "—"
                                      )}
                                    </td>
                                  )}
                                  <td className="py-3 px-3 text-text-2 t-num">
                                    {fmtDate(m.actualEnd || m.projectedEnd || m.plannedEnd)}
                                    {m.plannedEnd && m.projectedEnd && m.projectedEnd > m.plannedEnd && (
                                      <span className="ml-1.5 text-text-3 line-through">{fmtDate(m.plannedEnd)}</span>
                                    )}
                                  </td>
                                  <td className="py-3 px-3 text-text-2">
                                    {m.completionRule === "both"
                                      ? "Both"
                                      : m.completionRule === "studio"
                                        ? "Studio"
                                        : "Client"}
                                  </td>
                                  <td className="py-3 px-3">
                                    <span
                                      className={`inline-flex items-center h-6 px-2.5 rounded-pill text-[12px] font-medium ${statusPillClass(
                                        m.status
                                      )}`}
                                    >
                                      {humanizeMilestoneStatus(m.status)}
                                    </span>
                                  </td>
                                  {canEditMilestones && (
                                    <td className="py-3 pl-3 pr-6 text-right">
                                      <div className="flex flex-wrap justify-end gap-1.5">
                                        {studioCanComplete && (
                                          <button
                                            type="button"
                                            onClick={() => handleMarkMilestoneDone(m.id)}
                                            className="rounded-pill bg-success-soft text-success px-2.5 py-1 text-[11.5px] font-medium hover:opacity-90"
                                          >
                                            Mark done
                                          </button>
                                        )}
                                        {m.status !== "done" && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditingMsId(m.id);
                                              setMsEditName(m.name);
                                              setMsEditDays(String(m.plannedDays ?? 2));
                                              setMsEditDate(
                                                (m.projectedEnd || m.plannedEnd || todayStudioIso()).slice(0, 10)
                                              );
                                              setMsEditReason("");
                                            }}
                                            className="rounded-pill border border-border px-2.5 py-1 text-[11.5px] text-text-2 hover:text-text-strong"
                                          >
                                            Edit
                                          </button>
                                        )}
                                        {m.status !== "done" && !isBriefMs && m.kind !== "delivery" && (
                                          <>
                                            <button
                                              type="button"
                                              disabled={
                                                idx <= 1 ||
                                                allMilestones[idx - 1]?.status === "done" ||
                                                (isBriefLocked && !reorderReason.trim())
                                              }
                                              title={
                                                isBriefLocked && !reorderReason.trim()
                                                  ? "Add an internal reason first"
                                                  : `Move ${m.name} up`
                                              }
                                              onClick={() => handleReorderMilestone(idx, -1, isBriefLocked)}
                                              aria-label={`Move ${m.name} up`}
                                              className="rounded-pill border border-border px-2 py-1 text-[11px] text-text-2 disabled:opacity-30 disabled:cursor-not-allowed"
                                            >
                                              ↑
                                            </button>
                                            <button
                                              type="button"
                                              disabled={
                                                idx >= allMilestones.length - 2 ||
                                                (isBriefLocked && !reorderReason.trim())
                                              }
                                              title={
                                                isBriefLocked && !reorderReason.trim()
                                                  ? "Add an internal reason first"
                                                  : `Move ${m.name} down`
                                              }
                                              onClick={() => handleReorderMilestone(idx, 1, isBriefLocked)}
                                              aria-label={`Move ${m.name} down`}
                                              className="rounded-pill border border-border px-2 py-1 text-[11px] text-text-2 disabled:opacity-30 disabled:cursor-not-allowed"
                                            >
                                              ↓
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setDeletingMsId(m.id);
                                                setDeleteMsReason("");
                                              }}
                                              className="rounded-pill border border-danger/35 px-2.5 py-1 text-[11.5px] text-danger hover:bg-danger-soft"
                                            >
                                              Delete
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    </td>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </section>

                {/* Right sidebar: Next up, Revision rounds, Billing status, Activity */}
                <aside className="flex-[1_1_320px] min-w-0 flex flex-col gap-4">
                  <section className="rounded-card bg-surface-1 border border-border px-6 py-5">
                    <div className="t-eyebrow">Next up</div>
                    <h3 className="mt-1 font-heading font-medium text-[16px] text-text-strong">
                      {allMilestones.length === 0
                        ? "Milestones start after kickoff"
                        : activeMs
                          ? activeMs.name
                          : "All milestones complete"}
                    </h3>
                    <p className="mt-1 text-[13px] text-text-2">
                      {allMilestones.length === 0
                        ? "Accept the deal and assign the production team to generate project milestones."
                        : activeMs &&
                            (activeMs.kind === "client_input" || activeMs.name.toLowerCase().startsWith("brief")) &&
                            !isBriefLocked
                          ? "Waiting for brief confirmation."
                          : clientAwaitingStudioFixes && activeMs
                            ? activeMs.status === "changes_requested"
                              ? `Studio is working on round ${Math.max(1, roundsUsed)} fixes · next version expected ${fmtDate(
                                  activeMs.projectedEnd || activeMs.plannedEnd
                                )}.`
                              : `Studio is working on ${activeMs.name} · next version expected ${fmtDate(
                                  activeMs.projectedEnd || activeMs.plannedEnd
                                )}.`
                            : clientHasNewVersionReady && activeMsLatestShared && activeMs
                              ? `${activeMs.name} V${activeMsLatestShared.number} is ready for your review.`
                              : !isClientViewer && studioPrimaryTarget && activeMs
                                ? `${activeMs.name} V${studioPrimaryTarget.number} (${studioPrimaryTarget.visibility}) is the latest cut on this milestone.`
                                : activeMs
                                  ? "Waiting for the next production milestone version."
                                  : "All scheduled milestones have been signed off."}
                    </p>
                    {!isClientViewer && studioPrimaryTarget && activeMs ? (
                      <Link
                        href={`/projects/${params.id}/review/${studioPrimaryTarget.id}`}
                        className="inline-flex items-center mt-4 h-10 px-4 rounded-pill border border-border-strong text-text-strong font-display font-medium text-[13px] hover:border-accent"
                      >
                        Review {activeMs.name} V{studioPrimaryTarget.number}
                        {studioPrimaryTarget.visibility === "internal" ? " (internal)" : ""}
                      </Link>
                    ) : openReviewTarget && activeMs ? (
                      <Link
                        href={`/projects/${params.id}/review/${openReviewTarget.id}`}
                        className="inline-flex items-center mt-4 h-10 px-4 rounded-pill border border-border-strong text-text-strong font-display font-medium text-[13px] hover:border-accent"
                      >
                        {clientHasNewVersionReady && activeMsLatestShared
                          ? `Review ${activeMs.name} V${activeMsLatestShared.number}`
                          : `Open ${activeMs.name} V${openReviewTarget.number} comments`}
                      </Link>
                    ) : null}
                  </section>

                  <section className="rounded-card bg-surface-1 border border-border px-6 py-5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-heading font-medium text-[16px] text-text-strong">Revision rounds</h3>
                      <span className="text-[12px] text-text-2 t-num">
                        Round {roundsUsed} of {totalAllowedRounds}
                        {extraRoundsGranted > 0 ? ` · ${extraRoundsGranted} extra` : ""}
                      </span>
                    </div>
                    <div
                      className="grid gap-1.5 mt-3"
                      style={{ gridTemplateColumns: `repeat(${Math.max(1, totalAllowedRounds)}, minmax(0, 1fr))` }}
                    >
                      {Array.from({ length: totalAllowedRounds }).map((_, i) => (
                        <div
                          key={i}
                          className={`h-2 rounded-pill ${i < roundsUsed ? "bg-accent" : "bg-surface-3"}`}
                        />
                      ))}
                    </div>
                    <p className="mt-3 text-[12px] text-text-3">
                      {Math.max(0, totalAllowedRounds - roundsUsed)} of {totalAllowedRounds} rounds left. Reopened fixes and approvals are always free.
                    </p>
                  </section>

                  {showBillingTab && (
                    <section className="rounded-card bg-surface-1 border border-border px-6 py-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-heading font-medium text-[16px] text-text-strong">Billing status</h3>
                        {isDesignHead && <span className="text-[12px] text-text-3">Amounts: Sales only</span>}
                      </div>
                      <div className="flex flex-col gap-2 mt-3 text-[13px]">
                        <div className="flex justify-between gap-2">
                          <span>Invoices</span>
                          <span className="text-text-strong">
                            {proj.paymentStatus ? String(proj.paymentStatus) : "No invoice issued yet"}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Change requests</span>
                          <span className="text-warning">{data.changeRequests.length} on record</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Final masters</span>
                          <span className="text-taupe">Locked until settled</span>
                        </div>
                      </div>
                    </section>
                  )}

                  <section className="rounded-card bg-surface-1 border border-border px-6 py-5">
                    <h3 className="font-heading font-medium text-[16px] text-text-strong mb-3">Activity</h3>
                    <div className="flex flex-col gap-3 text-[13px] leading-[20px]">
                      {(data.activity || []).slice(0, 6).map((ev) => (
                        <div key={ev.id}>
                          <span className="text-text-strong">{humanizeActivityVerb(ev.verb)}</span>
                          {ev.actor_name && <span className="text-text-2"> · {ev.actor_name}</span>}
                          <div className="text-[12px] text-text-3">{fmtDate(ev.created_at)}</div>
                        </div>
                      ))}
                      {(data.activity || []).length === 0 && (
                        <p className="text-text-3 text-xs">No activity recorded yet.</p>
                      )}
                    </div>
                  </section>
                </aside>
              </div>
            </>
          )}

          {/* P0 #1 & #2 Files Tab */}
          {activeTab === "files" && (
            <div className="space-y-6">
              {filesErr && (
                <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
                  {filesErr}
                </div>
              )}
              {filesMsg && (
                <div role="status" className="rounded-input bg-success-soft px-4 py-2.5 text-sm text-success">
                  {filesMsg}
                </div>
              )}

              {/* P0 #1 / Round 10 #1 Real version upload & versions list */}
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="t-section">Milestone versions</h2>
                    <p className="t-meta">
                      {isClientViewer
                        ? "Shared review cuts from the studio."
                        : "New uploads start as internal and process a watermarked proxy before they can be shared."}
                    </p>
                  </div>
                </div>

                {canUploadVersion && allMilestones.length > 0 && (() => {
                  const selectedUploadMs = allMilestones.find((m) => m.id === uploadMsId);
                  const uploadKind = selectedUploadMs?.deliverableKind || "video";
                  return (
                  <form
                    onSubmit={handleUploadVersion}
                    noValidate
                    className="rounded-input bg-surface-2 border border-border p-4 flex flex-wrap items-end gap-3"
                  >
                    <label className="space-y-1 flex-1 min-w-[180px]">
                      <span className="block text-xs text-text-3">Milestone</span>
                      <select
                        value={uploadMsId}
                        onChange={(e) => {
                          setUploadMsId(e.target.value);
                          setUploadVersionFiles([]);
                          if (versionFileInputRef.current) versionFileInputRef.current.value = "";
                        }}
                        className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      >
                        {allMilestones.map((m) => (
                          <option key={m.id} value={m.id}>
                            #{m.ordinal} {m.name} ({m.deliverableKind || "video"})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 flex-[2] min-w-[220px]">
                      <span className="block text-xs text-text-3">
                        {uploadKind === "stills"
                          ? "Still images (JPG / PNG / TIFF — select 1 or more) *"
                          : uploadKind === "3d"
                            ? "3D turntable (MP4 / MOV) or GLB model *"
                            : "Video file (MP4 / MOV) *"}
                      </span>
                      <input
                        ref={versionFileInputRef}
                        type="file"
                        multiple={uploadKind === "stills"}
                        accept={
                          uploadKind === "stills"
                            ? ".jpg,.jpeg,.png,.tif,.tiff,image/jpeg,image/png,image/tiff"
                            : uploadKind === "3d"
                              ? ".mp4,.mov,.glb,.gltf,video/*"
                              : "video/*"
                        }
                        onChange={(e) => setUploadVersionFiles(Array.from(e.target.files || []))}
                        className="w-full rounded-input bg-bg border border-border px-3 py-1.5 text-sm text-text"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={uploading}
                      className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm disabled:opacity-50"
                    >
                      {uploading ? "Uploading & processing…" : "Upload version"}
                    </button>
                  </form>
                  );
                })()}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {data.versions.map((v) => (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-input bg-surface-2 border border-border p-4"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="t-ui text-text-strong">
                            {v.milestone_name || "Milestone"} ·{" "}
                            {v.number !== null
                              ? `V${v.number}`
                              : v.proxy_status === "failed"
                                ? "Failed upload"
                                : "Processing upload"}
                          </p>
                          {/* Hide studio visibility pills ("Shared with client" / "Internal") from client users */}
                          {!isClientViewer && (
                            <span
                              className={`rounded-pill px-2 py-0.5 text-[11px] font-medium ${
                                v.visibility === "shared"
                                  ? "bg-client-soft text-client"
                                  : "bg-surface-3 text-text-2"
                              }`}
                            >
                              {v.visibility === "shared" ? "Shared with client" : "Internal"}
                            </span>
                          )}
                          {v.proxy_status === "processing" && (
                            <span className="rounded-pill bg-warning-soft text-warning px-2 py-0.5 text-[11px] font-medium">
                              Processing proxy…
                            </span>
                          )}
                          {v.proxy_status === "failed" && (
                            <span className="rounded-pill bg-danger-soft text-danger px-2 py-0.5 text-[11px] font-medium">
                              Processing failed
                            </span>
                          )}
                          {v.approved_at && (
                            <span className="rounded-pill bg-success-soft text-success px-2 py-0.5 text-[11px] font-medium">
                              Approved{v.approved_by_name ? ` by ${v.approved_by_name}` : ""}
                            </span>
                          )}
                        </div>
                        <p className="t-meta">
                          {v.deliverable_kind === "stills"
                            ? (() => {
                                const imgCount = Math.max(1, v.assets?.length || 1);
                                return `${imgCount} ${imgCount === 1 ? "image" : "images"}${
                                  v.size_bytes ? ` · ${formatBytes(Number(v.size_bytes))}` : ""
                                } · `;
                              })()
                            : v.filename
                              ? `${v.filename}${v.size_bytes ? ` (${formatBytes(Number(v.size_bytes))})` : ""} · `
                              : ""}
                          {v.uploader_name ? `Uploaded by ${v.uploader_name}` : "Studio cut"}
                          {v.created_at ? ` · ${fmtDate(v.created_at)}` : ""}
                        </p>
                        {v.proxy_status === "failed" && (
                          <p className="text-xs text-danger">
                            This file couldn&apos;t be processed — upload an MP4 or MOV (H.264)
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {v.visibility === "internal" &&
                          v.proxy_status === "ready" &&
                          (isDesignHead || isAdmin) &&
                          !me?.isPreview && (
                            <button
                              type="button"
                              onClick={async () => {
                                setFilesErr(null);
                                const res = await fetch(`/api/versions/${encodeURIComponent(v.id)}/share`, {
                                  method: "POST",
                                });
                                if (res.ok) {
                                  setFilesMsg(`Shared V${v.number} with client.`);
                                  await loadProject();
                                } else {
                                  const err = await res.json().catch(() => ({}));
                                  setFilesErr(err.error || "Could not share version.");
                                }
                              }}
                              className="rounded-pill bg-accent text-accent-on px-3 py-1.5 text-xs font-display font-semibold"
                            >
                              Share with client
                            </button>
                          )}
                        {v.proxy_status === "ready" ? (
                          <Link
                            href={`/projects/${params.id}/review/${v.id}`}
                            className="rounded-pill border border-border-strong px-3.5 py-1.5 text-xs font-display text-text-strong hover:border-accent"
                          >
                            Review
                          </Link>
                        ) : v.proxy_status === "failed" ? (
                          <>
                            {v.rendition_job_id && !me?.isPreview && (
                              <button
                                type="button"
                                disabled={retryingVersionId === v.id}
                                onClick={() => handleRetryVersion(v.id, v.rendition_job_id!)}
                                className="rounded-pill border border-border-strong px-3 py-1.5 text-xs font-display text-text-strong hover:border-accent disabled:opacity-50"
                              >
                                {retryingVersionId === v.id ? "Retrying…" : "Retry"}
                              </button>
                            )}
                            {(isDesignHead || isAdmin) && !me?.isPreview && (
                              <button
                                type="button"
                                onClick={() => handleRemoveFailedVersion(v.id)}
                                className="rounded-pill border border-danger/40 text-danger px-3 py-1.5 text-xs font-display hover:bg-danger-soft"
                              >
                                Remove
                              </button>
                            )}
                          </>
                        ) : (
                          <span className="text-xs text-text-3">Processing…</span>
                        )}
                      </div>
                    </div>
                  ))}
                  {data.versions.length === 0 && (
                    <p className="text-sm text-text-2">No review versions uploaded yet.</p>
                  )}
                </div>
              </section>

              {/* P0 #2 Project files (Brief, References, Assets) with per-file visibility */}
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
                <div>
                  <h2 className="t-section">Project files</h2>
                  <p className="t-meta">
                    {isClientViewer
                      ? "Upload briefs, visual references, and brand assets for your project team."
                      : "Upload briefs, visual references, and brand assets. Studio-only files stay hidden from clients."}
                  </p>
                </div>

                {!me?.isPreview && (
                  <form
                    onSubmit={handleUploadProjectFile}
                    className="rounded-input bg-surface-2 border border-border p-4 flex flex-wrap items-end gap-3"
                  >
                    <label className="space-y-1 flex-[2] min-w-[200px]">
                      <span className="block text-xs text-text-3">Choose file</span>
                      <input
                        ref={projectFileInputRef}
                        type="file"
                        onChange={(e) => setUploadFileObj(e.target.files?.[0] ?? null)}
                        className="w-full rounded-input bg-bg border border-border px-3 py-1.5 text-sm text-text"
                      />
                    </label>
                    <label className="space-y-1 min-w-[140px]">
                      <span className="block text-xs text-text-3">Folder</span>
                      <select
                        value={uploadFileCategory}
                        onChange={(e) => setUploadFileCategory(e.target.value as "brief" | "references" | "assets")}
                        className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      >
                        <option value="brief">Brief</option>
                        <option value="references">References</option>
                        <option value="assets">Assets</option>
                      </select>
                    </label>
                    {!isClientViewer && (
                      <label className="space-y-1 min-w-[160px]">
                        <span className="block text-xs text-text-3">Visibility</span>
                        <select
                          value={uploadFileVisibility}
                          onChange={(e) => setUploadFileVisibility(e.target.value as "client" | "studio")}
                          className="w-full rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                        >
                          <option value="client">Client-visible</option>
                          <option value="studio">Studio only</option>
                        </select>
                      </label>
                    )}
                    <button
                      type="submit"
                      disabled={uploading || !uploadFileObj}
                      className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm disabled:opacity-50"
                    >
                      Upload file
                    </button>
                  </form>
                )}

                <div className="divide-y divide-white/[0.06]">
                  {(data.files || []).map((f) => (
                    <div key={f.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-text-strong truncate">{f.filename}</span>
                          <span className="rounded-pill bg-surface-3 px-2 py-0.5 text-[11px] capitalize text-text-2">
                            {f.category || f.section}
                          </span>
                          {!isClientViewer && (
                            <span
                              className={`rounded-pill px-2 py-0.5 text-[11px] font-medium ${
                                f.visibility === "studio"
                                  ? "bg-warning-soft text-warning"
                                  : "bg-client-soft text-client"
                              }`}
                            >
                              {f.visibility === "studio" ? "Studio only" : "Client-visible"}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-text-3 mt-0.5">
                          {formatBytes(Number(f.size_bytes))}
                          {f.uploader_name ? ` · ${f.uploader_name}` : ""}
                          {f.created_at ? ` · ${fmtDate(f.created_at)}` : ""}
                        </div>
                      </div>
                      <a
                        href={`/api/files/${encodeURIComponent(f.id)}`}
                        className="rounded-pill border border-border-strong px-3.5 py-1.5 text-xs font-display text-text-strong hover:border-accent"
                      >
                        Download
                      </a>
                    </div>
                  ))}
                  {(data.files || []).length === 0 && (
                    <p className="py-4 text-sm text-text-2">No project files uploaded yet.</p>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* P0 #3 Messages Tab with composers */}
          {activeTab === "messages" && (
            <div className="space-y-4">
              {msgErr && (
                <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
                  {msgErr}
                </div>
              )}
              {msgNotice && (
                <div role="status" className="rounded-input bg-success-soft px-4 py-2.5 text-sm text-success">
                  {msgNotice}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {data.threads.map((t) => (
                  <section key={t.id} className="rounded-card bg-surface-1 border border-border p-6 flex flex-col gap-3">
                    <p className="t-eyebrow">
                      {t.kind === "internal" ? "Internal thread (Studio only)" : "Client thread"}
                    </p>
                    <div className="space-y-2 flex-1">
                      {t.messages.map((m) => (
                        <div key={m.id} className="rounded-input bg-surface-2 p-3 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-text-strong">{m.authorName}</strong>
                            {m.createdAt && <span className="text-[11px] text-text-3">{fmtDate(m.createdAt)}</span>}
                          </div>
                          <p className="mt-1 text-text">{m.body}</p>
                        </div>
                      ))}
                      {t.messages.length === 0 && (
                        <p className="text-sm text-text-3">No messages in this thread yet.</p>
                      )}
                    </div>
                    {!me?.isPreview && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handlePostThreadMessage(t.id);
                        }}
                        className="flex gap-2 pt-2 border-t border-border"
                      >
                        <input
                          value={threadDrafts[t.id] || ""}
                          onChange={(e) => setThreadDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))}
                          placeholder={
                            t.kind === "internal"
                              ? "Write an internal studio note…"
                              : "Write a message to the project team…"
                          }
                          className="flex-1 rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                        <button
                          type="submit"
                          className="h-10 px-4 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-xs"
                        >
                          Send
                        </button>
                      </form>
                    )}
                  </section>
                ))}

                {/* Deal notes (Sales & Admin ONLY) */}
                {isFinance && (
                  <section className="rounded-card bg-surface-1 border border-border p-6 flex flex-col gap-3">
                    <p className="t-eyebrow">Deal notes (Sales &amp; Admin only)</p>
                    <div className="space-y-2 flex-1">
                      {(data.dealNotes || []).map((dn) => (
                        <div key={dn.id} className="rounded-input bg-surface-2 p-3 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-text-strong">{dn.author_name || "Sales"}</strong>
                            {dn.created_at && <span className="text-[11px] text-text-3">{fmtDate(dn.created_at)}</span>}
                          </div>
                          <p className="mt-1 text-text-2">{dn.body}</p>
                        </div>
                      ))}
                      {(data.dealNotes || []).length === 0 && (
                        <p className="text-sm text-text-3">No deal notes recorded yet.</p>
                      )}
                    </div>
                    {!me?.isPreview && (
                      <form onSubmit={handlePostDealNote} className="flex gap-2 pt-2 border-t border-border">
                        <input
                          value={dealNoteDraft}
                          onChange={(e) => setDealNoteDraft(e.target.value)}
                          placeholder="Add a confidential deal note…"
                          className="flex-1 rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text"
                        />
                        <button
                          type="submit"
                          className="h-10 px-4 rounded-pill bg-surface-3 hover:bg-accent hover:text-accent-on text-text-strong font-display font-semibold text-xs transition"
                        >
                          Add note
                        </button>
                      </form>
                    )}
                  </section>
                )}
              </div>
            </div>
          )}

          {/* P0 #5 Billing Tab (Invoices, Payments + TDS, Overdue, Change Requests) */}
          {activeTab === "billing" && showBillingTab && (
            <div className="space-y-6">
              {billingErr && (
                <div role="alert" className="rounded-input border border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
                  {billingErr}
                </div>
              )}
              {billingMsg && (
                <div role="status" className="rounded-input bg-success-soft px-4 py-2.5 text-sm text-success">
                  {billingMsg}
                </div>
              )}

              {/* Invoices section */}
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="t-section">Invoices</h2>
                  {isDesignHead && <span className="t-meta">Status only — amounts visible to Sales / Admin</span>}
                </div>

                {/* Sales / Admin Record Invoice Form */}
                {isFinance && !me?.isPreview && (
                  <form
                    onSubmit={(e) => handleRecordInvoice(e, projectCurrency)}
                    className="rounded-input bg-surface-2 border border-border p-4 space-y-3"
                  >
                    <div className="text-sm font-medium text-text-strong">Record invoice ({projectCurrency})</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        value={invNumber}
                        onChange={(e) => setInvNumber(e.target.value)}
                        placeholder="Invoice number (e.g. INV-2611-01) *"
                        required
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      />
                      <input
                        value={invLabel}
                        onChange={(e) => setInvLabel(e.target.value)}
                        placeholder="Label / % (e.g. 50% Advance) *"
                        required
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      />
                      <select
                        value={invObligationId}
                        onChange={(e) => {
                          const id = e.target.value;
                          setInvObligationId(id);
                          const ob = data.obligations?.find((o) => o.id === id);
                          if (ob) {
                            setInvLabel(ob.label);
                            setInvSubtotal(String(ob.principal_minor / 100));
                          }
                        }}
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      >
                        <option value="">Link to obligation (optional)</option>
                        {(data.obligations || []).map((ob) => (
                          <option key={ob.id} value={ob.id}>
                            {ob.label} ({formatMinorMoney(ob.principal_minor, ob.currency)})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <input
                        type="number"
                        min="1"
                        step="any"
                        value={invSubtotal}
                        onChange={(e) => setInvSubtotal(e.target.value)}
                        placeholder={`Subtotal (${projectCurrency}) *`}
                        required
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={invTax}
                        onChange={(e) => setInvTax(e.target.value)}
                        placeholder={`Tax (${projectCurrency})`}
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                      <input
                        type="date"
                        value={invIssueDate}
                        onChange={(e) => setInvIssueDate(e.target.value)}
                        aria-label="Issue date"
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                      <input
                        type="date"
                        value={invDueDate}
                        onChange={(e) => setInvDueDate(e.target.value)}
                        aria-label="Due date"
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                    </div>
                    <button
                      type="submit"
                      className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm"
                    >
                      Record invoice
                    </button>
                  </form>
                )}

                {data.invoices && data.invoices.length > 0 ? (
                  <div className="space-y-3">
                    {data.invoices.map((inv) => {
                      const settled = Number(inv.paid_minor || 0) + Number(inv.tds_minor || 0);
                      const remaining = Math.max(0, Number(inv.total_minor) - settled);
                      return (
                        <div key={inv.id} className="rounded-input bg-surface-2 border border-border p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <p className="t-ui text-text-strong">
                                {inv.number} · {inv.label}
                              </p>
                              <p className="t-meta">
                                Status: <span className="capitalize">{inv.status.replace(/_/g, " ")}</span>
                                {inv.due_date ? ` · Due ${fmtDate(inv.due_date)}` : ""}
                                {settled > 0
                                  ? ` · Cash ${formatMinorMoney(Number(inv.paid_minor || 0), inv.currency)} · TDS ${formatMinorMoney(
                                      Number(inv.tds_minor || 0),
                                      inv.currency
                                    )}`
                                  : ""}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-3">
                              <span className="t-ui text-accent t-num">
                                {formatMinorMoney(Number(inv.total_minor), inv.currency)}
                              </span>
                              {isFinance && !me?.isPreview && inv.status !== "paid" && inv.status !== "void" && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPayingInvId(inv.id);
                                      setPayCash(String(remaining / 100));
                                      setPayTds("0");
                                    }}
                                    className="rounded-pill bg-success-soft text-success px-3 py-1 text-xs font-medium"
                                  >
                                    Record payment / TDS
                                  </button>
                                  {inv.status !== "overdue" && (
                                    <button
                                      type="button"
                                      onClick={() => handleMarkInvoiceOverdue(inv.id)}
                                      className="rounded-pill border border-danger/40 text-danger px-3 py-1 text-xs font-medium"
                                    >
                                      Mark overdue
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>

                          {payingInvId === inv.id && isFinance && (
                            <div className="rounded-input bg-bg border border-border p-3 space-y-2.5">
                              <div className="text-xs font-medium text-text-strong">
                                Record receipt (remaining balance: {formatMinorMoney(remaining, inv.currency)})
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={payCash}
                                  onChange={(e) => setPayCash(e.target.value)}
                                  placeholder="Cash received"
                                  className="rounded-input bg-surface-2 border border-border px-2.5 py-1.5 text-xs text-text t-num"
                                />
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={payTds}
                                  onChange={(e) => setPayTds(e.target.value)}
                                  placeholder="TDS deducted"
                                  className="rounded-input bg-surface-2 border border-border px-2.5 py-1.5 text-xs text-text t-num"
                                />
                                <input
                                  type="date"
                                  value={payDate}
                                  onChange={(e) => setPayDate(e.target.value)}
                                  className="rounded-input bg-surface-2 border border-border px-2.5 py-1.5 text-xs text-text t-num"
                                />
                                <select
                                  value={payMode}
                                  onChange={(e) => setPayMode(e.target.value)}
                                  className="rounded-input bg-surface-2 border border-border px-2.5 py-1.5 text-xs text-text"
                                >
                                  <option value="NEFT">NEFT / RTGS</option>
                                  <option value="UPI">UPI</option>
                                  <option value="Wire">International Wire</option>
                                  <option value="Cheque">Cheque</option>
                                </select>
                                <input
                                  value={payRef}
                                  onChange={(e) => setPayRef(e.target.value)}
                                  placeholder="UTR / Reference"
                                  className="rounded-input bg-surface-2 border border-border px-2.5 py-1.5 text-xs text-text"
                                />
                              </div>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleRecordPayment(inv.id)}
                                  className="rounded-pill bg-accent text-accent-on px-3.5 py-1 text-xs font-semibold"
                                >
                                  Save payment
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPayingInvId(null)}
                                  className="text-xs text-text-3"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="t-body text-text-2">No invoices recorded yet on this project.</p>
                )}
              </section>

              {/* Change Requests section */}
              <section className="rounded-card bg-surface-1 border border-border p-6 space-y-5">
                <h2 className="t-section">Change requests</h2>

                {(isFinance || isClientOwner) && !me?.isPreview && (
                  <form
                    onSubmit={(e) => handleRaiseChangeRequest(e, isFinance)}
                    className="rounded-input bg-surface-2 border border-border p-4 space-y-3"
                  >
                    <div className="text-sm font-medium text-text-strong">Raise change request</div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <select
                        value={crType}
                        onChange={(e) => setCrType(e.target.value as "extra_round" | "out_of_scope" | "timeline")}
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      >
                        <option value="extra_round">Extra feedback round</option>
                        <option value="out_of_scope">Out-of-scope addition</option>
                        <option value="timeline">Timeline adjustment</option>
                      </select>
                      <input
                        value={crDesc}
                        onChange={(e) => setCrDesc(e.target.value)}
                        placeholder="Description *"
                        required
                        className="sm:col-span-2 rounded-input bg-bg border border-border px-3 py-2 text-sm text-text"
                      />
                      <input
                        type="number"
                        min="0"
                        value={crDays}
                        onChange={(e) => setCrDays(e.target.value)}
                        placeholder="Days impact"
                        className="rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {isFinance && (
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={crAmount}
                          onChange={(e) => setCrAmount(e.target.value)}
                          placeholder={`Price before tax (${projectCurrency}, optional)`}
                          className="w-64 rounded-input bg-bg border border-border px-3 py-2 text-sm text-text t-num"
                        />
                      )}
                      <button
                        type="submit"
                        className="h-10 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-sm"
                      >
                        Raise change request
                      </button>
                    </div>
                  </form>
                )}

                {data.changeRequests.length === 0 ? (
                  <p className="text-sm text-text-2">No change requests on record.</p>
                ) : (
                  <div className="space-y-3">
                    {data.changeRequests.map((cr) => (
                      <div key={cr.id} className="rounded-input bg-surface-2 border border-border p-4 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="t-ui text-text-strong">{cr.description}</p>
                            <p className="t-meta">
                              {cr.type === "extra_round"
                                ? "Extra round"
                                : cr.type === "timeline"
                                  ? "Timeline adjustment"
                                  : "Scope addition"}
                              {cr.daysImpact ? ` · +${cr.daysImpact} working day(s)` : ""}
                              {" · "}
                              <span className="capitalize">{cr.status.replace(/_/g, " ")}</span>
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {!isDesignHead && cr.amountMinor !== undefined && cr.amountMinor !== null && (
                              <span className="t-ui text-accent t-num">
                                {formatMinorMoney(cr.amountMinor, cr.currency || projectCurrency)}
                              </span>
                            )}
                            {isFinance &&
                              !me?.isPreview &&
                              (cr.status === "awaiting_price" || cr.status === "pending_approval") && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPricingCrId(cr.id);
                                    setPriceCrAmount(
                                      cr.amountMinor !== undefined && cr.amountMinor !== null
                                        ? String(cr.amountMinor / 100)
                                        : ""
                                    );
                                    setPriceCrDays(String(cr.daysImpact || 0));
                                  }}
                                  className="rounded-pill border border-border-strong px-3 py-1 text-xs text-text-strong"
                                >
                                  Set price
                                </button>
                              )}
                            {isClientOwner && !me?.isPreview && cr.status === "pending_approval" && (
                              <>
                                {confirmingCrId === cr.id ? (
                                  <span className="inline-flex flex-wrap items-center gap-2 rounded-input bg-surface-1 border border-accent/50 px-3 py-1.5 text-xs">
                                    <span className="text-text-strong">
                                      Confirm approval
                                      {cr.amountMinor && cr.amountMinor > 0
                                        ? ` (${formatMinorMoney(cr.amountMinor, cr.currency || projectCurrency)})`
                                        : ""}
                                      ?
                                    </span>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        setConfirmingCrId(null);
                                        await handleDecideChangeRequest(cr.id, "approve");
                                      }}
                                      className="rounded-pill bg-accent text-accent-on px-3 py-1 font-semibold"
                                    >
                                      Confirm approval
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmingCrId(null)}
                                      className="text-text-3 hover:text-text-strong"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (cr.amountMinor && cr.amountMinor > 0) {
                                          setConfirmingCrId(cr.id);
                                        } else {
                                          handleDecideChangeRequest(cr.id, "approve");
                                        }
                                      }}
                                      className="rounded-pill bg-accent text-accent-on px-3.5 py-1 text-xs font-semibold"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDecideChangeRequest(cr.id, "decline")}
                                      className="rounded-pill border border-danger/40 text-danger px-3 py-1 text-xs font-medium"
                                    >
                                      Decline
                                    </button>
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {pricingCrId === cr.id && isFinance && (
                          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={priceCrAmount}
                              onChange={(e) => setPriceCrAmount(e.target.value)}
                              placeholder={`Amount (${projectCurrency})`}
                              className="w-40 rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text t-num"
                            />
                            <input
                              type="number"
                              min="0"
                              value={priceCrDays}
                              onChange={(e) => setPriceCrDays(e.target.value)}
                              placeholder="Days impact"
                              className="w-28 rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text t-num"
                            />
                            <button
                              type="button"
                              onClick={() => handlePriceChangeRequest(cr.id)}
                              className="rounded-pill bg-accent text-accent-on px-3.5 py-1 text-xs font-semibold"
                            >
                              Send for approval
                            </button>
                            <button
                              type="button"
                              onClick={() => setPricingCrId(null)}
                              className="text-xs text-text-3"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
