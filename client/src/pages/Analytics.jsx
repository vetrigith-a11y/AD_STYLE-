import { Activity } from "lucide-react";
import { useState } from "react";
import { CardHeader, GlassCard, PageHeader, Segmented, Skeleton, StatusBadge } from "../components/ui/primitives.jsx";
import { CategorySales, PERIOD_OPTIONS, RevenueBreakdown, SalesCharts, TopProducts } from "../components/widgets.jsx";
import { SalesChannels } from "../components/sigmaWidgets.jsx";
import { ORDER_STATUSES } from "../lib/constants.js";
import { money, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";

function StatusDistribution({ period }) {
  const { data } = useApi("/dashboard/breakdown", { period });
  const statuses = data?.statuses || {};
  const total = Object.values(statuses).reduce((sum, entry) => sum + entry.count, 0);
  return (
    <GlassCard className="p-5 sm:p-6" delay={0.1}>
      <CardHeader icon={Activity} title="Order pipeline" subtitle="Orders by current status" className="mb-5" />
      {!data ? <Skeleton className="h-40" /> : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {ORDER_STATUSES.map((status) => {
            const entry = statuses[status] || { count: 0, value: 0 };
            return (
              <div key={status} className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
                <StatusBadge status={status} />
                <p className="mt-3 text-2xl font-semibold text-ink tabular-nums">{num(entry.count)}</p>
                <p className="text-[11px] text-ink-3">{total ? `${Math.round((entry.count / total) * 100)}% · ${money(entry.value)}` : "No orders"}</p>
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}

export default function Analytics() {
  const [period, setPeriod] = useState("30d");
  return (
    <div>
      <PageHeader title="Sales Analytics" subtitle="Every figure comes from real records: online (website orders) and offline (shop bills) together." />
      <div className="space-y-5">
        <SalesCharts layout="analytics" />
        <SalesChannels />
        <p className="pt-2 text-xs font-semibold tracking-wider text-ink-3 uppercase">Website order details</p>
        <GlassCard className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" delay={0.05}>
          <p className="text-sm text-ink-2">Period for the breakdowns below</p>
          <Segmented options={PERIOD_OPTIONS} value={period} onChange={setPeriod} layoutId="analytics-period" size="sm" />
        </GlassCard>
        <StatusDistribution period={period} />
        <TopProducts period={period} limit={10} variant="table" />
        <div className="grid gap-5 lg:grid-cols-2">
          <CategorySales period={period} />
          <RevenueBreakdown period={period} />
        </div>
      </div>
    </div>
  );
}
