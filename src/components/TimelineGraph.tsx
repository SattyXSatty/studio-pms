"use client";

import React from "react";

export interface TimelineMilestone {
  id: string;
  name: string;
  ordinal: number;
  kind?: string;
  status: string;
  plannedDays: number;
  parallelWithPrev: boolean;
  completionRule?: string;
  deliverableKind?: "video" | "stills" | "3d" | string;
  plannedStart?: string | null;
  plannedEnd: string | null;
  actualStart?: string | null;
  actualEnd: string | null;
  projectedEnd: string | null;
  ownerId?: string | null;
  ownerName?: string | null;
}

export interface TimelineGraphProps {
  today?: string;
  briefLockedAt?: string | null;
  originalDueDate: string | null;
  currentDueDate: string | null;
  projectedFinish: string | null;
  contractedDays?: number;
  health: "on_track" | "at_risk" | "delayed";
  ballInCourt: "client" | "studio" | "on_hold";
  netCriticalDelayMinutes: number;
  clientDelayDays?: number;
  approvedExtensionDays?: number;
  milestones: TimelineMilestone[];
  clientWaitSegments?: Array<{ id: string; reason: string; milestone_id?: string | null }>;
  approvedDateAdjustments?: Array<{ id: string; days_added: number; reason: string; approved_at?: string }>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}`;
}

function parseUtcDay(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function addCalDays(d: Date, days: number): Date {
  const n = new Date(d.getTime());
  n.setUTCDate(n.getUTCDate() + days);
  return n;
}

function isoOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function shortMilestoneLabel(name: string, briefLocked: boolean): string {
  if (name.toLowerCase().startsWith("brief")) {
    return briefLocked ? "Brief locked" : "Clock starts at brief lock";
  }
  if (name.toLowerCase().startsWith("styleframes")) return "Styleframes";
  if (name.toLowerCase().startsWith("3d model")) return "3D modeling";
  if (name.toLowerCase().startsWith("look-dev")) return "Look-dev";
  if (name.toLowerCase().startsWith("animation")) return "Animation";
  if (name.toLowerCase().startsWith("lighting")) return "Lighting";
  if (name.toLowerCase().startsWith("comp")) return "Comp";
  if (name.toLowerCase().startsWith("final")) return "Delivery";
  return name.length > 14 ? `${name.slice(0, 13)}…` : name;
}

function currentStudioIsoDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Date-scaled Read-Only Pipeline Timeline Graph matching design/screens/03-project-workspace.html.
 * Renders Sunday shaded columns, Today orange dashed marker, ghost original due flag vs. white due flag,
 * hatched periwinkle client-wait segment, orange progress & active dashed line, glowing active node,
 * checkmark done nodes, collision-free labels with dates always visible, and bottom date axis.
 * Switches to vertical stepper below 768 px.
 */
export function TimelineGraph(props: TimelineGraphProps) {
  const {
    today = currentStudioIsoDate(),
    briefLockedAt,
    originalDueDate,
    currentDueDate,
    projectedFinish,
    contractedDays = 12,
    health,
    netCriticalDelayMinutes,
    clientDelayDays: clientDelayDaysProp,
    approvedExtensionDays: approvedExtensionDaysProp,
    approvedDateAdjustments,
    milestones,
  } = props;

  const doneCount = milestones.filter((m) => m.status === "done").length;
  const totalCount = milestones.length;

  // Determine date range for the X axis
  const allDates: string[] = [];
  if (briefLockedAt) allDates.push(briefLockedAt.slice(0, 10));
  if (originalDueDate) allDates.push(originalDueDate.slice(0, 10));
  if (currentDueDate) allDates.push(currentDueDate.slice(0, 10));
  if (projectedFinish) allDates.push(projectedFinish.slice(0, 10));
  for (const m of milestones) {
    if (m.actualEnd) allDates.push(m.actualEnd.slice(0, 10));
    if (m.projectedEnd) allDates.push(m.projectedEnd.slice(0, 10));
    if (m.plannedEnd) allDates.push(m.plannedEnd.slice(0, 10));
  }
  allDates.sort();

  const startIso = allDates[0] || today;
  const endIso = allDates[allDates.length - 1] || today;
  const startDate = parseUtcDay(startIso);
  let endDate = parseUtcDay(endIso);
  const rawSpan = Math.round((endDate.getTime() - startDate.getTime()) / 86400000);
  const totalDays = Math.max(12, Math.min(30, rawSpan));
  if (rawSpan < totalDays) {
    endDate = addCalDays(startDate, totalDays);
  }

  const leftPad = 56;
  const rightPad = 1256;
  const trackSpan = rightPad - leftPad;
  const dayWidth = trackSpan / Math.max(1, totalDays);

  const xForDate = (iso: string | null | undefined, fallbackIdx?: number): number => {
    if (!iso) {
      if (fallbackIdx !== undefined && totalCount > 1) {
        return leftPad + (trackSpan * fallbackIdx) / (totalCount - 1);
      }
      return leftPad;
    }
    const diff = Math.round((parseUtcDay(iso).getTime() - startDate.getTime()) / 86400000);
    const clamped = Math.max(0, Math.min(totalDays, diff));
    return leftPad + clamped * dayWidth;
  };

  // Build day ticks + Sunday shaded columns
  const dayTicks: Array<{ iso: string; dayNum: number; isSunday: boolean; isFirst: boolean; x: number }> = [];
  for (let i = 0; i <= totalDays; i++) {
    const d = addCalDays(startDate, i);
    const iso = isoOf(d);
    dayTicks.push({
      iso,
      dayNum: d.getUTCDate(),
      isSunday: d.getUTCDay() === 0,
      isFirst: i === 0,
      x: leftPad + i * dayWidth,
    });
  }

  // Compute node positions + collision-free label staggering
  const rawNodes = milestones.map((m, idx) => {
    const nodeDate = m.actualEnd || m.projectedEnd || m.plannedEnd;
    const x = xForDate(nodeDate, idx);
    const plannedX = m.plannedEnd ? xForDate(m.plannedEnd, idx) : x;
    return { ...m, nodeDate, x, plannedX };
  });

  // Track last X occupied on row 0 vs row 1 so adjacent labels within 92px never collide
  let lastRow0X = -Infinity;
  const nodes = rawNodes.map((n) => {
    const collidesRow0 = n.x - lastRow0X < 92;
    const labelRow = collidesRow0 ? 1 : 0;
    if (labelRow === 0) {
      lastRow0X = n.x;
    }
    return { ...n, labelRow };
  });

  const lastDoneNode = [...nodes].reverse().find((n) => n.status === "done");
  const activeNode =
    nodes.find((n) => ["in_progress", "changes_requested", "with_client", "blocked_client"].includes(n.status)) ??
    nodes.find((n) => n.status !== "done");

  const todayX = xForDate(today);
  const origDueX = originalDueDate ? xForDate(originalDueDate) : null;
  const curDueX = currentDueDate ? xForDate(currentDueDate) : rightPad;
  const forecastX = projectedFinish ? xForDate(projectedFinish) : curDueX;
  const hasOverrun = Boolean(projectedFinish && currentDueDate && projectedFinish > currentDueDate);
  const hasDueShift = Boolean(originalDueDate && currentDueDate && currentDueDate > originalDueDate);
  const approvedDays =
    approvedExtensionDaysProp !== undefined
      ? approvedExtensionDaysProp
      : (approvedDateAdjustments || []).reduce((sum, a) => sum + Number(a.days_added || 0), 0);

  // Only show hatched "client review" wait bar for real client response delays (never for approved scope/timeline changes!)
  const clientWaitDays =
    clientDelayDaysProp !== undefined && clientDelayDaysProp > 0
      ? clientDelayDaysProp
      : netCriticalDelayMinutes > 0
        ? Math.ceil(netCriticalDelayMinutes / 480)
        : hasDueShift && approvedDays === 0 && originalDueDate && currentDueDate
          ? Math.max(
              1,
              Math.round((parseUtcDay(currentDueDate).getTime() - parseUtcDay(originalDueDate).getTime()) / 86400000)
            )
          : 0;

  // Position client-wait hatched block before the first shifted done milestone (or milestone 3)
  const shiftedNode = nodes.find((n) => n.status === "done" && n.plannedEnd && n.actualEnd && n.actualEnd > n.plannedEnd) || nodes[2];
  const waitBlockX = shiftedNode ? Math.max(leftPad + dayWidth, shiftedNode.x - dayWidth) : leftPad + dayWidth * 4;

  // Position approved-change extension bar at the END of the timeline, right between originalDueDate and currentDueDate
  const approvedStartX = origDueX !== null ? Math.min(origDueX, curDueX - Math.max(12, dayWidth * 0.6)) : Math.max(leftPad, curDueX - dayWidth * Math.max(1, approvedDays));
  const approvedWidth = Math.max(12, curDueX - approvedStartX);

  const behindSummary =
    health === "on_track"
      ? "On track"
      : health === "at_risk"
        ? "1 day behind"
        : "Delayed";

  return (
    <section
      className="rounded-card bg-surface-1 border border-border p-6"
      aria-label="Production timeline"
    >
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="t-eyebrow">Timeline</div>
          <h2 className="mt-1 font-heading font-semibold text-[20px] leading-[28px] tracking-[-0.02em] text-text-strong">
            {doneCount} of {totalCount} milestones done · {behindSummary}
          </h2>
          <p className="mt-0.5 text-[13px] text-text-2">
            {contractedDays} working days
            {briefLockedAt
              ? ` from brief lock on ${fmtShortDate(briefLockedAt)}`
              : " · Clock starts at brief lock"}{" "}
            · Mon–Sat
          </p>
        </div>
        <div className="flex gap-4 flex-wrap text-[12px] text-text-2">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-accent inline-block" />
            Done
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-accent inline-block" />
            Studio working
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-client inline-block" />
            With client
          </span>
          {clientWaitDays > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="w-4 h-2 rounded-[2px] bg-[#8FA8FF]/35 inline-block" />
              Client wait
            </span>
          )}
          {approvedDays > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="w-4 h-2 rounded-[2px] bg-[#4CC38A]/30 border border-[#4CC38A]/70 inline-block" />
              Approved change
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0 border-t-2 border-dashed border-warning inline-block" />
            Projected overrun
          </span>
        </div>
      </div>

      {/* Desktop horizontal date-scaled SVG matching design/screens/03-project-workspace.html */}
      <div className="hidden md:block mt-4 overflow-x-auto">
        <svg
          viewBox="0 0 1312 282"
          className="w-full min-w-[900px] h-auto block"
          role="img"
          aria-label={`Timeline from ${fmtShortDate(startIso)} to ${fmtShortDate(endIso)}. ${doneCount} of ${totalCount} milestones done.`}
          fontFamily="var(--font-dm-sans), DM Sans, sans-serif"
        >
          <defs>
            <pattern id="wait-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="rgba(143,168,255,0.14)" />
              <line x1="0" y1="0" x2="0" y2="6" stroke="#8FA8FF" strokeWidth="2" strokeOpacity="0.7" />
            </pattern>
          </defs>

          {/* Sunday non-working day shaded columns */}
          {dayTicks
            .filter((t) => t.isSunday)
            .map((t) => (
              <g key={`sun-${t.iso}`}>
                <rect
                  x={t.x - dayWidth / 2}
                  y="40"
                  width={dayWidth}
                  height="166"
                  fill="rgba(255,255,255,0.025)"
                />
                <text x={t.x} y="54" textAnchor="middle" fontSize="11" fill="#8A8590">
                  Sun
                </text>
              </g>
            ))}

          {/* Today vertical orange dashed line */}
          {today >= startIso && today <= isoOf(endDate) && (
            <g>
              <line
                x1={todayX}
                y1="28"
                x2={todayX}
                y2="104"
                stroke="#E26F26"
                strokeWidth="1.25"
                strokeDasharray="4 4"
              />
              <text x={todayX} y="22" textAnchor="middle" fontSize="12" fontWeight="600" fill="#F08A4B">
                Today
              </text>
            </g>
          )}

          {/* Ghost original due flag (if contractual date shifted via client wait OR approved change) */}
          {hasDueShift && origDueX !== null && (
            <g>
              <line
                x1={origDueX}
                y1="72"
                x2={origDueX}
                y2="110"
                stroke="#6E6A72"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <path d={`M${origDueX} 72h18l-5 6 5 6h-18z`} fill="none" stroke="#6E6A72" strokeWidth="1" />
              <text x={origDueX - 8} y="66" textAnchor="end" fontSize="11" fill="#8A8590">
                was {fmtShortDate(originalDueDate)}
              </text>
            </g>
          )}

          {/* Current contractual Due flag (keep label clear of Today vertical line) */}
          {currentDueDate && (() => {
            const todayVisible = today >= startIso && today <= isoOf(endDate);
            const leftLabelWouldHitToday =
              todayVisible && curDueX >= todayX && curDueX - todayX < 130;
            const labelX = leftLabelWouldHitToday
              ? Math.min(rightPad - 8, curDueX + 28)
              : curDueX - 8;
            const labelAnchor = leftLabelWouldHitToday ? "start" : "end";
            return (
              <g>
                <line x1={curDueX} y1="56" x2={curDueX} y2="110" stroke="#E5E1E6" strokeWidth="1.25" />
                <path d={`M${curDueX} 56h22l-6 7 6 7h-22z`} fill="#E5E1E6" />
                <text x={labelX} y="50" textAnchor={labelAnchor} fontSize="12.5" fontWeight="600" fill="#FFFFFF">
                  Due {fmtShortDate(currentDueDate)}
                </text>
              </g>
            );
          })()}

          {/* Base planned track */}
          <line x1={leftPad} y1="120" x2={curDueX} y2="120" stroke="rgba(255,255,255,0.14)" strokeWidth="2" />

          {/* Projected overrun dashed amber segment */}
          {hasOverrun && (
            <line
              x1={curDueX}
              y1="120"
              x2={Math.max(forecastX, curDueX + dayWidth)}
              y2="120"
              stroke="#F2B84B"
              strokeWidth="2"
              strokeDasharray="5 4"
            />
          )}

          {/* Solid orange progress line up to last completed milestone */}
          {lastDoneNode && (
            <line
              x1={leftPad}
              y1="120"
              x2={lastDoneNode.x}
              y2="120"
              stroke="#E26F26"
              strokeWidth="4"
              strokeLinecap="round"
            />
          )}

          {/* Dashed orange active work segment */}
          {lastDoneNode && activeNode && activeNode.x > lastDoneNode.x && (
            <line
              x1={lastDoneNode.x}
              y1="120"
              x2={activeNode.x - 9}
              y2="120"
              stroke="#E26F26"
              strokeWidth="4"
              strokeDasharray="7 5"
              strokeOpacity="0.75"
            />
          )}

          {/* Hatched periwinkle client-wait segment (ONLY for real client response delays) */}
          {clientWaitDays > 0 && (
            <g>
              <rect
                x={waitBlockX}
                y="112"
                width={dayWidth}
                height="16"
                rx="3"
                fill="url(#wait-hatch)"
                stroke="#8FA8FF"
                strokeWidth="1"
              />
              <text
                x={waitBlockX + dayWidth / 2}
                y="102"
                textAnchor="middle"
                fontSize="11.5"
                fontWeight="500"
                fill="#8FA8FF"
              >
                +{clientWaitDays}d client review
              </text>
            </g>
          )}

          {/* Approved extension segment at the END of the timeline, next to the due-date flag */}
          {approvedDays > 0 && currentDueDate && (
            <g>
              <rect
                x={approvedStartX}
                y="112"
                width={approvedWidth}
                height="16"
                rx="3"
                fill="rgba(76,195,138,0.18)"
                stroke="#4CC38A"
                strokeWidth="1.25"
              />
              <text
                x={Math.min(rightPad - 6, approvedStartX + approvedWidth / 2)}
                y="102"
                textAnchor={approvedStartX + approvedWidth / 2 > rightPad - 80 ? "end" : "middle"}
                fontSize="11.5"
                fontWeight="500"
                fill="#4CC38A"
              >
                +{approvedDays}d approved change
              </text>
            </g>
          )}

          {/* Planned ghost dot for active milestone if shifted */}
          {activeNode && activeNode.plannedEnd && activeNode.nodeDate && activeNode.nodeDate > activeNode.plannedEnd && (
            <g>
              <circle cx={activeNode.plannedX} cy="120" r="4" fill="#141418" stroke="#8A8590" strokeWidth="1.25" />
              <line
                x1={activeNode.plannedX + 4}
                y1="120"
                x2={activeNode.x - 11}
                y2="120"
                stroke="#8A8590"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
            </g>
          )}

          {/* Milestone Nodes & Labels */}
          {nodes.map((n, idx) => {
            const isDone = n.status === "done";
            const isActive = activeNode?.id === n.id;
            const isWithClient = n.status === "with_client";
            const isOverrunNode = Boolean(
              idx === nodes.length - 1 && hasOverrun
            );
            const label = shortMilestoneLabel(n.name, Boolean(briefLockedAt));
            const yShift = n.labelRow === 1 ? 34 : 0;
            const dateLabel = fmtShortDate(n.nodeDate) || `${n.plannedDays}d`;
            const alignStart = n.x < 120 && label.length > 14;
            const labelX = alignStart ? Math.max(12, n.x - 10) : n.x;
            const labelAnchor = alignStart ? "start" : "middle";

            return (
              <g key={n.id}>
                {n.labelRow === 1 && (
                  <line
                    x1={n.x}
                    y1="130"
                    x2={n.x}
                    y2={146 + yShift - 8}
                    stroke="rgba(255,255,255,0.16)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                )}
                {isDone ? (
                  <>
                    <circle cx={n.x} cy="120" r="9" fill="#E26F26" />
                    <path
                      d={`M${n.x - 4.5} 120.5l3 3 6-6.5`}
                      stroke="#0E0E11"
                      strokeWidth="2"
                      fill="none"
                    />
                  </>
                ) : isActive ? (
                  <>
                    <circle
                      cx={n.x}
                      cy="120"
                      r="15"
                      fill="none"
                      stroke={isWithClient ? "#8FA8FF" : "#E26F26"}
                      strokeOpacity="0.25"
                      strokeWidth="6"
                    />
                    <circle
                      cx={n.x}
                      cy="120"
                      r="9"
                      fill="#141418"
                      stroke={isWithClient ? "#8FA8FF" : "#E26F26"}
                      strokeWidth="3"
                    />
                  </>
                ) : (
                  <circle cx={n.x} cy="120" r="7" fill="#141418" stroke="#6E6A72" strokeWidth="2" />
                )}

                <text
                  x={labelX}
                  y={154 + yShift}
                  textAnchor={labelAnchor}
                  fontSize="12.5"
                  fontWeight={isActive ? "600" : isDone ? "500" : "400"}
                  fill={isActive ? "#FFFFFF" : isDone ? "#E5E1E6" : "#A8A4AB"}
                >
                  {label}
                </text>
                <text
                  x={labelX}
                  y={170 + yShift}
                  textAnchor={labelAnchor}
                  fontSize="11.5"
                  fill={
                    isOverrunNode
                      ? "#F2B84B"
                      : isActive
                        ? isWithClient
                          ? "#8FA8FF"
                          : "#F08A4B"
                        : "#8A8590"
                  }
                >
                  {dateLabel}
                </text>

                {isActive && n.status === "changes_requested" && (
                  <text
                    x={n.x}
                    y={186 + yShift}
                    textAnchor="middle"
                    fontSize="10.5"
                    fontWeight="500"
                    fill="#F08A4B"
                  >
                    Round fixes
                  </text>
                )}
                {isActive && isWithClient && (
                  <text
                    x={n.x}
                    y={186 + yShift}
                    textAnchor="middle"
                    fontSize="10.5"
                    fontWeight="500"
                    fill="#8FA8FF"
                  >
                    With client
                  </text>
                )}
              </g>
            );
          })}

          {/* Bottom Date Axis */}
          <line x1={leftPad} y1="244" x2={rightPad} y2="244" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          {dayTicks.map((t) => {
            const isTodayTick = t.iso === today;
            return (
              <text
                key={`tick-${t.iso}`}
                x={t.x}
                y="266"
                textAnchor="middle"
                fontSize="11.5"
                fontWeight={isTodayTick ? "600" : "400"}
                fill={isTodayTick ? "#F08A4B" : "#8A8590"}
              >
                {t.isFirst ? fmtShortDate(t.iso) : t.dayNum}
              </text>
            );
          })}
        </svg>
      </div>

      {/* Mobile vertical stepper (< 768 px, PRD §7.3) */}
      <ol className="md:hidden mt-4 space-y-2">
        {milestones.map((m) => (
          <li key={m.id} className="flex items-center justify-between rounded-input bg-surface-2 px-3 py-2.5">
            <div className="flex items-center gap-2.5">
              <span
                className="w-3.5 h-3.5 rounded-full shrink-0 flex items-center justify-center"
                style={{
                  backgroundColor: m.status === "done" ? "#E26F26" : "transparent",
                  border: `2px solid ${
                    m.status === "done" || m.status === "in_progress" || m.status === "changes_requested"
                      ? "#E26F26"
                      : m.status === "with_client"
                        ? "#8FA8FF"
                        : "#6E6A72"
                  }`,
                }}
              />
              <div>
                <p className="t-ui text-sm text-text-strong">
                  {!briefLockedAt && m.name.toLowerCase().startsWith("brief")
                    ? "Clock starts at brief lock"
                    : m.name}
                </p>
                <p className="t-meta">{m.status.replace(/_/g, " ")}</p>
              </div>
            </div>
            <span className="t-meta t-num">
              {fmtShortDate(m.actualEnd || m.projectedEnd || m.plannedEnd) || `${m.plannedDays}d`}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
