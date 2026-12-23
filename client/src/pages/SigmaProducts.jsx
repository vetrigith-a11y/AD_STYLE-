import { motion } from "framer-motion";
import { AlertTriangle, Boxes, CheckCircle2, Copy, Database, PackageX, Search, ShieldCheck, TrendingDown, WifiOff } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, cx, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Pagination, SearchInput, Segmented, Select,
  Skeleton, Table, TableSkeleton, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard, StatCardSkeleton } from "../components/widgets.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, money, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { search: "", category: "", stock: "all", sort: "id", page: 1 };

export function SigmaId({ id, className }) {
  const toast = useToast();
  const copy = async (event) => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      toast.success(`Copied ${id}`);
    } catch {
      toast.error("Could not copy to the clipboard.");
    }
  };
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-pre font-mono text-[13px] font-semibold text-ink", className)}>
      {id}
      <button type="button" onClick={copy} aria-label={`Copy Sigma ID ${id}`} title="Copy exact ID" className="rounded p-0.5 text-ink-3 hover:text-accent-2">
        <Copy className="size-3.5" />
      </button>
    </span>
  );
}

export function SigmaUnavailable({ error, onRetry }) {
  return (
    <GlassCard className="p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-warn/15 text-[#ffd27a] ring-1 ring-warn/25"><WifiOff className="size-6" /></span>
        <p className="text-sm font-semibold text-ink">Sigma database is not reachable right now</p>
        <p className="max-w-md text-xs text-ink-3">{error?.message || "SQL Server could not be reached."} Check that Tailscale is connected and the shop SQL Server PC is on. Everything else in the dashboard keeps working.</p>
        {onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}
      </div>
    </GlassCard>
  );
}

export function StockBadge({ stock, threshold }) {
  if (stock < 0) return <Badge tone="bad" dot>{num(stock)} (negative)</Badge>;
  if (stock === 0) return <Badge tone="bad" dot>0 · out of stock</Badge>;
  if (stock <= threshold) return <Badge tone="warn" dot>{num(stock)} · low</Badge>;
  return <Badge tone="ok" dot>{num(stock)}</Badge>;
}

