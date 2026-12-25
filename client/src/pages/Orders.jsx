import { Download, Plus, ShoppingBag, X } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Button, EmptyState, ErrorState, Field, GlassCard, HoldToDeleteButton, Input, PageHeader, Pagination, SearchInput, Segmented, Select, StatusBadge,
  Table, TableSkeleton, Td, Th, Tr,
} from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "../lib/constants.js";
import { dateTime, money, num, PAYMENT_METHOD_LABELS, titleCase } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { search: "", status: "", paymentStatus: "", from: "", to: "", sort: "newest", page: 1 };

export default function Orders() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [exporting, setExporting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const { data, error, loading, reload } = useApi("/orders", { ...filters, limit: 15 });
  const counts = data?.statusCounts || {};
  const totalAll = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const filtered = Boolean(filters.search || filters.status || filters.paymentStatus || filters.from || filters.to);
  const canDeleteOrder = can("catalog:delete");
  const canDeleteAll = can("settings:write");

  const deleteOrder = async (order) => {
    setDeletingId(order._id);
    try {
      await api.del(`/orders/${order._id}`);
      toast.success(`Order ${order.orderNumber} deleted.`);
      reload();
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
      reload();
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

  return (
    <div>
      <PageHeader
        title="Orders"
        subtitle={data ? `${num(data.total)} order${data.total === 1 ? "" : "s"}${filtered ? " match your filters" : ""}` : "All orders"}
        actions={
          <>
            {canDeleteAll && (
              <HoldToDeleteButton
                label="Hold to delete all"
                busyLabel="Deleting all…"
                size="md"
                durationMs={1500}
                busy={deletingAll}
                disabled={deletingAll || !totalAll}
                title={totalAll ? "Press and hold to permanently delete all orders" : "No orders to delete"}
                onConfirm={deleteAllOrders}
              />
            )}
            {can("reports:read") && <Button icon={Download} onClick={exportCsv} loading={exporting}>Export CSV</Button>}
            {can("orders:write") && <Link to="/orders/new"><Button variant="primary" icon={Plus}>Create order</Button></Link>}
          </>
        }
      />
      <GlassCard className="p-4 sm:p-6">
        <div className="mb-4 overflow-x-auto">
          <Segmented
            size="sm"
            layoutId="order-status"
            value={filters.status}
            onChange={(status) => setFilters({ status })}
            options={[{ value: "", label: "All", count: totalAll }, ...ORDER_STATUSES.map((status) => ({ value: status, label: titleCase(status), count: counts[status] || 0 }))]}
          />
        </div>
        <div className="mb-5 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <SearchInput value={searchText} onChange={setSearchText} placeholder="Order ID, customer, email, phone…" className="min-w-0 flex-1" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:shrink-0">
              <Select value={filters.paymentStatus} onChange={(event) => setFilters({ paymentStatus: event.target.value })} aria-label="Payment status" className="min-w-0 lg:w-48">
                <option value="">Any payment status</option>
                {PAYMENT_STATUSES.map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}
              </Select>
              <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort" className="min-w-0 lg:w-44">
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="total-desc">Highest total</option>
                <option value="total-asc">Lowest total</option>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:max-w-md">
            <Field label="From" className="min-w-0"><Input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => setFilters({ from: event.target.value })} className="w-full min-w-0" /></Field>
            <Field label="To" className="min-w-0"><Input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => setFilters({ to: event.target.value })} className="w-full min-w-0" /></Field>
          </div>
        </div>
        {filtered && (
          <button type="button" onClick={() => { setSearchText(""); setFilters({ search: "", status: "", paymentStatus: "", from: "", to: "" }); }} className="mb-4 inline-flex items-center gap-1 text-xs text-accent-2 hover:text-accent">
            <X className="size-3.5" /> Clear filters
          </button>
        )}

        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
          <EmptyState
            icon={ShoppingBag}
            title={filtered ? "No orders match these filters" : "No orders yet"}
            description={filtered ? "Try a different status, date range or search." : "Orders from the storefront and orders you create here will be listed in this table."}
            action={!filtered && can("orders:write") && <Link to="/orders/new"><Button variant="primary" icon={Plus}>Create order</Button></Link>}
          />
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : ""}>
            <Table minWidth={980}>
              <thead>
                <tr><Th>Order</Th><Th>Customer</Th><Th>Products</Th><Th>Date</Th><Th align="right">Total</Th><Th>Payment</Th><Th>Status</Th><Th align="right"><span className="sr-only">Action</span></Th></tr>
              </thead>
              <tbody>
                {data.items.map((order) => (
                  <Tr key={order._id} onClick={() => navigate(`/orders/${order._id}`)}>
                    <Td>
                      <p className="font-semibold text-ink">{order.orderNumber}</p>
                      <p className="text-[11px] text-ink-3">
                        {order.source === "admin" ? "Created by admin" : order.source === "CLOUD_FALLBACK" ? "Online · Cloud fallback" : "Online · Website"}
                      </p>
                      {order.source === "CLOUD_FALLBACK" && order.syncStatus && order.syncStatus !== "synced_to_sql" && (
                        <div className="mt-1"><StatusBadge status={order.syncStatus} label={order.syncStatusLabel || undefined} /></div>
                      )}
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
            <Pagination {...data} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>
    </div>
  );
}
