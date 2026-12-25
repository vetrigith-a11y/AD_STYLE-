import { AlertTriangle, Calculator, Globe, Info, Layers, PackageCheck, ShoppingBag, Store, Trophy } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge, Button, CardHeader, EmptyState, ErrorState, Field, GlassCard, Input, Segmented, Skeleton, StatusBadge, Table, Td, Th, Tr } from "./ui/primitives.jsx";
import { SigmaId, SigmaUnavailable } from "../pages/SigmaProducts.jsx";
import { dateTime, money, moneyExact, num } from "../lib/format.js";
import { LIVE_REFRESH_MS, useApi } from "../lib/hooks.js";

const PAYMENT_LABELS = { cash: "Cash", card: "Card", gpay: "GPay", paytm: "Paytm", phonepay: "PhonePe", cheque: "Cheque", swipe: "Swipe", loan: "Loan" };

const STORE_TIMEZONE = "Asia/Kolkata";

/** Month ranges in Asia/Kolkata calendar dates: this month = 1st to today; last month = 1st to last calendar day of last month. */
export function monthRanges(now = new Date(), timeZone = STORE_TIMEZONE) {
  const pad = (n) => String(n).padStart(2, "0");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const year = get("year");
  const month = get("month"); // 1..12
  const todayDay = get("day");
  const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const name = (d) => d.toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" });
  const thisStart = new Date(Date.UTC(year, month - 1, 1));
  const thisEnd = new Date(Date.UTC(year, month - 1, todayDay));
  const lastStart = new Date(Date.UTC(year, month - 2, 1));
  const lastEnd = new Date(Date.UTC(year, month - 1, 0));
  return {
    this: { key: "this", label: `This month (${name(thisStart)})`, from: ymd(thisStart), to: ymd(thisEnd) },
    last: { key: "last", label: `Last month (${name(lastStart)})`, from: ymd(lastStart), to: ymd(lastEnd) },
  };
}

const fmtLong = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

function Row({ label, value, strong }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <dt className="text-ink-2">{label}</dt>
      <dd className={strong ? "font-semibold text-ink" : "text-ink"}>{value}</dd>
    </div>
  );
}

