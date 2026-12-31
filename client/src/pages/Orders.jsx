import { Download, Globe, Plus, ReceiptText, ShoppingBag, Store, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BillDetailContent, BillDetailPanel } from "../components/BillDetailPanel.jsx";
import { ChannelBadge } from "../components/sigmaWidgets.jsx";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, cx, EmptyState, ErrorState, Field, GlassCard, HoldToDeleteButton, Input, PageHeader, Pagination, SearchInput, Segmented, Select, StatusBadge,
  Table, TableSkeleton, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "../lib/constants.js";
import { dateTime, money, num, PAYMENT_METHOD_LABELS, titleCase } from "../lib/format.js";
import { useApi, useMediaQuery, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const fmtCompactDate = (value) => (value
  ? new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
  : "—");

const DEFAULTS = {
  channel: "online",
  bill: "",
  search: "",
  status: "",
  paymentStatus: "",
  from: "",
  to: "",
  sort: "newest",
  page: 1,
};

function ChannelSummaryStrip({ onlineTotal, onlineAmount, offlineTotal, offlineAmount, showOfflineAmount }) {
  return (
    <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="flex items-center gap-3 rounded-2xl bg-accent/[0.08] px-4 py-3 ring-1 ring-accent/25">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/20 text-accent-2">
          <Globe className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-ink-3">Online Orders (Website)</p>
          <p className="text-base font-semibold text-ink tabular-nums">
            {onlineTotal == null ? "—" : num(onlineTotal)}
            {onlineAmount != null && <span className="ml-2 text-xs font-normal text-ink-2">{money(onlineAmount)}</span>}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-2xl bg-info/[0.08] px-4 py-3 ring-1 ring-info/25">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-info/20 text-[#9cc4ff]">
          <Store className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-ink-3">Offline Bills (Shop)</p>
          <p className="text-base font-semibold text-ink tabular-nums">
            {offlineTotal == null ? "—" : num(offlineTotal)}
            {showOfflineAmount && offlineAmount != null && <span className="ml-2 text-xs font-normal text-ink-2">{money(offlineAmount)}</span>}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-2xl bg-white/[0.04] px-4 py-3 ring-1 ring-white/10">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gold/15 text-gold">
          <ReceiptText className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-ink-3">Combined Matching</p>
          <p className="text-base font-semibold text-ink tabular-nums">
            {num(Number(onlineTotal || 0) + Number(offlineTotal || 0))}
            <span className="ml-2 text-xs font-normal text-ink-3">Online + Offline</span>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function Orders() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [exporting, setExporting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const [selectedOnlineOrder, setSelectedOnlineOrder] = useState(null);
  const [mobileModalOpen, setMobileModalOpen] = useState(false);

  const channel = ["online", "offline", "all"].includes(filters.channel) ? filters.channel : "online";
  const wantOnline = channel === "online" || channel === "all";
  const wantOffline = channel === "offline" || channel === "all";

  const onlineParams = useMemo(() => ({
    search: filters.search,
    status: filters.status,
    paymentStatus: filters.paymentStatus,
    from: filters.from,
    to: filters.to,
    sort: filters.sort,
    page: channel === "online" ? filters.page : 1,
    limit: channel === "online" ? 15 : 20,
  }), [channel, filters.search, filters.status, filters.paymentStatus, filters.from, filters.to, filters.sort, filters.page]);

  const offlineSort = filters.sort === "total-desc" ? "amount-desc" : filters.sort === "total-asc" ? "amount-asc" : filters.sort;
  const offlineParams = useMemo(() => ({
    search: filters.search,
    from: filters.from,
    to: filters.to,
    sort: offlineSort,
    page: channel === "offline" ? filters.page : 1,
    limit: channel === "offline" ? 15 : 20,
  }), [channel, filters.search, filters.from, filters.to, offlineSort, filters.page]);

  const onlineApi = useApi(wantOnline ? "/orders" : null, onlineParams);
  const offlineApi = useApi(wantOffline ? "/sigma/bills" : null, offlineParams);
  const billDetailApi = useApi(filters.bill ? `/sigma/bills/${encodeURIComponent(filters.bill)}` : null);

  // When switching directly into ?bill=SIB-965 on mobile, open the modal automatically.
  useEffect(() => {
    if (filters.bill && !isDesktop) setMobileModalOpen(true);
  }, [filters.bill, isDesktop]);

  // On desktop Offline / All split view, default-select the first offline bill when nothing is selected yet.
  useEffect(() => {
    if (!isDesktop || filters.bill || selectedOnlineOrder || !wantOffline) return;
    const firstBill = offlineApi.data?.items?.[0];
    if (firstBill?.billNo && channel === "offline") {
      setFilters({ bill: firstBill.billNo, page: filters.page });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop, channel, offlineApi.data?.items, filters.bill, selectedOnlineOrder, wantOffline]);

  const counts = onlineApi.data?.statusCounts || {};
  const totalOnlineStatuses = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const filtered = Boolean(filters.search || filters.status || filters.paymentStatus || filters.from || filters.to);
  const canDeleteOrder = can("catalog:delete");
  const canDeleteAll = can("settings:write");

  const deleteOrder = async (order) => {
    setDeletingId(order._id);
    try {
      await api.del(`/orders/${order._id}`);
      toast.success(`Order ${order.orderNumber} deleted.`);
      if (selectedOnlineOrder?._id === order._id) setSelectedOnlineOrder(null);
      onlineApi.reload();
    } catch (err) {
      toast.error(err);
    } finally {
      setDeletingId(null);
    }
  };

  const deleteAllOrders = async () => {
    setDeletingAll(true);
    try {
      const result = await api.del("/orders");
      const count = Number(result?.deletedCount || 0);
      toast.success(count ? `Deleted ${count} order${count === 1 ? "" : "s"}.` : "No orders to delete.");
      setSelectedOnlineOrder(null);
      onlineApi.reload();
    } catch (err) {
      toast.error(err);
    } finally {
      setDeletingAll(false);
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await api.download("/reports/orders", { from: filters.from, to: filters.to }, "orders.csv");
    } catch (err) {
      toast.error(err);
    } finally {
      setExporting(false);
    }
  };

  const selectOfflineBill = (billNo) => {
    setSelectedOnlineOrder(null);
    setFilters({ bill: billNo, page: filters.page });
    if (!isDesktop) setMobileModalOpen(true);
  };

  const selectOnlineRow = (order) => {
    if (channel === "all") {
      setFilters({ bill: "", page: filters.page });
      setSelectedOnlineOrder({ ...order, channel: "online" });
      if (!isDesktop) setMobileModalOpen(true);
      return;
    }
    navigate(`/orders/${order._id}`);
  };

  const closeDetail = () => {
    setSelectedOnlineOrder(null);
    setMobileModalOpen(false);
    if (filters.bill) setFilters({ bill: "", page: filters.page });
  };

  const switchChannel = (nextChannel) => {
    setSelectedOnlineOrder(null);
    setMobileModalOpen(false);
    setFilters({ channel: nextChannel, bill: "", page: 1 });
  };

  const combinedRows = useMemo(() => {
    if (channel !== "all") return [];
    const onRows = (onlineApi.data?.items || []).map((o) => ({
      key: `on-${o._id}`,
      channel: "online",
      ref: o.orderNumber,
      date: o.createdAt,
      itemsCount: (o.items || []).reduce((s, i) => s + Number(i.quantity || 0), 0),
      amount: Number(o.total || 0),
      status: o.status,
      paymentStatus: o.payment?.status || "pending",
      customer: o.customerSnapshot?.name || "Customer",
      raw: o,
    }));
    const offRows = (offlineApi.data?.items || []).map((b) => ({
      key: `off-${b.billNo}`,
      channel: "offline",
      ref: b.billNo,
      date: b.date,
      itemsCount: Number(b.itemsCount || 0),
      amount: Number(b.amount || 0),
      status: "billed",
      paymentStatus: "paid",
      customer: b.customerLabel || "Walk-in / Shop Customer",
      raw: b,
    }));
    const merged = [...onRows, ...offRows];
    merged.sort((a, b) => {
      if (filters.sort === "oldest") return new Date(a.date).getTime() - new Date(b.date).getTime();
      if (filters.sort === "total-desc") return b.amount - a.amount;
      if (filters.sort === "total-asc") return a.amount - b.amount;
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
    return merged;
  }, [channel, onlineApi.data?.items, offlineApi.data?.items, filters.sort]);

  const activeBill = selectedOnlineOrder || billDetailApi.data?.bill || null;
  const activeBillLoading = !selectedOnlineOrder && Boolean(filters.bill) && billDetailApi.loading && !billDetailApi.data;
  const activeBillError = !selectedOnlineOrder ? billDetailApi.error : null;

  const showSplitView = channel === "offline" || channel === "all";
  const subtitle = channel === "offline"
    ? (offlineApi.data ? `${num(offlineApi.data.total)} shop bill${offlineApi.data.total === 1 ? "" : "s"}${filtered ? " match your filters" : ""} · read-only from Sigma` : "Shop bills from Sigma billing software (read-only)")
    : channel === "all"
      ? "Online website orders and offline shop bills side by side"
      : (onlineApi.data ? `${num(onlineApi.data.total)} online order${onlineApi.data.total === 1 ? "" : "s"}${filtered ? " match your filters" : ""}` : "All website orders");

  return (
    <div>
      <PageHeader
        title="Orders & Shop Bills"
        subtitle={subtitle}
        actions={
          <>
            {channel === "online" && canDeleteAll && (
              <HoldToDeleteButton
                label="Hold to delete all"
                busyLabel="Deleting all…"
                size="md"
                durationMs={1500}
                busy={deletingAll}
                disabled={deletingAll || !totalOnlineStatuses}
                title={totalOnlineStatuses ? "Press and hold to permanently delete all orders" : "No orders to delete"}
                onConfirm={deleteAllOrders}
              />
            )}
            {channel !== "offline" && can("reports:read") && <Button icon={Download} onClick={exportCsv} loading={exporting}>Export CSV</Button>}
            {channel !== "offline" && can("orders:write") && <Link to="/orders/new"><Button variant="primary" icon={Plus}>Create order</Button></Link>}
          </>
        }
      />

      {/* Channel Separation Tabs */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="overflow-x-auto">
          <Segmented
            layoutId="orders-channel"
            value={channel}
            onChange={switchChannel}
            options={[
              { value: "online", label: "Online (Website)", count: onlineApi.data?.total },
              { value: "offline", label: "Offline (Shop Bills)", count: offlineApi.data?.total },
              { value: "all", label: "All Channels" },
            ]}
          />
        </div>
        {channel !== "online" && (
          <Badge tone="info" dot>Sigma Read-Only · Zero PII</Badge>
        )}
      </div>

      {channel !== "online" && (
        <ChannelSummaryStrip
          onlineTotal={channel === "all" ? onlineApi.data?.total : null}
          onlineAmount={null}
          offlineTotal={offlineApi.data?.total}
          offlineAmount={offlineApi.data?.totalAmount}
          showOfflineAmount={Boolean(offlineApi.data)}
        />
      )}

      <div className={cx(showSplitView && "grid gap-5 xl:grid-cols-[minmax(0,1.32fr)_minmax(405px,1fr)] xl:items-start")}>
        <GlassCard className="min-w-0 p-4 sm:p-5">
          {channel === "online" && (
            <div className="mb-4 overflow-x-auto">
              <Segmented
                size="sm"
                layoutId="order-status"
                value={filters.status}
                onChange={(status) => setFilters({ status })}
                options={[{ value: "", label: "All", count: totalOnlineStatuses }, ...ORDER_STATUSES.map((status) => ({ value: status, label: titleCase(status), count: counts[status] || 0 }))]}
              />
            </div>
          )}

          <div className="mb-5 space-y-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              <SearchInput
                value={searchText}
                onChange={setSearchText}
                placeholder={channel === "offline" ? "Search bill no. (e.g. SIB-965)…" : "Order ID, bill no. (e.g. SIB-965), customer, email, phone…"}
                className="min-w-0 flex-1"
              />
              <div className={cx("grid grid-cols-1 gap-3 lg:shrink-0", channel === "online" ? "sm:grid-cols-2" : "sm:grid-cols-1")}>
                {channel === "online" && (
                  <Select value={filters.paymentStatus} onChange={(event) => setFilters({ paymentStatus: event.target.value })} aria-label="Payment status" className="min-w-0 lg:w-48">
                    <option value="">Any payment status</option>
                    {PAYMENT_STATUSES.map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}
                  </Select>
                )}
                <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort" className="min-w-0 lg:w-44">
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="total-desc">Highest total</option>
                  <option value="total-asc">Lowest total</option>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:max-w-md sm:grid-cols-2">
              <Field label="From" className="min-w-0"><Input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => setFilters({ from: event.target.value })} className="w-full min-w-0" /></Field>
              <Field label="To" className="min-w-0"><Input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => setFilters({ to: event.target.value })} className="w-full min-w-0" /></Field>
            </div>
          </div>

          {filtered && (
            <button type="button" onClick={() => { setSearchText(""); setFilters({ search: "", status: "", paymentStatus: "", from: "", to: "" }); }} className="mb-4 inline-flex items-center gap-1 text-xs text-accent-2 hover:text-accent">
              <X className="size-3.5" /> Clear filters
            </button>
          )}

          {/* ONLINE TAB */}
          {channel === "online" && (
            onlineApi.error ? <ErrorState error={onlineApi.error} onRetry={onlineApi.reload} /> : !onlineApi.data ? <TableSkeleton /> : onlineApi.data.items.length === 0 ? (
              <EmptyState
                icon={ShoppingBag}
                title={filtered ? "No orders match these filters" : "No orders yet"}
                description={filtered ? "Try a different status, date range or search." : "Orders from the storefront and orders you create here will be listed in this table."}
                action={!filtered && can("orders:write") && <Link to="/orders/new"><Button variant="primary" icon={Plus}>Create order</Button></Link>}
              />
            ) : (
              <div className={onlineApi.loading ? "opacity-60 transition-opacity" : ""}>
                <Table minWidth={1020}>
                  <thead>
                    <tr><Th>Channel</Th><Th>Order</Th><Th>Customer</Th><Th>Products</Th><Th>Date</Th><Th align="right">Total</Th><Th>Payment</Th><Th>Status</Th><Th align="right"><span className="sr-only">Action</span></Th></tr>
                  </thead>
                  <tbody>
                    {onlineApi.data.items.map((order) => (
                      <Tr key={order._id} onClick={() => navigate(`/orders/${order._id}`)}>
                        <Td><ChannelBadge channel="online" /></Td>
                        <Td>
                          <p className="font-mono font-semibold text-ink">{order.orderNumber}</p>
                          <p className="text-[11px] text-ink-3">{order.source === "admin" ? "Created by admin" : order.source === "CLOUD_FALLBACK" ? "Website (Cloud)" : "Website"}</p>
                        </Td>
                        <Td>
                          <p className="max-w-44 truncate text-ink">{order.customerSnapshot.name}</p>
                          <p className="max-w-44 truncate text-xs text-ink-3">{order.customerSnapshot.email}</p>
                          {order.shippingAddress?.city && (
                            <p className="max-w-44 truncate text-[11px] text-ink-3">{order.shippingAddress.city}{order.shippingAddress.postalCode ? ` · ${order.shippingAddress.postalCode}` : ""}</p>
                          )}
                        </Td>
                        <Td className="max-w-56">
                          <p className="truncate">{order.items[0]?.name} <span className="text-ink-3">({order.items[0]?.size})</span></p>
                          <p className="text-xs text-ink-3">{order.items.reduce((sum, item) => sum + item.quantity, 0)} item(s)</p>
                        </Td>
                        <Td className="whitespace-nowrap">{dateTime(order.createdAt)}</Td>
                        <Td align="right" className="font-semibold text-ink tabular-nums">{money(order.total)}</Td>
                        <Td>
                          <StatusBadge status={order.payment.status} />
                          <p className="mt-1 text-[11px] text-ink-3">
                            {PAYMENT_METHOD_LABELS[order.payment.method] || titleCase(order.payment.method)}
                            {order.payment.details?.vpa ? ` · ${order.payment.details.vpa}` : ""}
                          </p>
                        </Td>
                        <Td><StatusBadge status={order.status} /></Td>
                        <Td align="right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <Button size="sm" variant="ghost" onClick={(event) => { event.stopPropagation(); navigate(`/orders/${order._id}`); }}>View details</Button>
                            {canDeleteOrder && (
                              <HoldToDeleteButton
                                label="Hold to delete"
                                busyLabel="Deleting…"
                                size="sm"
                                durationMs={1150}
                                busy={deletingId === order._id}
                                disabled={deletingAll || Boolean(deletingId && deletingId !== order._id)}
                                title={`Press and hold to delete ${order.orderNumber}`}
                                onConfirm={() => deleteOrder(order)}
                              />
                            )}
                          </div>
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
                <Pagination {...onlineApi.data} onChange={(page) => setFilters({ page })} />
              </div>
            )
          )}

          {/* OFFLINE TAB */}
          {channel === "offline" && (
            offlineApi.error ? <ErrorState error={offlineApi.error} onRetry={offlineApi.reload} /> : !offlineApi.data ? <TableSkeleton /> : offlineApi.data.items.length === 0 ? (
              <EmptyState
                icon={Store}
                title={filtered ? "No shop bills match these filters" : "No shop bills found"}
                description={filtered ? "Try searching by exact bill number like SIB-965 or widening the date range." : "Shop bills from Sigma billing software appear here."}
              />
            ) : (
              <div className={offlineApi.loading ? "opacity-60 transition-opacity" : ""}>
                <Table minWidth={420}>
                  <thead>
                    <tr><Th>Bill No.</Th><Th>Date</Th><Th align="right">Qty</Th><Th>Pay</Th><Th align="right">Amount</Th><Th align="right"><span className="sr-only">Action</span></Th></tr>
                  </thead>
                  <tbody>
                    {offlineApi.data.items.map((bill) => {
                      const active = filters.bill === bill.billNo;
                      return (
                        <Tr
                          key={bill.id}
                          onClick={() => selectOfflineBill(bill.billNo)}
                          className={cx(active && "bg-accent/[0.08] ring-1 ring-inset ring-accent/35")}
                        >
                          <Td className="whitespace-nowrap">
                            <div className="flex flex-col items-start gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-semibold text-ink">{bill.billNo}</span>
                                <ChannelBadge channel="offline" className="px-1.5 py-0 text-[9px]" />
                              </div>
                              {bill.returnItemsCount > 0 && <p className="text-[10px] text-[#ff8b8b]">{num(bill.returnItemsCount)} return(s)</p>}
                            </div>
                          </Td>
                          <Td className="whitespace-nowrap text-[11px]">{fmtCompactDate(bill.date)}</Td>
                          <Td align="right" className="tabular-nums text-xs">{num(bill.itemsCount)}</Td>
                          <Td>
                            <div className="flex flex-col gap-0.5">
                              {(bill.payments?.methods || []).slice(0, 2).map((m) => (
                                <Badge key={m.key} tone="neutral" className="w-fit px-1.5 py-0 text-[9px]">{m.label}</Badge>
                              ))}
                              {(!bill.payments?.methods?.length) && <span className="text-xs text-ink-3">—</span>}
                            </div>
                          </Td>
                          <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{money(bill.amount)}</Td>
                          <Td align="right" className="whitespace-nowrap">
                            <Button size="sm" variant={active ? "primary" : "ghost"} className="h-7 px-2.5 text-[11px]" onClick={(e) => { e.stopPropagation(); selectOfflineBill(bill.billNo); }}>
                              View
                            </Button>
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
                <Pagination {...offlineApi.data} onChange={(page) => setFilters({ page })} />
              </div>
            )
          )}

          {/* ALL CHANNELS TAB */}
          {channel === "all" && (
            <>
              {(onlineApi.error || offlineApi.error) && (
                <div className="mb-4 space-y-2">
                  {onlineApi.error && <p className="rounded-xl bg-warn/10 px-3 py-2 text-xs text-[#ffd27a] ring-1 ring-warn/25">Online orders unavailable: {onlineApi.error.message}</p>}
                  {offlineApi.error && <p className="rounded-xl bg-info/10 px-3 py-2 text-xs text-[#9cc4ff] ring-1 ring-info/25">Shop bills unavailable right now (check Tailscale). Online orders still show.</p>}
                </div>
              )}
              {(!onlineApi.data && !offlineApi.data && (onlineApi.loading || offlineApi.loading)) ? <TableSkeleton /> : combinedRows.length === 0 ? (
                <EmptyState
                  icon={ShoppingBag}
                  title="No matching orders or shop bills"
                  description="Try adjusting your search (e.g. SIB-965 or ADS-1001) or date range."
                />
              ) : (
                <Table minWidth={420}>
                  <thead>
                    <tr><Th>Bill / Order</Th><Th>Date</Th><Th align="right">Qty</Th><Th align="right">Amount</Th><Th>Status</Th><Th align="right"><span className="sr-only">Action</span></Th></tr>
                  </thead>
                  <tbody>
                    {combinedRows.map((row) => {
                      const active = row.channel === "offline"
                        ? filters.bill === row.ref
                        : selectedOnlineOrder?._id === row.raw._id;
                      return (
                        <Tr
                          key={row.key}
                          onClick={() => (row.channel === "offline" ? selectOfflineBill(row.ref) : selectOnlineRow(row.raw))}
                          className={cx(active && "bg-accent/[0.08] ring-1 ring-inset ring-accent/35")}
                        >
                          <Td className="whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-semibold text-ink">{row.ref}</span>
                              <ChannelBadge channel={row.channel} className="px-1.5 py-0 text-[9px]" />
                            </div>
                            <p className="max-w-36 truncate text-[10px] text-ink-3">{row.customer}</p>
                          </Td>
                          <Td className="whitespace-nowrap text-[11px]">{fmtCompactDate(row.date)}</Td>
                          <Td align="right" className="tabular-nums text-xs">{num(row.itemsCount)}</Td>
                          <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{money(row.amount)}</Td>
                          <Td>{row.channel === "offline" ? <Badge tone="ok" dot className="px-1.5 py-0 text-[10px]">Billed</Badge> : <StatusBadge status={row.status} />}</Td>
                          <Td align="right" className="whitespace-nowrap">
                            <Button
                              size="sm"
                              variant={active ? "primary" : "ghost"}
                              className="h-7 px-2.5 text-[11px]"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (row.channel === "offline") selectOfflineBill(row.ref);
                                else selectOnlineRow(row.raw);
                              }}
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
              <p className="mt-3 text-[11px] text-ink-3">
                Showing up to 20 latest records from each channel. Switch to <button type="button" className="text-accent-2 hover:underline" onClick={() => switchChannel("online")}>Online</button> or <button type="button" className="text-[#9cc4ff] hover:underline" onClick={() => switchChannel("offline")}>Offline</button> for full pagination.
              </p>
            </>
          )}
        </GlassCard>

        {/* Desktop sticky itemized bill panel (inspired by Customer 360 mockup) */}
        {showSplitView && isDesktop && (
          <BillDetailPanel
            bill={activeBill}
            loading={activeBillLoading}
            error={activeBillError}
            onRetry={billDetailApi.reload}
            compact
          />
        )}
      </div>

      {/* Mobile / tablet modal for itemized bill detail */}
      {showSplitView && !isDesktop && (
        <Modal
          open={mobileModalOpen && Boolean(activeBill || activeBillLoading || activeBillError)}
          onClose={closeDetail}
          size="lg"
          title={selectedOnlineOrder ? `Order ${selectedOnlineOrder.orderNumber}` : filters.bill ? `Bill Details — ${filters.bill}` : "Bill Details"}
          subtitle={selectedOnlineOrder ? "Online Website Order" : "Offline Shop Bill (Sigma Read-Only)"}
        >
          <BillDetailContent
            bill={activeBill}
            loading={activeBillLoading}
            error={activeBillError}
            onRetry={billDetailApi.reload}
          />
        </Modal>
      )}
    </div>
  );
}
