import { AlertTriangle, Boxes, CalendarCheck, CalendarDays, CalendarRange, Clock, Globe, PackageX, Store } from "lucide-react";
import { ErrorState, GlassCard } from "../components/ui/primitives.jsx";
import { BestSellers, CombinedRecentOrders, MonthlyBreakdown, StockAlerts } from "../components/sigmaWidgets.jsx";
import { SalesCharts, StatCard, StatCardSkeleton } from "../components/widgets.jsx";
import { LIVE_REFRESH_MS, useApi } from "../lib/hooks.js";
import { money, num } from "../lib/format.js";

const fmtDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
/** "1 Nov – 30 Nov" for a period with from/to dates. */
const range = (p) => (p.from === p.to ? fmtDay(p.from) : `${fmtDay(p.from)} – ${fmtDay(p.to)}`);

/** One dashboard for the whole store: online (website) + offline (shop bills), with live shop stock. */
export default function Dashboard() {
  const { data, error, reload, updatedAt } = useApi("/dashboard/overview", undefined, { refreshMs: LIVE_REFRESH_MS });
  const off = (value, format) => (data?.offlineAvailable ? format(value) : "—");
  const stock = data?.stock;

  return (
    <div className="space-y-5">
      <p className="flex items-center gap-2 text-[11px] text-ink-3" aria-live="polite">
        <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-ok" /></span>
        Live · updates every 15 seconds{updatedAt && ` · last updated ${updatedAt.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" })}`}
      </p>
      {error && !data ? (
        <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3">
          {!data ? Array.from({ length: 9 }, (_, i) => <StatCardSkeleton key={i} />) : (
            <>
              <StatCard icon={CalendarDays} label="Today's Gross Sales" value={money(data.todayRevenue.total.gross ?? data.todayRevenue.total.revenue)}
                sub={`Net ${money(data.todayRevenue.total.revenue)} · Online ${money(data.todayRevenue.online.revenue)} · Offline gross ${off(data.todayRevenue.offline?.gross ?? data.todayRevenue.offline?.revenue, money)}`} delay={0} to="/analytics" />
              <StatCard icon={CalendarRange} label={`This month gross · ${data.thisMonth.label}`} value={money(data.thisMonth.total.gross ?? data.thisMonth.total.revenue)}
                sub={`${range(data.thisMonth)} · Net ${money(data.thisMonth.total.revenue)} · Online ${money(data.thisMonth.online.revenue)} · Offline ${off(data.thisMonth.offline?.gross ?? data.thisMonth.offline?.revenue, money)}`} tone="ok" delay={0.02} to="/analytics" />
              <StatCard icon={CalendarCheck} label={`Last month gross · ${data.lastMonth.label}`} value={money(data.lastMonth.total.gross ?? data.lastMonth.total.revenue)} trend={data.lastMonth.change.gross ?? data.lastMonth.change.revenue ?? undefined} trendLabel={`vs ${data.lastMonth.compareTo}`}
                sub={`${range(data.lastMonth)} · Net ${money(data.lastMonth.total.revenue)} · Online ${money(data.lastMonth.online.revenue)} · Offline ${off(data.lastMonth.offline?.gross ?? data.lastMonth.offline?.revenue, money)}`} tone="gold" delay={0.03} to="/analytics" />
              <StatCard icon={Globe} label="Online Orders · this month" value={num(data.thisMonth.online.orders)}
                sub={`${num(data.todayRevenue.online.orders)} today · ${num(data.lastMonth.online.orders)} last month`} tone="accent" delay={0.06} to="/orders" />
              <StatCard icon={Store} label="Offline Orders · this month" value={off(data.thisMonth.offline?.orders, num)}
                sub={data.offlineAvailable ? `${num(data.todayRevenue.offline.orders)} today · ${num(data.lastMonth.offline.orders)} last month` : "Shop billing unavailable"} tone="info" delay={0.09} to="/analytics" />
              <StatCard icon={Boxes} label="Total Products" value={stock ? num(stock.products) : "—"}
                sub={stock ? `${num(stock.unitsInStock)} units in stock` : "Stock unavailable"} tone="ok" delay={0.12} to="/sigma" />
              <StatCard icon={AlertTriangle} label="Low Stock" value={stock ? num(stock.lowStock) : "—"}
                sub={stock ? `1–${stock.threshold} left` : "Stock unavailable"} tone="warn" delay={0.15} to="/sigma?stock=low" />
              <StatCard icon={PackageX} label="Out of Stock" value={stock ? num(stock.outOfStock + stock.negativeStock) : "—"}
                sub={stock ? (stock.negativeStock ? `${num(stock.negativeStock)} below zero` : "Reorder needed") : "Stock unavailable"} tone="bad" delay={0.18} to="/sigma?stock=out" />
              <StatCard icon={Clock} label="Pending Online Orders" value={num(data.pendingOnline)}
                sub={data.pendingOnline ? "Waiting for confirmation" : "Nothing waiting"} tone="warn" delay={0.21} to="/orders?status=pending" />
            </>
          )}
        </div>
      )}

      <SalesCharts layout="dashboard" />

      <MonthlyBreakdown delay={0.08} />

      <div className="grid gap-5 2xl:grid-cols-3">
        <div className="min-w-0 2xl:col-span-2"><CombinedRecentOrders data={data} error={error} reload={reload} delay={0.1} /></div>
        <StockAlerts delay={0.15} />
      </div>

      <BestSellers delay={0.1} />
    </div>
  );
}
