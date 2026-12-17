import { ArrowLeft, PackageSearch, RefreshCw, Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, CardHeader, GlassCard, Input, PageHeader, cx } from "../components/ui/primitives.jsx";
import { num } from "../lib/format.js";
import { useApi, useDebounced } from "../lib/hooks.js";
import { WebsiteEditor } from "./WebsiteProducts.jsx";

/*
 * Add product, Sigma first:
 *   1. Find the original Sigma product by its exact ID or its name (read-only search of AD_STYLES2026).
 *   2. Choose it: the Sigma ID, name and live stock are shown and cannot be edited here.
 *   3. Add photos and the usual website details, then Save as Draft or Publish.
 * The product is created through POST /products/from-sigma/:sigmaId/website, which links it to that exact
 * Sigma ID. Stock is never typed in: the website always shows Sigma's live stock.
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
        <CardHeader icon={PackageSearch} title="1 · Choose the Sigma product" subtitle="Type the Sigma ID (e.g. BA-3598) or part of the product name." className="mb-4" />

        {chosen ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]" aria-live="polite">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2">
                <b className="font-mono text-ink">{chosen.id}</b>
                <span className="text-ink">{chosen.shortName || chosen.name}</span>
                {!chosen.status && <Badge tone="bad">Inactive in Sigma</Badge>}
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
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Sigma ID or product name…" className="pl-9" autoFocus autoComplete="off" aria-label="Search Sigma products" />
            </div>
            <div className="mt-3" role="listbox" aria-label="Sigma products">
              {term.length < 2 ? <p className="text-sm text-ink-3">Type at least 2 letters to search Sigma.</p>
                : error ? <p className="text-sm text-[#ff9292]">{error.status === 503 ? "Sigma is offline right now, so products can't be searched. Try again shortly." : error.message}</p>
                  : loading && !data ? <p className="text-sm text-ink-3">Searching Sigma…</p>
                    : items.length === 0 ? <p className="text-sm text-ink-3">No Sigma product matches “{term}”.</p>
                      : (
                        <div className="max-h-[28rem] space-y-1 overflow-y-auto">
                          {items.map((p) => {
                            const added = p.reactWebsite?.linked;
                            return (
                              <button key={p.id} type="button" role="option" aria-selected="false" disabled={added}
                                onClick={() => setChosen(p)}
                                className={cx("block w-full rounded-xl px-3 py-2.5 text-left ring-1 ring-white/[0.06] transition", added ? "cursor-not-allowed opacity-55" : "hover:bg-white/[0.06]")}>
                                <span className="flex flex-wrap items-center gap-2">
                                  <b className="font-mono text-sm text-ink">{p.id}</b>
                                  <span className="min-w-0 truncate text-sm text-ink">{p.shortName || p.name}</span>
                                  {p.shortName && p.shortName !== p.name && <span className="truncate text-xs text-ink-3">({p.name})</span>}
                                </span>
                                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                                  <span>{p.category || "—"}</span><span>·</span><span>Type: {p.variety || "—"}</span><span>·</span><span>Brand: {p.kind || "—"}</span><span>·</span>
                                  <span>Live stock: <b className="text-ink-2">{num(p.stock)}</b></span>
                                  {!p.status && <Badge tone="bad">Inactive in Sigma</Badge>}
                                  {added && <Badge tone="warn">Already added{p.reactWebsite.name ? `: ${p.reactWebsite.name}` : ""}</Badge>}
                                </span>
                              </button>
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
