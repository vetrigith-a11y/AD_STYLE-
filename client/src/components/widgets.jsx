import { motion } from "framer-motion";
import { AlertTriangle, BarChart3, Layers, PackageCheck, PieChart, ShoppingBag, Trophy, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { LIVE_REFRESH_MS, useApi } from "../lib/hooks.js";
import { date, money, num, PAYMENT_METHOD_LABELS } from "../lib/format.js";
import { ChannelChart, RankBars } from "./charts.jsx";
import { Button, CardHeader, EmptyState, ErrorState, GlassCard, Segmented, Skeleton, StatusBadge, Table, Td, Th, Thumb, Tr, Trend, cx } from "./ui/primitives.jsx";

export const RANGE_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
];

export const PERIOD_OPTIONS = [
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "12m", label: "12 months" },
  { value: "all", label: "All time" },
];

const RANGE_TEXT = { daily: "last 14 days", weekly: "last 12 weeks", monthly: "last 12 months", yearly: "last 5 years" };

export function StatCard({ icon: Icon, label, value, trend, trendLabel, sub, tone = "accent", delay = 0, to }) {
  const tones = {
    accent: "from-[#ff8a2a]/30 to-[#ff6514]/5 text-accent-2",
    gold: "from-[#e8c07a]/30 to-[#e8c07a]/5 text-gold",
    ok: "from-ok/25 to-ok/5 text-[#6fe0ad]",
    info: "from-info/25 to-info/5 text-[#9cc4ff]",
    warn: "from-warn/25 to-warn/5 text-[#ffd27a]",
    bad: "from-bad/25 to-bad/5 text-[#ff9292]",
  };
  const body = (
    <GlassCard hover delay={delay} className="group h-full overflow-hidden p-4 sm:p-5">
      <div className={cx("pointer-events-none absolute -right-10 -top-10 size-32 rounded-full bg-gradient-to-br opacity-50 blur-2xl transition-opacity duration-500 group-hover:opacity-90", tones[tone])} />
      <div className="relative flex items-start justify-between gap-3">
        <p className="text-[11px] font-medium text-ink-2 sm:text-xs">{label}</p>
        <span className={cx("grid size-8 shrink-0 place-items-center rounded-xl bg-gradient-to-br ring-1 ring-white/10 sm:size-10 sm:rounded-2xl", tones[tone])}>
          <Icon className="size-[18px]" />
        </span>
      </div>
      <p className="relative mt-3 text-xl font-semibold tracking-tight text-ink tabular-nums sm:text-[1.7rem]">{value}</p>
      <div className="relative mt-2 min-h-5">{trend !== undefined ? <Trend value={trend} {...(trendLabel ? { suffix: trendLabel } : {})} /> : <span className="text-[11px] text-ink-3">{sub}</span>}</div>
      {trend !== undefined && sub && <p className="relative mt-1 text-[11px] text-ink-3">{sub}</p>}
    </GlassCard>
  );
  return to ? <Link to={to} className="block h-full rounded-3xl focus-visible:outline-2 focus-visible:outline-accent">{body}</Link> : body;
}

export function StatCardSkeleton() {
  return (
    <div className="glass rounded-3xl p-5">
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-4 h-7 w-32" />
      <Skeleton className="mt-3 h-3 w-40" />
    </div>
  );
}

/** Revenue + orders charts (online + offline stacked) with a shared Daily/Weekly/Monthly/Yearly filter. */
export function SalesCharts({ layout = "dashboard" }) {
  const [range, setRange] = useState("monthly");
  const { data, error, loading, reload } = useApi("/dashboard/sales", { range }, { refreshMs: LIVE_REFRESH_MS });
  const filter = <Segmented size="sm" options={RANGE_OPTIONS} value={range} onChange={setRange} layoutId={`range-${layout}`} />;
  const hasData = data && data.totals.totalOrders > 0;
  const t = data?.totals;

  const content = (chart) => {
    if (error) return <ErrorState error={error} onRetry={reload} />;
    if (!data) return <Skeleton className="h-[280px] w-full" />;
    if (!hasData) return <EmptyState compact icon={BarChart3} title={`No sales in the ${RANGE_TEXT[range]}`} description="Charts fill in automatically as online orders and shop bills come in." />;
    return chart;
  };
  const offlineNote = data && !data.offlineAvailable ? " · offline unavailable right now" : "";

  return (
    <div className={cx("grid gap-5", layout === "dashboard" ? "xl:grid-cols-5" : "xl:grid-cols-2")}>
      <GlassCard className={cx("p-5 sm:p-6", layout === "dashboard" && "xl:col-span-3")} delay={0.05}>
        <CardHeader
          icon={Wallet}
          title="Revenue overview"
          subtitle={t ? `${money(t.totalGross ?? t.totalRevenue)} gross · ${money(t.totalRevenue)} net · online ${money(t.revenue)} · offline net ${money(t.offlineRevenue)}${offlineNote}` : "Loading…"}
          className="mb-4"
        />
        <div className={cx(loading && data && "opacity-60 transition-opacity")}>{content(<ChannelChart kind="revenue" series={data?.series || []} toolbar={filter} />)}</div>
        {(!data || !hasData) && <div className="mt-3">{filter}</div>}
      </GlassCard>
      <GlassCard className={cx("p-5 sm:p-6", layout === "dashboard" && "xl:col-span-2")} delay={0.1}>
        <CardHeader icon={ShoppingBag} title="Orders overview" subtitle={t ? `${num(t.totalOrders)} orders · ${num(t.orders)} online · ${num(t.offlineOrders)} offline${t.cancelled ? ` · ${num(t.cancelled)} cancelled online` : ""}` : "Loading…"} className="mb-4" />
        <div className={cx(loading && data && "opacity-60 transition-opacity")}>{content(<ChannelChart kind="orders" height={260} series={data?.series || []} />)}</div>
      </GlassCard>
    </div>
  );
}

