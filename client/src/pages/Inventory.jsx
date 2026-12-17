import { AlertTriangle, Boxes, History, PackageX, Package, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, cx, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Pagination, SearchInput, Segmented, Select,
  StatusBadge, Table, TableSkeleton, Td, Th, Thumb, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard, StatCardSkeleton } from "../components/widgets.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { MOVEMENT_LABELS } from "../lib/constants.js";
import { dateTime, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { tab: "stock", search: "", category: "", stock: "", sort: "stock-asc", type: "", page: 1 };
const REASONS = ["Restock from supplier", "Customer return", "Damaged / defective", "Stock recount", "Moved to another store"];

function AdjustModal({ row, onClose, onDone }) {
  const toast = useToast();
  const [mode, setMode] = useState("add");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState(REASONS[0]);
  const [customReason, setCustomReason] = useState("");
  const [saving, setSaving] = useState(false);
  const qty = Number(quantity);
  const valid = /^\d+$/.test(String(quantity)) && (mode === "set" || qty > 0) && (mode !== "remove" || qty <= row.stock);
  const after = mode === "add" ? row.stock + qty : mode === "remove" ? row.stock - qty : qty;
  const finalReason = reason === "Other" ? customReason.trim() : reason;

  const submit = async (event) => {
    event.preventDefault();
    if (!valid || finalReason.length < 3) return;
    setSaving(true);
    try {
      const result = await api.post("/inventory/adjust", { productId: row.productId, variantId: row._id, mode, quantity: qty, reason: finalReason });
      toast.success(`Stock updated: ${result.before} → ${result.after}.`);
      onDone();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="sm" title="Adjust stock" subtitle={`${row.productName} · ${row.colorName} / ${row.size}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="adjust-form" loading={saving} disabled={!valid || finalReason.length < 3}>Save adjustment</Button></>}
    >
      <form id="adjust-form" onSubmit={submit} className="space-y-4">
        <div className="flex items-center gap-3 rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/[0.07]">
          <Thumb src={row.image} className="size-12 rounded-xl" />
          <div className="min-w-0 flex-1">
            <p className="font-mono text-xs text-ink-3">{row.sku}</p>
            <p className="text-sm text-ink">Current stock: <b>{num(row.stock)}</b></p>
          </div>
        </div>
        <Segmented options={[{ value: "add", label: "Increase" }, { value: "remove", label: "Decrease" }, { value: "set", label: "Set exact" }]} value={mode} onChange={setMode} layoutId="adjust-mode" />
        <Field label={mode === "set" ? "New quantity" : "Quantity"} error={mode === "remove" && qty > row.stock ? `Only ${row.stock} in stock.` : undefined}>
          <Input type="number" min="0" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} autoFocus inputMode="numeric" />
        </Field>
        <Field label="Reason">
          <Select value={reason} onChange={(event) => setReason(event.target.value)}>
            {[...REASONS, "Other"].map((entry) => <option key={entry}>{entry}</option>)}
          </Select>
        </Field>
        {reason === "Other" && <Field label="Describe the reason"><Input value={customReason} onChange={(event) => setCustomReason(event.target.value)} maxLength={300} /></Field>}
        {valid && <p className="text-sm text-ink-2">Stock will change from <b className="text-ink">{num(row.stock)}</b> to <b className="text-gradient">{num(after)}</b>.</p>}
      </form>
    </Modal>
  );
}

function HistoryTab({ filters, setFilters }) {
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const { data, error, loading, reload } = useApi("/inventory/history", { search: filters.search, type: filters.type, page: filters.page, limit: 25 });
  return (
    <>
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <SearchInput value={searchText} onChange={setSearchText} placeholder="Product, SKU, order or reason…" className="sm:col-span-2" />
        <Select value={filters.type} onChange={(event) => setFilters({ type: event.target.value })} aria-label="Movement type">
          <option value="">All movements</option>
          {Object.entries(MOVEMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </div>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
        <EmptyState icon={History} title="No stock movements yet" description="Every sale, cancellation and manual adjustment is recorded here." />
      ) : (
        <div className={loading ? "opacity-60" : ""}>
          <Table minWidth={900}>
            <thead><tr><Th>Date</Th><Th>Product</Th><Th>Type</Th><Th align="right">Change</Th><Th align="right">Stock</Th><Th>Reference</Th><Th>By</Th></tr></thead>
            <tbody>
              {data.items.map((movement) => (
                <Tr key={movement._id}>
                  <Td className="whitespace-nowrap text-xs">{dateTime(movement.createdAt)}</Td>
                  <Td>
                    <p className="max-w-56 truncate text-ink">{movement.productName}</p>
                    <p className="text-xs text-ink-3">{movement.colorName} / {movement.size} · {movement.variantSku}</p>
                  </Td>
                  <Td><Badge tone={{ sale: "accent", cancellation: "info", adjustment: "violet", initial: "ok", "variant-removed": "neutral" }[movement.type]}>{MOVEMENT_LABELS[movement.type]}</Badge></Td>
                  <Td align="right" className={cx("font-semibold tabular-nums", movement.delta > 0 ? "text-[#6fe0ad]" : "text-[#ff9292]")}>{movement.delta > 0 ? `+${movement.delta}` : movement.delta}</Td>
                  <Td align="right" className="whitespace-nowrap tabular-nums">{movement.before} → <b className="text-ink">{movement.after}</b></Td>
                  <Td className="max-w-60">
                    {movement.order ? <Link to={`/orders/${movement.order}`} className="text-accent-2 hover:text-accent">{movement.orderNumber}</Link> : null}
                    <p className="truncate text-xs text-ink-3">{movement.reason}</p>
                  </Td>
                  <Td className="text-xs">{movement.by || "—"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination {...data} onChange={(page) => setFilters({ page })} />
        </div>
      )}
    </>
  );
}

function StockLevels({ filters, setFilters, onAdjust, reloadKey }) {
  const { can } = useAuth();
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const { data: categoryData } = useApi("/categories");
  const { data, error, loading, reload } = useApi("/inventory", { search: filters.search, category: filters.category, stock: filters.stock, sort: filters.sort, page: filters.page, limit: 25, r: reloadKey });
  const filtered = Boolean(filters.search || filters.category || filters.stock);
  return (
    <>
      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <SearchInput value={searchText} onChange={setSearchText} placeholder="Product, colour or SKU…" className="sm:col-span-2" />
        <Select value={filters.category} onChange={(event) => setFilters({ category: event.target.value })} aria-label="Category">
          <option value="">All categories</option>
          {(categoryData?.categories || []).map((category) => <option key={category._id} value={category.slug}>{category.name}</option>)}
        </Select>
        <Select value={filters.stock} onChange={(event) => setFilters({ stock: event.target.value })} aria-label="Stock level">
          <option value="">All stock levels</option>
          <option value="attention">Needs attention</option>
          <option value="low">Low stock</option>
          <option value="out">Out of stock</option>
          <option value="in">In stock</option>
        </Select>
        <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort">
          <option value="stock-asc">Lowest stock first</option>
          <option value="stock-desc">Highest stock first</option>
          <option value="name">Product name</option>
        </Select>
      </div>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
        <EmptyState icon={Boxes} title={filtered ? "No variants match these filters" : "No stock is being tracked yet"} description={filtered ? undefined : "Open a product and turn on “Track stock” to enter quantities for each colour and size."} action={!filtered && <Link to="/products?stock=untracked"><Button size="sm">Products without stock</Button></Link>} />
      ) : (
        <div className={loading ? "opacity-60" : ""}>
          <Table minWidth={820}>
            <thead><tr><Th>Product</Th><Th>Colour</Th><Th>Size</Th><Th>SKU</Th><Th align="right">Available</Th><Th>Status</Th><Th align="right"><span className="sr-only">Actions</span></Th></tr></thead>
            <tbody>
              {data.items.map((row) => (
                <Tr key={row._id}>
                  <Td>
                    <Link to={`/products/${row.productId}`} className="flex items-center gap-3">
                      <Thumb src={row.image} className="size-10 rounded-xl" />
                      <span className="max-w-56 truncate font-medium text-ink hover:text-accent-2">{row.productName}</span>
                    </Link>
                  </Td>
                  <Td>{row.colorName}</Td>
                  <Td className="font-medium text-ink">{row.size}</Td>
                  <Td className="font-mono text-xs">{row.sku}</Td>
                  <Td align="right" className={cx("text-base font-semibold tabular-nums", row.state === "out" ? "text-[#ff9292]" : row.state === "low" ? "text-[#ffd27a]" : "text-ink")}>{num(row.stock)}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={row.state} />
                      {row.state !== "in" && <span className="text-[10px] font-semibold tracking-wide text-ink-3 uppercase">Reorder</span>}
                    </div>
                  </Td>
                  <Td align="right">{can("inventory:write") && <Button size="sm" icon={SlidersHorizontal} onClick={() => onAdjust(row)}>Adjust</Button>}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination {...data} onChange={(page) => setFilters({ page })} />
        </div>
      )}
    </>
  );
}

export default function Inventory() {
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [adjusting, setAdjusting] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const { data: summary } = useApi("/inventory/summary", { r: reloadKey });

  return (
    <div>
      <PageHeader title="Inventory" subtitle="Stock by product, colour and size. Sales deduct stock automatically and cancellations restore it." />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {!summary ? Array.from({ length: 4 }, (_, i) => <StatCardSkeleton key={i} />) : (
          <>
            <StatCard icon={Package} label="Units in stock" value={num(summary.totalUnits)} sub={`${num(summary.trackedProducts)} products tracked`} />
            <StatCard icon={Boxes} label="Healthy variants" value={num(summary.inStockVariants)} sub="Above their low-stock threshold" tone="ok" delay={0.04} />
            <StatCard icon={AlertTriangle} label="Low stock" value={num(summary.lowStockVariants)} sub="Variants to reorder soon" tone="warn" delay={0.08} to="/inventory?stock=low" />
            <StatCard icon={PackageX} label="Out of stock" value={num(summary.outOfStockVariants)} sub={summary.untrackedProducts ? `${num(summary.untrackedProducts)} products have no stock set up` : "Customers cannot buy these"} tone="bad" delay={0.12} to="/inventory?stock=out" />
          </>
        )}
      </div>
      <GlassCard className="p-4 sm:p-6">
        <div className="mb-5">
          <Segmented layoutId="inventory-tab" value={filters.tab} onChange={(tab) => setFilters({ tab, search: "", page: 1 })} options={[{ value: "stock", label: "Stock levels" }, { value: "history", label: "Adjustment history" }]} />
        </div>
        {filters.tab === "history" ? <HistoryTab filters={filters} setFilters={setFilters} /> : <StockLevels filters={filters} setFilters={setFilters} onAdjust={setAdjusting} reloadKey={reloadKey} />}
      </GlassCard>
      {adjusting && <AdjustModal row={adjusting} onClose={() => setAdjusting(null)} onDone={() => setReloadKey((key) => key + 1)} />}
    </div>
  );
}
