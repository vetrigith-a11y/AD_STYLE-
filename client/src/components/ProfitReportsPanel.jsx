import { CalendarDays, Download, IndianRupee, Percent, Printer, Receipt, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Badge, Button, EmptyState, ErrorState, GlassCard, Select, Skeleton, Table, Td, Th, Tr,
} from "./ui/primitives.jsx";
import { StatCard } from "./widgets.jsx";
import { money, moneyExact, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { downloadProfitReportPdf } from "../lib/profitReportPdf.js";

const fmtPct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);

const MONTHS = [
  { value: 1, label: "January" }, { value: 2, label: "February" }, { value: 3, label: "March" },
  { value: 4, label: "April" }, { value: 5, label: "May" }, { value: 6, label: "June" },
  { value: 7, label: "July" }, { value: 8, label: "August" }, { value: 9, label: "September" },
  { value: 10, label: "October" }, { value: 11, label: "November" }, { value: 12, label: "December" },
];

function todayIst() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const p = (t) => parts.find((x) => x.type === t)?.value;
  return { ymd: `${p("year")}-${p("month")}-${p("day")}`, year: Number(p("year")), month: Number(p("month")) };
}

/**
 * Weekly / Monthly / Yearly Profit Closing Reports panel (Owner/Manager only).
 * Supports one-click Download PDF (with exact official RED AD Styles vector logo) & Print Report.
 */