export function CategorySales({ period = "all", delay = 0 }) {
  const { data, error, reload } = useApi("/dashboard/categories", { period });
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={PieChart} title="Sales by category" subtitle="Revenue from non-cancelled orders" className="mb-5" />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="space-y-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-8" />)}</div>
      ) : data.categories.length === 0 ? (
        <EmptyState compact icon={Layers} title="No category sales yet" description="Revenue per category appears after the first order." />
      ) : (
        <RankBars rows={data.categories.map((row) => ({ key: row.slug, label: row.name, value: row.revenue, units: row.units }))} sub={(row) => `${num(row.units)} units sold`} />
      )}
    </GlassCard>
  );
}

export function RevenueBreakdown({ period = "all", delay = 0 }) {
  const { data, error, reload } = useApi("/dashboard/breakdown", { period });
  const totals = data?.totals;
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={Wallet} title="Revenue breakdown" subtitle="How gross sales become net revenue" className="mb-5" />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="space-y-3">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-6" />)}</div>
      ) : totals.orders === 0 ? (
        <EmptyState compact icon={Wallet} title="No revenue yet" description="Once orders come in you'll see gross sales, discounts, shipping and payment methods here." />
      ) : (
        <div className="space-y-5">
          <dl className="space-y-2.5 text-sm">
            {[
              ["Gross product sales", totals.gross],
              ["Coupon discounts", -totals.discounts],
              ["Shipping charged", totals.shipping],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-ink-2">{label}</dt>
                <dd className="font-medium tabular-nums text-ink">{value < 0 ? `− ${money(-value)}` : money(value)}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-3 border-t border-white/10 pt-2.5">
              <dt className="font-semibold text-ink">Net revenue</dt>
              <dd className="font-semibold tabular-nums text-gradient">{money(totals.net)}</dd>
            </div>
          </dl>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/[0.07]">
              <p className="text-ink-3">Collected</p>
              <p className="mt-1 text-base font-semibold text-ink">{money(totals.paid)}</p>
            </div>
            <div className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/[0.07]">
              <p className="text-ink-3">Awaiting payment</p>
              <p className="mt-1 text-base font-semibold text-ink">{money(totals.outstanding)}</p>
            </div>
            <div className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/[0.07]">
              <p className="text-ink-3">Avg. order value</p>
              <p className="mt-1 text-base font-semibold text-ink">{money(totals.averageOrderValue)}</p>
            </div>
            <div className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/[0.07]">
              <p className="text-ink-3">Refunded</p>
              <p className="mt-1 text-base font-semibold text-ink">{money(totals.refunded)}</p>
            </div>
          </div>
          <div>
            <p className="mb-3 text-xs font-semibold tracking-wider text-ink-3 uppercase">By payment method</p>
            <RankBars rows={data.paymentMethods.map((row) => ({ key: row.method, label: PAYMENT_METHOD_LABELS[row.method] || row.method, value: row.revenue, orders: row.orders }))} sub={(row) => `${num(row.orders)} orders`} />
          </div>
        </div>
      )}
    </GlassCard>
  );
}

