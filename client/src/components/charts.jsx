import { BarChart3, Table2 } from "lucide-react";
import { useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { compact, compactMoney, money, num } from "../lib/format.js";
import { cx } from "./ui/primitives.jsx";

// Validated for the dark glass surface (dataviz validator: lightness, chroma, CVD, contrast all pass).
const SERIES_1 = "#e0661a";
const SERIES_2 = "#3987e5";
const GRID = "rgba(255,255,255,0.06)";
const AXIS = { fill: "#8a837b", fontSize: 11 };

function TooltipCard({ active, payload, label, format }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="glass-strong min-w-36 rounded-xl px-3 py-2 text-xs">
      <p className="mb-1 font-semibold text-ink">{label}</p>
      {payload.map((entry) => (
        <p key={entry.dataKey} className="flex items-center justify-between gap-4 text-ink-2">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: entry.color }} />
            {entry.name}
          </span>
          <span className="font-semibold text-ink">{format(entry.value, entry.dataKey)}</span>
        </p>
      ))}
    </div>
  );
}

/** Chart card body with a chart/table toggle (the table is the accessible view of the same data). */
export function ChartFrame({ chart, table, height = 280, toolbar }) {
  const [view, setView] = useState("chart");
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">{toolbar}</div>
        <div className="flex rounded-lg bg-black/25 p-0.5 ring-1 ring-white/10">
          {[["chart", BarChart3, "Chart view"], ["table", Table2, "Table view"]].map(([key, Icon, label]) => (
            <button key={key} type="button" onClick={() => setView(key)} aria-label={label} aria-pressed={view === key} title={label} className={cx("grid size-7 place-items-center rounded-md transition", view === key ? "bg-white/15 text-ink" : "text-ink-3 hover:text-ink")}>
              <Icon className="size-3.5" />
            </button>
          ))}
        </div>
      </div>
      {view === "chart" ? <div style={{ height }}>{chart}</div> : <div className="overflow-auto" style={{ maxHeight: height }}>{table}</div>}
    </div>
  );
}

function SeriesTable({ rows, columns }) {
  return (
    <table className="w-full text-left text-xs">
      <thead className="sticky top-0 bg-[#171513]">
        <tr>
          {columns.map((column) => <th key={column.key} className={cx("px-2 py-2 font-semibold text-ink-3", column.align === "right" && "text-right")}>{column.label}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-t border-white/[0.05]">
            {columns.map((column) => <td key={column.key} className={cx("px-2 py-1.5 text-ink-2", column.align === "right" && "text-right tabular-nums")}>{column.format ? column.format(row[column.key], row) : row[column.key]}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RevenueChart({ series, height = 280, toolbar }) {
  return (
    <ChartFrame
      height={height}
      toolbar={toolbar}
      table={<SeriesTable rows={series} columns={[{ key: "label", label: "Period" }, { key: "revenue", label: "Revenue", align: "right", format: money }, { key: "orders", label: "Orders", align: "right", format: num }]} />}
      chart={
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={SERIES_1} stopOpacity={0.35} />
                <stop offset="100%" stopColor={SERIES_1} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} width={52} tickFormatter={compactMoney} allowDecimals={false} />
            <Tooltip cursor={{ stroke: "rgba(255,255,255,0.25)", strokeDasharray: "3 3" }} content={<TooltipCard format={(value) => money(value)} />} />
            <Area type="monotone" name="Revenue" dataKey="revenue" stroke={SERIES_1} strokeWidth={2} fill="url(#revenueFill)" activeDot={{ r: 5, strokeWidth: 2, stroke: "#171513", fill: SERIES_1 }} animationDuration={900} />
          </AreaChart>
        </ResponsiveContainer>
      }
    />
  );
}

export function OrdersChart({ series, height = 260, toolbar }) {
  return (
    <ChartFrame
      height={height}
      toolbar={
        <>
          {toolbar}
          <span className="flex items-center gap-3 text-[11px] text-ink-2">
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: SERIES_1 }} />Fulfilled &amp; open</span>
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: SERIES_2 }} />Cancelled</span>
          </span>
        </>
      }
      table={<SeriesTable rows={series} columns={[{ key: "label", label: "Period" }, { key: "orders", label: "Orders", align: "right", format: num }, { key: "cancelled", label: "Cancelled", align: "right", format: num }]} />}
      chart={
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="28%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} minTickGap={12} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} width={36} allowDecimals={false} tickFormatter={compact} />
            <Tooltip cursor={{ fill: "rgba(255,255,255,0.05)" }} content={<TooltipCard format={(value) => num(value)} />} />
            <Bar dataKey="orders" name="Fulfilled & open" stackId="o" fill={SERIES_1} stroke="#171513" strokeWidth={2} animationDuration={800} />
            <Bar dataKey="cancelled" name="Cancelled" stackId="o" fill={SERIES_2} stroke="#171513" strokeWidth={2} radius={[4, 4, 0, 0]} animationDuration={800} />
          </BarChart>
        </ResponsiveContainer>
      }
    />
  );
}

export const CHANNEL_COLORS = { online: SERIES_1, offline: SERIES_2 };

function ChannelLegend() {
  return (
    <span className="flex items-center gap-3 text-[11px] text-ink-2">
      <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: SERIES_1 }} />Online</span>
      <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: SERIES_2 }} />Offline (shop)</span>
    </span>
  );
}

