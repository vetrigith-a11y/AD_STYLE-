import { motion } from "framer-motion";
import { AlertTriangle, Boxes, CheckCircle2, Copy, Database, Link2, Link2Off, PackageX, Search, ShieldCheck, TrendingDown, WifiOff } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import {
  Badge, Button, CardHeader, cx, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Pagination, SearchInput, Segmented, Select,
  Skeleton, Table, TableSkeleton, Td, Textarea, Th, Thumb, Toggle, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard, StatCardSkeleton } from "../components/widgets.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";
import { WebsiteEditor } from "./WebsiteProducts.jsx";

const DEFAULTS = { tab: "products", search: "", category: "", stock: "all", sort: "id", website: "all", page: 1 };

/** Admin review form for showing one Sigma product on the website. */
function ListingModal({ id, onClose, onSaved }) {
  const toast = useToast();
  const { can } = useAuth();
  const { data, error, reload } = useApi(`/sigma/listings/${encodeURIComponent(id)}`);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const readOnly = !can("catalog:write");

  if (data && !form) {
    const l = data.listing;
    setForm({
      published: l?.published ?? false,
      displayName: l?.displayName ?? data.suggested.displayName,
      brand: l?.brand ?? data.suggested.brand,
      categoryOverride: l?.categoryOverride ?? "",
      subcategoryOverride: l?.subcategoryOverride ?? "",
      description: l?.description ?? "",
      images: l?.images ?? [],
      featured: l?.featured ?? false,
    });
  }
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/sigma/listings/${encodeURIComponent(id)}`, form);
      toast.success(form.published ? `${id} is visible on the website.` : `${id} saved (hidden from the website).`);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="lg" title={<span className="flex items-center gap-2">Website listing <SigmaId id={id} /></span>}
      subtitle="Review what customers will see. Stock and category stay live from Sigma; photos and text are yours."
      footer={!readOnly && form && <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save}>{form.published ? "Save & publish" : "Save as hidden"}</Button></>}
    >
      {error ? (error.status === 503 ? <SigmaUnavailable error={error} onRetry={reload} /> : <ErrorState error={error} onRetry={reload} />) : !data || !form ? <Skeleton className="h-72" /> : (
        <fieldset disabled={readOnly} className="space-y-5">
          <div className="grid gap-3 rounded-2xl bg-white/[0.04] p-4 text-sm ring-1 ring-white/[0.07] sm:grid-cols-4">
            <div><p className="text-[11px] text-ink-3">Sigma ID</p><SigmaId id={data.sigma.id} /></div>
            <div><p className="text-[11px] text-ink-3">Sigma name / short name</p><p className="text-ink">{data.sigma.name} · {data.sigma.shortName || "—"}</p></div>
            <div><p className="text-[11px] text-ink-3">Category / variety (live)</p><p className="text-ink">{data.suggested.category} · {data.suggested.subcategory || "—"}</p></div>
            <div><p className="text-[11px] text-ink-3">Live stock</p><p className="text-ink">{num(data.sigma.stock)} {data.sigma.status ? "" : <Badge tone="bad">Inactive in Sigma</Badge>}</p></div>
          </div>

          <Toggle checked={form.published} onChange={(published) => set({ published })} disabled={!data.sigma.status}
            label="Show on the website" description={data.sigma.status ? "Only published products appear in the storefront catalogue. Out-of-stock products are shown as out of stock." : "Inactive in Sigma, so it can't be published."} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name shown to customers" hint={`Sigma short name: ${data.suggested.displayName}`}>
              <Input value={form.displayName} onChange={(e) => set({ displayName: e.target.value })} maxLength={160} />
            </Field>
            <Field label="Brand" hint={`From Sigma “Kind”: ${data.suggested.brand || "(empty)"}. Confirm or correct it.`}>
              <Input value={form.brand} onChange={(e) => set({ brand: e.target.value })} maxLength={80} />
            </Field>
            <Field label="Website category (optional override)" hint={`Default from Sigma: ${data.suggested.category}. E.g. use “Accessories” for belts and wallets.`}>
              <Input value={form.categoryOverride} onChange={(e) => set({ categoryOverride: e.target.value })} placeholder={data.suggested.category} maxLength={60} />
            </Field>
            <Field label="Website sub-category (optional override)" hint={`Default from Sigma: ${data.suggested.subcategory || "(none)"}`}>
              <Input value={form.subcategoryOverride} onChange={(e) => set({ subcategoryOverride: e.target.value })} placeholder={data.suggested.subcategory} maxLength={60} />
            </Field>
            <Field label="Description (optional)" className="sm:col-span-2">
              <Textarea rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={2000} placeholder="Material, fit, colour… only what you know to be true." />
            </Field>
          </div>

          <Field label="Product photos" hint="Photos of THIS product only. Without photos, the website shows “Photo coming soon”.">
            <ImageUploader value={form.images} onChange={(images) => set({ images })} max={8} />
          </Field>
          <Toggle checked={form.featured} onChange={(featured) => set({ featured })} label="Feature first" description="Shown before other products in the default sort." />
          <p className="text-xs text-ink-3">Prices are {`not shown on the website until the owner turns on “Show Sigma prices” in Settings (after confirming the price columns in Sigma).`}</p>
        </fieldset>
      )}
    </Modal>
  );
}

/** Sigma IDs are shown exactly as stored: monospace, no case or formatting changes. */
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
        <p className="max-w-md text-xs text-ink-3">{error?.message || "SQL Server could not be reached."} Check that Tailscale is connected on this computer and the shop SQL Server PC is on. Everything else in the dashboard keeps working.</p>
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

/**
 * Other codes for one Sigma product (e.g. the number the executive's software uses: 7994 for BA-3598).
 * Saved in the website database AD_STYLE_WEBSITE; Sigma is never changed. Searching a code shows this product.
 */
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
      <p className="mb-3 text-xs text-ink-3">Other numbers for this same product, e.g. the code used in the executive's software. Searching any of them shows <b className="font-mono text-ink-2">{sigmaId}</b>. Saved in the website database; Sigma is not changed.</p>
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
              <Field label="What it is (optional)" className="min-w-40 flex-1"><Input value={label} maxLength={60} placeholder="e.g. Executive code" onChange={(e) => setLabel(e.target.value)} /></Field>
              <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!code.trim()}>Add code</Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

/** Size-wise stock: one Sigma batch = one size / colour of the product. */
function BatchSizes({ data, focusBatch }) {
  const [view, setView] = useState(focusBatch ? "batches" : "sizes");
  if (!data) return null;
  const { batches, sizes, source, withoutSize, total } = data;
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
            <p className="text-xs text-ink-3">{num(found.inQty)} in · {num(found.sold)} sold · last movement {date(found.lastDate)}</p>
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          Stock by size <span className="font-normal text-ink-3">({num(batches.length)} batch{batches.length === 1 ? "" : "es"}, {num(total)} in stock)</span>
        </p>
        <Segmented size="sm" layoutId="batch-view" value={view} onChange={setView} options={[{ value: "sizes", label: "By size" }, { value: "batches", label: "By batch no." }]} />
      </div>
      {view === "sizes" ? (
        <div className="flex flex-wrap gap-2">
          {sizes.map((g) => (
            <div key={`${g.colour}|${g.size}`} title={`Batch ${g.batches.join(", ")}`}
              className={cx("min-w-[84px] rounded-xl px-3 py-2 ring-1", g.stock > 0 ? "bg-white/[0.05] ring-white/[0.09]" : "bg-white/[0.02] opacity-60 ring-white/[0.05]")}>
              <p className="text-base font-semibold text-ink">{sizeLabel(g.size)}</p>
              {g.colour && <p className="text-[11px] text-ink-3">{g.colour}</p>}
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
                <Td className="whitespace-nowrap">{date(b.lastDate)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <p className="mt-2 text-[11px] text-ink-3">
        Stock per batch = stock in − stock out in Sigma's ledger. Sizes come from {source === "Master_Batch" ? "Sigma's batch table (Master_Batch)" : "the size Sigma copies onto each bill line"}.
        {withoutSize > 0 && source !== "Master_Batch" && <> {num(withoutSize)} batch{withoutSize === 1 ? " has" : "es have"} only opening stock, which carries no size: allow read access to Master_Batch (sql/grant-read-batch-sizes.sql) to show those sizes.</>}
      </p>
    </div>
  );
}

function ProductDetail({ id, focusBatch, threshold, onClose, onChanged }) {
  const { data, error, reload } = useApi(`/sigma/products/${encodeURIComponent(id)}`);
  const p = data?.product;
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
            <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
              <p className="text-xs text-ink-3">Ledger check (stock in − stock out)</p>
              <p className="mt-1 text-sm text-ink">{num(data.ledger.inQty)} in − {num(data.ledger.outQty)} out = <b>{num(data.ledger.balance)}</b></p>
              <p className={cx("mt-1 flex items-center gap-1 text-xs", data.ledger.matchesStock ? "text-[#6fe0ad]" : "text-[#ff9292]")}>
                {data.ledger.matchesStock ? <><CheckCircle2 className="size-3.5" /> Matches Sigma stock</> : <><AlertTriangle className="size-3.5" /> Does not match Sigma stock</>}
              </p>
            </div>
          </div>

          <BatchSizes data={data.batches} focusBatch={focusBatch} />

          <OtherCodes sigmaId={p.id} codes={data.otherCodes || []} problem={data.otherCodesError} onChanged={() => { reload(); onChanged?.(); }} />

          <div className="rounded-2xl bg-white/[0.03] p-3 text-xs text-ink-3 ring-1 ring-white/[0.06]">
            Prices are not shown yet: their columns (OtherInfo3 / OtherInfo5) still need to be confirmed against the Sigma software.            {data.websiteLink ? <> Linked to website product <b className="text-ink-2">{data.websiteLink.name}</b> ({data.websiteLink.sku}).</> : " Not linked to a website product."}
          </div>

          <div>
            <p className="mb-2 text-sm font-semibold text-ink">Recent stock movements <span className="font-normal text-ink-3">(last {data.movements.length} of {num(data.ledger.lines)})</span></p>
            {data.movements.length === 0 ? <p className="text-sm text-ink-3">No movements recorded in Sigma.</p> : (
              <Table minWidth={520}>
                <thead><tr><Th>Date</Th><Th>Form</Th><Th>Bill no.</Th><Th>Batch no.</Th><Th>Size</Th><Th align="right">In</Th><Th align="right">Out</Th></tr></thead>
                <tbody>
                  {data.movements.map((m) => (
                    <Tr key={m.id}>
                      <Td className="whitespace-nowrap">{date(m.date)}</Td>
                      <Td>{m.form}{m.type && m.type !== m.form ? ` / ${m.type}` : ""}</Td>
                      <Td className="font-mono text-xs">{m.billNo}</Td>
                      <Td className="font-mono text-xs">{m.batchNo || "—"}</Td>
                      <Td>{m.size && m.size !== "-" ? m.size : "—"}</Td>
                      <Td align="right" className={m.inQty ? "text-[#6fe0ad]" : ""}>{m.inQty ? `+${num(m.inQty)}` : "—"}</Td>
                      <Td align="right" className={m.outQty ? "text-[#ff9292]" : ""}>{m.outQty ? `−${num(m.outQty)}` : "—"}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function ProductsTab({ filters, setFilters }) {
  const { can } = useAuth();
  const toast = useToast();
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [selected, setSelected] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [websiteEditing, setWebsiteEditing] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const { data: summary, error: summaryError, reload: reloadSummary } = useApi("/sigma/stock/summary");
  const { data: categoryData } = useApi("/sigma/categories");
  const { data, error, loading, reload } = useApi("/sigma/products", { search: filters.search, category: filters.category, stock: filters.stock, sort: filters.sort, website: filters.website, page: filters.page, limit: 25 });
  const canWrite = can("catalog:write");
  const toggleChecked = (id) => setChecked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageIds = data?.items?.map((p) => p.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => checked.has(id));
  const bulk = async (published) => {
    setBulkBusy(true);
    try {
      const result = await api.post("/sigma/listings/bulk", { ids: [...checked], published });
      toast.success(`${result.updated} product${result.updated === 1 ? "" : "s"} ${published ? "published" : "hidden"}.${result.skipped.length ? ` Skipped ${result.skipped.length}: ${result.skipped.map((s) => `${s.id} (${s.reason})`).join(", ")}` : ""}`);
      setChecked(new Set());
      reload();
    } catch (err) {
      toast.error(err);
    } finally {
      setBulkBusy(false);
    }
  };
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
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <SearchInput value={searchText} onChange={setSearchText} placeholder="Exact Sigma ID (e.g. BA-3220), name or short name…" className="sm:col-span-2" />
          <Select value={filters.website} onChange={(event) => setFilters({ website: event.target.value })} aria-label="Website status">
            <option value="all">Website: all</option>
            <option value="published">Published</option>
            <option value="hidden">Not published</option>
            <option value="published-no-images">Published, no photos</option>
          </Select>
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
                  <p className="text-xs text-ink-3">{s.productId} · size <b className="text-ink-2">{s.size || "?"}</b> · {s.colour || "no colour"} · {num(s.stock)} in stock</p>
                </button>
              ))}
            </div>
            {!data.printedCodesReadable && (
              <p className="mt-3 text-xs text-ink-3">
                If “{filters.search}” is the number printed on the tag (sticker / barcode no.), Sigma keeps it in tables the dashboard can’t read yet.
                Run <code>sql/grant-read-batch-sizes.sql</code> in SSMS once, and tag numbers will find the exact batch, size and colour.
              </p>
            )}
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState icon={Search} title="No Sigma products match" description={filters.search ? `Nothing matches “${filters.search}”. Search by Sigma ID (BA-3598, BA3598 or 3598), batch number (24860), a saved other code, or name. To add another code (e.g. 7994), open the product and use “Other codes”.` : undefined} />
        ) : (
          <div className={loading ? "opacity-60" : ""}>
            {canWrite && checked.size > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-accent/10 px-4 py-2.5 text-sm ring-1 ring-accent/25">
                <span className="text-ink">{checked.size} selected</span>
                <Button size="sm" variant="primary" loading={bulkBusy} onClick={() => bulk(true)}>Publish on website</Button>
                <Button size="sm" loading={bulkBusy} onClick={() => bulk(false)}>Hide from website</Button>
                <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>Clear</Button>
              </div>
            )}
            <Table minWidth={1200}>
              <thead><tr>
                {canWrite && <Th><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setChecked((s) => { const n = new Set(s); pageIds.forEach((id) => (allOnPage ? n.delete(id) : n.add(id))); return n; })} className="size-4 accent-[#ff7a1a]" /></Th>}
                <Th>Sigma ID</Th><Th>Name</Th><Th>Short name</Th><Th>Category</Th><Th>Variety</Th><Th>Stock</Th><Th>Sizes in stock</Th><Th>Sigma status</Th><Th>Website listing</Th><Th>React website</Th><Th align="right"><span className="sr-only">Actions</span></Th>
              </tr></thead>
              <tbody>
                {data.items.map((p) => (
                  <Tr key={p.id} onClick={() => setSelected({ id: p.id, batch: p.matchedBatch || null })}>
                    {canWrite && <Td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${p.id}`} checked={checked.has(p.id)} onChange={() => toggleChecked(p.id)} className="size-4 accent-[#ff7a1a]" /></Td>}
                    <Td>
                      <SigmaId id={p.id} />
                      {p.exactIdMatch && <Badge tone="accent" className="ml-2">exact ID</Badge>}
                      {p.matchedBatch && <Badge tone="info" className="ml-2" title={`Found by ${p.matchedVia || "batch no."}`}>{p.matchedVia && p.matchedVia !== "batch no." ? `${p.matchedVia} → ` : "batch "}{p.matchedBatch}</Badge>}
                      {p.matchedBatchInfo && (
                        <div className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-lg bg-[#5aa9ff]/10 px-2 py-1 text-xs ring-1 ring-[#5aa9ff]/25">
                          <span className="text-ink-3">Size</span><b className="text-ink">{p.matchedBatchInfo.size || "not recorded"}</b>
                          <span className="text-ink-3">· Colour</span><b className="text-ink">{p.matchedBatchInfo.colour || "not recorded"}</b>
                          <span className="text-ink-3">·</span>
                          <b className={p.matchedBatchInfo.stock > 0 ? "text-[#6fe0ad]" : "text-[#ff9292]"}>{num(p.matchedBatchInfo.stock)} in stock</b>
                        </div>
                      )}
                      {p.matchedCode && <Badge tone="ok" className="ml-2" title="Found by a saved other code">code {p.matchedCode}</Badge>}
                      {p.otherCodes?.length > 0 && !p.matchedCode && <p className="mt-0.5 text-[11px] text-ink-3">also: {p.otherCodes.map((c) => c.code).join(", ")}</p>}
                    </Td>
                    <Td className="max-w-40 truncate text-ink">{p.name}</Td>
                    <Td className="max-w-64 truncate">{p.shortName || "—"}</Td>
                    <Td>{p.category || "—"}</Td>
                    <Td>{p.variety || "—"}</Td>
                    <Td><StockBadge stock={p.stock} threshold={threshold} /></Td>
                    <Td className="max-w-56">
                      {p.sizesInStock?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {p.sizesInStock.slice(0, 8).map((s) => (
                            <span key={s.size || "-"} className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-ink-2 ring-1 ring-white/[0.08]" title={`${s.stock} in stock`}>
                              {s.size || "?"}<span className="ml-1 text-ink-3">×{num(s.stock)}</span>
                            </span>
                          ))}
                          {p.sizesInStock.length > 8 && <span className="text-[11px] text-ink-3">+{p.sizesInStock.length - 8}</span>}
                        </div>
                      ) : <span className="text-ink-3">—</span>}
                    </Td>
                    <Td>{p.status ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                    <Td>
                      {p.website?.published ? <Badge tone="info" dot>Published{p.website.imageCount ? ` · ${p.website.imageCount} photo${p.website.imageCount === 1 ? "" : "s"}` : " · no photo"}</Badge> : <Badge>Hidden</Badge>}
                    </Td>
                    <Td>
                      {p.reactWebsite?.status === "published" ? <Badge tone="ok" dot>Published</Badge>
                        : p.reactWebsite?.status === "draft" ? <Badge tone="warn">Draft</Badge>
                          : p.reactWebsite?.status === "broken" ? <Badge tone="bad">Linked product missing</Badge>
                            : <Badge>Not added</Badge>}
                      {p.reactWebsite?.name && <p className="mt-0.5 max-w-40 truncate text-xs text-ink-3" title={p.reactWebsite.name}>{p.reactWebsite.name}</p>}
                    </Td>
                    <Td align="right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant={p.reactWebsite?.linked ? "ghost" : "primary"} disabled={p.reactWebsite?.status === "broken"}
                          title={p.reactWebsite?.status === "broken" ? "This Sigma ID is already linked to a missing website product; no duplicate will be created." : undefined}
                          onClick={() => setWebsiteEditing(p)}>
                          {!canWrite ? "View" : p.reactWebsite?.status === "broken" ? "Link issue" : p.reactWebsite?.linked ? "Edit" : "ADD TO WEBSITE"}
                        </Button>
                        <Button size="sm" onClick={() => setReviewing(p.id)}>{canWrite ? "Review" : "View"}</Button>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <Pagination {...data} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>
      {selected && <ProductDetail id={selected.id} focusBatch={selected.batch} threshold={threshold} onClose={() => setSelected(null)} onChanged={reload} />}
      {reviewing && <ListingModal id={reviewing} onClose={() => setReviewing(null)} onSaved={reload} />}
      {websiteEditing && <WebsiteEditor
        key={websiteEditing.id}
        productId={websiteEditing.reactWebsite?.linked && websiteEditing.reactWebsite.status !== "broken" ? String(websiteEditing.reactWebsite.websiteProductId) : undefined}
        sigmaProduct={websiteEditing}
        link={{ sigmaId: websiteEditing.id }}
        sigmaWorkflow
        onClose={() => setWebsiteEditing(null)}
        onSaved={reload}
      />}
    </>
  );
}

