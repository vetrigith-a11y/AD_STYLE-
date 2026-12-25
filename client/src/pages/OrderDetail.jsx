import { motion } from "framer-motion";
import { ArrowLeft, Ban, CheckCircle2, CreditCard, ExternalLink, MapPin, NotebookPen, Package, Printer, Truck, User } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import { Button, CardHeader, cx, ErrorState, Field, GlassCard, HoldToDeleteButton, Input, PageHeader, Select, Skeleton, StatusBadge, Textarea, Thumb } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "../lib/constants.js";
import { dateTime, money, PAYMENT_METHOD_LABELS, titleCase } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const ACTION_LABELS = { confirmed: "Confirm order", processing: "Start processing", shipped: "Mark as shipped", delivered: "Mark as delivered", cancelled: "Cancel order" };

function StatusModal({ order, target, onClose, onDone }) {
  const toast = useToast();
  const [form, setForm] = useState({ note: "", carrier: order.shipping?.carrier || "", trackingNumber: order.shipping?.trackingNumber || "", trackingUrl: order.shipping?.trackingUrl || "", cancelReason: "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (target === "shipped" && !form.carrier.trim()) next.carrier = "Enter the courier.";
    if (target === "shipped" && !form.trackingNumber.trim()) next.trackingNumber = "Enter the tracking number.";
    if (target === "cancelled" && form.cancelReason.trim().length < 3) next.cancelReason = "Give a reason.";
    if (form.trackingUrl && !/^https?:\/\/.+/.test(form.trackingUrl)) next.trackingUrl = "Use a full link starting with https://";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const body = { status: target, note: form.note.trim() || undefined };
      if (target === "shipped") Object.assign(body, { carrier: form.carrier.trim(), trackingNumber: form.trackingNumber.trim(), trackingUrl: form.trackingUrl.trim() });
      if (target === "cancelled") body.cancelReason = form.cancelReason.trim();
      const result = await api.patch(`/orders/${order._id}/status`, body);
      toast.success(target === "cancelled" ? "Order cancelled. Stock has been restored." : `Order marked as ${target}.`);
      onDone(result);
      onClose();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={ACTION_LABELS[target]}
      subtitle={`${order.orderNumber} · currently ${order.status}`}
      footer={<><Button variant="ghost" onClick={onClose}>Back</Button><Button variant={target === "cancelled" ? "danger" : "primary"} type="submit" form="status-form" loading={saving}>{ACTION_LABELS[target]}</Button></>}
    >
      <form id="status-form" onSubmit={submit} className="space-y-4" noValidate>
        {target === "shipped" && (
          <>
            <Field label="Courier" required error={errors.carrier}><Input value={form.carrier} onChange={(event) => set({ carrier: event.target.value })} placeholder="Delhivery, Blue Dart, DTDC…" maxLength={80} /></Field>
            <Field label="Tracking number" required error={errors.trackingNumber}><Input value={form.trackingNumber} onChange={(event) => set({ trackingNumber: event.target.value })} maxLength={80} /></Field>
            <Field label="Tracking link" error={errors.trackingUrl}><Input value={form.trackingUrl} onChange={(event) => set({ trackingUrl: event.target.value })} placeholder="https://" maxLength={500} /></Field>
          </>
        )}
        {target === "cancelled" && (
          <>
            <p className="rounded-xl bg-warn/10 px-3 py-2 text-xs text-[#ffd27a] ring-1 ring-warn/25">
              Cancelling returns every item to stock and frees the coupon use.{order.payment.status === "paid" && " This order was paid, so remember to issue a refund and mark the payment as refunded."}
            </p>
            <Field label="Reason" required error={errors.cancelReason}><Textarea rows={3} value={form.cancelReason} onChange={(event) => set({ cancelReason: event.target.value })} placeholder="Customer request, payment failed, out of stock…" maxLength={500} /></Field>
          </>
        )}
        {target === "delivered" && order.payment.method === "cod" && order.payment.status === "pending" && (
          <p className="rounded-xl bg-info/10 px-3 py-2 text-xs text-[#9cc4ff] ring-1 ring-info/25">This is a cash-on-delivery order: the payment will be marked as collected.</p>
        )}
        <Field label="Note for the timeline (optional)"><Input value={form.note} onChange={(event) => set({ note: event.target.value })} maxLength={500} /></Field>
      </form>
    </Modal>
  );
}

function PaymentModal({ order, onClose, onDone }) {
  const toast = useToast();
  const [status, setStatus] = useState(order.payment.status);
  const [transactionId, setTransactionId] = useState(order.payment.transactionId || "");
  const [saving, setSaving] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await api.patch(`/orders/${order._id}/payment`, { status, transactionId: transactionId.trim() });
      toast.success("Payment updated.");
      onDone(result);
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="sm" title="Update payment" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="payment-form" loading={saving}>Save</Button></>}>
      <form id="payment-form" onSubmit={submit} className="space-y-4">
        <Field label="Payment status">
          <Select value={status} onChange={(event) => setStatus(event.target.value)}>
            {PAYMENT_STATUSES.map((value) => <option key={value} value={value} disabled={value === "refunded" && order.payment.status !== "paid"}>{titleCase(value)}</option>)}
          </Select>
        </Field>
        <Field label="Transaction / reference ID"><Input value={transactionId} onChange={(event) => setTransactionId(event.target.value)} maxLength={120} /></Field>
      </form>
    </Modal>
  );
}

