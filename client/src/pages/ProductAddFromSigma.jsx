import { ArrowLeft, ExternalLink, PackageSearch, RefreshCw, Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, CardHeader, GlassCard, Input, PageHeader, cx } from "../components/ui/primitives.jsx";
import { num } from "../lib/format.js";
import { useApi, useDebounced } from "../lib/hooks.js";
import { WebsiteEditor } from "./WebsiteProducts.jsx";

/*
 * Add product, Sigma first:
 *   1. Find the original Sigma product by its exact ID, batch/code, or name (read-only search of AD_STYLES2026).
 *   2. If already linked to a SQL website product, block duplicate creation and link straight to the existing product.
 *   3. Choose an unlinked Sigma product to open the SQL WebsiteEditor (saves to AD_STYLE_WEBSITE only; Sigma is read-only).
 */
export default function ProductAddFromSigma() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(null);
  const term = useDebounced(query.trim(), 300);
  const { data, error, loading } = useApi(!chosen && term.length >= 2 ? "/sigma/products" : null, { search: term, limit: 25 });
  const items = data?.items || [];

  return (
    <div className="pb-24">
      <PageHeader
        title="Add product"
        subtitle="Start from the original Sigma product. Its live stock comes from Sigma; you add the photos and details."
        actions={<Link to="/products"><Button variant="ghost" icon={ArrowLeft}>Products</Button></Link>}
      />

      <GlassCard className="mb-5 p-5 sm:p-6">
        <CardHeader icon={PackageSearch} title="1 · Choose the Sigma product" subtitle="Type the Sigma ID (e.g. BA-3598), a code/batch number, or part of the product name." className="mb-4" />

        {chosen ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]" aria-live="polite">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <b className="font-mono text-ink">{chosen.id}</b>
                <span className="text-ink">{chosen.shortName || chosen.name}</span>
                {!chosen.status && <Badge tone="bad">Inactive in Sigma</Badge>}
                {chosen.matchedBatchInfo && (
                  <Badge tone="info">
                    Batch {chosen.matchedBatchInfo.batchNo} · {chosen.matchedBatchInfo.colour || "no colour"} / {chosen.matchedBatchInfo.size || "no size"} · {num(chosen.matchedBatchInfo.stock)} in stock
                  </Badge>
                )}
              </p>
              <p className="mt-1 text-xs text-ink-3">
                {chosen.category || "—"} · Type: {chosen.variety || "—"} · Brand: {chosen.kind || "—"} · Live stock: <b className="text-ink-2">{num(chosen.stock)}</b>
              </p>
            </div>
            <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => setChosen(null)}>Choose another</Button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden="true" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Sigma ID, batch/code, or product name…" className="pl-9" autoFocus autoComplete="off" aria-label="Search Sigma products" />
            </div>
            <div className="mt-3" role="listbox" aria-label="Sigma products">
              {term.length < 2 ? <p className="text-sm text-ink-3">Type at least 2 letters to search Sigma.</p>
                : error ? <p className="text-sm text-[#ff9292]">{error.status === 503 ? "Sigma is offline right now, so products can't be searched. Try again shortly." : error.message}</p>
                  : loading && !data ? <p className="text-sm text-ink-3">Searching Sigma…</p>
                    : items.length === 0 ? <p className="text-sm text-ink-3">No Sigma product matches “{term}”.</p>
                      : (
                        <div className="max-h-[28rem] space-y-1 overflow-y-auto">
                          {items.map((p) => {
                            const added = Boolean(p.reactWebsite?.linked);
                            const linkedId = p.reactWebsite?.websiteProductId;
                            return (
                              <div key={p.id} className={cx("flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2.5 ring-1 ring-white/[0.06] transition", added ? "bg-white/[0.02]" : "hover:bg-white/[0.06]")}>
                                <button
                                  type="button"
                                  role="option"
                                  aria-selected="false"
                                  disabled={added}
                                  onClick={() => setChosen(p)}
                                  className={cx("min-w-0 flex-1 text-left", added && "cursor-not-allowed opacity-70")}
                                >
                                  <span className="flex flex-wrap items-center gap-2">
                                    <b className="font-mono text-sm text-ink">{p.id}</b>
                                    {p.exactIdMatch && <Badge tone="accent">exact ID</Badge>}
                                    <span className="min-w-0 truncate text-sm text-ink">{p.shortName || p.name}</span>
                                    {p.shortName && p.shortName !== p.name && <span className="truncate text-xs text-ink-3">({p.name})</span>}
                                  </span>
                                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                                    <span>{p.category || "—"}</span><span>·</span><span>Type: {p.variety || "—"}</span><span>·</span><span>Brand: {p.kind || "—"}</span><span>·</span>
                                    <span>Live stock: <b className="text-ink-2">{num(p.stock)}</b></span>
                                    {!p.status && <Badge tone="bad">Inactive in Sigma</Badge>}
                                    {p.matchedBatchInfo && (
                                      <Badge tone="info">
                                        {p.matchedBatchInfo.colour || "no colour"} / {p.matchedBatchInfo.size || "no size"}: {num(p.matchedBatchInfo.stock)}
                                      </Badge>
                                    )}
                                    {added && <Badge tone="warn">Already linked{p.reactWebsite.name ? `: ${p.reactWebsite.name}` : ""}</Badge>}
                                  </span>
                                  {p.sizesInStock?.length > 0 && (
                                    <span className="mt-1 flex flex-wrap gap-1">
                                      {p.sizesInStock.slice(0, 8).map((s, idx) => (
                                        <span key={`${s.colour || ""}-${s.size || ""}-${idx}`} className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-ink-2 ring-1 ring-white/[0.08]">
                                          {[s.colour, s.size || "?"].filter(Boolean).join(" / ")}<span className="ml-1 text-ink-3">×{num(s.stock)}</span>
                                        </span>
                                      ))}
                                      {p.sizesInStock.length > 8 && <span className="text-[11px] text-ink-3">+{p.sizesInStock.length - 8}</span>}
                                    </span>
                                  )}
                                </button>
                                {added && linkedId && (
                                  <Link to={`/website?edit=${encodeURIComponent(linkedId)}`} className="shrink-0">
                                    <Button size="sm" variant="ghost" icon={ExternalLink}>Edit existing</Button>
                                  </Link>
                                )}
                              </div>
                            );
                          })}
                          {data.total > items.length && <p className="px-1 pt-1 text-xs text-ink-3">Showing {items.length} of {num(data.total)}. Type more to narrow the list.</p>}
                        </div>
                      )}
            </div>
          </>
        )}
      </GlassCard>

      {chosen ? (
        <WebsiteEditor
          key={chosen.id}
          inline
          sigmaWorkflow
          sigmaProduct={chosen}
          defaults={{ sku: chosen.id }}
          onClose={() => setChosen(null)}
          onSaved={() => navigate("/website")}
        />
      ) : (
        <GlassCard className="p-5 text-sm text-ink-3 sm:p-6">2 · Photos and details appear here after you choose the Sigma product.</GlassCard>
      )}
    </div>
  );
}
