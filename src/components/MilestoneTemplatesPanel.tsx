"use client";

import { useEffect, useState } from "react";

export interface TemplateItemDraft {
  name: string;
  kind: "client_input" | "client_review" | "internal" | "delivery";
  plannedDays: number;
  completionRule: "client" | "studio" | "both";
  parallelWithPrev: boolean;
  deliverableKind: "video" | "stills" | "3d";
}

export interface MilestoneTemplateRow {
  id: string;
  name: string;
  isDefault: boolean;
  items: Array<TemplateItemDraft & { id: string; ordinal: number }>;
}

const DEFAULT_NEW_ITEMS: TemplateItemDraft[] = [
  { name: "Brief and assets locked", kind: "client_input", plannedDays: 0, completionRule: "both", parallelWithPrev: false, deliverableKind: "video" },
  { name: "First review", kind: "client_review", plannedDays: 2, completionRule: "client", parallelWithPrev: false, deliverableKind: "video" },
  { name: "Final delivery", kind: "delivery", plannedDays: 1, completionRule: "both", parallelWithPrev: false, deliverableKind: "video" },
];

export function MilestoneTemplatesPanel({ isPreview }: { isPreview?: boolean }) {
  const [templates, setTemplates] = useState<MilestoneTemplateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null); // "new" or template.id
  const [draftName, setDraftName] = useState("");
  const [draftItems, setDraftItems] = useState<TemplateItemDraft[]>([]);
  const [saving, setSaving] = useState(false);

  async function loadTemplates() {
    setLoading(true);
    const res = await fetch("/api/milestone-templates");
    if (res.ok) {
      const data = await res.json();
      setTemplates(data.templates || []);
    } else if (res.status === 404) {
      setError("Admin or Design Head access is required to manage milestone templates.");
    }
    setLoading(false);
  }

  useEffect(() => {
    loadTemplates();
  }, []);

  function startCreate() {
    setError(null);
    setNotice(null);
    setEditingId("new");
    setDraftName("");
    setDraftItems(DEFAULT_NEW_ITEMS.map((i) => ({ ...i })));
  }

  function startEdit(tpl: MilestoneTemplateRow) {
    setError(null);
    setNotice(null);
    setEditingId(tpl.id);
    setDraftName(tpl.name);
    setDraftItems(
      tpl.items.map((it) => ({
        name: it.name,
        kind: it.kind,
        plannedDays: it.plannedDays,
        completionRule: it.completionRule,
        parallelWithPrev: it.parallelWithPrev,
        deliverableKind: it.deliverableKind,
      }))
    );
  }

  function updateItem(idx: number, patch: Partial<TemplateItemDraft>) {
    setDraftItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }

  function addStepBeforeFinal() {
    setDraftItems((prev) => {
      if (prev.length < 2) return prev;
      const last = prev[prev.length - 1];
      const inserted: TemplateItemDraft = {
        name: "New milestone",
        kind: "client_review",
        plannedDays: 2,
        completionRule: "client",
        parallelWithPrev: false,
        deliverableKind: last.deliverableKind,
      };
      return [...prev.slice(0, prev.length - 1), inserted, last];
    });
  }

  function removeStep(idx: number) {
    if (idx === 0 || idx === draftItems.length - 1) return;
    setDraftItems((prev) => prev.filter((_, i) => i !== idx));
  }

  function moveStep(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    // Keep anchor 0 (Brief) first and anchor last (Final delivery) last
    if (idx <= 0 || idx >= draftItems.length - 1) return;
    if (nextIdx <= 0 || nextIdx >= draftItems.length - 1) return;
    setDraftItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!draftName.trim()) {
      setError("Template name is required.");
      return;
    }
    setSaving(true);
    const isNew = editingId === "new";
    const url = isNew ? "/api/milestone-templates" : `/api/milestone-templates/${encodeURIComponent(editingId!)}`;
    const res = await fetch(url, {
      method: isNew ? "POST" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: draftName.trim(), items: draftItems }),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setError(data.error || "Could not save milestone template.");
      return;
    }
    setEditingId(null);
    setNotice(isNew ? `Created template "${data.template.name}".` : `Updated template "${data.template.name}".`);
    await loadTemplates();
  }

  async function handleDelete(tpl: MilestoneTemplateRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/milestone-templates/${encodeURIComponent(tpl.id)}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not delete template.");
      return;
    }
    setNotice(`Deleted template "${tpl.name}".`);
    await loadTemplates();
  }

  if (loading) {
    return <div className="py-8 text-[13px] text-[#737378]">Loading milestone templates…</div>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="rounded-xl border border-[rgba(239,68,68,0.3)] bg-[rgba(239,68,68,0.1)] px-4 py-3 text-[13px] text-[#fca5a5]">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-[rgba(34,197,94,0.3)] bg-[rgba(34,197,94,0.1)] px-4 py-3 text-[13px] text-[#86efac]">
          {notice}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="font-display text-[18px] font-semibold text-[#f5f5f5]">Milestone templates</h2>
          <p className="text-[12.5px] text-[#a1a1a8]">
            Reusable production schedules for kickoff. Brief lock is always first and Final delivery is always last (renamable, never removable).
          </p>
        </div>
        {!isPreview && (
          <button
            type="button"
            onClick={startCreate}
            className="rounded-full bg-[#ff6b2b] px-4 py-2 text-[13px] font-semibold text-[#0a0a0b] hover:bg-[#ff7f45]"
          >
            + New template
          </button>
        )}
      </div>

      {editingId && (
        <form onSubmit={handleSave} className="rounded-2xl border border-[#ff6b2b]/40 bg-[#121214] p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="Template name (e.g. Packaging stills)"
              required
              className="flex-1 min-w-[220px] rounded-xl border border-white/[0.14] bg-[#0a0a0b] px-3.5 py-2 text-[14px] text-[#f5f5f5]"
            />
            <button
              type="button"
              onClick={addStepBeforeFinal}
              className="rounded-full border border-white/[0.16] px-3.5 py-1.5 text-[12px] text-[#f5f5f5] hover:border-[#ff6b2b]"
            >
              + Add milestone
            </button>
          </div>

          <div className="space-y-2">
            {draftItems.map((it, idx) => {
              const isFirst = idx === 0;
              const isLast = idx === draftItems.length - 1;
              const isAnchor = isFirst || isLast;
              return (
                <div
                  key={idx}
                  className="rounded-xl border border-white/[0.08] bg-[#18181c] p-3 grid grid-cols-1 md:grid-cols-12 gap-2 items-center text-[12.5px]"
                >
                  <div className="md:col-span-4 flex items-center gap-2">
                    <span className="text-[#737378] w-5 text-center t-num">{idx + 1}</span>
                    <input
                      value={it.name}
                      onChange={(e) => updateItem(idx, { name: e.target.value })}
                      required
                      className="flex-1 rounded-lg border border-white/[0.12] bg-[#0a0a0b] px-2.5 py-1.5 text-[#f5f5f5]"
                    />
                  </div>
                  <div className="md:col-span-1">
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={it.plannedDays}
                      onChange={(e) => updateItem(idx, { plannedDays: Math.max(0, Number(e.target.value) || 0) })}
                      aria-label={`Working days for ${it.name}`}
                      className="w-full rounded-lg border border-white/[0.12] bg-[#0a0a0b] px-2 py-1.5 text-[#f5f5f5] t-num"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <select
                      value={it.completionRule}
                      onChange={(e) =>
                        updateItem(idx, { completionRule: e.target.value as "client" | "studio" | "both" })
                      }
                      className="w-full rounded-lg border border-white/[0.12] bg-[#0a0a0b] px-2 py-1.5 text-[#f5f5f5]"
                    >
                      <option value="client">Sign-off: Client</option>
                      <option value="studio">Sign-off: Studio</option>
                      <option value="both">Sign-off: Both</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <select
                      value={it.deliverableKind}
                      onChange={(e) =>
                        updateItem(idx, { deliverableKind: e.target.value as "video" | "stills" | "3d" })
                      }
                      className="w-full rounded-lg border border-white/[0.12] bg-[#0a0a0b] px-2 py-1.5 text-[#f5f5f5]"
                    >
                      <option value="video">Video</option>
                      <option value="stills">Stills</option>
                      <option value="3d">3D</option>
                    </select>
                  </div>
                  <div className="md:col-span-1">
                    {!isFirst && (
                      <label className="inline-flex items-center gap-1 text-[11px] text-[#a1a1a8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={it.parallelWithPrev}
                          onChange={(e) => updateItem(idx, { parallelWithPrev: e.target.checked })}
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
                          onClick={() => moveStep(idx, -1)}
                          aria-label="Move up"
                          className="rounded-lg border border-white/[0.12] px-2 py-1 text-[11px] text-[#d4d4d8] disabled:opacity-30"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={idx >= draftItems.length - 2}
                          onClick={() => moveStep(idx, 1)}
                          aria-label="Move down"
                          className="rounded-lg border border-white/[0.12] px-2 py-1 text-[11px] text-[#d4d4d8] disabled:opacity-30"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          onClick={() => removeStep(idx)}
                          className="rounded-lg border border-[rgba(239,68,68,0.35)] px-2 py-1 text-[11px] text-[#fca5a5]"
                        >
                          Remove
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-[#737378]">
                        {isFirst ? "Start anchor" : "End anchor"}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-full bg-[#ff6b2b] px-4 py-2 text-[13px] font-semibold text-[#0a0a0b] disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save template"}
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className="rounded-full border border-white/[0.14] px-4 py-2 text-[13px] text-[#a1a1a8]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {templates.map((tpl) => {
          const totalDays = tpl.items.reduce((sum, it) => sum + (it.parallelWithPrev ? 0 : it.plannedDays), 0);
          return (
            <section
              key={tpl.id}
              className="rounded-2xl border border-white/[0.08] bg-[#121214] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-[16px] font-semibold text-[#f5f5f5]">{tpl.name}</h3>
                    <div className="text-[12px] text-[#737378] t-num">
                      {tpl.items.length} milestones · ~{totalDays} working days
                    </div>
                  </div>
                  {tpl.isDefault && (
                    <span className="rounded-full bg-[#ff6b2b]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#ff6b2b]">
                      Default
                    </span>
                  )}
                </div>

                <ol className="space-y-1.5 text-[12.5px]">
                  {tpl.items.map((it) => (
                    <li
                      key={it.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#18181c] px-3 py-1.5"
                    >
                      <span className="truncate text-[#e5e1e6]">
                        <span className="text-[#737378] mr-1.5 t-num">{it.ordinal}.</span>
                        {it.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-[#a1a1a8] t-num">
                        {it.plannedDays}d · {it.deliverableKind}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              {!isPreview && (
                <div className="flex items-center gap-2 pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => startEdit(tpl)}
                    className="rounded-full border border-white/[0.14] px-3 py-1 text-[12px] text-[#d4d4d8] hover:border-[#ff6b2b]"
                  >
                    Edit template
                  </button>
                  {!tpl.isDefault && (
                    <button
                      type="button"
                      onClick={() => handleDelete(tpl)}
                      className="rounded-full border border-[rgba(239,68,68,0.35)] px-3 py-1 text-[12px] text-[#fca5a5]"
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
