import { ArrowLeft, Download, Printer } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { BrandLogo } from "../components/BrandLogo.jsx";
import { ErrorState, Skeleton } from "../components/ui/primitives.jsx";
import { moneyExact, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { downloadProfitReportPdf } from "../lib/profitReportPdf.js";

const fmtPct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);

/**
 * Clean printable Weekly / Monthly / Yearly Profit Closing Report with official RED AD Styles logo.
 * Supports one-click Print (window.print()) and branded PDF download.
 */
export default function ProfitReportPrint() {
  const [params] = useSearchParams();
  const period = params.get("period") || "monthly";
  const anchor = params.get("anchor") || "";
  const year = params.get("year") || "";
  const month = params.get("month") || "";

  const { data: report, error, reload } = useApi("/sigma/profit-report", {
    period,
    ...(anchor ? { anchor } : {}),
    ...(year ? { year } : {}),
    ...(month ? { month } : {}),
  });
  const settingsApi = useApi("/settings");
  const store = settingsApi.data?.settings || null;

  if (error) {
    return (
      <div className="min-h-dvh bg-[#f3f1ee] p-6">
        <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 shadow">
          <ErrorState error={error} onRetry={reload} />
        </div>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="min-h-dvh bg-[#f3f1ee] p-6">
        <div className="mx-auto max-w-4xl space-y-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-64" />
        </div>
      </div>
    );
  }

  const { range, summary: s, payments: pay, breakdown = [], categories = [], topProducts = [] } = report;
  const periodUpper = String(range.period || "monthly").toUpperCase();

  return (
    <div className="min-h-dvh bg-[#f3f1ee] px-4 py-6 text-[#1b1917] sm:py-8 print:bg-white print:p-0">
      <div className="no-print mx-auto mb-4 flex max-w-4xl flex-wrap items-center justify-between gap-2">
        <Link to={`/product-intelligence?tab=reports&period=${encodeURIComponent(range.period)}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5b554e] hover:text-[#141210]">
          <ArrowLeft className="size-4" /> Back to Product Intelligence
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => downloadProfitReportPdf(report, store)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#dc3530] px-4 py-2 text-sm font-semibold text-white shadow hover:bg-[#c52a25]"
          >
            <Download className="size-4" /> Download PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#141210] px-4 py-2 text-sm font-semibold text-white shadow hover:bg-[#2a2520]"
          >
            <Printer className="size-4" /> Print Report
          </button>
        </div>
      </div>

      <article className="mx-auto max-w-4xl overflow-hidden rounded-2xl bg-white shadow-lg print:max-w-none print:rounded-none print:shadow-none">
        {/* Official AD Styles Obsidian Header with RED Vector Logo */}
        <header className="relative flex flex-wrap items-center justify-between gap-4 bg-[#141210] px-6 py-5 text-white">
          <div className="flex items-center gap-4">
            <BrandLogo variant="full" />
            <div>
              <h1 className="font-serif text-xl font-bold tracking-wide">{(store?.storeName || "AD STYLE").toUpperCase()}</h1>
              <p className="text-xs text-[#d6cec5]">{store?.tagline || "Men's Wear & Footwear"}</p>
              {store?.gstin && <p className="mt-0.5 font-mono text-[11px] text-[#bbb2a8]">GSTIN: {store.gstin}</p>}
            </div>
          </div>
          <div className="rounded-xl border-l-4 border-[#dc3530] bg-white px-4 py-2 text-right">
            <p className="text-[11px] font-bold tracking-wider text-[#dc3530] uppercase">{periodUpper} PROFIT REPORT</p>
            <p className="font-mono text-sm font-bold text-[#141210]">{range.shortLabel}</p>
          </div>
          <div className="absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-[#dc3530] via-[#ff6514] to-[#ff8b2b]" />
        </header>

        <div className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e9e3dc] pb-3 text-xs">
            <p><strong>Period:</strong> {range.label}</p>
            <p className="text-[#5b554e]"><strong>Date Range:</strong> {range.from} to {range.to} (IST)</p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#e5dfd8] bg-[#faf8f6] p-3">
              <p className="text-[10px] font-semibold tracking-wider text-[#7a736b] uppercase">Net Sales (Invoiced)</p>
              <p className="mt-1 text-base font-bold text-[#141210] tabular-nums">{moneyExact(s.netInvoicedIncGst)}</p>
              <p className="text-[10.5px] text-[#6d665d]">{num(s.bills)} bills · Avg {moneyExact(s.averageBillValue)}</p>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
              <p className="text-[10px] font-semibold tracking-wider text-emerald-800 uppercase">Verified Profit (ex-GST)</p>
              <p className="mt-1 text-base font-bold text-emerald-700 tabular-nums">{s.verifiedProfitExGst != null ? moneyExact(s.verifiedProfitExGst) : "N/A"}</p>
              <p className="text-[10.5px] text-emerald-800/80">Margin {fmtPct(s.verifiedMarginPct)} · {num(s.verifiedLines)} lines</p>
            </div>
            <div className="rounded-xl border border-[#e5dfd8] bg-[#faf8f6] p-3">
              <p className="text-[10px] font-semibold tracking-wider text-[#7a736b] uppercase">Discounts &amp; Returns</p>
              <p className="mt-1 text-base font-bold text-[#c2410c] tabular-nums">{moneyExact(s.totalDiscounts)}</p>
              <p className="text-[10.5px] text-[#6d665d]">Returns: {moneyExact(s.returnsIncGst)}</p>
            </div>
            <div className="rounded-xl border border-[#e5dfd8] bg-[#faf8f6] p-3">
              <p className="text-[10px] font-semibold tracking-wider text-[#7a736b] uppercase">GST Collected</p>
              <p className="mt-1 text-base font-bold text-[#1d4ed8] tabular-nums">{moneyExact(s.gstTotal)}</p>
              <p className="text-[10.5px] text-[#6d665d]">CGST {moneyExact(s.cgstTotal)} · SGST {moneyExact(s.sgstTotal)}</p>
            </div>
          </div>

          <div className="rounded-xl border border-[#e5dfd8] bg-[#f5f2ee] px-4 py-2.5 text-xs">
            <strong className="mr-2 uppercase text-[#5b554e]">Payment Closing Split:</strong>
            Cash <strong>{moneyExact(pay.cash)}</strong> · UPI <strong>{moneyExact(pay.upiTotal)}</strong> · Card <strong>{moneyExact(pay.card)}</strong> · Total <strong>{moneyExact(pay.total)}</strong>
          </div>

          {(s.openingLines > 0 || s.missingLines > 0) && (
            <p className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-[11px] text-amber-900">
              Note: {num(s.openingLines)} Opening Stock line(s) (rev {moneyExact(s.openingRevenueExGst)}) and {num(s.missingLines)} missing-cost line(s) are excluded from Verified Profit totals so closing margins are never distorted.
            </p>
          )}

          <section>
            <h2 className="mb-2 text-xs font-bold tracking-wider text-[#141210] uppercase">
              {range.granularity === "month" ? "Month-by-Month Breakdown" : "Day-by-Day Breakdown"}
            </h2>
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-[#1b1815] text-[10px] font-semibold tracking-wider text-white uppercase">
                  <th className="rounded-tl-lg px-2.5 py-2 text-left">{range.granularity === "month" ? "Month" : "Date"}</th>
                  <th className="px-2 py-2 text-right">Bills</th>
                  <th className="px-2 py-2 text-right">Qty</th>
                  <th className="px-2 py-2 text-right">Net Sales</th>
                  <th className="px-2 py-2 text-right">Disc.</th>
                  <th className="px-2 py-2 text-right">Returns</th>
                  <th className="px-2 py-2 text-right">GST</th>
                  <th className="px-2 py-2 text-right">Profit (ex-GST)</th>
                  <th className="rounded-tr-lg px-2.5 py-2 text-right">Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eee9e2]">
                {breakdown.map((b) => (
                  <tr key={b.key}>
                    <td className="px-2.5 py-1.5 font-medium">{b.label}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{num(b.bills)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{num(b.netUnits)}</td>
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{moneyExact(b.revenueIncGst)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-[#6d665d]">{b.billDiscounts > 0 ? moneyExact(b.billDiscounts) : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-red-700">{b.returnsIncGst !== 0 ? moneyExact(b.returnsIncGst) : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-[#5b554e]">{moneyExact(b.gstTotal)}</td>
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-emerald-700">{b.verifiedProfitExGst != null ? moneyExact(b.verifiedProfitExGst) : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtPct(b.verifiedMarginPct)}</td>
                  </tr>
                ))}
                <tr className="bg-[#f2ede7] font-bold">
                  <td className="px-2.5 py-2">PERIOD TOTAL</td>
                  <td className="px-2 py-2 text-right tabular-nums">{num(s.bills)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{num(s.netUnits)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{moneyExact(s.netInvoicedIncGst)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{moneyExact(s.billDiscounts)}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-red-700">{moneyExact(s.returnsIncGst)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{moneyExact(s.gstTotal)}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-emerald-700">{s.verifiedProfitExGst != null ? moneyExact(s.verifiedProfitExGst) : "—"}</td>
                  <td className="px-2.5 py-2 text-right tabular-nums text-emerald-700">{fmtPct(s.verifiedMarginPct)}</td>
                </tr>
              </tbody>
            </table>
          </section>

          {categories.length > 0 && (
            <section>
              <h2 className="mb-2 text-xs font-bold tracking-wider text-[#141210] uppercase">Category Summary (ex-GST)</h2>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#f2ede7] text-[10px] font-bold tracking-wider text-[#5b554e] uppercase">
                    <th className="px-2.5 py-1.5 text-left">Category</th>
                    <th className="px-2 py-1.5 text-right">Net Qty</th>
                    <th className="px-2 py-1.5 text-right">Rev (ex-GST)</th>
                    <th className="px-2 py-1.5 text-right">Verified Cost</th>
                    <th className="px-2 py-1.5 text-right">Profit (ex-GST)</th>
                    <th className="px-2.5 py-1.5 text-right">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eee9e2]">
                  {categories.map((c) => (
                    <tr key={c.category}>
                      <td className="px-2.5 py-1.5 font-semibold">{c.category}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{num(c.netUnits)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(c.revenueExGst)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(c.verifiedCostExGst)}</td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-emerald-700">{c.verifiedProfitExGst != null ? moneyExact(c.verifiedProfitExGst) : "—"}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtPct(c.verifiedMarginPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {topProducts.length > 0 && (
            <section>
              <h2 className="mb-2 text-xs font-bold tracking-wider text-[#141210] uppercase">Top Products in Period</h2>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#f2ede7] text-[10px] font-bold tracking-wider text-[#5b554e] uppercase">
                    <th className="px-2.5 py-1.5 text-left">Product</th>
                    <th className="px-2 py-1.5 text-left">Code</th>
                    <th className="px-2 py-1.5 text-right">Qty</th>
                    <th className="px-2 py-1.5 text-right">Rev (ex-GST)</th>
                    <th className="px-2 py-1.5 text-right">Profit (ex-GST)</th>
                    <th className="px-2.5 py-1.5 text-right">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eee9e2]">
                  {topProducts.map((p) => (
                    <tr key={p.id}>
                      <td className="px-2.5 py-1.5">{p.name}</td>
                      <td className="px-2 py-1.5 font-mono text-[11px] text-[#5b554e]">{p.id}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{num(p.netUnits)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(p.revenueExGst)}</td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-emerald-700">{p.profitExGst != null ? moneyExact(p.profitExGst) : <span className="font-normal text-amber-700">Verify cost</span>}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtPct(p.marginPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e9e3dc] pt-3 text-[10.5px] text-[#6d665d]">
            <p className="font-semibold text-[#dc3530]">{store?.storeName || "AD STYLE"} — Official Account-Closing Report</p>
            <p>Source: AD_STYLES2026 (Read-Only) · Sigma records preserved verbatim</p>
          </footer>
        </div>
      </article>
    </div>
  );
}