function ChannelTooltip({ active, payload, label, format, totalKey }) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload;
  return (
    <div className="glass-strong min-w-40 rounded-xl px-3 py-2 text-xs">
      <p className="font-semibold text-ink">{label}</p>
      {point.rangeLabel && <p className="mb-1 text-[10px] text-ink-3">{point.rangeLabel}</p>}
      {payload.map((entry) => (
        <p key={entry.dataKey} className="flex items-center justify-between gap-4 text-ink-2">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: entry.color }} />{entry.name}</span>
          <span className="font-semibold text-ink">{format(entry.value)}</span>
        </p>
      ))}
      <p className="mt-1 flex justify-between gap-4 border-t border-white/10 pt-1 text-ink"><span>Total</span><span className="font-semibold">{format(point[totalKey])}</span></p>
    </div>
  );
}

/** Online + offline stacked per period. `kind`: "revenue" | "orders". */
export function ChannelChart({ series, kind = "revenue", height = 280, toolbar }) {
  const revenue = kind === "revenue";
  const format = revenue ? money : num;
  const [onKey, offKey, totalKey] = revenue ? ["revenue", "offlineRevenue", "totalRevenue"] : ["orders", "offlineOrders", "totalOrders"];
  return (
    <ChartFrame
      height={height}
      toolbar={<>{toolbar}<ChannelLegend /></>}
      table={<SeriesTable rows={series} columns={[
        { key: "label", label: "Period", format: (value, row) => (row.rangeLabel ? <><span className="font-medium text-ink">{value}</span><span className="block text-[10px] text-ink-3">{row.rangeLabel}</span></> : value) },
        { key: onKey, label: "Online", align: "right", format },
        { key: offKey, label: "Offline", align: "right", format },
        { key: totalKey, label: "Total", align: "right", format },
      ]} />}
      chart={
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="24%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} minTickGap={12} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} width={revenue ? 52 : 36} allowDecimals={false} tickFormatter={revenue ? compactMoney : compact} />
            <Tooltip cursor={{ fill: "rgba(255,255,255,0.05)" }} content={<ChannelTooltip format={format} totalKey={totalKey} />} />
            <Bar dataKey={offKey} name="Offline (shop)" stackId="c" fill={SERIES_2} stroke="#171513" strokeWidth={2} animationDuration={800} />
            <Bar dataKey={onKey} name="Online" stackId="c" fill={SERIES_1} stroke="#171513" strokeWidth={2} radius={[4, 4, 0, 0]} animationDuration={800} />
          </BarChart>
        </ResponsiveContainer>
      }
    />
  );
}

/** Ranked horizontal bars in HTML: label + value always visible (no colour-only identity). */
export function RankBars({ rows, valueKey = "value", format = money, sub }) {
  const max = Math.max(...rows.map((row) => row[valueKey]), 1);
  return (
    <ul className="space-y-3.5">
      {rows.map((row, index) => (
        <li key={row.key ?? index}>
          <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-ink">{row.label}</span>
            <span className="shrink-0 font-semibold tabular-nums text-ink">{format(row[valueKey])}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
            <div className="h-full rounded-full bg-gradient-to-r from-[#e0661a] to-[#ffa24d] transition-[width] duration-700 ease-out" style={{ width: `${Math.max(2, (row[valueKey] / max) * 100)}%` }} />
          </div>
          {sub && <p className="mt-1 text-[11px] text-ink-3">{sub(row)}</p>}
        </li>
      ))}
    </ul>
  );
}
