import {
  AlertTriangle, Boxes, IndianRupee, Layers, Package, Percent, Search, TrendingDown, TrendingUp,
} from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import ProfitReportsPanel from "../components/ProfitReportsPanel.jsx";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, EmptyState, ErrorState, GlassCard, PageHeader, Pagination, Select, Skeleton, Table, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard } from "../components/widgets.jsx";
import { date, money, moneyExact, num } from "../lib/format.js";
import { useApi, useDebounced } from "../lib/hooks.js";

const COST_BADGE = {
  purchase_verified: { tone: "ok", label: "Purchase Verified" },
  opening_stock_estimate: { tone: "warn", label: "Opening Stock · Verify" },
  sales_cost_only: { tone: "info", label: "Sales Tx Cost" },
  cost_unavailable: { tone: "bad", label: "Cost unavailable" },
};

const fmtPct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);

function ProductThumb({ src, name }) {
  if (src) {
    return <img src={src} alt={name || ""} className="size-10 shrink-0 rounded-xl object-cover ring-1 ring-white/10" />;
  }
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[0.06] text-ink-3 ring-1 ring-white/10">
      <Package className="size-4" />
    </span>
  );
}

function ProductDetailModal({ productId, onClose }) {
  const { data, loading, error, reload } = useApi(productId ? `/sigma/product-intelligence/${encodeURIComponent(productId)}` : null);
  const p = data?.product || null;
  const f = data?.formula || null;

  return (
    <Modal open={Boolean(productId)} onClose={onClose} title={p ? `${p.name} (${p.code})` : "Product Intelligence"} size="xl">
      {error && <ErrorState error={error} onRetry={reload} />}
      {loading && !p && (
        <div className="space-y-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-44" />
        </div>
      )}
      {p && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
            <div className="flex items-start gap-3">
              <ProductThumb src={p.imageUrl} name={p.name} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-ink">{p.name}</h3>
                  <Badge tone={COST_BADGE[p.costSource]?.tone || "info"} dot>{p.costLabel}</Badge>
                  {p.hasMultiplePurchaseRates && <Badge tone="gold">{p.distinctPurchaseRates} purchase rates</Badge>}
                </div>
                <p className="mt-1 text-xs text-ink-3">
                  Code: <span className="font-mono text-ink-2">{p.code}</span>
                  {" · "}Category: <span className="text-ink-2">{p.category}</span>
                  {p.hsnCode ? <>{" · "}HSN: <span className="font-mono text-ink-2">{p.hsnCode}</span></> : null}
                  {" · "}GST Out: <span className="text-ink-2">{p.gstOutputPercent}%</span>
                </p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-ink-3">Available Stock</p>
              <p className={`text-xl font-semibold tabular-nums ${p.stock < 0 ? "text-[#ff8b8b]" : p.stock === 0 ? "text-warn" : "text-ink"}`}>
                {num(p.stock)}
              </p>
            </div>
          </div>

          {/* Transparent Pricing & Profit Formula Breakdown */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <GlassCard className="p-3.5">
              <p className="text-[11px] text-ink-3">Purchase Rate (ex-GST)</p>
              <p className="mt-1 text-lg font-semibold text-ink tabular-nums">
                {p.purchaseRateExGst != null ? moneyExact(p.purchaseRateExGst) : "Cost unavailable"}
              </p>
              {p.purchaseRateIncGst != null && (
                <p className="text-[10px] text-ink-3">Inc-GST: {moneyExact(p.purchaseRateIncGst)}</p>
              )}
              {p.hasMultiplePurchaseRates && (
                <p className="text-[10px] text-gold">Range: {moneyExact(p.minPurchaseRateExGst)} – {moneyExact(p.maxPurchaseRateExGst)}</p>
              )}
            </GlassCard>
            <GlassCard className="p-3.5">
              <p className="text-[11px] text-ink-3">Sales Rate (ex-GST)</p>
              <p className="mt-1 text-lg font-semibold text-ink tabular-nums">
                {p.salesRateExGst != null ? moneyExact(p.salesRateExGst) : "—"}
              </p>
              <p className="text-[10px] text-ink-3">
                {p.salesRateIncGst != null ? `Inc-GST: ${moneyExact(p.salesRateIncGst)}` : "No sale recorded"}
                {p.salesRateSource === "mrp_estimate" ? " (MRP est.)" : ""}
              </p>
            </GlassCard>
            <GlassCard className="p-3.5">
              <p className="text-[11px] text-ink-3">Unit Profit (ex-GST)</p>
              <p className={`mt-1 text-lg font-semibold tabular-nums ${p.unitProfitExGst == null ? "text-ink-3" : p.unitProfitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>
                {p.unitProfitExGst != null ? moneyExact(p.unitProfitExGst) : "Cost unavailable"}
              </p>
              <p className="text-[10px] text-ink-3">Margin: {fmtPct(p.profitMarginPct)}</p>
            </GlassCard>
            <GlassCard className="p-3.5">
              <p className="text-[11px] text-ink-3">Est. Stock Profit</p>
              <p className="mt-1 text-lg font-semibold text-accent-2 tabular-nums">
                {p.estimatedStockProfit != null ? money(p.estimatedStockProfit) : "—"}
              </p>
              <p className="text-[10px] text-ink-3">Estimate (not realized)</p>
            </GlassCard>
          </div>

          {p.costNeedsVerification && (
            <div className="flex items-start gap-2 rounded-xl bg-warn/10 px-3.5 py-2.5 text-xs text-warn ring-1 ring-warn/25">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                This product only has an <strong>Opening Stock</strong> cost record (no Purchase Bill yet). In Sigma, many Opening Stock rows carry MRP or MRP ÷ GST instead of true wholesale cost — verify before relying on its margin.
              </span>
            </div>
          )}

          {/* Realized Historical vs Sigma Inc-GST Cross-Check */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
              <p className="text-xs font-semibold text-ink">Realized Sales &amp; Returns (ex-GST)</p>
              <dl className="mt-2.5 space-y-1.5 text-xs">
                <div className="flex justify-between"><dt className="text-ink-3">Units Sold / Returned / Net</dt><dd className="tabular-nums text-ink">{num(p.realized.unitsSold)} / {num(p.realized.unitsReturned)} / <strong>{num(p.realized.netUnitsSold)}</strong></dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Net Revenue (ex-GST)</dt><dd className="tabular-nums text-ink">{moneyExact(p.realized.revenueExGst)}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Realized Cost (ex-GST)</dt><dd className="tabular-nums text-ink">{p.realized.costExGst != null ? moneyExact(p.realized.costExGst) : "Cost unavailable"}</dd></div>
                <div className="flex justify-between font-semibold"><dt className="text-ink-2">Realized Profit (ex-GST)</dt><dd className={`tabular-nums ${p.realized.profitExGst == null ? "text-ink-3" : p.realized.profitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>{p.realized.profitExGst != null ? `${moneyExact(p.realized.profitExGst)} (${fmtPct(p.realized.marginPct)})` : "Cost unavailable"}</dd></div>
              </dl>
            </div>
            <div className="rounded-xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
              <p className="text-xs font-semibold text-ink">Sigma Raw Cross-Check (inc-GST)</p>
              <dl className="mt-2.5 space-y-1.5 text-xs">
                <div className="flex justify-between"><dt className="text-ink-3">Net Revenue (inc-GST)</dt><dd className="tabular-nums text-ink">{moneyExact(p.realized.revenueIncGst)}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-3">Sigma Cost (inc-GST)</dt><dd className="tabular-nums text-ink">{moneyExact(p.realized.sigmaReportedCostIncGst)}</dd></div>
                <div className="flex justify-between font-semibold"><dt className="text-ink-2">Sigma Reported Profit</dt><dd className="tabular-nums text-info">{moneyExact(p.realized.sigmaReportedProfitIncGst)}</dd></div>
              </dl>
              {f && <p className="mt-2 text-[10px] text-ink-3">{f.sigmaCrossCheckNote}</p>}
            </div>
          </div>

          {/* Purchase History */}
          <div>
            <h4 className="mb-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">Purchase Rate History ({data.purchaseHistory?.length || 0})</h4>
            {data.purchaseHistory?.length ? (
              <Table minWidth={480}>
                <thead>
                  <tr>
                    <Th>Bill No.</Th>
                    <Th>Date</Th>
                    <Th align="right">Qty</Th>
                    <Th align="right">Rate (ex-GST)</Th>
                    <Th align="right">GST %</Th>
                    <Th align="right">CostRate (inc-GST)</Th>
                    <Th align="right">Line Total</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.purchaseHistory.map((h, i) => (
                    <Tr key={`${h.billNo}-${i}`}>
                      <Td className="font-mono text-xs text-ink">{h.billNo}</Td>
                      <Td className="text-xs text-ink-3 whitespace-nowrap">{date(h.date)}</Td>
                      <Td align="right" className="text-xs tabular-nums">{num(h.qty)}</Td>
                      <Td align="right" className="text-xs font-medium text-ink tabular-nums">{moneyExact(h.rateExGst)}</Td>
                      <Td align="right" className="text-xs tabular-nums">{h.gstPercent}%</Td>
                      <Td align="right" className="text-xs tabular-nums text-ink-2">{moneyExact(h.rateIncGst)}</Td>
                      <Td align="right" className="text-xs tabular-nums text-ink">{moneyExact(h.lineTotalIncGst)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="rounded-xl bg-white/[0.03] px-3 py-2 text-xs text-ink-3">No Purchase bills recorded for this product in Sigma.</p>
            )}
          </div>

          {/* Recent Sales & Returns */}
          <div>
            <h4 className="mb-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">Recent Sales &amp; Returns ({data.recentSales?.length || 0})</h4>
            {data.recentSales?.length ? (
              <Table minWidth={560}>
                <thead>
                  <tr>
                    <Th>Bill No.</Th>
                    <Th>Date</Th>
                    <Th>Type</Th>
                    <Th align="right">Qty</Th>
                    <Th align="right">Disc.</Th>
                    <Th align="right">Rev (ex-GST)</Th>
                    <Th align="right">Cost (ex-GST)</Th>
                    <Th align="right">Profit (ex-GST)</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentSales.map((s, i) => (
                    <Tr key={`${s.billNo}-${i}`}>
                      <Td className="font-mono text-xs text-ink">{s.billNo}</Td>
                      <Td className="text-xs text-ink-3 whitespace-nowrap">{date(s.date)}</Td>
                      <Td><Badge tone={s.type === "return" ? "bad" : "ok"}>{s.type === "return" ? "Return" : "Sale"}</Badge></Td>
                      <Td align="right" className="text-xs tabular-nums">{num(s.qty)}</Td>
                      <Td align="right" className="text-xs tabular-nums text-ink-3">{s.lineDiscount > 0 ? moneyExact(s.lineDiscount) : "—"}</Td>
                      <Td align="right" className="text-xs tabular-nums text-ink">{moneyExact(s.revenueExGst)}</Td>
                      <Td align="right" className="text-xs tabular-nums text-ink-2">{s.txCostExGst != null ? moneyExact(s.txCostExGst) : "—"}</Td>
                      <Td align="right" className={`text-xs font-semibold tabular-nums ${s.profitExGst == null ? "text-ink-3" : s.profitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>
                        {s.profitExGst != null ? `${moneyExact(s.profitExGst)}${s.marginPct != null ? ` (${fmtPct(s.marginPct)})` : ""}` : "—"}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="rounded-xl bg-white/[0.03] px-3 py-2 text-xs text-ink-3">No sales or return transactions recorded yet.</p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function ProductIntelligence() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") === "reports" ? "reports" : "products";
  const initialPeriod = searchParams.get("period") || "monthly";
  const setTab = (tab) => setSearchParams(tab === "reports" ? { tab: "reports" } : {});

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 250);
  const [category, setCategory] = useState("");
  const [stock, setStock] = useState("all");
  const [costStatus, setCostStatus] = useState("all");
  const [sort, setSort] = useState("profit-desc");
  const [page, setPage] = useState(1);
  const [activeId, setActiveId] = useState("");

  const { data, loading, error, reload } = useApi("/sigma/product-intelligence", {
    search: debouncedSearch,
    category,
    stock,
    costStatus,
    sort,
    page,
    limit: 25,
  });

  const summary = data?.summary;
  const items = data?.items || [];
  const categories = data?.categories || [];

  const resetPage = (setter) => (e) => {
    setter(e.target.value);
    setPage(1);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Product Intelligence"
        subtitle="Read-only Sigma purchase cost, sales rate, profit & Weekly / Monthly / Yearly closing reports (owner/manager only)"
        actions={(
          <div className="inline-flex rounded-xl bg-white/[0.05] p-1 ring-1 ring-white/10" role="tablist" aria-label="Product Intelligence view">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "products"}
              onClick={() => setTab("products")}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "products" ? "bg-accent text-white shadow" : "text-ink-3 hover:text-ink"
              }`}
            >
              Products ({summary ? num(summary.totalProducts) : "—"})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "reports"}
              onClick={() => setTab("reports")}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "reports" ? "bg-gradient-to-r from-[#dc3530] to-[#ff6514] text-white shadow" : "text-ink-3 hover:text-ink"
              }`}
            >
              Weekly / Monthly / Yearly Reports
            </button>
          </div>
        )}
      />

      {activeTab === "reports" ? (
        <ProfitReportsPanel initialPeriod={initialPeriod} />
      ) : (
        <>
      {error && <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          icon={Layers}
          label="Purchase Verified"
          value={summary ? `${num(summary.purchaseVerifiedCount)} / ${num(summary.totalProducts)}` : "—"}
          sub={summary ? `${num(summary.openingEstimateCount)} opening est. · ${num(summary.costUnavailableCount)} missing` : "Loading…"}
          tone="ok"
        />
        <StatCard
          icon={Boxes}
          label="Stock Purchase Value"
          value={summary ? money(summary.verifiedStockPurchaseValue) : "—"}
          sub={summary ? `Verified ex-GST (+${money(summary.openingStockValue)} opening)` : "Loading…"}
          tone="info"
          delay={0.04}
        />
        <StatCard
          icon={IndianRupee}
          label="Est. Stock Profit"
          value={summary ? money(summary.verifiedEstimatedStockProfit) : "—"}
          sub="Estimate from available stock (not realized)"
          tone="gold"
          delay={0.08}
        />
        <StatCard
          icon={Percent}
          label="Realized Profit (ex-GST)"
          value={summary ? money(summary.verifiedRealizedProfitExGst) : "—"}
          sub={summary ? `Verified margin ${fmtPct(summary.verifiedRealizedMarginPct)} · ${num(summary.multiRateCount)} multi-rate` : "Loading…"}
          delay={0.12}
        />
      </div>

      <GlassCard className="px-4 py-3 text-xs text-ink-3">
        <strong className="text-ink-2">Formulas (ex-GST basis):</strong>{" "}
        Unit Profit = Net sales (ex-GST) − comparable purchase cost (ex-GST) ·{" "}
        Margin % = Profit ÷ Net sales (ex-GST) × 100 ·{" "}
        Stock Purchase Value = Purchase cost × available stock ·{" "}
        Est. Stock Profit is an <strong>estimate</strong>, not realized profit.
        {" "}<em>Sigma’s Master_Inventory_Product.PPurchaseRate is 0 on all products; costs come directly from Trans_Inventory_SOM Purchase/Opening bills.</em>
      </GlassCard>

      <GlassCard className="space-y-4 p-4 sm:p-5">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
            <input
              type="search"
              value={search}
              onChange={resetPage(setSearch)}
              placeholder="Search product name, code (BA-3750), HSN…"
              className="h-10 w-full rounded-xl bg-white/[0.05] pl-9 pr-3 text-sm text-ink placeholder:text-ink-3 ring-1 ring-white/10 focus:outline-none focus:ring-accent/50"
            />
          </div>
          <Select value={category} onChange={resetPage(setCategory)} aria-label="Filter by category">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
          <Select value={stock} onChange={resetPage(setStock)} aria-label="Filter by stock">
            <option value="all">All stock</option>
            <option value="in">In stock (&gt; 0)</option>
            <option value="zero">Zero stock</option>
            <option value="negative">Negative stock</option>
          </Select>
          <Select value={costStatus} onChange={resetPage(setCostStatus)} aria-label="Filter by cost status">
            <option value="all">All cost statuses</option>
            <option value="purchase_verified">Purchase verified</option>
            <option value="opening_stock_estimate">Opening stock (verify)</option>
            <option value="cost_unavailable">Cost unavailable</option>
            <option value="multi_rate">Multiple purchase rates</option>
            <option value="profitable">Profitable only</option>
            <option value="loss">Loss / negative profit</option>
          </Select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
          <span>{data ? `Showing ${items.length} of ${num(data.total)} products` : "Loading products…"}</span>
          <div className="flex items-center gap-2">
            <span>Sort:</span>
            <Select value={sort} onChange={resetPage(setSort)} aria-label="Sort products" className="h-8 text-xs">
              <option value="profit-desc">Highest unit profit</option>
              <option value="profit-asc">Lowest unit profit</option>
              <option value="margin-desc">Highest margin %</option>
              <option value="margin-asc">Lowest margin %</option>
              <option value="purchase-desc">Highest purchase rate</option>
              <option value="purchase-asc">Lowest purchase rate</option>
              <option value="sales-desc">Highest sales rate</option>
              <option value="sales-asc">Lowest sales rate</option>
              <option value="stock-value-desc">Highest stock value</option>
              <option value="stock-desc">Highest stock qty</option>
              <option value="name">Name (A–Z)</option>
              <option value="id">Product code</option>
            </Select>
          </div>
        </div>

        {loading && !data ? (
          <div className="space-y-2">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : items.length === 0 ? (
          <EmptyState compact icon={Package} title="No matching products" description="Adjust your search or filters to see Sigma products." />
        ) : (
          <>
            <Table minWidth={920}>
              <thead>
                <tr>
                  <Th>Product</Th>
                  <Th>Cost Source</Th>
                  <Th align="right">Stock</Th>
                  <Th align="right">Purchase (ex-GST)</Th>
                  <Th align="right">Sales (ex-GST)</Th>
                  <Th align="right">Unit Profit</Th>
                  <Th align="right">Margin %</Th>
                  <Th align="right">Stock Value</Th>
                  <Th align="right">Est. Stock Profit</Th>
                  <Th align="right"><span className="sr-only">Action</span></Th>
                </tr>
              </thead>
              <tbody>
                {items.map((p) => {
                  const badge = COST_BADGE[p.costSource] || COST_BADGE.cost_unavailable;
                  const profitable = p.unitProfitExGst != null && p.unitProfitExGst >= 0;
                  return (
                    <Tr key={p.id} onClick={() => setActiveId(p.id)}>
                      <Td>
                        <div className="flex items-center gap-2.5">
                          <ProductThumb src={p.imageUrl} name={p.name} />
                          <div className="min-w-0">
                            <p className="max-w-[200px] truncate font-medium text-ink" title={p.name}>{p.name}</p>
                            <p className="text-[10.5px] text-ink-3">
                              <span className="font-mono">{p.code}</span> · {p.category}
                              {p.hasMultiplePurchaseRates && <span className="ml-1 text-gold">· {p.distinctPurchaseRates} rates</span>}
                            </p>
                          </div>
                        </div>
                      </Td>
                      <Td><Badge tone={badge.tone} dot>{badge.label}</Badge></Td>
                      <Td align="right" className={`tabular-nums font-medium ${p.stock < 0 ? "text-[#ff8b8b]" : p.stock === 0 ? "text-warn" : "text-ink"}`}>
                        {num(p.stock)}
                      </Td>
                      <Td align="right" className="tabular-nums text-xs text-ink-2">
                        {p.purchaseRateExGst != null ? moneyExact(p.purchaseRateExGst) : <span className="text-ink-3">Cost unavailable</span>}
                      </Td>
                      <Td align="right" className="tabular-nums text-xs text-ink">
                        {p.salesRateExGst != null ? moneyExact(p.salesRateExGst) : "—"}
                        {p.salesRateSource === "mrp_estimate" && <span className="block text-[9.5px] text-ink-3">MRP est.</span>}
                      </Td>
                      <Td align="right" className={`tabular-nums font-semibold ${p.unitProfitExGst == null ? "text-ink-3" : profitable ? "text-ok" : "text-[#ff8b8b]"}`}>
                        {p.unitProfitExGst != null ? (
                          <span className="inline-flex items-center gap-1">
                            {profitable ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                            {moneyExact(p.unitProfitExGst)}
                          </span>
                        ) : "—"}
                      </Td>
                      <Td align="right" className={`tabular-nums text-xs font-medium ${p.profitMarginPct == null ? "text-ink-3" : profitable ? "text-ok" : "text-[#ff8b8b]"}`}>
                        {fmtPct(p.profitMarginPct)}
                      </Td>
                      <Td align="right" className="tabular-nums text-xs text-ink-2">
                        {p.stockPurchaseValue != null ? money(p.stockPurchaseValue) : "—"}
                      </Td>
                      <Td align="right" className="tabular-nums text-xs font-medium text-accent-2">
                        {p.estimatedStockProfit != null ? money(p.estimatedStockProfit) : "—"}
                      </Td>
                      <Td align="right">
                        <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11px]" onClick={(e) => { e.stopPropagation(); setActiveId(p.id); }}>
                          Details
                        </Button>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination {...data} onChange={setPage} />
          </>
        )}
      </GlassCard>

      <ProductDetailModal productId={activeId} onClose={() => setActiveId("")} />
        </>
      )}
    </div>
  );
}