function ShippingModal({ order, onClose, onDone }) {
  const toast = useToast();
  const [form, setForm] = useState({ carrier: order.shipping?.carrier || "", trackingNumber: order.shipping?.trackingNumber || "", trackingUrl: order.shipping?.trackingUrl || "" });
  const [saving, setSaving] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await api.patch(`/orders/${order._id}/shipping`, { carrier: form.carrier.trim(), trackingNumber: form.trackingNumber.trim(), trackingUrl: form.trackingUrl.trim() });
      toast.success("Shipping details saved.");
      onDone(result);
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="sm" title="Shipping & tracking" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="shipping-form" loading={saving}>Save</Button></>}>
      <form id="shipping-form" onSubmit={submit} className="space-y-4">
        <Field label="Courier"><Input value={form.carrier} onChange={(event) => setForm({ ...form, carrier: event.target.value })} maxLength={80} /></Field>
        <Field label="Tracking number"><Input value={form.trackingNumber} onChange={(event) => setForm({ ...form, trackingNumber: event.target.value })} maxLength={80} /></Field>
        <Field label="Tracking link"><Input value={form.trackingUrl} onChange={(event) => setForm({ ...form, trackingUrl: event.target.value })} placeholder="https://" maxLength={500} /></Field>
      </form>
    </Modal>
  );
}

function Progress({ status }) {
  const steps = ORDER_STATUSES.filter((entry) => entry !== "cancelled");
  const current = steps.indexOf(status);
  if (status === "cancelled") return null;
  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      {steps.map((step, index) => (
        <div key={step} className="flex flex-1 flex-col gap-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
            <motion.div initial={{ width: 0 }} animate={{ width: index <= current ? "100%" : "0%" }} transition={{ duration: 0.5, delay: index * 0.08 }} className="h-full rounded-full bg-gradient-to-r from-[#ffb15c] to-[#ff6514]" />
          </div>
          <span className={cx("hidden text-[11px] sm:block", index <= current ? "text-ink" : "text-ink-3")}>{titleCase(step)}</span>
        </div>
      ))}
    </div>
  );
}