export function TopProducts({ period = "all", limit = 4, delay = 0, variant = "cards" }) {
  const { data, error, reload } = useApi("/dashboard/top-products", { period, limit });
  const products = data?.products || [];
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={Trophy} title="Top selling products" subtitle="Ranked by units sold (cancelled orders excluded)" className="mb-5" actions={<Link to="/products"><Button size="sm" variant="ghost">All products</Button></Link>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: limit }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : products.length === 0 ? (
        <EmptyState compact icon={Trophy} title="No sales yet" description="Your best-selling products will be ranked here once orders are placed." />
      ) : variant === "table" ? (
        <Table minWidth={640}>
          <thead><tr><Th>#</Th><Th>Product</Th><Th>Category</Th><Th align="right">Price</Th><Th align="right">Units sold</Th><Th align="right">Revenue</Th><Th align="right">In stock</Th></tr></thead>
          <tbody>
            {products.map((product, index) => (
              <Tr key={product._id}>
                <Td className="text-ink-3">{index + 1}</Td>
                <Td>
                  <div className="flex items-center gap-3">
                    <Thumb src={product.image} className="size-10 rounded-xl" />
                    {product.deleted ? <span className="text-ink">{product.name} <span className="text-xs text-ink-3">(deleted)</span></span> : <Link to={`/products/${product._id}`} className="font-medium text-ink hover:text-accent-2">{product.name}</Link>}
                  </div>
                </Td>
                <Td>{product.category}</Td>
                <Td align="right">{product.price != null ? money(product.price) : "—"}</Td>
                <Td align="right" className="font-semibold text-ink">{num(product.unitsSold)}</Td>
                <Td align="right">{money(product.revenue)}</Td>
                <Td align="right">{product.stock == null ? "Not tracked" : num(product.stock)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {products.map((product, index) => (
            <motion.div key={product._id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 * index }} whileHover={{ y: -4 }} className="group overflow-hidden rounded-2xl bg-white/[0.04] ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.07]">
              <div className="relative aspect-[4/3] overflow-hidden">
                <Thumb src={product.image} className="size-full transition-transform duration-500 group-hover:scale-105" />
                <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur">#{index + 1}</span>
              </div>
              <div className="p-3.5">
                <p className="truncate text-sm font-semibold text-ink">{product.name}</p>
                <p className="text-xs text-ink-3">{product.category}</p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                  <div><p className="text-ink-3">Price</p><p className="font-semibold text-ink">{product.price != null ? money(product.price) : "—"}</p></div>
                  <div><p className="text-ink-3">Sold</p><p className="font-semibold text-ink">{num(product.unitsSold)}</p></div>
                  <div><p className="text-ink-3">Stock</p><p className="font-semibold text-ink">{product.stock == null ? "—" : num(product.stock)}</p></div>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}

export function LowStockAlerts({ delay = 0 }) {
  const { data, error, reload } = useApi("/dashboard/low-stock", { limit: 6 });
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={AlertTriangle} title="Low stock alerts" subtitle="Variants at or below their threshold" className="mb-4" actions={<Link to="/inventory?stock=attention"><Button size="sm" variant="ghost">Inventory</Button></Link>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="space-y-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : data.items.length === 0 ? (
        <EmptyState compact icon={PackageCheck} title="Stock levels are healthy" description="Variants appear here when they reach their low-stock threshold. Products need stock set up to be tracked." />
      ) : (
        <ul className="space-y-2">
          {data.items.map((item) => (
            <li key={item._id}>
              <Link to={`/inventory?search=${encodeURIComponent(item.sku)}`} className="flex items-center gap-3 rounded-2xl p-2 transition hover:bg-white/[0.05]">
                <Thumb src={item.image} className="size-11 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{item.productName}</p>
                  <p className="text-xs text-ink-3">{item.colorName} · Size {item.size}</p>
                </div>
                <div className="text-right">
                  <p className={cx("text-sm font-semibold tabular-nums", item.stock === 0 ? "text-[#ff9292]" : "text-[#ffd27a]")}>{item.stock} left</p>
                  <p className="text-[10px] font-semibold tracking-wide text-ink-3 uppercase">{item.stock === 0 ? "Reorder now" : "Reorder soon"}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </GlassCard>
  );
}

export function RecentOrders({ delay = 0 }) {
  const { data, error, reload } = useApi("/orders", { limit: 6 });
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={ShoppingBag} title="Recent orders" subtitle="The latest orders across all channels" className="mb-4" actions={<Link to="/orders"><Button size="sm" variant="ghost">View all</Button></Link>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? (
        <div className="space-y-3">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : data.items.length === 0 ? (
        <EmptyState compact icon={ShoppingBag} title="No orders yet" description="Orders placed on the storefront or created here will appear in this table." action={<Link to="/orders/new"><Button size="sm" variant="primary">Create an order</Button></Link>} />
      ) : (
        <Table minWidth={820}>
          <thead>
            <tr><Th>Order</Th><Th>Customer</Th><Th>Product</Th><Th>Date</Th><Th align="right">Total</Th><Th>Payment</Th><Th>Status</Th><Th align="right"><span className="sr-only">Action</span></Th></tr>
          </thead>
          <tbody>
            {data.items.map((order) => (
              <Tr key={order._id}>
                <Td className="whitespace-nowrap font-semibold text-ink">{order.orderNumber}</Td>
                <Td className="max-w-40 truncate">{order.customerSnapshot.name}</Td>
                <Td className="max-w-52">
                  <span className="block truncate">{order.items[0]?.name}{order.items.length > 1 && <span className="text-ink-3"> +{order.items.length - 1} more</span>}</span>
                </Td>
                <Td className="whitespace-nowrap">{date(order.createdAt)}</Td>
                <Td align="right" className="font-semibold text-ink tabular-nums">{money(order.total)}</Td>
                <Td><StatusBadge status={order.payment.status} /></Td>
                <Td><StatusBadge status={order.status} /></Td>
                <Td align="right"><Link to={`/orders/${order._id}`}><Button size="sm" variant="ghost">View</Button></Link></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </GlassCard>
  );
}