function OtherCodes({ sigmaId, codes, problem, onChanged }) {
  const toast = useToast();
  const { can } = useAuth();
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const canWrite = can("catalog:write");

  const add = async () => {
    if (!code.trim()) return;
    setBusy(true);
    try {
      await api.post("/sigma/codes", { sigmaId, code: code.trim(), label: label.trim() });
      toast.success(`Saved: searching “${code.trim()}” now shows ${sigmaId}.`);
      setCode("");
      setLabel("");
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c) => {
    if (!window.confirm(`Remove code “${c.code}” from ${sigmaId}?`)) return;
    setBusy(true);
    try {
      await api.del(`/sigma/codes/${c.id}`);
      toast.success(`Code ${c.code} removed.`);
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
      <p className="text-sm font-semibold text-ink">Other codes</p>
      <p className="mb-3 text-xs text-ink-3">Other numbers for this same product (saved in AD_STYLE_WEBSITE; Sigma is never changed).</p>
      {problem ? <p className="text-sm text-[#ffc56b]">{problem}</p> : (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {codes.length === 0 ? <span className="text-sm text-ink-3">No other codes yet.</span> : codes.map((c) => (
              <span key={c.id} className="inline-flex items-center gap-2 rounded-full bg-white/[0.06] py-1 pl-3 pr-1 text-sm ring-1 ring-white/10">
                <b className="font-mono text-ink">{c.code}</b>{c.label && <span className="text-xs text-ink-3">{c.label}</span>}
                {canWrite && <button type="button" disabled={busy} onClick={() => remove(c)} aria-label={`Remove code ${c.code}`} className="grid size-6 place-items-center rounded-full text-ink-3 hover:bg-bad/30 hover:text-white">×</button>}
              </span>
            ))}
          </div>
          {canWrite && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
              <Field label="Code" className="w-36"><Input value={code} maxLength={40} placeholder="e.g. 7994" onChange={(e) => setCode(e.target.value)} /></Field>
              <Field label="Label (optional)" className="min-w-40 flex-1"><Input value={label} maxLength={60} placeholder="e.g. Executive code" onChange={(e) => setLabel(e.target.value)} /></Field>
              <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!code.trim()}>Add code</Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function BatchSizes({ data, focusBatch }) {
  const [view, setView] = useState(focusBatch ? "batches" : "sizes");
  if (!data) return null;
  const { batches, sizes, source, withoutSize, withoutColour, total } = data;
  const sizeLabel = (s) => s || <span className="text-ink-3">no size</span>;
  const found = focusBatch ? batches.find((b) => b.batchNo === focusBatch) : null;
  return (
    <div>
      {found && (
        <div className="mb-3 rounded-2xl bg-[#5aa9ff]/10 p-4 ring-1 ring-[#5aa9ff]/30">
          <p className="text-xs text-ink-3">Searched batch <span className="font-mono text-ink-2">{found.batchNo}</span></p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <p><span className="text-xs text-ink-3">Size </span><span className="text-2xl font-semibold text-ink">{found.size || "not recorded"}</span></p>
            <p><span className="text-xs text-ink-3">Colour </span><span className="text-lg font-semibold text-ink">{found.colour || "not recorded"}</span></p>
            <p><span className="text-xs text-ink-3">Stock </span><span className={cx("text-lg font-semibold", found.stock > 0 ? "text-[#6fe0ad]" : "text-[#ff9292]")}>{num(found.stock)}</span></p>
            <p className="text-xs text-ink-3">{num(found.inQty)} in · {num(found.sold)} sold · last movement {found.lastDate ? date(found.lastDate) : "—"}</p>
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          Stock by colour &amp; size <span className="font-normal text-ink-3">({num(batches.length)} batch{batches.length === 1 ? "" : "es"}, {num(total)} in stock)</span>
        </p>
        <Segmented size="sm" layoutId="batch-view" value={view} onChange={setView} options={[{ value: "sizes", label: "By colour & size" }, { value: "batches", label: "By batch no." }]} />
      </div>
      {view === "sizes" ? (
        <div className="flex flex-wrap gap-2">
          {sizes.map((g, idx) => (
            <div key={`${g.colour}|${g.size}|${idx}`} title={`Batch ${g.batches.join(", ")}`}
              className={cx("min-w-[92px] rounded-xl px-3 py-2 ring-1", g.stock > 0 ? "bg-white/[0.05] ring-white/[0.09]" : "bg-white/[0.02] opacity-60 ring-white/[0.05]")}>
              <p className="text-base font-semibold text-ink">{sizeLabel(g.size)}</p>
              <p className="text-[11px] text-ink-3">{g.colour || "no colour"}</p>
              <p className={cx("mt-0.5 text-xs", g.stock > 0 ? "text-[#6fe0ad]" : g.stock < 0 ? "text-[#ff9292]" : "text-ink-3")}>{num(g.stock)} in stock</p>
            </div>
          ))}
        </div>
      ) : (
        <Table minWidth={560}>
          <thead><tr><Th>Batch no.</Th><Th>Size</Th><Th>Colour</Th><Th align="right">In</Th><Th align="right">Sold/out</Th><Th align="right">Stock</Th><Th>Last movement</Th></tr></thead>
          <tbody>
            {batches.map((b) => (
              <Tr key={b.batchNo} className={b.batchNo === focusBatch ? "bg-[#5aa9ff]/10" : undefined}>
                <Td className="font-mono text-xs">{b.batchNo}{b.batchNo === focusBatch && <Badge tone="info" className="ml-2">searched</Badge>}</Td>
                <Td>{sizeLabel(b.size)}</Td>
                <Td>{b.colour || "—"}</Td>
                <Td align="right">{num(b.inQty)}</Td>
                <Td align="right">{num(b.outQty)}</Td>
                <Td align="right" className={b.stock > 0 ? "font-semibold text-[#6fe0ad]" : b.stock < 0 ? "text-[#ff9292]" : "text-ink-3"}>{num(b.stock)}</Td>
                <Td className="whitespace-nowrap">{b.lastDate ? date(b.lastDate) : "—"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <p className="mt-2 text-[11px] text-ink-3">
        Source: {source === "Master_Batch" ? "Master_Batch" : "bill-line fallback (Comments5/Comments6)"}.
        {(withoutSize > 0 || withoutColour > 0) && <> Missing data: {num(withoutSize)} without size, {num(withoutColour)} without colour.</>}
      </p>
    </div>
  );
}

function ProductDetail({ id, focusBatch, threshold, onClose, onChanged }) {
  const { data, error, reload } = useApi(`/sigma/products/${encodeURIComponent(id)}`);
  const p = data?.product;
  const batches = data?.batches;
  const prices = data?.prices;
  const ledger = data?.ledger;
  const link = data?.websiteLink;
  return (
    <Modal open onClose={onClose} size="lg" title={<span className="flex items-center gap-2">Sigma product <SigmaId id={id} /></span>} subtitle="Read-only, live from the Sigma billing database">
      {error ? (error.status === 503 ? <SigmaUnavailable error={error} onRetry={reload} /> : <ErrorState error={error} onRetry={reload} />) : !data ? (
        <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-48" /></div>
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            {[
              ["Sigma ID", <SigmaId key="id" id={p.id} />],
              ["Name (model code)", p.name],
              ["Short name", p.shortName || "—"],
              ["Category", p.category || "—"],
              ["Company", p.company || "—"],
              ["Rack", p.rack || "—"],
              ["Variety / Kind", [p.variety, p.kind].filter(Boolean).join(" · ") || "—"],
              ["Branch", p.branch],
              ["Status", p.status ? "Active (Status = true)" : "Inactive"],
            ].map(([label, value]) => (
              <div key={label}><dt className="text-[11px] text-ink-3">{label}</dt><dd className="mt-0.5 break-words text-ink">{value}</dd></div>
            ))}
          </dl>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
              <p className="text-xs text-ink-3">Current stock (Sigma <code>Stock</code>)</p>
              <div className="mt-1 flex items-center gap-2"><span className="text-2xl font-semibold text-ink">{num(p.stock)}</span><StockBadge stock={p.stock} threshold={threshold} /></div>
            </div>
            {ledger && (
              <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
                <p className="text-xs text-ink-3">Ledger check (stock in − stock out)</p>
                <p className="mt-1 text-sm text-ink">{num(ledger.inQty)} in − {num(ledger.outQty)} out = <b>{num(ledger.balance)}</b></p>
                <p className={cx("mt-1 flex items-center gap-1 text-xs", ledger.matchesStock ? "text-[#6fe0ad]" : "text-[#ff9292]")}>
                  {ledger.matchesStock ? <><CheckCircle2 className="size-3.5" /> Matches Sigma stock</> : <><AlertTriangle className="size-3.5" /> Does not match Sigma stock</>}
                </p>
              </div>
            )}
          </div>

          {prices && (
            <div className="rounded-2xl bg-white/[0.03] p-4 text-xs ring-1 ring-white/[0.06]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">Tentative Sigma reference prices</p>
                <Badge tone="warn">Pending owner confirmation</Badge>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-ink-2">
                <span>Selling rate (OtherInfo5): <b className="text-ink">{prices.sellingRate ? money(prices.sellingRate) : "—"}</b></span>
                <span>MRP (OtherInfo3): <b className="text-ink">{prices.mrp ? money(prices.mrp) : "—"}</b></span>
                {prices.lastSale?.price && <span>Last bill ({prices.lastSale.billNo}): <b className="text-ink">{money(prices.lastSale.price)}</b></span>}
              </div>
              <p className="mt-1 text-[11px] text-ink-3">Purchase cost (OtherInfo4) is never read or exposed.</p>
            </div>
          )}

          <BatchSizes data={batches} focusBatch={focusBatch} />

          <OtherCodes sigmaId={p.id} codes={data.otherCodes || []} problem={data.otherCodesError} onChanged={() => { reload(); onChanged?.(); }} />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white/[0.03] p-3 text-xs text-ink-3 ring-1 ring-white/[0.06]">
            <span>
              {link ? <>Linked in SQL <code>AD_STYLE_WEBSITE</code> to <b className="text-ink-2">{link.name}</b> ({link.sku}) · {link.websiteVisible ? "Published" : "Draft"}.</> : data.websiteLinkStatus === "unknown" ? "Website DB offline — link status unknown." : "Not yet linked to a website product."}
            </span>
            {link ? (
              <Link to={`/website?edit=${encodeURIComponent(link.websiteProductId)}`}><Button size="sm" variant="ghost">Edit website product</Button></Link>
            ) : (
              <Link to={`/website?addSigma=${encodeURIComponent(p.id)}`}><Button size="sm">Add to website</Button></Link>
            )}
          </div>

          {data.movements?.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold text-ink">Recent stock movements <span className="font-normal text-ink-3">(last {data.movements.length} of {num(ledger?.lines ?? data.movements.length)})</span></p>
              <Table minWidth={560}>
                <thead><tr><Th>Date</Th><Th>Form</Th><Th>Bill no.</Th><Th>Batch no.</Th><Th>Colour / Size</Th><Th align="right">In</Th><Th align="right">Out</Th></tr></thead>
                <tbody>
                  {data.movements.map((m) => (
                    <Tr key={m.id}>
                      <Td className="whitespace-nowrap">{date(m.date)}</Td>
                      <Td>{m.form}{m.type && m.type !== m.form ? ` / ${m.type}` : ""}</Td>
                      <Td className="font-mono text-xs">{m.billNo}</Td>
                      <Td className="font-mono text-xs">{m.batchNo || "—"}</Td>
                      <Td>{[m.colour, m.size].filter(Boolean).join(" / ") || "—"}</Td>
                      <Td align="right" className={m.inQty ? "text-[#6fe0ad]" : ""}>{m.inQty ? `+${num(m.inQty)}` : "—"}</Td>
                      <Td align="right" className={m.outQty ? "text-[#ff9292]" : ""}>{m.outQty ? `−${num(m.outQty)}` : "—"}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function ProductsTab({ filters, setFilters }) {
  const { can } = useAuth();
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [selected, setSelected] = useState(null);
  const { data: summary, error: summaryError, reload: reloadSummary } = useApi("/sigma/stock/summary");
  const { data: categoryData } = useApi("/sigma/categories");
  const { data, error, loading, reload } = useApi("/sigma/products", {
    search: filters.search,
    category: filters.category,
    stock: filters.stock,
    sort: filters.sort,
    page: filters.page,
    limit: 25,
  });
  const canWrite = can("catalog:write");
  const threshold = summary?.threshold ?? 5;
  const unavailable = error?.status === 503 || summaryError?.status === 503;

  if (unavailable) return <SigmaUnavailable error={error || summaryError} onRetry={() => { reload(); reloadSummary(); }} />;

  return (
    <>
      <div className="mb-5 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-5">
        {!summary ? Array.from({ length: 5 }, (_, i) => <StatCardSkeleton key={i} />) : (
          <>
            <StatCard icon={Database} label="Sigma products" value={num(summary.products)} sub={`${num(summary.unitsInStock)} units in stock`} />
            <StatCard icon={Boxes} label="In stock" value={num(summary.inStock)} sub={`Above ${threshold} units`} tone="ok" delay={0.04} />
            <StatCard icon={TrendingDown} label="Low stock" value={num(summary.lowStock)} sub={`1–${threshold} units (your threshold)`} tone="warn" delay={0.08} />
            <StatCard icon={PackageX} label="Out of stock" value={num(summary.outOfStock)} sub={summary.negativeStock ? `${num(summary.negativeStock)} with negative stock` : "Stock = 0"} tone="bad" delay={0.12} />
            <StatCard icon={ShieldCheck} label="Stock verified" value={`${num(summary.verification.stockMatchesLedger)}/${num(summary.verification.products)}`} sub={summary.verification.verified ? "Stock = ledger balance" : "Some stock differs from the ledger"} tone={summary.verification.verified ? "info" : "bad"} delay={0.16} />
          </>
        )}
      </div>

      <GlassCard className="p-4 sm:p-6">
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <SearchInput value={searchText} onChange={setSearchText} placeholder="Exact Sigma ID, batch/code, name or short name…" className="sm:col-span-2" />
          <Select value={filters.category} onChange={(event) => setFilters({ category: event.target.value })} aria-label="Category">
            <option value="">All categories</option>
            {(categoryData?.categories || []).map((c) => <option key={c.category} value={c.category}>{c.category || "(blank)"} ({num(c.products)})</option>)}
          </Select>
          <Select value={filters.stock} onChange={(event) => setFilters({ stock: event.target.value })} aria-label="Stock">
            <option value="all">Any stock</option>
            <option value="in">In stock (above {threshold})</option>
            <option value="low">Low stock (1–{threshold})</option>
            <option value="out">Out of stock (0)</option>
            <option value="negative">Negative stock</option>
          </Select>
          <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort">
            <option value="id">Sigma ID ↑</option>
            <option value="id-desc">Sigma ID ↓</option>
            <option value="name">Name</option>
            <option value="stock-asc">Lowest stock first</option>
            <option value="stock-desc">Highest stock first</option>
          </Select>
        </div>

        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 && data.suggestions?.length ? (
          <div className="rounded-2xl bg-white/[0.03] p-5 ring-1 ring-white/[0.07]">
            <p className="text-sm font-semibold text-ink">No exact match for “{filters.search}”. Did you mean one of these batch numbers?</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {data.suggestions.map((s) => (
                <button key={s.batchNo} type="button" onClick={() => setSearchText(s.batchNo)}
                  className="rounded-xl bg-white/[0.05] px-3 py-2 text-left ring-1 ring-white/[0.09] transition hover:bg-white/[0.09]">
                  <p className="font-mono text-sm text-ink">{s.batchNo}</p>
                  <p className="text-xs text-ink-3">{s.productId} · {s.colour || "no colour"} / {s.size || "?"} · {num(s.stock)} in stock</p>
                </button>
              ))}
            </div>
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState icon={Search} title="No Sigma products match" description={filters.search ? `Nothing matches “${filters.search}”. Search by Sigma ID (e.g. BA-3220), batch number, saved other code, or name.` : undefined} />
        ) : (
          <div className={loading ? "opacity-60" : ""}>
            <Table minWidth={1120}>
              <thead><tr>
                <Th>Sigma ID</Th><Th>Name</Th><Th>Short name</Th><Th>Category</Th><Th>Stock</Th><Th>Colour / Size stock</Th><Th>Status</Th><Th>Website</Th><Th align="right"><span className="sr-only">Actions</span></Th>
              </tr></thead>
              <tbody>
                {data.items.map((p) => {
                  const web = p.reactWebsite;
                  return (
                    <Tr key={p.id} onClick={() => setSelected({ id: p.id, batch: p.matchedBatch || null })}>
                      <Td>
                        <SigmaId id={p.id} />
                        {p.exactIdMatch && <Badge tone="accent" className="ml-2">exact ID</Badge>}
                        {p.matchedBatchInfo && (
                          <div className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-lg bg-[#5aa9ff]/10 px-2 py-1 text-xs ring-1 ring-[#5aa9ff]/25">
                            <span className="text-ink-3">Batch</span><b className="font-mono text-ink">{p.matchedBatchInfo.batchNo}</b>
                            <span className="text-ink-3">·</span><b className="text-ink">{p.matchedBatchInfo.colour || "no colour"}</b>
                            <span className="text-ink-3">/</span><b className="text-ink">{p.matchedBatchInfo.size || "no size"}</b>
                            <span className="text-ink-3">·</span><b className={p.matchedBatchInfo.stock > 0 ? "text-[#6fe0ad]" : "text-[#ff9292]"}>{num(p.matchedBatchInfo.stock)}</b>
                          </div>
                        )}
                      </Td>
                      <Td className="max-w-40 truncate text-ink">{p.name}</Td>
                      <Td className="max-w-64 truncate">{p.shortName || "—"}</Td>
                      <Td>{p.category || "—"}</Td>
                      <Td><StockBadge stock={p.stock} threshold={threshold} /></Td>
                      <Td className="max-w-56">
                        {p.sizesInStock?.length ? (
                          <div className="flex flex-wrap gap-1">
                            {p.sizesInStock.slice(0, 8).map((s, idx) => (
                              <span key={`${s.colour || ""}-${s.size || ""}-${idx}`} className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-ink-2 ring-1 ring-white/[0.08]" title={`${s.stock} in stock`}>
                                {[s.colour, s.size || "?"].filter(Boolean).join(" / ")}<span className="ml-1 text-ink-3">×{num(s.stock)}</span>
                              </span>
                            ))}
                            {p.sizesInStock.length > 8 && <span className="text-[11px] text-ink-3">+{p.sizesInStock.length - 8}</span>}
                          </div>
                        ) : <span className="text-ink-3">—</span>}
                      </Td>
                      <Td>{p.status ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                      <Td>
                        {web?.linked ? (
                          <Badge tone={web.status === "published" ? "info" : "neutral"} dot>
                            {web.status === "published" ? "Published" : "Draft"}
                          </Badge>
                        ) : web?.status === "unknown" ? (
                          <Badge tone="warn">Website DB offline</Badge>
                        ) : (
                          <Badge>Not added</Badge>
                        )}
                      </Td>
                      <Td align="right" onClick={(e) => e.stopPropagation()}>
                        {web?.linked && web.websiteProductId ? (
                          <Link to={`/website?edit=${encodeURIComponent(web.websiteProductId)}`}>
                            <Button size="sm" variant="ghost">{canWrite ? "Edit" : "View"}</Button>
                          </Link>
                        ) : canWrite ? (
                          <Link to={`/website?addSigma=${encodeURIComponent(p.id)}`}>
                            <Button size="sm">Add to website</Button>
                          </Link>
                        ) : null}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination {...data} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>
      {selected && <ProductDetail id={selected.id} focusBatch={selected.batch} threshold={threshold} onClose={() => setSelected(null)} onChanged={reload} />}
    </>
  );
}

export default function SigmaProducts() {
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const { data: healthData, error: healthError } = useApi("/sigma/health");
  return (
    <div>
      <PageHeader
        title="Products & Stock"
        subtitle="Live, read-only view of the shop's Sigma billing database. Product IDs are shown exactly as stored in Sigma."
        actions={
          <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            {healthError ? <Badge tone="bad" dot>Sigma offline</Badge> : healthData ? <Badge tone="ok" dot>Connected · SQL Server {healthData.version}</Badge> : <Badge>Connecting…</Badge>}
          </motion.span>
        }
      />
      <ProductsTab filters={filters} setFilters={setFilters} />
    </div>
  );
}
