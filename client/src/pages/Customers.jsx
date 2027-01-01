import { Plus, Repeat, Store, Users } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import {
  Badge, Button, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Pagination, SearchInput, Segmented, Select, StatusBadge, Table,
  TableSkeleton, Td, Textarea, Th, Tr,
} from "../components/ui/primitives.jsx";
import { Avatar } from "../components/layout/Sidebar.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, money, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { tab: "website", search: "", status: "", segment: "", from: "", to: "", sort: "newest", sigmaSort: "recent", sigmaFilter: "all", page: 1 };

export function CustomerModal({ customer, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !customer;
  const [form, setForm] = useState({ name: customer?.name || "", email: customer?.email || "", phone: customer?.accountPhone ?? customer?.phone ?? "", notes: customer?.notes || "", status: customer?.status || "active" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (form.name.trim().length < 2) next.name = "Enter the customer's name.";
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) next.email = "Enter a valid email address.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const body = { name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim(), notes: form.notes.trim(), status: form.status };
      const result = isNew ? await api.post("/customers", body) : await api.put(`/customers/${customer._id}`, body);
      toast.success(isNew ? "Customer added." : "Customer updated.");
      onSaved(result.customer);
      onClose();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? "Add customer" : "Edit customer"} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="customer-form" loading={saving}>Save</Button></>}>
      <form id="customer-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Name" required error={errors.name}><Input value={form.name} onChange={(event) => set({ name: event.target.value })} error={errors.name} maxLength={120} autoFocus /></Field>
        <Field label="Email" required error={errors.email}><Input type="email" value={form.email} onChange={(event) => set({ email: event.target.value })} error={errors.email} maxLength={160} /></Field>
        <Field label="Phone"><Input type="tel" value={form.phone} onChange={(event) => set({ phone: event.target.value })} maxLength={20} /></Field>
        <Field label="Status" hint="Blocked customers cannot place new orders.">
          <Select value={form.status} onChange={(event) => set({ status: event.target.value })}>
            <option value="active">Active</option>
            <option value="blocked">Blocked</option>
          </Select>
        </Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={3} value={form.notes} onChange={(event) => set({ notes: event.target.value })} maxLength={1000} /></Field>
      </form>
    </Modal>
  );
}

