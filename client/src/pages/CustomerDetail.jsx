import {
  ArrowLeft, CalendarDays, Clock, Download, Globe, IndianRupee, Mail, MapPin, Pencil, Phone, Plus, Repeat, Search, ShoppingBag, Store, Trash2, TrendingUp,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { BillDetailContent, BillDetailPanel } from "../components/BillDetailPanel.jsx";
import { Avatar } from "../components/layout/Sidebar.jsx";
import { ChannelBadge } from "../components/sigmaWidgets.jsx";
import { ConfirmDialog, Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, CardHeader, cx, EmptyState, ErrorState, GlassCard, Input, PageHeader, Segmented, Skeleton, StatusBadge, Table, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { StatCard } from "../components/widgets.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, dateTime, money, num } from "../lib/format.js";
import { useApi, useMediaQuery } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";
import { CustomerModal } from "./Customers.jsx";

const fmtCompactDate = (value) => (value
  ? new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
  : "—");

function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadHistoryCsv(customer, history) {
  const headers = ["Channel", "Bill / Order No.", "Date", "Items", "Subtotal (INR)", "Discount (INR)", "Coupon", "Total (INR)", "Payment", "Status"];
  const rows = history.map((h) => [
    h.channel === "offline" ? "OFFLINE" : "ONLINE",
    h.ref,
    h.date ? new Date(h.date).toISOString() : "",
    h.itemsCount,
    h.subtotal ?? "",
    h.discount ?? 0,
    h.couponCode || "",
    h.amount,
    h.paymentMethod || "",
    h.status,
  ]);
  const csv = [headers, ...rows].map((line) => line.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ad-style-customer-${String(customer.name || "history").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Customer 360 Workspace — inspired by the AD STYLE Customer Management reference mockup
 * inside AD STYLE's existing dark-glass Admin Studio design system.
 * Zero invented loyalty points or fabricated offline links.
 */
export default function CustomerDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const { data, error, reload } = useApi(`/customers/${id}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [channelTab, setChannelTab] = useState("all");
  const [selectedRef, setSelectedRef] = useState("");
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [jumpSearch, setJumpSearch] = useState("");

  const history = useMemo(() => data?.history || [], [data?.history]);
  const filteredHistory = useMemo(() => {
    if (channelTab === "online") return history.filter((h) => h.channel === "online");
    if (channelTab === "offline") return history.filter((h) => h.channel === "offline");
    return history;
  }, [history, channelTab]);

  // Auto-select the first purchase on desktop so the itemized Bill Details panel is immediately useful.
  useEffect(() => {
    if (!isDesktop || !filteredHistory.length) return;
    if (!selectedRef || !filteredHistory.some((h) => h.ref === selectedRef)) {
      setSelectedRef(filteredHistory[0].ref);
    }
  }, [isDesktop, filteredHistory, selectedRef]);

  const selectedEntry = filteredHistory.find((h) => h.ref === selectedRef) || null;
  const shouldFetchOfflineDetail = Boolean(
    selectedEntry
    && selectedEntry.channel === "offline"
    && selectedEntry.ref
    && (!Array.isArray(selectedEntry.raw?.items) || selectedEntry.raw.items.length === 0),
  );
  const offlineDetailPath = shouldFetchOfflineDetail
    ? `/sigma/bills/${encodeURIComponent(selectedEntry.ref)}`
    : null;
  const {
    data: offlineDetailResponse,
    loading: offlineDetailLoading,
    error: offlineDetailError,
    reload: reloadOfflineDetail,
  } = useApi(offlineDetailPath);

  const fetchedOfflineBill = shouldFetchOfflineDetail && offlineDetailResponse?.bill?.billNo === selectedEntry?.ref
    ? offlineDetailResponse.bill
    : null;
  const panelLoading = shouldFetchOfflineDetail && offlineDetailLoading && !fetchedOfflineBill;
  const panelError = shouldFetchOfflineDetail && !fetchedOfflineBill ? offlineDetailError : null;
  const panelRetry = shouldFetchOfflineDetail ? reloadOfflineDetail : undefined;

  const selectedBillForPanel = useMemo(() => {
    if (!selectedEntry) return null;
    if (selectedEntry.channel === "offline") {
      if (fetchedOfflineBill) {
        return {
          ...selectedEntry.raw,
          ...fetchedOfflineBill,
          channel: "offline",
          matchType: selectedEntry.raw?.matchType ?? selectedEntry.matchType,
          customerLabel: selectedEntry.raw?.customerLabel,
        };
      }
      return { ...selectedEntry.raw, channel: "offline" };
    }
    return { ...selectedEntry.raw, channel: "online" };
  }, [selectedEntry, fetchedOfflineBill]);

  if (error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!data) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 md:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  const { customer, summary = {}, timeline = [], offlineLinkingAvailable = false } = data;
  const ordersCount = Number(summary.ordersCount ?? customer.ordersCount ?? 0);
  const onlineCount = Number(summary.onlineOrdersCount ?? customer.onlineOrdersCount ?? ordersCount);
  const offlineCount = Number(summary.offlineBillsCount ?? customer.offlineBillsCount ?? 0);
  const onlineSpent = Number(summary.onlineSpent ?? customer.onlineSpent ?? 0);
  const offlineSpent = Number(summary.offlineSpent ?? customer.offlineSpent ?? 0);
  const totalSpent = Number(summary.totalSpent ?? customer.totalSpent ?? 0);
  const totalDiscounts = Number(summary.totalDiscounts ?? 0);
  const visitsCount = Number(summary.visitsCount ?? 0);
  const avgOrder = Number(summary.averageOrderValue ?? data.averageOrderValue ?? 0);
  const isRepeat = Boolean(summary.isRepeatCustomer ?? ordersCount >= 2);
  const phoneSourceNote = customer.phoneSource && customer.phoneSource.startsWith("order:")
    ? `from ${customer.phoneSource.replace("order:", "order ")}`
    : null;

  const remove = async () => {
    try {
      await api.del(`/customers/${customer._id}`);
      toast.success("Customer deleted.");
      navigate("/customers", { replace: true });
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  const onJumpSearch = (event) => {
    event.preventDefault();
    const q = jumpSearch.trim();
    if (!q) return;
    navigate(`/customers?search=${encodeURIComponent(q)}`);
  };

  const onSelectRow = (entry) => {
    setSelectedRef(entry.ref);
    if (!isDesktop) setMobileModalOpen(true);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Customer Management"
        subtitle="Unified customer profile, purchase history & itemized bills"
        actions={
          <>
            <Link to="/customers"><Button variant="ghost" icon={ArrowLeft}>Customers</Button></Link>
            {can("orders:write") && customer.status === "active" && <Link to="/orders/new"><Button icon={Plus}>New order</Button></Link>}
            {can("customers:write") && <Button icon={Pencil} onClick={() => setEditing(true)}>Edit</Button>}
            {can("customers:write") && history.length === 0 && <Button variant="danger" icon={Trash2} onClick={() => setDeleting(true)}>Delete</Button>}
          </>
        }
      />

      {/* Top quick-jump search bar (matching reference mockup) */}
      <form onSubmit={onJumpSearch} className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <Input
            value={jumpSearch}
            onChange={(e) => setJumpSearch(e.target.value)}
            placeholder="Search another customer by Name, Mobile, Email or Bill No. (e.g. SIB-965, ADS-1042)…"
            className="pl-10"
          />
        </div>
        <Button type="submit" variant="primary" icon={Search}>Search</Button>
      </form>

      {/* Top Row: Profile Header Card + KPI Cards */}
      <div className="grid gap-4 xl:grid-cols-12">
        <GlassCard className="p-5 xl:col-span-5">
          <div className="flex items-start gap-4">
            <Avatar user={customer} size="size-16" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold text-ink">{customer.name}</h2>
                {isRepeat && <Badge tone="gold" dot><Repeat className="size-3" /> Regular</Badge>}
                <StatusBadge status={customer.status} />
              </div>
              <ul className="mt-2.5 space-y-1.5 text-xs">
                <li className="flex items-center gap-2">
                  <Phone className="size-3.5 shrink-0 text-ink-3" />
                  {customer.phone ? (
                    <span className="text-ink-2">
                      <a href={`tel:${customer.phone}`} className="hover:text-accent-2">{customer.phone}</a>
                      {phoneSourceNote && <span className="ml-1.5 text-[10px] text-ink-3">({phoneSourceNote})</span>}
                    </span>
                  ) : <span className="text-ink-3">No mobile recorded</span>}
                </li>
                <li className="flex items-center gap-2">
                  <Mail className="size-3.5 shrink-0 text-ink-3" />
                  <a href={`mailto:${customer.email}`} className="truncate text-ink-2 hover:text-accent-2">{customer.email}</a>
                </li>
                {customer.addresses?.[0] && (
                  <li className="flex items-start gap-2">
                    <MapPin className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
                    <span className="line-clamp-2 text-ink-2">
                      {customer.addresses[0].line1}{customer.addresses[0].line2 ? `, ${customer.addresses[0].line2}` : ""}, {customer.addresses[0].city}, {customer.addresses[0].state} {customer.addresses[0].postalCode}
                    </span>
                  </li>
                )}
              </ul>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge tone="ok" dot>Customer Since: {date(customer.createdAt)}</Badge>
                {customer.authProvider === "google" && <Badge tone="info">Google Sign-In</Badge>}
              </div>
            </div>
          </div>
          {customer.notes && <p className="mt-4 rounded-xl bg-white/[0.04] p-3 text-xs whitespace-pre-wrap text-ink-2 ring-1 ring-white/[0.07]">{customer.notes}</p>}
        </GlassCard>

        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:col-span-7">
          <StatCard icon={ShoppingBag} label="Total Orders" value={num(ordersCount)} sub={`Online ${num(onlineCount)} · Offline ${num(offlineCount)}`} />
          <StatCard icon={IndianRupee} label="Total Spent" value={money(totalSpent)} sub={`Avg order ${money(avgOrder)}`} tone="gold" delay={0.04} />
          <StatCard icon={CalendarDays} label="Distinct Visits" value={num(visitsCount)} sub={customer.lastOrderAt ? `Last ${date(customer.lastOrderAt)}` : "No purchases yet"} tone="ok" delay={0.08} />
          <StatCard icon={TrendingUp} label="Purchase Type" value={summary.purchaseFrequency || (isRepeat ? "Regular" : "New")} sub={totalDiscounts > 0 ? `Saved ${money(totalDiscounts)} in discounts` : "No discounts used"} tone="info" delay={0.12} />
        </div>
      </div>

      {/* Offline linking status note */}
      {!offlineLinkingAvailable && (
        <p className="rounded-2xl bg-info/[0.07] px-4 py-2.5 text-xs text-[#9cc4ff] ring-1 ring-info/25">
          Showing verified Online orders (`SQL_LIVE` + `CLOUD_FALLBACK`). Offline shop bills (`SIB-*`) link automatically only after the read-only Sigma column check & `dbo.OfflineBillCustomerLinks` migration are approved. Unmatched shop bills remain preserved as <strong>Unknown / Walk-in Customer</strong>.
        </p>
      )}

      {/* Channel Filter Tabs */}
      <div className="overflow-x-auto">
        <Segmented
          layoutId="customer-360-channel"
          value={channelTab}
          onChange={setChannelTab}
          options={[
            { value: "all", label: "Purchase History (All)", count: history.length },
            { value: "online", label: "Online Orders (Website)", count: history.filter((h) => h.channel === "online").length },
            { value: "offline", label: "Offline Bills (Shop)", count: history.filter((h) => h.channel === "offline").length },
          ]}
        />
      </div>

      {/* Split View: Chronological Purchase History (Left) + Itemized Bill Details (Right) */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.32fr)_minmax(405px,1fr)] xl:items-start">
        <div className="min-w-0 space-y-4">
          <GlassCard className="p-4 sm:p-5">
            {filteredHistory.length === 0 ? (
              <EmptyState
                compact
                icon={ShoppingBag}
                title={channelTab === "offline" ? "No linked offline shop bills" : "No purchases yet"}
                description={channelTab === "offline"
                  ? "Unmatched walk-in shop bills are kept safely under Orders → Offline (Shop Bills) without guessing customer identity."
                  : "Orders placed by this customer appear here in chronological order."}
              />
            ) : (
              <Table minWidth={420}>
                <thead>
                  <tr>
                    <Th>Bill / Order</Th>
                    <Th>Date</Th>
                    <Th align="right">Qty</Th>
                    <Th align="right">Amount</Th>
                    <Th>Status</Th>
                    <Th align="right"><span className="sr-only">Action</span></Th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHistory.map((entry) => {
                    const active = selectedRef === entry.ref;
                    return (
                      <Tr
                        key={`${entry.channel}-${entry.ref}`}
                        onClick={() => onSelectRow(entry)}
                        className={cx(active && "bg-accent/[0.08] ring-1 ring-inset ring-accent/35")}
                      >
                        <Td className="whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-semibold text-ink">{entry.ref}</span>
                            <ChannelBadge channel={entry.channel} className="px-1.5 py-0 text-[9px]" />
                          </div>
                        </Td>
                        <Td className="whitespace-nowrap text-[11px]">{fmtCompactDate(entry.date)}</Td>
                        <Td align="right" className="tabular-nums text-xs">{num(entry.itemsCount)}</Td>
                        <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{money(entry.amount)}</Td>
                        <Td>
                          {entry.channel === "offline"
                            ? <Badge tone="ok" dot className="px-1.5 py-0 text-[10px]">Billed</Badge>
                            : <StatusBadge status={entry.status} />}
                        </Td>
                        <Td align="right" className="whitespace-nowrap">
                          <Button
                            size="sm"
                            variant={active ? "primary" : "ghost"}
                            className="h-7 px-2.5 text-[11px]"
                            onClick={(e) => { e.stopPropagation(); onSelectRow(entry); }}
                          >
                            View
                          </Button>
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </GlassCard>

          {/* Mini Online / Offline / Total Split Cards (matching reference mockup) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex items-center gap-3 rounded-2xl bg-accent/[0.08] px-4 py-3 ring-1 ring-accent/25">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/20 text-accent-2"><Globe className="size-4" /></span>
              <div>
                <p className="text-[11px] text-ink-3">Online Orders</p>
                <p className="text-sm font-semibold text-ink tabular-nums">{num(onlineCount)} · {money(onlineSpent)}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-2xl bg-info/[0.08] px-4 py-3 ring-1 ring-info/25">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-info/20 text-[#9cc4ff]"><Store className="size-4" /></span>
              <div>
                <p className="text-[11px] text-ink-3">Offline Bills</p>
                <p className="text-sm font-semibold text-ink tabular-nums">{num(offlineCount)} · {money(offlineSpent)}</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-2xl bg-white/[0.04] px-4 py-3 ring-1 ring-white/10">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-gold/15 text-gold"><IndianRupee className="size-4" /></span>
              <div>
                <p className="text-[11px] text-ink-3">Total Combined</p>
                <p className="text-sm font-semibold text-ink tabular-nums">{num(ordersCount)} · {money(totalSpent)}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Sticky Desktop Bill Details Panel */}
        {isDesktop && (
          <BillDetailPanel
            bill={selectedBillForPanel}
            loading={panelLoading}
            error={panelError}
            onRetry={panelRetry}
            compact
          />
        )}
      </div>

      {/* Bottom Row: Activity Timeline + Repeat Summary & Addresses + Quick Actions */}
      <div className="grid gap-5 lg:grid-cols-3">
        <GlassCard className="p-5">
          <CardHeader icon={Clock} title="Customer Activity Timeline" subtitle="Chronological events" className="mb-4" />
          {timeline.length === 0 ? <p className="text-xs text-ink-3">No recorded activity yet.</p> : (
            <ul className="space-y-3">
              {timeline.slice(0, 6).map((item) => (
                <li key={item.id} className="flex items-start gap-3 text-xs">
                  <span className={cx(
                    "mt-1.5 size-2 shrink-0 rounded-full",
                    item.channel === "online" ? "bg-accent" : item.channel === "offline" ? "bg-info" : "bg-ok",
                  )} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-ink">{item.title}</p>
                    <p className="text-[11px] text-ink-3">{dateTime(item.date)}</p>
                  </div>
                  {item.amount != null && <span className="shrink-0 font-semibold text-ink tabular-nums">{money(item.amount)}</span>}
                </li>
              ))}
            </ul>
          )}
        </GlassCard>

        <GlassCard className="p-5" delay={0.05}>
          <CardHeader icon={MapPin} title="Saved Addresses" subtitle="From profile & orders" className="mb-4" />
          {(!customer.addresses || customer.addresses.length === 0) ? <p className="text-xs text-ink-3">No saved delivery addresses yet.</p> : (
            <ul className="space-y-2.5">
              {customer.addresses.slice(0, 3).map((address, index) => (
                <li key={index} className="rounded-xl bg-white/[0.04] p-3 text-xs leading-relaxed text-ink-2 ring-1 ring-white/[0.07]">
                  <span className="font-medium text-ink">{address.fullName}</span>
                  <span className="ml-2 text-[10px] text-ink-3">{address.source && address.source.startsWith("order:") ? address.source.replace("order:", "Order ") : "Saved"}</span>
                  <br />
                  {address.line1}{address.line2 && `, ${address.line2}`}<br />
                  {address.city}, {address.state} {address.postalCode}<br />
                  {address.phone}
                </li>
              ))}
            </ul>
          )}
        </GlassCard>

        <GlassCard className="p-5" delay={0.1}>
          <CardHeader icon={Repeat} title="Quick Actions" subtitle="Loyalty & targeted coupons arrive in Phases 3–4" className="mb-4" />
          <div className="space-y-2.5">
            <Button
              variant="secondary"
              icon={Download}
              className="w-full justify-start"
              disabled={!history.length}
              onClick={() => downloadHistoryCsv(customer, history)}
            >
              Export Purchase History (CSV)
            </Button>
            {can("orders:write") && customer.status === "active" && (
              <Link to="/orders/new" className="block">
                <Button variant="primary" icon={Plus} className="w-full justify-start">Create New Order</Button>
              </Link>
            )}
            <Button
              variant="ghost"
              icon={Store}
              className="w-full justify-start"
              onClick={() => navigate("/orders?channel=offline")}
            >
              Browse Offline Shop Bills
            </Button>
          </div>
          <p className="mt-4 rounded-xl bg-white/[0.03] px-3 py-2 text-[11px] text-ink-3 ring-1 ring-white/[0.06]">
            Repeat Summary: <strong className="text-ink">{summary.purchaseFrequency || "—"}</strong> · {num(visitsCount)} visit(s) · {money(totalDiscounts)} total discount.
          </p>
        </GlassCard>
      </div>

      {/* Mobile / tablet modal for itemized bill detail */}
      {!isDesktop && (
        <Modal
          open={mobileModalOpen && Boolean(selectedBillForPanel)}
          onClose={() => setMobileModalOpen(false)}
          size="lg"
          title={selectedEntry ? `Bill Details — ${selectedEntry.ref}` : "Bill Details"}
          subtitle={selectedEntry?.channel === "offline" ? "Offline Shop Bill (Sigma Read-Only)" : "Online Website Order"}
        >
          <BillDetailContent
            bill={selectedBillForPanel}
            loading={panelLoading}
            error={panelError}
            onRetry={panelRetry}
          />
        </Modal>
      )}

      {editing && <CustomerModal customer={customer} onClose={() => setEditing(false)} onSaved={reload} />}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={remove}
        title="Delete customer?"
        message={`${customer.name} has no orders, so their record can be deleted. This cannot be undone.`}
      />
    </div>
  );
}