export default function OrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload, setData } = useApi(`/orders/${id}`);
  const [target, setTarget] = useState(null);
  const [modal, setModal] = useState(null);
  const [notes, setNotes] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const canWrite = can("orders:write");
  const canDelete = can("catalog:delete");

  if (error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!data) return <div className="space-y-5"><Skeleton className="h-10 w-64" /><Skeleton className="h-24" /><div className="grid gap-5 xl:grid-cols-3"><Skeleton className="h-96 xl:col-span-2" /><Skeleton className="h-96" /></div></div>;

  const { order, nextStatuses } = data;
  const onDone = (result) => setData(result);
  const address = order.shippingAddress;

  const saveNotes = async () => {
    try {
      const result = await api.patch(`/orders/${order._id}/notes`, { notes: notes.trim() });
      setData(result);
      setNotes(null);
      toast.success("Notes saved.");
    } catch (err) {
      toast.error(err);
    }
  };

  const deleteOrder = async () => {
    setDeleting(true);
    try {
      await api.del(`/orders/${order._id}`);
      toast.success(`Order ${order.orderNumber} deleted.`);
      navigate("/orders");
    } catch (err) {
      toast.error(err);
      setDeleting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title={order.orderNumber}
        subtitle={`Placed ${dateTime(order.createdAt)} · ${order.source === "admin" ? "created by admin" : order.source === "CLOUD_FALLBACK" ? "ONLINE · WEBSITE (cloud fallback)" : "ONLINE · WEBSITE"}`}
        actions={
          <>
            <Link to="/orders"><Button variant="ghost" icon={ArrowLeft}>Orders</Button></Link>
            <Link to={`/orders/${order._id}/invoice`} target="_blank"><Button icon={Printer}>Invoice</Button></Link>
            {canDelete && (
              <HoldToDeleteButton
                label="Hold to delete"
                busyLabel="Deleting…"
                size="md"
                durationMs={1200}
                busy={deleting}
                title={`Press and hold to delete ${order.orderNumber}`}
                onConfirm={deleteOrder}
              />
            )}
          </>
        }
      />

      <GlassCard className="mb-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={order.status} />
            <StatusBadge status={order.payment.status} label={`Payment ${order.payment.status}`} />
            {order.source === "CLOUD_FALLBACK" && order.syncStatus && (
              <StatusBadge status={order.syncStatus} label={order.syncStatusLabel || undefined} />
            )}
            <span className="text-2xl font-semibold text-ink">{money(order.total)}</span>
          </div>
          {canWrite && nextStatuses.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {nextStatuses.filter((status) => status !== "cancelled").map((status) => <Button key={status} variant="primary" icon={status === "shipped" ? Truck : CheckCircle2} onClick={() => setTarget(status)}>{ACTION_LABELS[status]}</Button>)}
              {nextStatuses.includes("cancelled") && <Button variant="danger" icon={Ban} onClick={() => setTarget("cancelled")}>Cancel order</Button>}
            </div>
          )}
        </div>
        <div className="mt-5"><Progress status={order.status} /></div>
        {order.status === "cancelled" && <p className="mt-4 rounded-xl bg-bad/10 px-3 py-2 text-sm text-[#ff9292] ring-1 ring-bad/25">Cancelled: {order.cancelReason}</p>}
        {order.syncStatus === "paid_stock_conflict_manual_review" && (
          <p className="mt-4 rounded-xl bg-bad/10 px-3 py-2 text-sm text-[#ff9292] ring-1 ring-bad/25">
            Paid – Stock Conflict – Manual Review: payment is verified, but live SQL/Sigma stock was insufficient on reconnect. Confirm fulfilment or issue a refund before shipping.
          </p>
        )}
      </GlassCard>

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="min-w-0 space-y-5 xl:col-span-2">
          <GlassCard className="p-5 sm:p-6" delay={0.05}>
            <CardHeader icon={Package} title="Items" subtitle={`${order.items.reduce((sum, item) => sum + item.quantity, 0)} item(s)`} className="mb-4" />
            <ul className="divide-y divide-white/[0.06]">
              {order.items.map((item, idx) => (
                <li key={`${item.variantId || item.variantKey || item.sku || idx}`} className="flex gap-4 py-3">
                  <Thumb src={item.image} className="size-16 rounded-2xl" />
                  <div className="min-w-0 flex-1">
                    <Link to={`/products/${item.product}`} className="font-medium text-ink hover:text-accent-2">{item.name}</Link>
                    <p className="text-xs text-ink-3">{item.colorName} · Size {item.size} · {item.sku}</p>
                    <p className="mt-1 text-xs text-ink-2">{item.quantity} × {money(item.unitPrice)}</p>
                  </div>
                  <p className="font-semibold text-ink tabular-nums">{money(item.lineTotal)}</p>
                </li>
              ))}
            </ul>
            <dl className="mt-4 space-y-2 border-t border-white/[0.08] pt-4 text-sm">
              <div className="flex justify-between"><dt className="text-ink-2">Subtotal</dt><dd className="text-ink">{money(order.subtotal)}</dd></div>
              {order.discount > 0 && <div className="flex justify-between"><dt className="text-ink-2">Discount {order.couponCode && <span className="ml-1 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px]">{order.couponCode}</span>}</dt><dd className="text-[#6fe0ad]">− {money(order.discount)}</dd></div>}
              <div className="flex justify-between"><dt className="text-ink-2">Shipping</dt><dd className="text-ink">{order.shippingFee ? money(order.shippingFee) : "Free"}</dd></div>
              <div className="flex justify-between border-t border-white/[0.08] pt-2 text-base"><dt className="font-semibold text-ink">Total</dt><dd className="font-semibold text-gradient">{money(order.total)}</dd></div>
            </dl>
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.1}>
            <CardHeader icon={NotebookPen} title="Timeline" className="mb-4" />
            <ol className="relative space-y-5 border-l border-white/10 pl-5">
              {[...order.statusHistory].reverse().map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="relative">
                  <span className={cx("absolute -left-[26px] top-1 size-2.5 rounded-full ring-4 ring-[#171513]", index === 0 ? "bg-accent" : "bg-white/30")} />
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={entry.status} />
                    <span className="text-xs text-ink-3">{dateTime(entry.at)}{entry.by && ` · ${entry.by}`}</span>
                  </div>
                  {entry.note && <p className="mt-1 text-sm text-ink-2">{entry.note}</p>}
                </li>
              ))}
            </ol>
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.12}>
            <CardHeader icon={NotebookPen} title="Internal notes" subtitle="Only visible to admins" actions={canWrite && notes === null && <Button size="sm" variant="ghost" onClick={() => setNotes(order.notes || "")}>{order.notes ? "Edit" : "Add note"}</Button>} className="mb-3" />
            {notes !== null ? (
              <div className="space-y-3">
                <Textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} autoFocus />
                <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setNotes(null)}>Cancel</Button><Button variant="primary" size="sm" onClick={saveNotes}>Save note</Button></div>
              </div>
            ) : <p className="whitespace-pre-wrap text-sm text-ink-2">{order.notes || <span className="text-ink-3">No notes.</span>}</p>}
          </GlassCard>
        </div>

        <div className="min-w-0 space-y-5">
          <GlassCard className="p-5 sm:p-6" delay={0.06}>
            <CardHeader icon={User} title="Customer" className="mb-4" actions={<Link to={`/customers/${order.customer}`}><Button size="sm" variant="ghost">Profile</Button></Link>} />
            <p className="font-medium text-ink">{order.customerSnapshot.name}</p>
            <a href={`mailto:${order.customerSnapshot.email}`} className="block text-sm text-ink-2 hover:text-accent-2">{order.customerSnapshot.email}</a>
            {order.customerSnapshot.phone && <a href={`tel:${order.customerSnapshot.phone}`} className="block text-sm text-ink-2 hover:text-accent-2">{order.customerSnapshot.phone}</a>}
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.08}>
            <CardHeader icon={MapPin} title="Delivery address" className="mb-4" />
            <address className="text-sm not-italic leading-relaxed text-ink-2">
              <span className="font-medium text-ink">{address.fullName}</span><br />
              {address.line1}<br />
              {address.line2 && <>{address.line2}<br /></>}
              {address.city}, {address.state} {address.postalCode}<br />
              {address.country}<br />
              {address.phone}
            </address>
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.1}>
            <CardHeader icon={CreditCard} title="Payment" className="mb-4" actions={canWrite && <Button size="sm" variant="ghost" onClick={() => setModal("payment")}>Update</Button>} />
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Method</dt><dd className="text-ink">{PAYMENT_METHOD_LABELS[order.payment.method] || titleCase(order.payment.method)}{order.testMode ? <span className="ml-1.5 rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-medium text-[#ffd27a]">TEST</span> : null}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Status</dt><dd><StatusBadge status={order.payment.status} /></dd></div>
              {order.payment.details?.vpa && <div className="flex justify-between gap-3"><dt className="text-ink-3">UPI ID</dt><dd className="truncate font-mono text-xs text-ink">{order.payment.details.vpa}</dd></div>}
              {order.payment.details?.bank && <div className="flex justify-between gap-3"><dt className="text-ink-3">Bank</dt><dd className="text-ink">{order.payment.details.bank}</dd></div>}
              {order.payment.details?.wallet && <div className="flex justify-between gap-3"><dt className="text-ink-3">Wallet</dt><dd className="text-ink">{titleCase(order.payment.details.wallet)}</dd></div>}
              {(order.payment.details?.cardNetwork || order.payment.details?.cardLast4) && (
                <div className="flex justify-between gap-3"><dt className="text-ink-3">Card</dt><dd className="font-mono text-xs text-ink">{[order.payment.details.cardNetwork, order.payment.details.cardType, order.payment.details.cardLast4 ? `•••• ${order.payment.details.cardLast4}` : ""].filter(Boolean).join(" ")}</dd></div>
              )}
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Payment ID</dt><dd className="truncate font-mono text-xs text-ink">{order.payment.transactionId || "—"}</dd></div>
              {order.payment.providerOrderId && <div className="flex justify-between gap-3"><dt className="text-ink-3">Razorpay Order</dt><dd className="truncate font-mono text-xs text-ink">{order.payment.providerOrderId}</dd></div>}
              {(order.payment.details?.upiTransactionId || order.payment.details?.rrn) && (
                <div className="flex justify-between gap-3"><dt className="text-ink-3">UTR / RRN</dt><dd className="truncate font-mono text-xs text-ink">{order.payment.details.upiTransactionId || order.payment.details.rrn}</dd></div>
              )}
              {typeof order.payment.details?.fee === "number" && (
                <div className="flex justify-between gap-3"><dt className="text-ink-3">Gateway fee</dt><dd className="text-ink tabular-nums">₹{order.payment.details.fee.toFixed(2)}{typeof order.payment.details.tax === "number" ? ` (incl. ₹${order.payment.details.tax.toFixed(2)} GST)` : ""}</dd></div>
              )}
              {order.payment.details?.email && order.payment.details.email !== order.customerSnapshot.email && (
                <div className="flex justify-between gap-3"><dt className="text-ink-3">Payer email</dt><dd className="truncate text-xs text-ink">{order.payment.details.email}</dd></div>
              )}
              {order.payment.details?.contact && (
                <div className="flex justify-between gap-3"><dt className="text-ink-3">Payer phone</dt><dd className="font-mono text-xs text-ink">{order.payment.details.contact}</dd></div>
              )}
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Paid at</dt><dd className="text-ink">{order.payment.paidAt ? dateTime(order.payment.paidAt) : "—"}</dd></div>
            </dl>
            {Array.isArray(order.payment.attempts) && order.payment.attempts.length > 0 && (
              <div className="mt-4 border-t border-white/[0.08] pt-3">
                <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-ink-3">Payment attempts</p>
                <ul className="space-y-2">
                  {order.payment.attempts.map((attempt) => (
                    <li key={attempt.paymentTransactionId} className="rounded-xl bg-white/[0.03] px-3 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-ink">#{attempt.attemptNo} · {titleCase(attempt.provider)}</span>
                        <StatusBadge status={attempt.status} />
                      </div>
                      {attempt.providerPaymentId && <p className="mt-1 truncate font-mono text-[11px] text-ink-3">{attempt.providerPaymentId}</p>}
                      {attempt.paymentDetails?.vpa && <p className="mt-0.5 text-[11px] text-ink-2">UPI: {attempt.paymentDetails.vpa}</p>}
                      {attempt.failureCode && <p className="mt-0.5 text-[11px] text-[#ff9292]">Failure: {attempt.failureCode}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.12}>
            <CardHeader icon={Truck} title="Shipping & tracking" className="mb-4" actions={canWrite && order.status !== "cancelled" && <Button size="sm" variant="ghost" onClick={() => setModal("shipping")}>Edit</Button>} />
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Courier</dt><dd className="text-ink">{order.shipping?.carrier || "—"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Tracking no.</dt><dd className="font-mono text-xs text-ink">{order.shipping?.trackingNumber || "—"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Shipped</dt><dd className="text-ink">{order.shipping?.shippedAt ? dateTime(order.shipping.shippedAt) : "—"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-3">Delivered</dt><dd className="text-ink">{order.shipping?.deliveredAt ? dateTime(order.shipping.deliveredAt) : "—"}</dd></div>
            </dl>
            {order.shipping?.trackingUrl && (
              <a href={order.shipping.trackingUrl} target="_blank" rel="noreferrer noopener" className="mt-4 inline-flex items-center gap-1.5 text-sm text-accent-2 hover:text-accent">
                Track shipment <ExternalLink className="size-3.5" />
              </a>
            )}
          </GlassCard>
        </div>
      </div>

      {target && <StatusModal order={order} target={target} onClose={() => setTarget(null)} onDone={onDone} />}
      {modal === "payment" && <PaymentModal order={order} onClose={() => setModal(null)} onDone={onDone} />}
      {modal === "shipping" && <ShippingModal order={order} onClose={() => setModal(null)} onDone={onDone} />}
    </div>
  );
}
