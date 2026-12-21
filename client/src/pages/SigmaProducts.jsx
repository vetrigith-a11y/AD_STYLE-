import { motion } from "framer-motion";
import { Boxes, Copy, Database, PackageX, Search, ShieldCheck, TrendingDown, WifiOff } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, cx, EmptyState, ErrorState, GlassCard, PageHeader, Pagination, SearchInput, Select,
  Skeleton, Table, TableSkeleton, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard, StatCardSkeleton } from "../components/widgets.jsx";
import { useAuth } from "../lib/auth.jsx";
import { num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { search: "", category: "", stock: "all", sort: "id", page: 1 };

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

function ProductDetail({ id, threshold, onClose }) {
  const { data, error, reload } = useApi(`/sigma/products/${encodeURIComponent(id)}`);
  const p = data?.product;
  const batches = data?.batches;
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
              <p className="text-xs text-ink-3">Stock source</p>
              <p className="mt-1 flex items-center gap-1 text-sm text-ink"><ShieldCheck className="size-4 text-[#6fe0ad]" /> Read-only Sigma physical stock</p>
            </div>
          </div>

          {batches?.sizes?.length > 0 && (
            <div className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.06]">
              <p className="mb-2 text-xs font-semibold text-ink-2">Batch stock summary ({batches.source})</p>
              <div className="flex flex-wrap gap-2">
                {batches.sizes.map((entry, idx) => (
                  <Badge key={`${entry.colour}-${entry.size}-${idx}`} tone={entry.stock > 0 ? "ok" : "neutral"}>
                    {[entry.colour, entry.size].filter(Boolean).join(" / ") || "Standard"}: {num(entry.stock)}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl bg-white/[0.03] p-3 text-xs text-ink-3 ring-1 ring-white/[0.06]">
            Sigma data is strictly read-only. Website product details and pricing are managed on the{" "}
            <Link to="/website" className="text-accent-2 hover:underline">Website</Link> page (stored in <code>AD_STYLE_WEBSITE</code>).
          </div>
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
          <SearchInput value={searchText} onChange={setSearchText} placeholder="Exact Sigma ID (e.g. BA-3220), name or short name…" className="sm:col-span-2" />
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

        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
          <EmptyState icon={Search} title="No Sigma products match" description={filters.search ? `Nothing matches “${filters.search}”. IDs must be typed exactly (e.g. BA-3220).` : undefined} />
        ) : (
          <div className={loading ? "opacity-60" : ""}>
            <Table minWidth={980}>
              <thead><tr>
                <Th>Sigma ID</Th><Th>Name</Th><Th>Short name</Th><Th>Category</Th><Th>Variety</Th><Th>Stock</Th><Th>Status</Th><Th>Website</Th><Th align="right"><span className="sr-only">Actions</span></Th>
              </tr></thead>
              <tbody>
                {data.items.map((p) => {
                  const web = p.reactWebsite;
                  return (
                    <Tr key={p.id} onClick={() => setSelected(p.id)}>
                      <Td>
                        <SigmaId id={p.id} />
                        {p.exactIdMatch && <Badge tone="accent" className="ml-2">exact ID</Badge>}
                      </Td>
                      <Td className="max-w-40 truncate text-ink">{p.name}</Td>
                      <Td className="max-w-64 truncate">{p.shortName || "—"}</Td>
                      <Td>{p.category || "—"}</Td>
                      <Td>{p.variety || "—"}</Td>
                      <Td><StockBadge stock={p.stock} threshold={threshold} /></Td>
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
      {selected && <ProductDetail id={selected} threshold={threshold} onClose={() => setSelected(null)} />}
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
