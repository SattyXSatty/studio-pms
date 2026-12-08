"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PreviewBanner } from "@/components/PreviewBanner";
import { formatRoleName } from "@/lib/policy/role-labels";
import { humanizeCode } from "@/lib/policy/human-copy";

interface ReviewComment {
  id: string;
  version_id: string;
  parent_comment_id?: string | null;
  author_name: string;
  audience?: "client" | "studio";
  asset_id?: string | null;
  frame: number | null;
  x_pct: number | null;
  y_pct: number | null;
  body: string;
  status: string;
  conflict_flagged: boolean;
  resolved_at?: string | null;
  resolved_by_name?: string | null;
}

interface ReviewVersionAsset {
  id: string;
  ordinal: number;
  filename: string;
  mime: string;
  previewUrl: string;
}

interface ReviewVersion {
  id: string;
  number: number | null;
  milestone_id?: string;
  milestone_name?: string | null;
  deliverable_kind?: "video" | "stills" | "3d" | string;
  visibility?: string;
  proxy_status?: string;
  duration_seconds?: number | null;
  approved_at?: string | null;
  approved_by_name?: string | null;
  assets?: ReviewVersionAsset[];
}

function formatTimecode(frame: number, fps = 25): string {
  const totalSec = Math.floor(frame / fps);
  const ff = frame % fps;
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `00:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

interface ReviewClientProps {
  projectId: string;
  versionId: string;
  streamUrl: string;
}

/**
 * Full-screen Review Page matching design/screens/05-review-client.html (desktop 70/30)
 * and design/screens/09-mobile-review.html (375 px mobile).
 */
export default function ReviewClient({ projectId, versionId, streamUrl }: ReviewClientProps) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fps = 25;

  const [me, setMe] = useState<{ name: string; side: "studio" | "client"; isPreview?: boolean } | null>(null);
  const [projectName, setProjectName] = useState("");
  const [clientName, setClientName] = useState("");
  const [memberRole, setMemberRole] = useState<string | null>(null);
  const [isBackup, setIsBackup] = useState(false);
  const [includedRounds, setIncludedRounds] = useState(3);
  const [extraRoundsGranted, setExtraRoundsGranted] = useState(0);
  const [roundsUsed, setRoundsUsed] = useState(0);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [versions, setVersions] = useState<ReviewVersion[]>([]);
  const [activeAssetId, setActiveAssetId] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [durationSeconds, setDurationSeconds] = useState<number | null>(null);
  const totalFrames =
    durationSeconds !== null && durationSeconds > 0
      ? Math.max(0, Math.round(durationSeconds * fps) - 1)
      : 0;
  const [isPlaying, setIsPlaying] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [pin, setPin] = useState<{ x: number; y: number; frame: number } | null>(null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [panelTab, setPanelTab] = useState<"client" | "studio">("client");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [notFoundState, setNotFoundState] = useState(false);

  // Studio reply state
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");

  // Inline confirm state (P1 #12 — no window.confirm)
  const [confirmAction, setConfirmAction] = useState<null | "approve" | "submit">(null);

  // Extra round request state (P0 #7)
  const [extraRoundNote, setExtraRoundNote] = useState("");
  const [extraRoundRequested, setExtraRoundRequested] = useState(false);

  const loadProject = useCallback(async () => {
    const [meRes, res] = await Promise.all([
      fetch("/api/me"),
      fetch(`/api/projects/${encodeURIComponent(projectId)}`),
    ]);
    if (res.status === 401 || meRes.status === 401) {
      const target = `/projects/${projectId}/review/${versionId}`;
      router.push(`/login?returnTo=${encodeURIComponent(target)}`);
      return;
    }
    if (meRes.ok) {
      const meData = await meRes.json();
      setMe(meData.user);
    }
    if (res.status === 404) {
      setNotFoundState(true);
      return;
    }
    const data = await res.json();
    const visibleVersions: ReviewVersion[] = data.versions || [];
    if (!visibleVersions.some((v) => v.id === versionId)) {
      setNotFoundState(true);
      return;
    }
    setProjectName(String(data.project.name || ""));
    setClientName(String(data.project.clientName || ""));
    setMemberRole(data.project.memberRole ? String(data.project.memberRole) : null);
    setIsBackup(Boolean(data.project.isBackupApprover));
    setIncludedRounds(Number(data.project.includedRounds || 3));
    setRoundsUsed(Number(data.project.roundsUsed || 0));
    setExtraRoundsGranted(Number(data.project.extraRoundsGranted ?? data.extraRoundsGranted ?? 0));
    setVersions(visibleVersions);
    const curV = visibleVersions.find((v) => v.id === versionId);
    if (curV?.duration_seconds !== undefined && curV?.duration_seconds !== null && Number(curV.duration_seconds) > 0) {
      setDurationSeconds(Number(curV.duration_seconds));
    }
    if (curV?.assets && curV.assets.length > 0) {
      setActiveAssetId((prev) => (prev && curV.assets?.some((a) => a.id === prev) ? prev : curV.assets![0].id));
    }
    setComments((data.comments || []).filter((c: ReviewComment) => c.version_id === versionId));
  }, [projectId, router, versionId]);

  useEffect(() => {
    loadProject();
  }, [loadProject]);

  const seekToFrame = useCallback(
    (targetFrame: number) => {
      const vid = videoRef.current;
      const clamped = Math.max(0, Math.min(totalFrames, targetFrame));
      if (vid) {
        vid.pause();
        vid.currentTime = (clamped + 0.1) / fps;
      }
      setIsPlaying(false);
      setFrame(clamped);
    },
    [fps, totalFrames]
  );

  const stepFrame = useCallback(
    (delta: number) => {
      setFrame((prev) => {
        const target = Math.max(0, Math.min(totalFrames, prev + delta));
        const vid = videoRef.current;
        if (vid) {
          vid.pause();
          vid.currentTime = (target + 0.1) / fps;
        }
        setIsPlaying(false);
        return target;
      });
      setPin(null);
    },
    [fps, totalFrames]
  );

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => undefined);
      setIsPlaying(true);
    } else {
      vid.pause();
      setIsPlaying(false);
    }
  }, []);

  // P1 #19: Smooth per-frame timecode updates via requestAnimationFrame while playing
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const vid = videoRef.current;
      if (vid && !vid.paused) {
        const nextFrame = Math.min(totalFrames, Math.floor(vid.currentTime * fps + 0.0001));
        setFrame((prev) => (prev === nextFrame ? prev : nextFrame));
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, fps, totalFrames]);

  const currentVersionObj = versions.find((v) => v.id === versionId);
  const stillsAssets: ReviewVersionAsset[] = currentVersionObj?.assets || [];
  const isStillsVersion =
    currentVersionObj?.deliverable_kind === "stills" ||
    (stillsAssets.length > 0 && stillsAssets.every((a) => a.mime?.startsWith("image/")));
  const activeAsset =
    stillsAssets.find((a) => a.id === activeAssetId) || stillsAssets[0] || null;
  const activeAssetIdx = activeAsset ? stillsAssets.findIndex((a) => a.id === activeAsset.id) : 0;

  // P1 #19: Global keyboard shortcuts (Space, ',', '.') for video only
  useEffect(() => {
    if (isStillsVersion) return;
    function onWindowKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === ",") {
        e.preventDefault();
        stepFrame(-1);
      } else if (e.key === ".") {
        e.preventDefault();
        stepFrame(1);
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      }
    }
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [isStillsVersion, stepFrame, togglePlay]);

  function handlePlacePin(e: React.MouseEvent<HTMLButtonElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const bounded = (n: number) => Math.max(0, Math.min(100, Math.round(n * 100)));
    const nextPin =
      e.detail === 0
        ? { x: 50, y: 50, frame }
        : {
            x: bounded((e.clientX - rect.left) / rect.width),
            y: bounded((e.clientY - rect.top) / rect.height),
            frame,
          };
    setPin(nextPin);
    setPinMode(false);
  }

  async function handleSaveDraft() {
    if (!draftText.trim()) {
      setStatusMsg("Enter your feedback first.");
      setStatusIsError(true);
      return;
    }
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/review-decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_draft",
        versionId,
        body: draftText.trim(),
        ...(isStillsVersion
          ? { ...(activeAsset ? { assetId: activeAsset.id } : {}) }
          : { frame, fps }),
        ...(pin ? { xPct: pin.x, yPct: pin.y } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not save draft."));
      setStatusIsError(true);
      return;
    }
    setDraftText("");
    setPin(null);
    setStatusMsg("Private draft saved (visible only to invited client members).");
    await loadProject();
  }

  async function handleSaveStudioComment() {
    if (!draftText.trim()) {
      setStatusMsg("Enter a frame note first.");
      setStatusIsError(true);
      return;
    }
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body: draftText.trim(),
        ...(isStillsVersion
          ? { ...(activeAsset ? { assetId: activeAsset.id } : {}) }
          : { frame, fps }),
        ...(pin ? { xPct: pin.x, yPct: pin.y } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not post studio note."));
      setStatusIsError(true);
      return;
    }
    setDraftText("");
    setPin(null);
    if (data.comment) {
      setComments((prev) => [...prev, data.comment]);
    }
    setStatusMsg("Studio note posted.");
  }

  async function handleResolveComment(commentId: string, resolved: boolean) {
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/comments/${encodeURIComponent(commentId)}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolved }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not update comment status."));
      setStatusIsError(true);
      return;
    }
    setStatusMsg(resolved ? "Comment marked resolved." : "Comment reopened.");
    await loadProject();
  }

  async function handleReplyComment(commentId: string) {
    if (!replyText.trim()) return;
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/comments/${encodeURIComponent(commentId)}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: replyText.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not post reply."));
      setStatusIsError(true);
      return;
    }
    setReplyingToId(null);
    setReplyText("");
    setStatusMsg("Reply posted.");
    await loadProject();
  }

  async function handleSubmitRound() {
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    setConfirmAction(null);
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.reason || data.error, "Could not submit feedback round."));
      setStatusIsError(true);
      return;
    }
    setStatusMsg(`Round ${data.round.ordinal} submitted to studio.`);
    await loadProject();
  }

  async function handleApproveVersion() {
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/versions/${encodeURIComponent(versionId)}/approve`, {
      method: "POST",
    });
    const data = await res.json().catch(() => ({}));
    setConfirmAction(null);
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not approve version."));
      setStatusIsError(true);
      return;
    }
    setStatusMsg(
      data.deduplicated
        ? "This version is already approved."
        : "Version approved — no revision round charged."
    );
    await loadProject();
  }

  async function handleRequestExtraRound(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    setStatusIsError(false);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/change-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "extra_round",
        description: extraRoundNote.trim() || `Extra feedback round requested on ${versionId}`,
        daysImpact: 1,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(humanizeCode(data.error, "Could not request an extra round."));
      setStatusIsError(true);
      return;
    }
    setExtraRoundNote("");
    setExtraRoundRequested(true);
    setStatusMsg("Extra round requested. Sales will price it and send it to the Client Owner for approval.");
  }

  if (notFoundState) {
    return (
      <main className="min-h-screen bg-bg p-6 space-y-3">
        <h1 className="t-page">Review not found</h1>
        <Link href="/projects" className="text-client underline">
          Return to projects
        </Link>
      </main>
    );
  }

  const isPreview = Boolean(me?.isPreview);
  const isClientViewer = me?.side === "client";
  const isApproved = Boolean(currentVersionObj?.approved_at);
  // Round 11 #1: Keep failed/processing uploads out of the version switcher until ready
  const readyVersions = versions.filter(
    (v) => (v.proxy_status === undefined || v.proxy_status === "ready") && v.number !== null
  );
  const milestoneVersions = currentVersionObj?.milestone_id
    ? readyVersions.filter((v) => v.milestone_id === currentVersionObj.milestone_id)
    : readyVersions;
  const sharedMilestoneVersions = milestoneVersions
    .filter((v) => v.visibility === "shared")
    .sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0));
  const latestSharedVersion = sharedMilestoneVersions[sharedMilestoneVersions.length - 1];
  const isLatestSharedVersion = !latestSharedVersion || latestSharedVersion.id === versionId;

  const totalAllowance = includedRounds + extraRoundsGranted;
  const roundsExhausted = roundsUsed >= totalAllowance;
  const nextRoundNumber = roundsUsed + 1;
  const isExtraRound = nextRoundNumber > includedRounds;
  const isLastRound = nextRoundNumber === totalAllowance;

  const canDecide = !isPreview && isClientViewer && (memberRole === "client_owner" || isBackup) && !isApproved;
  const clampedFrame = Math.max(0, Math.min(totalFrames, frame));
  const progressPct = totalFrames > 0 ? Math.min(100, Math.round((clampedFrame / totalFrames) * 100)) : 0;
  const durationLabel =
    durationSeconds !== null && durationSeconds > 0
      ? formatTimecode(Math.round(durationSeconds * fps), fps)
      : "--:--:--:--";

  // Separate top-level comments vs replies
  const allClientComments = comments.filter((c) => c.audience !== "studio");
  const allStudioComments = isClientViewer ? [] : comments.filter((c) => c.audience === "studio");
  const activePanelTab = isClientViewer ? "client" : panelTab;
  const tabPool = activePanelTab === "studio" ? allStudioComments : allClientComments;
  const topLevelComments = tabPool.filter((c) => !c.parent_comment_id);
  const repliesByParent = new Map<string, ReviewComment[]>();
  for (const c of tabPool) {
    if (c.parent_comment_id) {
      const arr = repliesByParent.get(c.parent_comment_id) ?? [];
      arr.push(c);
      repliesByParent.set(c.parent_comment_id, arr);
    }
  }

  // Saved pins visible on current frame (video) OR active image (stills)
  const visiblePins = topLevelComments
    .map((c, idx) => ({ comment: c, num: idx + 1 }))
    .filter(({ comment }) => {
      if (comment.x_pct === null || comment.y_pct === null) return false;
      if (isStillsVersion) {
        if (!activeAsset) return true;
        return comment.asset_id === activeAsset.id || (!comment.asset_id && activeAssetIdx === 0);
      }
      return comment.frame === frame || comment.id === selectedCommentId;
    });

  return (
    <div className="min-h-screen overflow-x-hidden bg-bg text-text font-body">
      <PreviewBanner isPreview={me?.isPreview} userName={me?.name} />

      {/* Header matching design/screens/05-review-client.html */}
      <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-4 px-4 md:px-6 py-2.5 min-h-[64px] bg-surface-1 border-b border-border">
        <div className="flex items-center gap-3 md:gap-4 min-w-0">
          <Link
            href={`/projects/${projectId}`}
            aria-label="Back to project"
            className="shrink-0 w-10 h-10 rounded-full border border-border flex items-center justify-center hover:border-accent"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#E5E1E6" strokeWidth="1.8" aria-hidden="true">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </Link>
          <div className="min-w-0">
            <div className="text-[12px] text-text-3 truncate">
              {projectName || projectId} {clientName ? `· ${clientName}` : ""}
            </div>
            <div className="font-heading font-medium text-[15px] md:text-[16px] leading-[22px] text-text-strong truncate">
              {currentVersionObj?.milestone_name
                ? `${currentVersionObj.milestone_name} · V${currentVersionObj.number}`
                : versionId}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between md:justify-end gap-2.5 w-full md:w-auto">
          {milestoneVersions.length > 0 && (
            <div role="group" aria-label="Version switcher" className="flex p-1 rounded-pill bg-bg border border-border">
              {milestoneVersions.map((v) => (
                <Link
                  key={v.id}
                  href={`/projects/${projectId}/review/${v.id}`}
                  className={`h-7 md:h-8 px-3 md:px-3.5 rounded-pill font-display font-medium text-[12.5px] md:text-[13px] inline-flex items-center ${
                    v.id === versionId ? "bg-surface-3 text-text-strong" : "text-text-2 hover:text-text-strong"
                  }`}
                >
                  V{v.number}
                </Link>
              ))}
            </div>
          )}

          <span className="shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-pill bg-client-soft text-client text-[12px] md:text-[12.5px] font-medium">
            {isBackup ? "Backup Approver" : memberRole ? formatRoleName(memberRole) : "Studio Reviewer"}
          </span>
        </div>
      </header>

      <main className={`px-4 md:px-6 py-5 ${canDecide ? "pb-28 md:pb-8" : "pb-8"}`}>
        <div className="max-w-[1392px] mx-auto flex flex-wrap gap-5 items-start">
          {/* Left 70% Media Viewer: Stills Image Gallery OR Video Player */}
          <section className="flex-[999_1_720px] min-w-0 flex flex-col gap-3">
            {isStillsVersion ? (
              <>
                <div className="relative aspect-video rounded-card overflow-hidden bg-[#050507] border border-white/[0.06] flex items-center justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={activeAsset ? activeAsset.previewUrl : streamUrl}
                    alt={activeAsset ? activeAsset.filename : "Review still"}
                    className="w-full h-full object-contain block select-none"
                  />

                  <span className="absolute left-4 top-3.5 px-2.5 py-1 rounded-pill bg-bg/75 text-[12px] text-text-2 t-num">
                    {currentVersionObj ? `V${currentVersionObj.number}` : versionId}
                    {stillsAssets.length > 0 ? ` · Image ${activeAssetIdx + 1} of ${stillsAssets.length}` : ""}
                    {" · Confidential review copy"}
                  </span>

                  {isApproved && (
                    <span className="absolute right-4 top-3.5 px-3 py-1 rounded-pill bg-success-soft text-success text-[12px] font-medium">
                      Approved{currentVersionObj?.approved_by_name ? ` by ${currentVersionObj.approved_by_name}` : ""}
                    </span>
                  )}

                  {visiblePins.map(({ comment, num }) => {
                    const isSelected = selectedCommentId === comment.id;
                    return (
                      <button
                        key={comment.id}
                        type="button"
                        onClick={() => setSelectedCommentId(comment.id)}
                        title={`${comment.author_name}: ${comment.body}`}
                        style={{ left: `${comment.x_pct}%`, top: `${comment.y_pct}%` }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 font-display font-semibold text-[12px] flex items-center justify-center transition ${
                          isSelected
                            ? "border-white bg-accent text-accent-on scale-110 z-20"
                            : comment.status === "resolved"
                              ? "border-success bg-success/80 text-accent-on z-10"
                              : "border-white bg-client text-accent-on z-10"
                        }`}
                      >
                        {num}
                      </button>
                    );
                  })}

                  {pinMode && (
                    <button
                      type="button"
                      onClick={handlePlacePin}
                      aria-label="Tap image to place pin or press Enter for centre"
                      className="absolute inset-0 bg-transparent border-2 border-client cursor-crosshair z-30"
                    />
                  )}

                  {pin && (
                    <span
                      style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-white bg-accent text-accent-on font-display font-semibold text-[13px] flex items-center justify-center pointer-events-none z-20"
                    >
                      +
                    </span>
                  )}
                </div>

                {/* Stills Toolbar + Thumbnail Gallery Strip (NO timecode or frame controls!) */}
                <div className="p-4 rounded-card bg-surface-1 border border-border space-y-3">
                  <div className="flex items-center justify-between gap-2.5 flex-wrap">
                    <div className="text-sm text-text-strong font-medium truncate">
                      {activeAsset ? `Image ${activeAssetIdx + 1}: ${activeAsset.filename}` : "Key visual preview"}
                    </div>
                    {!isApproved && !isPreview && (
                      <button
                        type="button"
                        onClick={() => setPinMode((v) => !v)}
                        className={`h-9 px-3.5 rounded-pill font-display text-[13px] ${
                          pinMode
                            ? "border border-client/60 bg-client-soft text-client"
                            : "border border-border text-text"
                        }`}
                      >
                        {pin ? `Pinned (${pin.x}%, ${pin.y}%)` : pinMode ? "Click image to place pin…" : "Pin point on image"}
                      </button>
                    )}
                  </div>

                  {stillsAssets.length > 1 && (
                    <div className="flex gap-2.5 overflow-x-auto pb-1" role="tablist" aria-label="Image gallery">
                      {stillsAssets.map((a, idx) => {
                        const isActive = activeAsset?.id === a.id;
                        const pinCount = topLevelComments.filter((c) => c.asset_id === a.id).length;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => {
                              setActiveAssetId(a.id);
                              setPin(null);
                            }}
                            className={`shrink-0 w-32 rounded-input overflow-hidden border text-left transition ${
                              isActive
                                ? "border-accent ring-1 ring-accent"
                                : "border-border hover:border-border-strong"
                            }`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={a.previewUrl}
                              alt={`Image ${idx + 1}: ${a.filename}`}
                              className="w-full h-16 object-cover bg-[#050507]"
                            />
                            <div className="px-2 py-1 bg-surface-2 flex items-center justify-between gap-1 text-[11px]">
                              <span className="text-text-strong truncate">Image {idx + 1}</span>
                              {pinCount > 0 && (
                                <span className="shrink-0 rounded-pill bg-client-soft text-client px-1.5 text-[10px] t-num">
                                  {pinCount}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
            <>
            <div className="relative aspect-video rounded-card overflow-hidden bg-[#050507] border border-white/[0.06]">
              <video
                ref={videoRef}
                playsInline
                preload="metadata"
                aria-label="25 fps review clip"
                className="w-full h-full object-contain block"
                onLoadedMetadata={() => {
                  const vid = videoRef.current;
                  if (vid && Number.isFinite(vid.duration) && vid.duration > 0) {
                    setDurationSeconds(vid.duration);
                  }
                }}
                onDurationChange={() => {
                  const vid = videoRef.current;
                  if (vid && Number.isFinite(vid.duration) && vid.duration > 0) {
                    setDurationSeconds(vid.duration);
                  }
                }}
                onTimeUpdate={() => {
                  const vid = videoRef.current;
                  if (!vid) return;
                  setFrame(Math.min(totalFrames, Math.floor(vid.currentTime * fps + 0.0001)));
                }}
                onPause={() => setIsPlaying(false)}
                onPlay={() => setIsPlaying(true)}
              >
                <source src={streamUrl} type="video/mp4" />
              </video>

              <span className="absolute left-4 top-3.5 px-2.5 py-1 rounded-pill bg-bg/75 text-[12px] text-text-2 t-num">
                {currentVersionObj ? `V${currentVersionObj.number}` : versionId} · 25 fps · Confidential review copy
              </span>

              {isApproved && (
                <span className="absolute right-4 top-3.5 px-3 py-1 rounded-pill bg-success-soft text-success text-[12px] font-medium">
                  Approved{currentVersionObj?.approved_by_name ? ` by ${currentVersionObj.approved_by_name}` : ""}
                </span>
              )}

              {/* Saved pins rendered on video frame (P0 #8) */}
              {visiblePins.map(({ comment, num }) => {
                const isSelected = selectedCommentId === comment.id;
                return (
                  <button
                    key={comment.id}
                    type="button"
                    onClick={() => {
                      setSelectedCommentId(comment.id);
                      if (comment.frame !== null) seekToFrame(comment.frame);
                    }}
                    title={`${comment.author_name}: ${comment.body}`}
                    style={{ left: `${comment.x_pct}%`, top: `${comment.y_pct}%` }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 font-display font-semibold text-[12px] flex items-center justify-center transition ${
                      isSelected
                        ? "border-white bg-accent text-accent-on scale-110 z-20"
                        : comment.status === "resolved"
                          ? "border-success bg-success/80 text-accent-on z-10"
                          : "border-white bg-client text-accent-on z-10"
                    }`}
                  >
                    {num}
                  </button>
                );
              })}

              {pinMode && (
                <button
                  type="button"
                  onClick={handlePlacePin}
                  aria-label="Tap to place pin or press Enter for centre"
                  className="absolute inset-0 bg-transparent border-2 border-client cursor-crosshair z-30"
                />
              )}

              {pin && (
                <span
                  style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-white bg-accent text-accent-on font-display font-semibold text-[13px] flex items-center justify-center pointer-events-none z-20"
                >
                  +
                </span>
              )}
            </div>

            {/* Scrub Bar & Frame Transport matching 05-review-client.html */}
            <div className="p-4 rounded-card bg-surface-1 border border-border">
              <div
                className="relative h-7 cursor-pointer"
                onClick={(e) => {
                  if (totalFrames <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  seekToFrame(Math.round(ratio * totalFrames));
                }}
              >
                <div className="absolute left-0 right-0 top-3 h-1 rounded-pill bg-surface-3" />
                <div
                  className="absolute left-0 top-3 h-1 rounded-pill bg-accent"
                  style={{ width: `${progressPct}%` }}
                />
                {topLevelComments
                  .filter((c) => c.frame !== null)
                  .map((c) => {
                    const markerFrame = Math.max(0, Math.min(totalFrames, c.frame || 0));
                    const markerPct = totalFrames > 0 ? Math.min(100, Math.round((markerFrame / totalFrames) * 100)) : 0;
                    return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedCommentId(c.id);
                        if (c.frame !== null) seekToFrame(markerFrame);
                      }}
                      title={`${c.author_name}: ${c.body}`}
                      style={{ left: `${markerPct}%` }}
                      className={`absolute top-0.5 w-1.5 h-3 -ml-0.5 rounded-sm ${
                        c.conflict_flagged ? "bg-warning" : c.status === "resolved" ? "bg-success" : "bg-client"
                      }`}
                    />
                    );
                  })}
                <span
                  style={{ left: `${progressPct}%` }}
                  className="absolute top-[7px] w-3.5 h-3.5 -ml-[7px] rounded-full bg-white border-[3px] border-accent pointer-events-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2.5 flex-wrap mt-2">
                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0 max-w-full">
                  <button
                    type="button"
                    onClick={() => stepFrame(-1)}
                    aria-label="Previous frame"
                    className="shrink-0 w-9 h-9 sm:w-10 sm:h-10 rounded-full border border-border flex items-center justify-center hover:border-accent text-xs sm:text-sm"
                  >
                    −1
                  </button>
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    className="shrink-0 w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold flex items-center justify-center"
                  >
                    {isPlaying ? "❚❚" : "▶"}
                  </button>
                  <button
                    type="button"
                    onClick={() => stepFrame(1)}
                    aria-label="Next frame"
                    className="shrink-0 w-9 h-9 sm:w-10 sm:h-10 rounded-full border border-border flex items-center justify-center hover:border-accent text-xs sm:text-sm"
                  >
                    +1
                  </button>
                  <div className="flex items-baseline gap-1 min-w-0 text-[12.5px] sm:text-[14px] t-num whitespace-nowrap">
                    <span className="font-medium text-text-strong">{formatTimecode(frame, fps)}</span>
                    <span className="text-text-3">/ {durationLabel}</span>
                  </div>
                </div>

                {!isApproved && !isPreview && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        videoRef.current?.pause();
                        setPinMode((v) => !v);
                      }}
                      className={`h-9 px-3.5 rounded-pill font-display text-[13px] ${
                        pinMode
                          ? "border border-client/60 bg-client-soft text-client"
                          : "border border-border text-text"
                      }`}
                    >
                      {pin ? `Pinned (${pin.x}%, ${pin.y}%)` : pinMode ? "Pin mode on" : "Pin point"}
                    </button>
                  </div>
                )}
              </div>
              <div className="mt-2 text-[12px] text-text-3">
                Space to play · , and . to step a frame · Click any comment to jump to its frame and pin
              </div>
            </div>
            </>
            )}
          </section>

          {/* Right 30% Feedback & Studio Notes Panel */}
          <aside className="flex-[1_1_380px] min-w-0 flex flex-col rounded-card bg-surface-1 border border-border">
            <div className="px-5 pt-4">
              {isClientViewer ? (
                <h2 className="font-heading font-semibold text-[18px] leading-[26px] tracking-[-0.02em] text-text-strong">
                  Client feedback ({allClientComments.filter((c) => !c.parent_comment_id).length})
                </h2>
              ) : (
                <div className="flex gap-4 border-b border-border text-[13.5px]">
                  <button
                    type="button"
                    onClick={() => setPanelTab("client")}
                    className={`border-b-2 pb-2.5 font-heading font-semibold transition ${
                      activePanelTab === "client"
                        ? "border-accent text-text-strong"
                        : "border-transparent text-text-3 hover:text-text"
                    }`}
                  >
                    Client feedback ({allClientComments.filter((c) => !c.parent_comment_id).length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPanelTab("studio")}
                    className={`border-b-2 pb-2.5 font-heading font-semibold transition ${
                      activePanelTab === "studio"
                        ? "border-accent text-text-strong"
                        : "border-transparent text-text-3 hover:text-text"
                    }`}
                  >
                    Studio notes ({allStudioComments.filter((c) => !c.parent_comment_id).length})
                  </button>
                </div>
              )}

              {isClientViewer ? (
                <div className="flex items-center gap-2 mt-2 text-[12px] text-text-2">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#A8A4AB" strokeWidth="1.8" aria-hidden="true">
                    <rect x="5" y="11" width="14" height="10" rx="2" />
                    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                  </svg>
                  Private client drafts are invisible to the studio until submitted.
                </div>
              ) : activePanelTab === "studio" ? (
                <div className="mt-2.5 text-[12px] text-text-2">
                  Internal studio notes — never visible to clients and never count toward rounds.
                </div>
              ) : (
                <div className="mt-2.5 text-[12px] text-text-2">
                  {isStillsVersion
                    ? "Submitted client feedback on this version. Click a comment to jump to its image."
                    : "Submitted client feedback on this version. Click a comment to seek its frame."}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2.5 px-5 py-3.5">
              {isApproved && (
                <div className="rounded-input bg-success-soft border border-success/30 p-3 text-[12.5px] text-success">
                  This version has been approved{currentVersionObj?.approved_by_name ? ` by ${currentVersionObj.approved_by_name}` : ""}. Comments and decisions are now locked.
                </div>
              )}

              {topLevelComments.map((c, idx) => {
                const replies = repliesByParent.get(c.id) || [];
                const isSelected = selectedCommentId === c.id;
                const isResolved = c.status === "resolved";
                return (
                  <article
                    key={c.id}
                    onClick={() => {
                      setSelectedCommentId(c.id);
                      if (isStillsVersion && c.asset_id) {
                        setActiveAssetId(c.asset_id);
                      } else if (c.frame !== null) {
                        seekToFrame(c.frame);
                      }
                    }}
                    className={`cursor-pointer p-3.5 rounded-input bg-surface-2 border transition ${
                      isSelected
                        ? "border-accent"
                        : c.conflict_flagged
                          ? "border-warning/40"
                          : "border-white/[0.06] hover:border-white/20"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`shrink-0 w-6 h-6 rounded-full font-display font-semibold text-[12px] flex items-center justify-center ${
                            isResolved
                              ? "bg-success text-accent-on"
                              : activePanelTab === "studio"
                                ? "bg-accent text-accent-on"
                                : "bg-client text-accent-on"
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="font-medium text-text-strong text-[13.5px] truncate">{c.author_name}</span>
                        <span
                          className={`text-[11px] capitalize ${
                            isResolved ? "text-success" : "text-text-3"
                          }`}
                        >
                          {c.status.replace(/_/g, " ")}
                        </span>
                      </span>
                      {isStillsVersion ? (
                        <span className="shrink-0 text-[12px] t-num text-client">
                          {c.asset_id
                            ? `Image ${Math.max(1, stillsAssets.findIndex((a) => a.id === c.asset_id) + 1)}`
                            : "Image 1"}
                          {c.x_pct !== null ? " · pin" : ""}
                        </span>
                      ) : c.frame !== null ? (
                        <span className="shrink-0 text-[12px] t-num text-client">
                          {formatTimecode(c.frame, fps)}
                          {c.x_pct !== null ? " · pin" : ""}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-2 text-[13.5px] leading-[21px] text-text">{c.body}</p>
                    {c.conflict_flagged && (
                      <span className="inline-flex items-center mt-2 h-[22px] px-2 rounded-pill bg-warning-soft text-warning text-[11.5px] font-medium">
                        Flagged conflict — resolve before submitting
                      </span>
                    )}

                    {/* Threaded replies (P0 #8) */}
                    {replies.length > 0 && (
                      <div className="mt-2.5 pl-3 border-l-2 border-white/10 space-y-2">
                        {replies.map((r) => (
                          <div key={r.id} className="text-[12.5px]">
                            <span className="font-medium text-text-strong">{r.author_name}: </span>
                            <span className="text-text-2">{r.body}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Studio resolve & reply controls on client comments (P0 #8) */}
                    {!isClientViewer && !isPreview && activePanelTab === "client" && (
                      <div
                        className="mt-2.5 flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handleResolveComment(c.id, !isResolved)}
                          className={`rounded-pill px-2.5 py-1 text-[11px] font-medium ${
                            isResolved
                              ? "border border-border text-text-2 hover:text-text-strong"
                              : "bg-success-soft text-success"
                          }`}
                        >
                          {isResolved ? "Reopen" : "Mark resolved"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setReplyingToId(replyingToId === c.id ? null : c.id);
                            setReplyText("");
                          }}
                          className="rounded-pill border border-border px-2.5 py-1 text-[11px] text-text-2 hover:text-text-strong"
                        >
                          Reply
                        </button>
                      </div>
                    )}

                    {replyingToId === c.id && (
                      <div
                        className="mt-2 flex gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder="Write a reply to the client…"
                          className="flex-1 rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                        />
                        <button
                          type="button"
                          onClick={() => handleReplyComment(c.id)}
                          className="rounded-pill bg-accent text-accent-on px-3 py-1 text-xs font-semibold"
                        >
                          Send
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}

              {isPreview ? (
                <div className="rounded-input bg-bg border border-white/10 p-3 text-[12.5px] text-text-3">
                  Read-only preview mode — commenting, round submission, and approvals are disabled.
                </div>
              ) : isApproved ? null : isClientViewer ? (
                <div className="flex flex-col gap-2 p-3 rounded-input bg-bg border border-white/15">
                  <span className="text-[12px] text-text-3 t-num">
                    {isStillsVersion
                      ? `Comment on Image ${activeAssetIdx + 1}${pin ? ` · pin (${pin.x}%, ${pin.y}%)` : ""}`
                      : `Comment at ${formatTimecode(frame, fps)}`}
                  </span>
                  <textarea
                    rows={2}
                    value={draftText}
                    onFocus={() => !isStillsVersion && videoRef.current?.pause()}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder="Describe the change you want…"
                    className="resize-none bg-transparent border-0 outline-none text-text text-[13.5px] leading-[20px]"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleSaveDraft}
                      className="h-8 px-3.5 rounded-pill bg-surface-3 hover:bg-accent hover:text-accent-on text-text-strong font-display font-medium text-[13px] transition"
                    >
                      Add draft
                    </button>
                  </div>
                </div>
              ) : activePanelTab === "studio" ? (
                <div className="flex flex-col gap-2 p-3 rounded-input bg-bg border border-white/15">
                  <span className="text-[12px] text-text-3 t-num">
                    {isStillsVersion
                      ? `Studio note on Image ${activeAssetIdx + 1}${pin ? ` · pin (${pin.x}%, ${pin.y}%)` : ""}`
                      : `Studio note at ${formatTimecode(frame, fps)}`}
                  </span>
                  <textarea
                    rows={2}
                    value={draftText}
                    onFocus={() => !isStillsVersion && videoRef.current?.pause()}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder={
                      isStillsVersion
                        ? "Add an internal studio note on this image…"
                        : "Add an internal frame-anchored studio note…"
                    }
                    className="resize-none bg-transparent border-0 outline-none text-text text-[13.5px] leading-[20px]"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleSaveStudioComment}
                      className="h-8 px-3.5 rounded-pill bg-surface-3 hover:bg-accent hover:text-accent-on text-text-strong font-display font-medium text-[13px] transition"
                    >
                      Add studio note
                    </button>
                  </div>
                </div>
              ) : null}

              {/* P0 #7 Rounds exhausted -> Request extra round CTA */}
              {isClientViewer && !isPreview && !isApproved && roundsExhausted && (
                <form
                  onSubmit={handleRequestExtraRound}
                  className="rounded-input bg-warning-soft border border-warning/40 p-3.5 space-y-2.5"
                >
                  <div className="text-xs font-semibold text-warning">
                    {extraRoundsGranted > 0
                      ? `${includedRounds} included + ${extraRoundsGranted} extra ${
                          extraRoundsGranted === 1 ? "round" : "rounds"
                        } used`
                      : `All ${includedRounds} included rounds have been used`}
                  </div>
                  <p className="text-xs text-text-2">
                    Approving this version is always free. Need another feedback round? Request one below for Sales to price.
                  </p>
                  {extraRoundRequested ? (
                    <p className="text-xs text-success font-medium">Extra round request submitted.</p>
                  ) : (
                    <>
                      <input
                        value={extraRoundNote}
                        onChange={(e) => setExtraRoundNote(e.target.value)}
                        placeholder="Optional note for the extra round…"
                        className="w-full rounded-input bg-bg border border-border px-2.5 py-1.5 text-xs text-text"
                      />
                      <button
                        type="submit"
                        className="h-9 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                      >
                        Request extra round
                      </button>
                    </>
                  )}
                </form>
              )}
            </div>

            {canDecide && (
              <div className="fixed bottom-0 inset-x-0 z-40 bg-surface-1/95 backdrop-blur-md border-t border-border px-4 py-3 flex flex-col gap-2 md:static md:z-auto md:mt-auto md:bg-transparent md:backdrop-blur-none md:px-5 md:py-4 md:gap-3">
                {/* Inline confirmation step (P1 #12) */}
                {confirmAction === "approve" ? (
                  <div className="rounded-input bg-surface-2 border border-success/40 p-3 space-y-2">
                    <p className="text-xs text-text-strong font-medium">
                      Confirm approval of V{currentVersionObj?.number}? This uses 0 rounds and locks this version.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleApproveVersion}
                        className="h-9 px-4 rounded-pill bg-success text-accent-on font-display font-semibold text-xs"
                      >
                        Yes, approve version
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="h-9 px-3 text-xs text-text-2"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : confirmAction === "submit" ? (
                  <div className="rounded-input bg-surface-2 border border-accent/40 p-3 space-y-2">
                    <p className="text-xs text-text-strong font-medium">
                      {isExtraRound
                        ? `Submit your draft comments as extra round (${nextRoundNumber} of ${totalAllowance})?`
                        : `Submit your draft comments as Round ${nextRoundNumber} of ${totalAllowance}?`}
                    </p>
                    {isLastRound && (
                      <p className="rounded-input bg-warning-soft text-warning px-2.5 py-1.5 text-xs font-medium">
                        {isExtraRound
                          ? `Heads up: this is your last extra round (${nextRoundNumber} of ${totalAllowance}).`
                          : `Heads up: this is your last included feedback round (${nextRoundNumber} of ${totalAllowance}).`}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleSubmitRound}
                        className="h-9 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-xs"
                      >
                        Confirm &amp; submit round
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="h-9 px-3 text-xs text-text-2"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2.5 flex-wrap max-w-[1392px] mx-auto w-full md:max-w-none">
                    <button
                      type="button"
                      disabled={!isLatestSharedVersion}
                      title={!isLatestSharedVersion ? "Only the latest shared version can be approved" : undefined}
                      onClick={() => setConfirmAction("approve")}
                      className="flex-[1_1_130px] h-11 md:h-12 rounded-pill border border-border-strong text-text-strong font-display font-medium text-[13.5px] md:text-[14px] hover:border-success hover:text-success disabled:opacity-40"
                    >
                      Approve version
                    </button>
                    <button
                      type="button"
                      disabled={roundsExhausted}
                      onClick={() => setConfirmAction("submit")}
                      className="flex-[2_1_170px] h-11 md:h-12 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[13.5px] md:text-[14px] disabled:opacity-40"
                    >
                      Submit round
                    </button>
                  </div>
                )}

                <p className="hidden md:block text-[12px] text-text-3">
                  {!isLatestSharedVersion
                    ? "Only the latest shared version of this milestone can be approved."
                    : `Round ${roundsUsed} of ${totalAllowance}${extraRoundsGranted > 0 ? ` · ${extraRoundsGranted} extra` : ""} · Approving uses no revision round.`}
                </p>
              </div>
            )}

            {statusMsg && (
              <p
                role={statusIsError ? "alert" : "status"}
                className={`px-5 pb-4 text-[12.5px] ${statusIsError ? "text-danger" : "text-client"}`}
              >
                {statusMsg}
              </p>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