function LinkModal({ item, onClose, onSaved }) {
  const toast = useToast();
  const [sigmaId, setSigmaId] = useState(item.sigmaId || "");
  const [query, setQuery] = useState("");
  const { data: matches } = useApi(query.trim().length >= 2 ? "/sigma/products" : null, { search: query.trim(), limit: 8 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await api.put(`/sigma/mapping/${item.websiteProductId}`, { sigmaId });
      toast.success(`Linked ${item.name} to Sigma ${sigmaId}`);
      onSaved();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="md" title="Link to a Sigma product" subtitle={`${item.name} (${item.sku})`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" icon={Link2} loading={saving} disabled={!sigmaId} onClick={save}>Link</Button></>}
    >
      <div className="space-y-4">
        <Field label="Find the Sigma product" hint="Search by exact Sigma ID, name or short name, then pick it.">
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="e.g. BA-3220 or WALKER152" autoFocus />
        </Field>
        {matches?.items?.length > 0 && (
          <ul className="max-h-56 divide-y divide-white/[0.06] overflow-y-auto rounded-xl ring-1 ring-white/10">
            {matches.items.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setSigmaId(p.id)} className={cx("flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-white/[0.06]", sigmaId === p.id && "bg-accent/10")}>
                  <span className="min-w-0"><span className="font-mono font-semibold text-ink">{p.id}</span> <span className="text-ink-3">· {p.shortName || p.name}</span></span>
                  <span className="text-xs text-ink-3">stock {num(p.stock)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Field label="Sigma ID to link" error={error} hint="Must match an existing Sigma ID exactly. The backend checks it before saving.">
          <Input value={sigmaId} onChange={(event) => setSigmaId(event.target.value)} className="font-mono" maxLength={16} />
        </Field>
      </div>
    </Modal>
  );
}

function LinksTab() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload } = useApi("/sigma/mapping");
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState("all");

  const unlink = async (item) => {
    try {
      await api.del(`/sigma/mapping/${item.websiteProductId}`);
      toast.success(`Unlinked ${item.name}`);
      reload();
    } catch (err) {
      toast.error(err);
    }
  };

  if (error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!data) return <GlassCard className="p-6"><TableSkeleton /></GlassCard>;
  const items = data.items.filter((i) => filter === "all" || i.state === filter);
  const tone = { linked: "ok", unmatched: "neutral", broken: "bad", unchecked: "warn" };
  const label = { linked: "Linked", unmatched: "Unmatched", broken: "Sigma ID not found", unchecked: "Not checked (Sigma offline)" };

  return (
    <GlassCard className="p-4 sm:p-6">
      <CardHeader icon={Link2} title="Website products ↔ Sigma IDs" subtitle="Each website product is linked to its original Sigma product number by an admin. Nothing is guessed or generated; unlinked products stay “unmatched”. MongoDB stock is never changed." className="mb-4" />
      {!data.sigmaAvailable && <p className="mb-4 rounded-xl bg-warn/10 px-3 py-2 text-xs text-[#ffd27a] ring-1 ring-warn/25">Sigma is offline, so existing links could not be re-checked.</p>}
      <div className="mb-4">
        <Segmented size="sm" layoutId="link-filter" value={filter} onChange={setFilter} options={[
          { value: "all", label: "All", count: data.counts.total },
          { value: "linked", label: "Linked", count: data.counts.linked },
          { value: "unmatched", label: "Unmatched", count: data.counts.unmatched },
          { value: "broken", label: "Broken", count: data.counts.broken },
        ]} />
      </div>
      {items.length === 0 ? <EmptyState compact icon={Link2} title="Nothing here" /> : (
        <Table minWidth={760}>
          <thead><tr><Th>Website product</Th><Th>Category</Th><Th>Sigma ID</Th><Th>State</Th><Th align="right"><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>
            {items.map((item) => (
              <Tr key={item.websiteProductId}>
                <Td>
                  <Link to={`/products/${item.websiteProductId}`} className="flex items-center gap-3">
                    <Thumb src={item.image} className="size-10 rounded-xl" />
                    <span className="min-w-0"><span className="block truncate font-medium text-ink hover:text-accent-2">{item.name}</span><span className="text-xs text-ink-3">{item.sku}</span></span>
                  </Link>
                </Td>
                <Td>{item.category}</Td>
                <Td>{item.sigmaId ? <SigmaId id={item.sigmaId} /> : <span className="text-ink-3">—</span>}</Td>
                <Td><Badge tone={tone[item.state]} dot>{label[item.state]}</Badge></Td>
                <Td align="right">
                  {can("catalog:write") && (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" icon={Link2} onClick={() => setEditing(item)}>{item.sigmaId ? "Change" : "Link"}</Button>
                      {item.sigmaId && <Button size="sm" variant="ghost" icon={Link2Off} onClick={() => unlink(item)}>Unlink</Button>}
                    </div>
                  )}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {editing && <LinkModal item={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </GlassCard>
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
      <div className="mb-5">
        <Segmented layoutId="sigma-tab" value={filters.tab} onChange={(tab) => setFilters({ tab, page: 1 })} options={[{ value: "products", label: "Products & stock" }, { value: "links", label: "Website links" }]} />
      </div>
      {filters.tab === "links" ? <LinksTab /> : <ProductsTab filters={filters} setFilters={setFilters} />}
    </div>
  );
}