export default function Customers() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [adding, setAdding] = useState(false);
  const isSigmaTab = filters.tab === "sigma";
  const websiteApi = useApi(!isSigmaTab ? "/customers" : null, { search: filters.search, status: filters.status, segment: filters.segment, from: filters.from, to: filters.to, sort: filters.sort, page: filters.page, limit: 15 });
  const sigmaApi = useApi(isSigmaTab ? "/customers/sigma-profiles" : null, { search: filters.search, sort: filters.sigmaSort, filter: filters.sigmaFilter, page: filters.page, limit: 15 });
  const data = isSigmaTab ? sigmaApi.data : websiteApi.data;
  const error = isSigmaTab ? sigmaApi.error : websiteApi.error;
  const loading = isSigmaTab ? sigmaApi.loading : websiteApi.loading;
  const reload = isSigmaTab ? sigmaApi.reload : websiteApi.reload;
  const filtered = Boolean(filters.search || filters.status || filters.segment || filters.from || filters.to || (isSigmaTab && filters.sigmaFilter !== "all"));

  return (
    <div>
      <PageHeader
        title="Customer Management"
        subtitle={data ? `${num(data.total)} ${isSigmaTab ? "shop " : ""}customer${data.total === 1 ? "" : "s"}${filtered ? " match your filters" : ""} · search by name, mobile${isSigmaTab ? ", or bill no." : ", email, order or bill no."}` : "Search, view and manage customer details & purchase history"}
        actions={!isSigmaTab && can("customers:write") && <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add customer</Button>}
      />
      <div className="mb-4 overflow-x-auto">
        <Segmented
          layoutId="customers-source-tab"
          value={isSigmaTab ? "sigma" : "website"}
          onChange={(tab) => setFilters({ tab, page: 1 })}
          options={[
            { value: "website", label: "Website Customers" },
            { value: "sigma", label: "Shop Customers (Sigma)" },
          ]}
        />
      </div>
      <GlassCard className="p-4 sm:p-6">
        <div className="mb-5 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <SearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder={isSigmaTab ? "Search by Name, Mobile or Bill No. (e.g. SIB-965)…" : "Search by Name, Mobile, Email or Order/Bill No. (e.g. ADS-1042, SIB-965)…"}
              className="min-w-0 flex-1"
            />
            {isSigmaTab ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:shrink-0">
                <Select value={filters.sigmaFilter} onChange={(event) => setFilters({ sigmaFilter: event.target.value, page: 1 })} aria-label="Filter" className="min-w-0 lg:w-44">
                  <option value="all">All shop customers</option>
                  <option value="regular">Regular (2+ bills)</option>
                  <option value="auto">Verified matches</option>
                  <option value="review">Manual review</option>
                </Select>
                <Select value={filters.sigmaSort} onChange={(event) => setFilters({ sigmaSort: event.target.value, page: 1 })} aria-label="Sort" className="min-w-0 lg:w-40">
                  <option value="recent">Recent purchase</option>
                  <option value="spent-desc">Top spenders</option>
                  <option value="bills-desc">Most bills</option>
                  <option value="name">Name A–Z</option>
                </Select>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:shrink-0">
                <Select value={filters.segment} onChange={(event) => setFilters({ segment: event.target.value })} aria-label="Segment" className="min-w-0 lg:w-44">
                  <option value="">All customers</option>
                  <option value="with-orders">Has ordered</option>
                  <option value="repeat">Repeat buyers</option>
                  <option value="no-orders">No orders yet</option>
                </Select>
                <Select value={filters.status} onChange={(event) => setFilters({ status: event.target.value })} aria-label="Status" className="min-w-0 lg:w-36">
                  <option value="">Any status</option>
                  <option value="active">Active</option>
                  <option value="blocked">Blocked</option>
                </Select>
                <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort" className="min-w-0 lg:w-40">
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="spent-desc">Top spenders</option>
                  <option value="orders-desc">Most orders</option>
                  <option value="name">Name A–Z</option>
                </Select>
              </div>
            )}
          </div>
          {!isSigmaTab && (
            <div className="grid grid-cols-1 gap-3 sm:max-w-md sm:grid-cols-2">
              <Field label="Joined from" className="min-w-0"><Input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => setFilters({ from: event.target.value })} className="w-full min-w-0" /></Field>
              <Field label="to" className="min-w-0"><Input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => setFilters({ to: event.target.value })} className="w-full min-w-0" /></Field>
            </div>
          )}
        </div>

        {isSigmaTab ? (
          error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
            <EmptyState icon={Store} title="No shop customers match" description="Try searching by customer name, 10-digit mobile number, or offline bill number (e.g. SIB-965)." />
          ) : (
            <div className={loading ? "opacity-60 transition-opacity" : ""}>
              <Table minWidth={820}>
                <thead>
                  <tr>
                    <Th>Customer (Sigma Remarks1)</Th>
                    <Th>Mobile (Remarks2)</Th>
                    <Th>Type</Th>
                    <Th align="right">Bills</Th>
                    <Th align="right">Total Spent</Th>
                    <Th>Last Bill</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((c) => {
                    const isReg = c.customerType === "Regular Customer";
                    return (
                      <Tr key={c.key} onClick={() => navigate(`/customers/sigma/${c.key}`)}>
                        <Td>
                          <div className="flex items-center gap-2.5">
                            <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-info/15 text-[#9cc4ff] ring-1 ring-info/25">
                              <Store className="size-4" />
                            </span>
                            <div className="min-w-0">
                              <p className="max-w-56 truncate font-medium text-ink">{c.name}</p>
                              <p className="text-[11px] text-ink-3 font-mono">{c.latestBillNo ? `Latest: ${c.latestBillNo}` : "—"}</p>
                            </div>
                          </div>
                        </Td>
                        <Td className="font-mono text-xs whitespace-nowrap">{c.phone}</Td>
                        <Td>
                          <Badge tone={isReg ? "gold" : c.matchStatus === "auto_phone" ? "ok" : "warn"} className="text-[10px]">
                            {isReg && <Repeat className="size-2.5" />}
                            {c.customerType}
                          </Badge>
                        </Td>
                        <Td align="right" className="font-semibold text-ink tabular-nums">{num(c.totalBills)}</Td>
                        <Td align="right" className="font-semibold text-ink tabular-nums whitespace-nowrap">{money(c.totalSpent)}</Td>
                        <Td className="text-xs whitespace-nowrap">{c.lastBillAt ? date(c.lastBillAt) : "—"}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
              <Pagination {...data} onChange={(page) => setFilters({ page })} />
              <p className="mt-3 text-[11px] text-ink-3">
                Read-only from Sigma (`AD_STYLES2026` · `adstyle_customer_ro` 26-column scope). {num(data.walkInBillsCount || 0)} walk-in bills without a valid mobile number are preserved under Orders → Offline (Shop Bills). Customer code &amp; address are unavailable in the approved column scope.
              </p>
            </div>
          )
        ) : error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
          <EmptyState icon={Users} title={filtered ? "No customers match these filters" : "No customers yet"} description={filtered ? "Try searching by mobile number, email, or order number (e.g. ADS-1042)." : "Customers are added automatically when they place an order, or you can add them here."} />
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : ""}>
            <Table minWidth={920}>
              <thead>
                <tr>
                  <Th>Customer</Th>
                  <Th>Phone</Th>
                  <Th>Registered</Th>
                  <Th align="right">Online / Offline</Th>
                  <Th align="right">Total spent</Th>
                  <Th>Last order</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((customer) => {
                  const isRepeat = customer.isRepeatCustomer || Number(customer.ordersCount || 0) >= 2;
                  const onlineCount = Number(customer.onlineOrdersCount ?? customer.ordersCount ?? 0);
                  const offlineCount = Number(customer.offlineBillsCount || 0);
                  return (
                    <Tr key={customer._id} onClick={() => navigate(`/customers/${customer._id}`)}>
                      <Td>
                        <div className="flex items-center gap-3">
                          <Avatar user={customer} size="size-9" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="max-w-44 truncate font-medium text-ink">{customer.name}</p>
                              {isRepeat && (
                                <Badge tone="gold" className="px-1.5 py-0 text-[9px]">
                                  <Repeat className="size-2.5" /> Repeat
                                </Badge>
                              )}
                            </div>
                            <p className="max-w-52 truncate text-xs text-ink-3">{customer.email}</p>
                          </div>
                        </div>
                      </Td>
                      <Td className="whitespace-nowrap">{customer.phone || <span className="text-ink-3">—</span>}</Td>
                      <Td className="whitespace-nowrap text-xs">{date(customer.createdAt)}</Td>
                      <Td align="right" className="whitespace-nowrap tabular-nums">
                        <span className="font-semibold text-ink">{num(customer.ordersCount)}</span>
                        <span className="ml-1.5 text-[11px] text-ink-3">({num(onlineCount)} / {num(offlineCount)})</span>
                      </Td>
                      <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{money(customer.totalSpent)}</Td>
                      <Td className="whitespace-nowrap text-xs">{customer.lastOrderAt ? date(customer.lastOrderAt) : "—"}</Td>
                      <Td><StatusBadge status={customer.status} /></Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination {...data} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>
      {adding && <CustomerModal onClose={() => setAdding(false)} onSaved={(customer) => navigate(`/customers/${customer._id}`)} />}
    </div>
  );
}
