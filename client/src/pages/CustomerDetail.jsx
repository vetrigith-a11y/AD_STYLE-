import { ArrowLeft, CalendarDays, IndianRupee, Mail, MapPin, Pencil, Phone, Plus, ShoppingBag, Trash2, TrendingUp } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Avatar } from "../components/layout/Sidebar.jsx";
import { ConfirmDialog } from "../components/ui/overlays.jsx";
import { Button, CardHeader, EmptyState, ErrorState, GlassCard, PageHeader, Skeleton, StatusBadge, Table, Td, Th, Tr } from "../components/ui/primitives.jsx";
import { StatCard } from "../components/widgets.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, money, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";
import { CustomerModal } from "./Customers.jsx";

export default function CustomerDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { data, error, reload } = useApi(`/customers/${id}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!data) return <div className="space-y-5"><Skeleton className="h-10 w-64" /><div className="grid gap-4 md:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-32" />)}</div><Skeleton className="h-80" /></div>;

  const { customer, orders, averageOrderValue, firstOrderAt } = data;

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

  return (
    <div>
      <PageHeader
        title={customer.name}
        subtitle={`Customer since ${date(customer.createdAt)}`}
        actions={
          <>
            <Link to="/customers"><Button variant="ghost" icon={ArrowLeft}>Customers</Button></Link>
            {can("orders:write") && customer.status === "active" && <Link to="/orders/new"><Button icon={Plus}>New order</Button></Link>}
            {can("customers:write") && <Button icon={Pencil} onClick={() => setEditing(true)}>Edit</Button>}
            {can("customers:write") && orders.length === 0 && <Button variant="danger" icon={Trash2} onClick={() => setDeleting(true)}>Delete</Button>}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard icon={ShoppingBag} label="Orders" value={num(customer.ordersCount)} sub="Excluding cancelled orders" />
        <StatCard icon={IndianRupee} label="Total spent" value={money(customer.totalSpent)} sub="Excluding cancelled orders" tone="gold" delay={0.04} />
        <StatCard icon={TrendingUp} label="Average order" value={money(averageOrderValue)} sub="Per non-cancelled order" tone="info" delay={0.08} />
        <StatCard icon={CalendarDays} label="First order" value={firstOrderAt ? date(firstOrderAt) : "—"} sub={customer.lastOrderAt ? `Last order ${date(customer.lastOrderAt)}` : "No orders yet"} tone="ok" delay={0.12} />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="min-w-0 space-y-5">
          <GlassCard className="p-5 sm:p-6">
            <div className="flex items-center gap-4">
              <Avatar user={customer} size="size-14" />
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">{customer.name}</p>
                <StatusBadge status={customer.status} />
              </div>
            </div>
            <ul className="mt-5 space-y-3 text-sm">
              <li className="flex items-center gap-3"><Mail className="size-4 text-ink-3" /><a href={`mailto:${customer.email}`} className="truncate text-ink-2 hover:text-accent-2">{customer.email}</a></li>
              <li className="flex items-center gap-3"><Phone className="size-4 text-ink-3" />{customer.phone ? <a href={`tel:${customer.phone}`} className="text-ink-2 hover:text-accent-2">{customer.phone}</a> : <span className="text-ink-3">No phone</span>}</li>
              <li className="flex items-center gap-3"><CalendarDays className="size-4 text-ink-3" /><span className="text-ink-2">Registered {date(customer.createdAt)}</span></li>
            </ul>
            {customer.notes && <p className="mt-5 rounded-xl bg-white/[0.04] p-3 text-sm whitespace-pre-wrap text-ink-2 ring-1 ring-white/[0.07]">{customer.notes}</p>}
          </GlassCard>
          <GlassCard className="p-5 sm:p-6" delay={0.05}>
            <CardHeader icon={MapPin} title="Addresses" subtitle="Saved from their orders" className="mb-4" />
            {customer.addresses.length === 0 ? <p className="text-sm text-ink-3">No saved addresses.</p> : (
              <ul className="space-y-3">
                {customer.addresses.map((address, index) => (
                  <li key={index} className="rounded-xl bg-white/[0.04] p-3 text-sm leading-relaxed text-ink-2 ring-1 ring-white/[0.07]">
                    <span className="font-medium text-ink">{address.fullName}</span><br />
                    {address.line1}{address.line2 && `, ${address.line2}`}<br />
                    {address.city}, {address.state} {address.postalCode}<br />
                    {address.phone}
                  </li>
                ))}
              </ul>
            )}
          </GlassCard>
        </div>
        <GlassCard className="min-w-0 p-5 sm:p-6 xl:col-span-2" delay={0.08}>
          <CardHeader icon={ShoppingBag} title="Order history" subtitle={`${orders.length} order${orders.length === 1 ? "" : "s"} including cancelled`} className="mb-4" />
          {orders.length === 0 ? <EmptyState compact icon={ShoppingBag} title="No orders yet" /> : (
            <Table minWidth={560}>
              <thead><tr><Th>Order</Th><Th>Date</Th><Th align="right">Items</Th><Th align="right">Total</Th><Th>Payment</Th><Th>Status</Th></tr></thead>
              <tbody>
                {orders.map((order) => (
                  <Tr key={order._id} onClick={() => navigate(`/orders/${order._id}`)}>
                    <Td className="font-semibold text-ink">{order.orderNumber}</Td>
                    <Td>{date(order.createdAt)}</Td>
                    <Td align="right">{order.itemsCount}</Td>
                    <Td align="right" className="font-semibold text-ink">{money(order.total)}</Td>
                    <Td><StatusBadge status={order.payment.status} /></Td>
                    <Td><StatusBadge status={order.status} /></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </GlassCard>
      </div>

      {editing && <CustomerModal customer={customer} onClose={() => setEditing(false)} onSaved={reload} />}
      <ConfirmDialog open={deleting} onClose={() => setDeleting(false)} onConfirm={remove} title="Delete customer?" message={`${customer.name} has no orders, so their record can be deleted. This cannot be undone.`} />
    </div>
  );
}
