import { Boxes, Download, FileBarChart, History, IndianRupee, Shirt, ShoppingBag, Users } from "lucide-react";
import { useState } from "react";
import { Button, CardHeader, cx, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Skeleton, Table, Td, Th, Tr } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { localDay, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const REPORTS = [
  { key: "sales", title: "Sales by day", description: "Orders, units, discounts, shipping and net revenue per day.", icon: IndianRupee, dated: true },
  { key: "orders", title: "Orders", description: "Every order with customer, items, payment and status.", icon: ShoppingBag, dated: true },
  { key: "products", title: "Product performance", description: "Units sold and revenue per product, with current stock.", icon: Shirt, dated: true },
  { key: "inventory", title: "Inventory snapshot", description: "Current stock of every colour and size.", icon: Boxes, dated: false },
  { key: "stock-movements", title: "Stock movements", description: "Sales, cancellations and adjustments.", icon: History, dated: true },
  { key: "customers", title: "Customers", description: "Customers with order counts and lifetime spend.", icon: Users, dated: true },
];

const PRESETS = [
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
  { label: "Last 90 days", days: 90 },
  { label: "All time", days: 0 },
];

export default function Reports() {
  const toast = useToast();
  const [selected, setSelected] = useState(REPORTS[0]);
  const [range, setRange] = useState({ from: localDay(Date.now() - 29 * 86400000), to: localDay() });
  const [downloading, setDownloading] = useState(false);
  const params = selected.dated ? { ...range, format: "json" } : { format: "json" };
  const { data, error, loading, reload } = useApi(`/reports/${selected.key}`, params);

  const download = async () => {
    setDownloading(true);
    try {
      await api.download(`/reports/${selected.key}`, selected.dated ? range : {}, `${selected.key}.csv`);
      toast.success("Report downloaded.");
    } catch (err) {
      toast.error(err);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div>
      <PageHeader title="Reports" subtitle="Preview and export store data as CSV (opens in Excel or Google Sheets)." />
      <div className="grid gap-5 xl:grid-cols-[340px_1fr]">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
          {REPORTS.map((report, index) => (
            <GlassCard key={report.key} as="button" type="button" delay={index * 0.03} onClick={() => setSelected(report)} className={cx("flex items-start gap-3 p-4 text-left transition", selected.key === report.key ? "ring-1 ring-accent/50" : "hover:bg-white/[0.06]")}>
              <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-white/10", selected.key === report.key ? "bg-accent/20 text-accent-2" : "bg-white/[0.05] text-ink-2")}><report.icon className="size-[18px]" /></span>
              <span>
                <span className="block text-sm font-semibold text-ink">{report.title}</span>
                <span className="block text-xs text-ink-3">{report.description}</span>
              </span>
            </GlassCard>
          ))}
        </div>
        <GlassCard className="min-w-0 p-5 sm:p-6" delay={0.05}>
          <CardHeader icon={FileBarChart} title={selected.title} subtitle={data ? `${num(data.total)} row${data.total === 1 ? "" : "s"}${data.total > 50 ? " · preview shows the first 50" : ""}` : "Loading…"} className="mb-5" actions={<Button variant="primary" icon={Download} onClick={download} loading={downloading} disabled={!data?.total}>Download CSV</Button>} />
          {selected.dated && (
            <div className="mb-5 flex flex-wrap items-end gap-3">
              <Field label="From"><Input type="date" value={range.from} max={range.to || undefined} onChange={(event) => setRange({ ...range, from: event.target.value })} /></Field>
              <Field label="To"><Input type="date" value={range.to} min={range.from || undefined} onChange={(event) => setRange({ ...range, to: event.target.value })} /></Field>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((preset) => (
                  <Button key={preset.label} size="sm" variant="ghost" onClick={() => setRange(preset.days ? { from: localDay(Date.now() - (preset.days - 1) * 86400000), to: localDay() } : { from: "", to: "" })}>{preset.label}</Button>
                ))}
              </div>
            </div>
          )}
          {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-64" /> : data.total === 0 ? (
            <EmptyState icon={FileBarChart} title="No data for this report" description={selected.dated ? "Try a wider date range." : undefined} />
          ) : (
            <div className={loading ? "opacity-60" : ""}>
              <Table minWidth={Math.max(560, data.columns.length * 130)}>
                <thead><tr>{data.columns.map((column) => <Th key={column}>{column}</Th>)}</tr></thead>
                <tbody>
                  {data.rows.slice(0, 50).map((row, index) => (
                    <Tr key={index}>
                      {row.map((cell, cellIndex) => (
                        <Td key={cellIndex} className="max-w-64 truncate text-xs">{cell == null || cell === "" ? "—" : /^\d{4}-\d{2}-\d{2}T/.test(String(cell)) ? new Date(cell).toLocaleString("en-IN") : String(cell)}</Td>
                      ))}
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