export default function ProfitReportsPanel({ initialPeriod = "monthly" }) {
  const now = todayIst();
  const [period, setPeriod] = useState(["weekly", "monthly", "yearly"].includes(initialPeriod) ? initialPeriod : "monthly");
  const [anchor, setAnchor] = useState(now.ymd);
  const [year, setYear] = useState(now.year);
  const [month, setMonth] = useState(now.month);

  const query = period === "weekly"
    ? { period, anchor }
    : period === "yearly"
      ? { period, year }
      : { period, year, month };

  const { data: report, loading, error, reload } = useApi("/sigma/profit-report", query);
  const settingsApi = useApi("/settings");
  const store = settingsApi.data?.settings || null;

  const printQs = new URLSearchParams(
    Object.entries(query).map(([k, v]) => [k, String(v)]),
  ).toString();

  const years = [];
  for (let y = Math.max(now.year, 2027); y >= 2026; y -= 1) years.push(y);

  const s = report?.summary;
  const pay = report?.payments;
  const breakdown = report?.breakdown || [];
  const categories = report?.categories || [];
  const topProducts = report?.topProducts || [];

  return (
    <div className="space-y-4">
      <GlassCard className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-white/[0.05] p-1 ring-1 ring-white/10" role="tablist" aria-label="Report period">
            {[
              { id: "weekly", label: "Weekly" },
              { id: "monthly", label: "Monthly" },
              { id: "yearly", label: "Yearly" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={period === t.id}
                onClick={() => setPeriod(t.id)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                  period === t.id
                    ? "bg-gradient-to-r from-[#dc3530] to-[#ff6514] text-white shadow"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {period === "weekly" && (
            <label className="flex items-center gap-2 text-xs text-ink-3">
              <span>Week of</span>
              <input
                type="date"
                value={anchor}
                onChange={(e) => setAnchor(e.target.value)}
                className="h-9 rounded-xl bg-white/[0.06] px-3 text-xs text-ink ring-1 ring-white/10 focus:outline-none focus:ring-accent/50"
              />
            </label>
          )}
          {period === "monthly" && (
            <div className="flex items-center gap-2">
              <Select value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month" className="h-9 text-xs">
                {MONTHS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </Select>
              <Select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" className="h-9 text-xs">
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </Select>
            </div>
          )}
          {period === "yearly" && (
            <Select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" className="h-9 text-xs">
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            icon={Download}
            disabled={!report}
            onClick={() => report && downloadProfitReportPdf(report, store)}
          >
            Download PDF
          </Button>
          <Link to={`/product-intelligence/report/print?${printQs}`}>
            <Button variant="ghost" icon={Printer} disabled={!report}>Print Report</Button>
          </Link>
        </div>
      </GlassCard>

      {error && <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>}

      {loading && !report ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}</div>
          <Skeleton className="h-64" />
        </div>
      ) : report && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-3">
            <span><CalendarDays className="mr-1 inline size-3.5 text-accent-2" /><strong className="text-ink">{report.range.label}</strong> ({report.range.from} to {report.range.to}, IST)</span>
            <span>Sigma data starts 2026-05-22 · PDF/Print use official red AD Styles logo</span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <StatCard
              icon={Receipt}
              label="Net Sales (Invoiced)"
              value={money(s.netInvoicedIncGst)}
              sub={`${num(s.bills)} bills · Avg ${money(s.averageBillValue)}`}
            />
            <StatCard
              icon={IndianRupee}
              label="Verified Profit (ex-GST)"
              value={s.verifiedProfitExGst != null ? moneyExact(s.verifiedProfitExGst) : "N/A"}
              sub={`Margin ${fmtPct(s.verifiedMarginPct)} · ${num(s.verifiedLines)} verified lines`}
              tone={s.verifiedProfitExGst != null && s.verifiedProfitExGst < 0 ? "bad" : "ok"}
              delay={0.04}
            />
            <StatCard
              icon={RotateCcw}
              label="Discounts & Returns"
              value={money(s.totalDiscounts)}
              sub={`Returns ${moneyExact(s.returnsIncGst)} (${num(s.billsWithReturns)} bills)`}
              tone="gold"
              delay={0.08}
            />
            <StatCard
              icon={Percent}
              label="GST Collected"
              value={money(s.gstTotal)}
              sub={`CGST ${money(s.cgstTotal)} · SGST ${money(s.sgstTotal)}`}
              tone="info"
              delay={0.12}
            />
          </div>

          <GlassCard className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold tracking-wider text-ink-3 uppercase">Payment Closing:</span>
              <span className="text-ink-2">Cash <strong className="text-ink tabular-nums">{moneyExact(pay.cash)}</strong></span>
              <span className="text-ink-2">UPI <strong className="text-ink tabular-nums">{moneyExact(pay.upiTotal)}</strong></span>
              <span className="text-ink-2">Card <strong className="text-ink tabular-nums">{moneyExact(pay.card)}</strong></span>
              <span className="text-ink-2">Total <strong className="text-accent-2 tabular-nums">{moneyExact(pay.total)}</strong></span>
            </div>
            {(s.openingLines > 0 || s.missingLines > 0) && (
              <Badge tone="warn">
                {num(s.openingLines)} opening-stock &amp; {num(s.missingLines)} missing-cost line(s) excluded from verified profit
              </Badge>
            )}
          </GlassCard>

          <GlassCard className="p-4 sm:p-5">
            <h3 className="mb-3 text-sm font-semibold text-ink">
              {report.range.granularity === "month" ? "Month-by-Month Profit Breakdown" : "Day-by-Day Profit Breakdown"}
            </h3>
            {breakdown.length === 0 ? (
              <EmptyState compact icon={CalendarDays} title="No sales in this period" description="Choose a different week, month, or year." />
            ) : (
              <Table minWidth={800}>
                <thead>
                  <tr>
                    <Th>{report.range.granularity === "month" ? "Month" : "Date"}</Th>
                    <Th align="right">Bills</Th>
                    <Th align="right">Net Qty</Th>
                    <Th align="right">Net Sales</Th>
                    <Th align="right">Discounts</Th>
                    <Th align="right">Returns</Th>
                    <Th align="right">GST</Th>
                    <Th align="right">Profit (ex-GST)</Th>
                    <Th align="right">Margin %</Th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.map((b) => (
                    <Tr key={b.key}>
                      <Td className="font-medium text-ink whitespace-nowrap">{b.label}</Td>
                      <Td align="right" className="tabular-nums text-xs">{num(b.bills)}</Td>
                      <Td align="right" className="tabular-nums text-xs">{num(b.netUnits)}</Td>
                      <Td align="right" className="tabular-nums text-xs font-medium text-ink">{moneyExact(b.revenueIncGst)}</Td>
                      <Td align="right" className="tabular-nums text-xs text-ink-3">{b.billDiscounts > 0 ? moneyExact(b.billDiscounts) : "—"}</Td>
                      <Td align="right" className={`tabular-nums text-xs ${b.returnsIncGst !== 0 ? "text-[#ff8b8b]" : "text-ink-3"}`}>{b.returnsIncGst !== 0 ? moneyExact(b.returnsIncGst) : "—"}</Td>
                      <Td align="right" className="tabular-nums text-xs text-ink-2">{moneyExact(b.gstTotal)}</Td>
                      <Td align="right" className={`tabular-nums text-xs font-semibold ${b.verifiedProfitExGst == null ? "text-ink-3" : b.verifiedProfitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>
                        {b.verifiedProfitExGst != null ? moneyExact(b.verifiedProfitExGst) : "—"}
                      </Td>
                      <Td align="right" className="tabular-nums text-xs text-ink-2">{fmtPct(b.verifiedMarginPct)}</Td>
                    </Tr>
                  ))}
                  <tr className="border-t border-white/15 bg-white/[0.04] font-semibold">
                    <Td className="text-ink">PERIOD TOTAL</Td>
                    <Td align="right" className="tabular-nums text-xs text-ink">{num(s.bills)}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ink">{num(s.netUnits)}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ink">{moneyExact(s.netInvoicedIncGst)}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ink-2">{moneyExact(s.billDiscounts)}</Td>
                    <Td align="right" className={`tabular-nums text-xs ${s.returnsIncGst !== 0 ? "text-[#ff8b8b]" : "text-ink-2"}`}>{moneyExact(s.returnsIncGst)}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ink-2">{moneyExact(s.gstTotal)}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ok">{s.verifiedProfitExGst != null ? moneyExact(s.verifiedProfitExGst) : "—"}</Td>
                    <Td align="right" className="tabular-nums text-xs text-ok">{fmtPct(s.verifiedMarginPct)}</Td>
                  </tr>
                </tbody>
              </Table>
            )}
          </GlassCard>

          <div className="grid gap-4 xl:grid-cols-12">
            {categories.length > 0 && (
              <GlassCard className="p-4 sm:p-5 xl:col-span-5">
                <h3 className="mb-3 text-sm font-semibold text-ink">Category Summary (ex-GST)</h3>
                <Table minWidth={340}>
                  <thead>
                    <tr>
                      <Th>Category</Th>
                      <Th align="right">Qty</Th>
                      <Th align="right">Rev (ex-GST)</Th>
                      <Th align="right">Profit</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {categories.map((c) => (
                      <Tr key={c.category}>
                        <Td className="font-semibold text-ink">{c.category}</Td>
                        <Td align="right" className="tabular-nums text-xs">{num(c.netUnits)}</Td>
                        <Td align="right" className="tabular-nums text-xs text-ink-2">{moneyExact(c.revenueExGst)}</Td>
                        <Td align="right" className="tabular-nums text-xs font-semibold text-ok">
                          {c.verifiedProfitExGst != null ? `${moneyExact(c.verifiedProfitExGst)} (${fmtPct(c.verifiedMarginPct)})` : "—"}
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </GlassCard>
            )}

            {topProducts.length > 0 && (
              <GlassCard className={`p-4 sm:p-5 ${categories.length > 0 ? "xl:col-span-7" : "xl:col-span-12"}`}>
                <h3 className="mb-3 text-sm font-semibold text-ink">Top Products in Period</h3>
                <Table minWidth={480}>
                  <thead>
                    <tr>
                      <Th>Product</Th>
                      <Th align="right">Qty</Th>
                      <Th align="right">Rev (ex-GST)</Th>
                      <Th align="right">Profit (ex-GST)</Th>
                      <Th align="right">Margin</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProducts.map((p) => (
                      <Tr key={p.id}>
                        <Td>
                          <p className="max-w-[200px] truncate font-medium text-ink" title={p.name}>{p.name}</p>
                          <p className="font-mono text-[10px] text-ink-3">{p.id} · {p.category}</p>
                        </Td>
                        <Td align="right" className="tabular-nums text-xs">{num(p.netUnits)}</Td>
                        <Td align="right" className="tabular-nums text-xs text-ink-2">{moneyExact(p.revenueExGst)}</Td>
                        <Td align="right" className={`tabular-nums text-xs font-semibold ${p.profitExGst == null ? "text-warn" : p.profitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>
                          {p.profitExGst != null ? moneyExact(p.profitExGst) : "Verify cost"}
                        </Td>
                        <Td align="right" className="tabular-nums text-xs text-ink-2">{fmtPct(p.marginPct)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </GlassCard>
            )}
          </div>
        </>
      )}
    </div>
  );
}