/** Total sales for a date range, split into online (website) and offline (shop bills). */
export function SalesChannels() {
  const months = monthRanges();
  const [range, setRange] = useState({ from: months.last.from, to: months.last.to });
  const { data, error, reload } = useApi("/sigma/sales/channels", range, { refreshMs: LIVE_REFRESH_MS });
  const { data: top } = useApi(data?.offline?.available ? "/sigma/sales/top-products" : null, { ...range, limit: 10 }, { refreshMs: LIVE_REFRESH_MS });

  return (
    <div className="space-y-5">
      <GlassCard className="flex flex-wrap items-end justify-between gap-3 px-5 py-4">
        <div>
          <p className="text-sm font-semibold text-ink">Sales: online + offline</p>
          <p className="mt-0.5 text-xs font-medium text-accent-2">
            Showing {fmtLong(range.from)} – {fmtLong(range.to)}
            {![months.this, months.last].some((m) => m.from === range.from && m.to === range.to) && " (custom dates)"}
          </p>
          <p className="text-xs text-ink-3">Online = website orders. Offline = shop bills. Total adds both (website orders never enter the shop billing, so nothing is counted twice).</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Segmented size="sm" layoutId="channels-month" value={[months.this, months.last].find((m) => m.from === range.from && m.to === range.to)?.key || "custom"}
            options={[{ value: "this", label: months.this.label }, { value: "last", label: months.last.label }]}
            onChange={(key) => setRange({ from: months[key].from, to: months[key].to })} />
          <Field label="From"><Input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
          <Field label="To"><Input type="date" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        </div>
      </GlassCard>

      {error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? <div className="grid gap-5 lg:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-64 rounded-3xl" />)}</div> : (
        <div className="grid gap-5 lg:grid-cols-3">
          <GlassCard className="p-5 sm:p-6">
            <CardHeader icon={Store} title="Offline orders" subtitle="Shop bills (billing software)" className="mb-4" />
            {!data.offline.available ? <SigmaUnavailable error={{ message: data.offline.error }} onRetry={reload} /> : (
              <>
                <dl className="space-y-2">
                  <Row label="Orders (bills)" value={num(data.offline.bills)} />
                  <Row label="Gross (before returns)" value={money(data.offline.gross)} />
                  <Row label={`Returns (${num(data.offline.billsWithReturns)} bills)`} value={money(data.offline.returns)} />
                  <Row label="Revenue (net)" value={money(data.offline.netInvoiced)} strong />
                  <Row label="Units sold / returned" value={`${num(data.offline.unitsSold)} / ${num(data.offline.unitsReturned)}`} />
                </dl>
                <div className="mt-4 border-t border-white/[0.08] pt-3">
                  <p className="mb-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">Recorded payments</p>
                  <dl className="space-y-1.5">
                    {Object.entries(data.offline.payments).filter(([, v]) => v).map(([k, v]) => <Row key={k} label={PAYMENT_LABELS[k] || k} value={money(v)} />)}
                  </dl>
                </div>
                <ul className="mt-4 space-y-1 text-[11px] text-ink-3">
                  {data.offline.unverified.map((note) => <li key={note} className="flex gap-1.5"><Info className="mt-0.5 size-3 shrink-0" />{note}</li>)}
                </ul>
              </>
            )}
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.05}>
            <CardHeader icon={Globe} title="Online orders" subtitle="Orders placed on the website" className="mb-4" />
            <dl className="space-y-2">
              <Row label="Orders" value={num(data.online.orders)} />
              <Row label="Revenue" value={money(data.online.revenue)} strong />
              <Row label="Units" value={num(data.online.units)} />
              <Row label="Cancelled (excluded)" value={num(data.online.cancelled)} />
            </dl>
            {data.online.orders === 0 && <p className="mt-4 text-xs text-ink-3">No website orders in this period.</p>}
          </GlassCard>

          <GlassCard className="p-5 sm:p-6 order-first" delay={0.1}>
            <CardHeader icon={Layers} title="Total sales" subtitle="Online + offline" className="mb-4" />
            {!data.combined.available ? <p className="text-sm text-ink-3">{data.combined.reason}. Online figures still show.</p> : (
              <dl className="space-y-2">
                <Row label="Total revenue" value={money(data.combined.revenue)} strong />
                <Row label="Online revenue" value={money(data.online.revenue)} />
                <Row label="Offline revenue" value={money(data.offline.netInvoiced)} />
                <Row label="Total orders" value={num(data.combined.orders)} strong />
                <Row label="Online / offline orders" value={`${num(data.online.orders)} / ${num(data.offline.bills)}`} />
              </dl>
            )}
          </GlassCard>
        </div>
      )}

      {data?.offline?.available && (
        <div>
          <GlassCard className="p-5 sm:p-6">
            <CardHeader icon={Trophy} title="Best sellers" subtitle="Units sold minus returns in this period" className="mb-4" />
            {!top ? <Skeleton className="h-64" /> : top.products.length === 0 ? <EmptyState compact icon={Trophy} title="No sales in this period" /> : (
              <Table minWidth={420}>
                <thead><tr><Th>Sigma ID</Th><Th>Product</Th><Th align="right">Net units</Th><Th align="right">Stock</Th></tr></thead>
                <tbody>
                  {top.products.map((p) => (
                    <Tr key={p.id}>
                      <Td><SigmaId id={p.id} /></Td>
                      <Td className="max-w-44 truncate">{p.shortName || p.name}</Td>
                      <Td align="right" className="font-semibold text-ink">{num(p.netUnits)}</Td>
                      <Td align="right">{p.stock == null ? "—" : num(p.stock)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </GlassCard>
        </div>
      )}
    </div>
  );
}

const CHANNEL_TONE = { online: "accent", offline: "info" };

export function ChannelBadge({ channel }) {
  return <Badge tone={CHANNEL_TONE[channel]} dot>{channel === "online" ? "Online" : "Offline"}</Badge>;
}

/** Latest orders from both channels: website orders and shop bills, newest first. */
export function CombinedRecentOrders({ data, error, reload, delay = 0 }) {
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={ShoppingBag} title="Recent orders" subtitle="Online (website) and offline (shop bills), newest first" className="mb-4"
        actions={<Link to="/orders"><Button size="sm" variant="ghost">Online orders</Button></Link>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="space-y-3">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : data.recent.length === 0 ? (
        <EmptyState compact icon={ShoppingBag} title="No orders yet" description="Website orders and shop bills appear here." />
      ) : (
        <Table minWidth={680}>
          <thead><tr><Th>Channel</Th><Th>Order / bill</Th><Th>Details</Th><Th>Date</Th><Th align="right">Amount</Th><Th>Status</Th></tr></thead>
          <tbody>
            {data.recent.map((row) => (
              <Tr key={row.id}>
                <Td><ChannelBadge channel={row.channel} /></Td>
                <Td className="whitespace-nowrap font-semibold text-ink">
                  {row.channel === "online" ? <Link to={`/orders/${row.id}`} className="hover:text-accent-2">{row.ref}</Link> : row.ref}
                </Td>
                <Td className="max-w-56 truncate">
                  {row.channel === "online"
                    ? <>{row.customer}{row.product && <span className="text-ink-3"> · {row.product}{row.more ? ` +${row.more}` : ""}</span>}</>
                    : <span className="text-ink-2">Shop bill · {num(row.items)} item{row.items === 1 ? "" : "s"}</span>}
                </Td>
                <Td className="whitespace-nowrap">{dateTime(row.date)}</Td>
                <Td align="right" className="font-semibold text-ink tabular-nums">{money(row.amount)}</Td>
                <Td>
                  {row.channel === "online" ? (
                    <div className="flex flex-col items-start gap-1">
                      <StatusBadge status={row.status} />
                      {row.source === "CLOUD_FALLBACK" && row.syncStatus && row.syncStatus !== "synced_to_sql" && (
                        <StatusBadge status={row.syncStatus} label={row.syncStatusLabel || undefined} />
                      )}
                    </div>
                  ) : <Badge tone="ok">Billed</Badge>}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {data && !data.offlineAvailable && <p className="mt-3 text-xs text-ink-3">Shop bills are unavailable right now (check Tailscale). Online orders still show.</p>}
    </GlassCard>
  );
}

/** Low and out-of-stock products, live from the shop stock. */
export function StockAlerts({ delay = 0 }) {
  const { data, error, reload } = useApi("/sigma/products", { stock: "low", sort: "stock-asc", limit: 7 }, { refreshMs: LIVE_REFRESH_MS });
  const { data: settings } = useApi("/sigma/stock/summary", undefined, { refreshMs: LIVE_REFRESH_MS });
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={AlertTriangle} title="Low stock alerts" subtitle={settings ? `${num(settings.lowStock)} products at 1–${settings.threshold} · ${num(settings.outOfStock + settings.negativeStock)} out of stock` : "Live stock"} className="mb-4"
        actions={<Link to="/sigma"><Button size="sm" variant="ghost">All stock</Button></Link>} />
      {error ? (error.status === 503 ? <SigmaUnavailable error={error} onRetry={reload} /> : <ErrorState error={error} onRetry={reload} />) : !data ? (
        <div className="space-y-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : data.items.length === 0 ? (
        <EmptyState compact icon={PackageCheck} title="Stock levels are healthy" />
      ) : (
        <ul className="space-y-1.5">
          {data.items.map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-2xl p-2 transition hover:bg-white/[0.05]">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{p.shortName || p.name}</p>
                <p className="flex items-center gap-2 text-xs text-ink-3"><SigmaId id={p.id} />{p.variety && <span className="truncate">{p.variety}</span>}</p>
              </div>
              <p className="text-sm font-semibold tabular-nums text-[#ffd27a]">{num(p.stock)} left</p>
            </li>
          ))}
        </ul>
      )}
    </GlassCard>
  );
}

/** Expandable per-month revenue formula & channel breakdown (opening date 2026-05-22 onwards). */
export function MonthlyBreakdown({ delay = 0 }) {
  const { data, error, reload } = useApi("/dashboard/monthly-breakdown", undefined, { refreshMs: LIVE_REFRESH_MS });
  const [selectedKey, setSelectedKey] = useState(null);
  const months = data?.months || [];
  const defaultMonth = [...months].reverse().find((m) => !m.partial) || months[months.length - 1] || null;
  const active = months.find((m) => m.key === selectedKey) || defaultMonth;
  const off = active?.offline || null;
  const on = active?.online || null;
  const comb = active?.combined || null;
  const otherPayments = off
    ? Object.entries(off.payments).filter(([k, v]) => !["cash", "card", "gpay"].includes(k) && v !== 0)
    : [];
  const fmtOrUnavail = (value, fn = moneyExact) => (value == null ? "Unavailable" : fn(value));

  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader
        icon={Calculator}
        title="Monthly revenue breakdown"
        subtitle={active ? `${active.rangeLabel} · NetInvoiceAmount formula (returns not subtracted twice)` : "Per-month formula, bills, units and payments from 22 May 2026"}
        className="mb-4"
      />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <div className="grid gap-4 lg:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}</div>
      ) : !active ? (
        <EmptyState compact icon={Calculator} title="No monthly periods available" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Select month">
            {months.map((m) => {
              const isSelected = m.key === active.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setSelectedKey(m.key)}
                  className={isSelected
                    ? "rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-white transition"
                    : "rounded-full bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-ink-2 transition hover:bg-white/[0.1] hover:text-ink"}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4">
              <p className="mb-3 flex items-center gap-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">
                <Layers className="size-3.5" /> Totals &amp; channels
              </p>
              <dl className="space-y-2">
                <Row label="Total sales (online + offline)" value={fmtOrUnavail(comb?.totalSales)} strong />
                <Row label="Total revenue" value={fmtOrUnavail(comb?.totalRevenue)} />
                <Row label="Online revenue" value={fmtOrUnavail(on?.revenue)} />
                <Row label="Offline revenue" value={fmtOrUnavail(off?.netInvoiced)} />
                <Row label="Total orders / bills" value={fmtOrUnavail(comb?.totalOrders, num)} strong />
                <Row label="Online orders" value={on ? `${num(on.orders)}${on.cancelled ? ` (${num(on.cancelled)} cancelled excl.)` : ""}` : "Unavailable"} />
                <Row label="Offline shop bills" value={fmtOrUnavail(off?.bills, num)} />
              </dl>
            </div>

            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4">
              <p className="mb-3 flex items-center gap-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">
                <Store className="size-3.5" /> Offline revenue formula
              </p>
              {!off ? (
                <p className="text-xs text-ink-3">Shop billing (Sigma) is unavailable right now. Values are not shown as zero.</p>
              ) : (
                <dl className="space-y-2">
                  <Row label="Gross sales before returns" value={moneyExact(off.gross)} />
                  <Row label="Summary discounts" value={off.discounts ? `−${moneyExact(Math.abs(off.discounts))}` : moneyExact(0)} />
                  <Row label={`Returns (${num(off.returnBills)} bills)`} value={moneyExact(off.returns)} />
                  <Row label="Net revenue (NetInvoiceAmount)" value={moneyExact(off.netInvoiced)} strong />
                  <Row label="Invoice total (rounded)" value={moneyExact(off.invoiceAmount)} />
                  <Row label="Rounding delta" value={moneyExact(off.roundingDelta)} />
                  <Row label="Units sold / returned" value={`${num(off.unitsSold)} / ${num(off.unitsReturned)}`} />
                </dl>
              )}
            </div>

            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4">
              <p className="mb-3 flex items-center gap-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">
                <Globe className="size-3.5" /> Payments recorded (offline)
              </p>
              {!off ? (
                <p className="text-xs text-ink-3">Payment breakdown unavailable while shop billing is offline.</p>
              ) : (
                <>
                  <dl className="space-y-2">
                    <Row label="Cash payments" value={moneyExact(off.payments.cash)} />
                    <Row label="Card payments" value={moneyExact(off.payments.card)} />
                    <Row label="GPay payments" value={moneyExact(off.payments.gpay)} />
                    {otherPayments.length > 0 ? otherPayments.map(([k, v]) => (
                      <Row key={k} label={PAYMENT_LABELS[k] || k} value={moneyExact(v)} />
                    )) : (
                      <Row label="Other methods" value="₹0 (none recorded)" />
                    )}
                    <Row label="Total recorded payments" value={moneyExact(off.paymentsTotal)} strong />
                  </dl>
                  <p className="mt-3 flex gap-1.5 text-[11px] text-ink-3">
                    <Info className="mt-0.5 size-3 shrink-0" />
                    Recorded against InvoiceAmount ({moneyExact(off.invoiceAmount)}). Online gross, returns and payment splits are unavailable from the summary query.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </GlassCard>
  );
}

/** Best sellers by net units for this month or last month (calendar months) (shop bills; website orders are not linked to these IDs yet). */
export function BestSellers({ delay = 0, limit = 8 }) {
  const months = monthRanges();
  const [which, setWhich] = useState("last");
  const range = { from: months[which].from, to: months[which].to };
  const { data, error, reload } = useApi("/sigma/sales/top-products", { ...range, limit }, { refreshMs: LIVE_REFRESH_MS });
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={Trophy} title="Top selling products" subtitle={`${months[which].label} · units sold minus returns`} className="mb-4"
        actions={<div className="flex flex-wrap items-center gap-2">
          <Segmented size="sm" layoutId="best-month" value={which} onChange={setWhich} options={[{ value: "this", label: "This month" }, { value: "last", label: "Last month" }]} />
          <Link to="/sigma"><Button size="sm" variant="ghost">All products</Button></Link>
        </div>} />
      {error ? (error.status === 503 ? <SigmaUnavailable error={error} onRetry={reload} /> : <ErrorState error={error} onRetry={reload} />) : !data ? <Skeleton className="h-56" /> : data.products.length === 0 ? (
        <EmptyState compact icon={Trophy} title={`No sales in ${months[which].label.toLowerCase()}`} />
      ) : (
        <Table minWidth={560}>
          <thead><tr><Th>#</Th><Th>Product ID</Th><Th>Product</Th><Th align="right">Sold</Th><Th align="right">In stock</Th></tr></thead>
          <tbody>
            {data.products.map((p, i) => (
              <Tr key={p.id}>
                <Td className="text-ink-3">{i + 1}</Td>
                <Td><SigmaId id={p.id} /></Td>
                <Td className="max-w-60 truncate">{p.shortName || p.name}</Td>
                <Td align="right" className="font-semibold text-ink">{num(p.netUnits)}</Td>
                <Td align="right">{p.stock == null ? "—" : num(p.stock)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </GlassCard>
  );
}
