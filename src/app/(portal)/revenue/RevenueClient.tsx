"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PreviewBanner } from "@/components/PreviewBanner";
import { PortalHeader, type HeaderUser } from "@/components/PortalHeader";
import { formatMinorMoney } from "@/lib/policy/human-copy";

interface CurrencySummary {
  booked_minor: number;
  invoiced_minor: number;
  cash_minor: number;
  tds_minor: number;
  settled_minor: number;
  outstanding_minor: number;
  overdue_minor: number;
}

interface InvoiceLedgerRow {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  clientName: string;
  number: string;
  currency: "INR" | "USD";
  issueDate: string | null;
  dueDate: string | null;
  totalMinor: number;
  cashMinor: number;
  tdsMinor: number;
  outstandingMinor: number;
  status: string;
}

function todayStudioIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export default function RevenuePage() {
  const today = todayStudioIso();
  const [user, setUser] = useState<HeaderUser | null>(null);
  const [fromDate, setFromDate] = useState(`${today.slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(today);
  const [currencyFilter, setCurrencyFilter] = useState<"ALL" | "INR" | "USD">("ALL");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "overdue" | "paid">("all");
  const [finance, setFinance] = useState<Record<"INR" | "USD", CurrencySummary> | null>(null);
  const [invoices, setInvoices] = useState<InvoiceLedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  async function loadRevenue(from: string, to: string) {
    setLoading(true);
    const meRes = await fetch("/api/me");
    if (meRes.status === 401) {
      window.location.href = "/login";
      return;
    }
    const meData = await meRes.json();
    setUser(meData.user);

    const revRes = await fetch(
      `/api/revenue/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    );
    if (revRes.status === 404 || revRes.status === 403) {
      setForbidden(true);
      setLoading(false);
      return;
    }
    if (revRes.ok) {
      const data = await revRes.json();
      setFinance(data.finance);
      setInvoices(data.invoices || []);
    }
    setLoading(false);
  }

  useEffect(() => {
    loadRevenue(fromDate, toDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyPreset(preset: "month" | "quarter" | "year") {
    const end = today;
    const [y, m] = end.split("-").map(Number);
    let start = `${end.slice(0, 7)}-01`;
    if (preset === "quarter") {
      const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
      start = `${y}-${String(qStartMonth).padStart(2, "0")}-01`;
    } else if (preset === "year") {
      start = `${y}-01-01`;
    }
    setFromDate(start);
    setToDate(end);
    loadRevenue(start, end);
  }

  const filteredInvoices = invoices.filter((inv) => {
    if (currencyFilter !== "ALL" && inv.currency !== currencyFilter) return false;
    if (statusFilter === "paid" && inv.status !== "paid") return false;
    if (statusFilter === "overdue" && !(inv.status === "overdue" || (inv.dueDate && inv.dueDate < toDate && inv.outstandingMinor > 0))) {
      return false;
    }
    if (statusFilter === "open" && inv.outstandingMinor <= 0) return false;
    return true;
  });

  return (
    <div className="min-h-screen bg-bg text-text font-body">
      <PreviewBanner isPreview={user?.isPreview} userName={user?.name} />
      <PortalHeader user={user} />

      <section className="px-4 md:px-8 pt-9 pb-3 hero-glow">
        <div className="max-w-[1376px] mx-auto flex items-end justify-between gap-6 flex-wrap">
          <div>
            <div className="t-eyebrow">FINANCE · REVENUE & RECEIVABLES</div>
            <h1 className="mt-2 font-heading font-semibold text-[32px] leading-[40px] tracking-[-0.03em] text-text-strong">
              Revenue &amp; Receivables
            </h1>
            <p className="mt-1 text-text-2">
              Per-currency reconciliation keeping cash collected, TDS deducted, and open receivables strictly separate.
            </p>
          </div>
          {!forbidden && (
            <a
              href={`/api/revenue/export.csv?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`}
              download={`pipeline-revenue-${fromDate}-to-${toDate}.csv`}
              className="inline-flex items-center h-11 px-5 rounded-pill bg-accent hover:bg-accent-hover text-accent-on font-display font-semibold text-[14px]"
            >
              Export accountant CSV
            </a>
          )}
        </div>
      </section>

      <main className="px-4 md:px-8 py-6 pb-12">
        <div className="max-w-[1376px] mx-auto space-y-6">
          {forbidden ? (
            <div className="rounded-card bg-surface-1 border border-border p-8 space-y-3">
              <h2 className="t-section text-text-strong">Finance access required</h2>
              <p className="t-body text-text-2">
                Revenue and receivables are available only to Admin and Sales / Accounts roles.
              </p>
              <Link
                href="/projects"
                className="inline-flex items-center h-10 px-4 rounded-pill bg-accent text-accent-on font-display font-semibold text-sm"
              >
                Back to projects
              </Link>
            </div>
          ) : loading ? (
            <div className="py-12 text-text-2">Loading financial reconciliation…</div>
          ) : (
            <>
              {/* Period Filter Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loadRevenue(fromDate, toDate);
                }}
                className="rounded-card bg-surface-1 border border-border p-4 flex flex-wrap items-end justify-between gap-4"
              >
                <div className="flex flex-wrap items-end gap-3">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] text-text-3">From date</span>
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text t-num"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] text-text-3">As of date</span>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className="rounded-input bg-surface-2 border border-border px-3 py-2 text-sm text-text t-num"
                    />
                  </label>
                  <button
                    type="submit"
                    className="h-10 px-4 rounded-pill bg-surface-3 hover:bg-surface-2 border border-border-strong text-text-strong font-display text-sm"
                  >
                    Apply range
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyPreset("month")}
                    className="h-8 px-3 rounded-pill border border-border text-xs text-text-2 hover:text-text-strong"
                  >
                    This month
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("quarter")}
                    className="h-8 px-3 rounded-pill border border-border text-xs text-text-2 hover:text-text-strong"
                  >
                    This quarter
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("year")}
                    className="h-8 px-3 rounded-pill border border-border text-xs text-text-2 hover:text-text-strong"
                  >
                    Year to date
                  </button>
                </div>
              </form>

              {/* Separate INR and USD Summary Cards (never mixed) */}
              {finance && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {(["INR", "USD"] as const).map((curr) => {
                    const f = finance[curr];
                    return (
                      <section
                        key={curr}
                        className="rounded-card bg-surface-1 border border-border p-6 space-y-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="t-eyebrow">{curr} LEDGER</div>
                            <h2 className="mt-1 font-heading font-semibold text-[20px] text-text-strong">
                              {curr === "INR" ? "Domestic (INR)" : "International (USD)"}
                            </h2>
                          </div>
                          <span className="rounded-pill bg-surface-3 px-3 py-1 text-xs text-text-2 t-num">
                            {fromDate} → {toDate}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">Won / Booked</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-text-strong t-num">
                              {formatMinorMoney(f.booked_minor, curr)}
                            </div>
                          </div>
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">Invoiced</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-text-strong t-num">
                              {formatMinorMoney(f.invoiced_minor, curr)}
                            </div>
                          </div>
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">Cash collected</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-success t-num">
                              {formatMinorMoney(f.cash_minor, curr)}
                            </div>
                          </div>
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">TDS deducted</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-client t-num">
                              {formatMinorMoney(f.tds_minor, curr)}
                            </div>
                          </div>
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">Open receivables</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-accent t-num">
                              {formatMinorMoney(f.outstanding_minor, curr)}
                            </div>
                          </div>
                          <div className="rounded-input bg-surface-2 p-3.5">
                            <div className="text-[11.5px] text-text-3">Overdue</div>
                            <div className="mt-1 font-display font-semibold text-[18px] text-danger t-num">
                              {formatMinorMoney(f.overdue_minor, curr)}
                            </div>
                          </div>
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}

              {/* Invoice Ledger Table */}
              <section className="rounded-card bg-surface-1 border border-border overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-border">
                  <div>
                    <h2 className="font-heading font-semibold text-[18px] text-text-strong">
                      Invoices ({filteredInvoices.length})
                    </h2>
                    <p className="text-xs text-text-3">
                      Open a project to record payments, TDS deductions, or mark invoices overdue.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(["ALL", "INR", "USD"] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCurrencyFilter(c)}
                        className={`h-8 px-3 rounded-pill text-xs font-display ${
                          currencyFilter === c
                            ? "bg-surface-3 text-text-strong"
                            : "border border-border text-text-2"
                        }`}
                      >
                        {c === "ALL" ? "All currencies" : c}
                      </button>
                    ))}
                    {(["all", "open", "overdue", "paid"] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={`h-8 px-3 rounded-pill text-xs font-display capitalize ${
                          statusFilter === st
                            ? "bg-accent-soft text-accent-hover"
                            : "border border-border text-text-2"
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredInvoices.length === 0 ? (
                  <div className="p-8 text-center text-sm text-text-2">No invoices match the selected filters.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[780px] border-collapse text-sm">
                      <thead>
                        <tr className="text-left text-xs text-text-3 border-b border-border">
                          <th className="py-3 px-6 font-medium">Invoice</th>
                          <th className="py-3 px-3 font-medium">Project</th>
                          <th className="py-3 px-3 font-medium">Issued / Due</th>
                          <th className="py-3 px-3 font-medium">Total</th>
                          <th className="py-3 px-3 font-medium">Cash / TDS</th>
                          <th className="py-3 px-3 font-medium">Balance</th>
                          <th className="py-3 pl-3 pr-6 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {filteredInvoices.map((inv) => (
                          <tr key={inv.id} className="hover:bg-surface-2/50">
                            <td className="py-3.5 px-6 font-medium text-text-strong t-num">{inv.number}</td>
                            <td className="py-3.5 px-3">
                              <Link
                                href={`/projects/${inv.projectCode}`}
                                className="font-medium text-text-strong hover:text-accent-hover"
                              >
                                {inv.projectName}
                              </Link>
                              <div className="text-xs text-text-3">
                                {inv.clientName} · {inv.projectCode}
                              </div>
                            </td>
                            <td className="py-3.5 px-3 text-xs text-text-2 t-num">
                              <div>Issued {inv.issueDate || "—"}</div>
                              <div className="text-text-3">Due {inv.dueDate || "—"}</div>
                            </td>
                            <td className="py-3.5 px-3 t-num text-text-strong font-medium">
                              {formatMinorMoney(inv.totalMinor, inv.currency)}
                            </td>
                            <td className="py-3.5 px-3 text-xs t-num text-text-2">
                              <div>Cash: {formatMinorMoney(inv.cashMinor, inv.currency)}</div>
                              <div className="text-text-3">TDS: {formatMinorMoney(inv.tdsMinor, inv.currency)}</div>
                            </td>
                            <td className="py-3.5 px-3 t-num font-medium text-accent">
                              {formatMinorMoney(inv.outstandingMinor, inv.currency)}
                            </td>
                            <td className="py-3.5 pl-3 pr-6">
                              <span
                                className={`inline-flex items-center h-6 px-2.5 rounded-pill text-xs font-medium capitalize ${
                                  inv.status === "paid"
                                    ? "bg-success-soft text-success"
                                    : inv.status === "overdue"
                                      ? "bg-danger-soft text-danger"
                                      : inv.status === "partially_paid"
                                        ? "bg-warning-soft text-warning"
                                        : "bg-surface-3 text-text-2"
                                }`}
                              >
                                {inv.status.replace(/_/g, " ")}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
