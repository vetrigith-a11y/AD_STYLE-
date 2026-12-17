import { ArrowLeft, CreditCard, MapPin, Package, Plus, ShoppingCart, Trash2, User } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, CardHeader, EmptyState, Field, GlassCard, IconButton, Input, PageHeader, Select, Skeleton, Textarea, Thumb } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { PAYMENT_METHODS } from "../lib/constants.js";
import { money, PAYMENT_METHOD_LABELS } from "../lib/format.js";
import { useApi, useDebounced } from "../lib/hooks.js";
import { useStore } from "../lib/store.jsx";
import { useToast } from "../lib/toast.jsx";

const emptyAddress = { fullName: "", phone: "", line1: "", line2: "", city: "", state: "", postalCode: "", country: "India" };

export default function NewOrder() {
  const navigate = useNavigate();
  const toast = useToast();
  const { settings } = useStore();
  const { data: optionData } = useApi("/products/options");
  const [customer, setCustomer] = useState({ name: "", email: "", phone: "" });
  const [customerQuery, setCustomerQuery] = useState("");
  const debouncedQuery = useDebounced(customerQuery.trim());
  const { data: customerMatches } = useApi(debouncedQuery.length >= 2 ? "/customers" : null, { search: debouncedQuery, limit: 5 });
  const [address, setAddress] = useState(emptyAddress);
  const [savedAddresses, setSavedAddresses] = useState([]);
  const [lines, setLines] = useState([]);
  const [picker, setPicker] = useState({ productId: "", variantId: "", quantity: 1 });
  const [payment, setPayment] = useState({ method: "cod", status: "pending", transactionId: "" });
  const [couponCode, setCouponCode] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  const sellable = useMemo(() => (optionData?.products || []).filter((product) => product.status === "published" && product.inventoryTracked), [optionData]);
  const notSellable = (optionData?.products || []).length - sellable.length;
  const chosenProduct = sellable.find((product) => product._id === picker.productId);
  const chosenVariant = chosenProduct?.variants.find((variant) => variant._id === picker.variantId);
  const reservedQty = (variantId) => lines.filter((line) => line.variantId === variantId).reduce((sum, line) => sum + line.quantity, 0);

  const pickCustomer = async (match) => {
    setCustomer({ name: match.name, email: match.email, phone: match.phone || "" });
    setCustomerQuery("");
    try {
      const detail = await api.get(`/customers/${match._id}`);
      setSavedAddresses(detail.customer.addresses || []);
      if (detail.customer.addresses?.[0]) setAddress({ ...emptyAddress, ...detail.customer.addresses[0] });
      else setAddress((current) => ({ ...current, fullName: match.name, phone: match.phone || "" }));
    } catch (err) {
      toast.error(err);
    }
  };

  const addLine = () => {
    if (!chosenProduct || !chosenVariant) return;
    const quantity = Math.max(1, Number(picker.quantity) || 1);
    const available = chosenVariant.stock - reservedQty(chosenVariant._id);
    if (quantity > available) {
      toast.error(available > 0 ? `Only ${available} left of this size/colour.` : "This size/colour is out of stock.");
      return;
    }
    setLines((current) => {
      const existing = current.find((line) => line.variantId === chosenVariant._id);
      if (existing) return current.map((line) => (line === existing ? { ...line, quantity: line.quantity + quantity } : line));
      return [...current, { productId: chosenProduct._id, variantId: chosenVariant._id, quantity, name: chosenProduct.name, image: chosenProduct.image, price: chosenProduct.price, label: `${chosenVariant.colorName} · ${chosenVariant.size}`, stock: chosenVariant.stock }];
    });
    setPicker({ productId: picker.productId, variantId: "", quantity: 1 });
  };

  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const shippingEstimate = settings ? (settings.freeShippingThreshold > 0 && subtotal >= settings.freeShippingThreshold ? 0 : settings.shippingFee) : 0;

  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (customer.name.trim().length < 2) next["customer.name"] = "Enter the customer's name.";
    if (!/^\S+@\S+\.\S+$/.test(customer.email.trim())) next["customer.email"] = "Enter a valid email.";
    for (const field of ["fullName", "phone", "line1", "city", "state", "postalCode"]) if (!address[field].trim()) next[`shippingAddress.${field}`] = "Required.";
    if (!lines.length) next.items = "Add at least one product.";
    setErrors(next);
    if (Object.keys(next).length) return toast.error("Please complete the highlighted fields.");
    setSaving(true);
    try {
      const result = await api.post("/orders", {
        customer: { name: customer.name.trim(), email: customer.email.trim(), phone: customer.phone.trim() },
        items: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, quantity: line.quantity })),
        shippingAddress: Object.fromEntries(Object.entries(address).map(([key, value]) => [key, value.trim()])),
        payment: { method: payment.method, status: payment.status, transactionId: payment.transactionId.trim() },
        couponCode: couponCode.trim(),
        notes: notes.trim(),
      });
      toast.success(`${result.order.orderNumber} created. Stock has been deducted.`);
      navigate(`/orders/${result.order._id}`, { replace: true });
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
    return undefined;
  };

  const addressField = (field, label, props = {}) => (
    <Field label={label} required={field !== "line2" && field !== "country"} error={errors[`shippingAddress.${field}`]} className={props.className}>
      <Input value={address[field]} onChange={(event) => setAddress({ ...address, [field]: event.target.value })} error={errors[`shippingAddress.${field}`]} maxLength={200} {...props.input} />
    </Field>
  );

  return (
    <form onSubmit={submit} noValidate>
      <PageHeader title="Create order" subtitle="For phone, WhatsApp or in-store orders. Prices come from the catalogue, and stock is checked and deducted." actions={<Link to="/orders"><Button variant="ghost" icon={ArrowLeft}>Orders</Button></Link>} />
      <div className="grid gap-5 xl:grid-cols-3">
        <div className="min-w-0 space-y-5 xl:col-span-2">
          <GlassCard className="p-5 sm:p-6">
            <CardHeader icon={Package} title="Products" subtitle="Only published products with stock set up can be sold." className="mb-4" />
            {!optionData ? <Skeleton className="h-24" /> : sellable.length === 0 ? (
              <EmptyState compact icon={Package} title="No sellable products" description={`${notSellable ? `${notSellable} product(s) are unpublished or have no stock set up. ` : ""}Publish a product and enter its stock first.`} action={<Link to="/products"><Button size="sm">Go to products</Button></Link>} />
            ) : (
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_90px_auto] sm:items-end">
                <Field label="Product">
                  <Select value={picker.productId} onChange={(event) => setPicker({ productId: event.target.value, variantId: "", quantity: 1 })}>
                    <option value="">Choose a product</option>
                    {sellable.map((product) => <option key={product._id} value={product._id}>{product.name} · {money(product.price)}</option>)}
                  </Select>
                </Field>
                <Field label="Colour & size">
                  <Select value={picker.variantId} onChange={(event) => setPicker({ ...picker, variantId: event.target.value })} disabled={!chosenProduct}>
                    <option value="">{chosenProduct ? "Choose a variant" : "Choose a product first"}</option>
                    {chosenProduct?.variants.map((variant) => {
                      const left = variant.stock - reservedQty(variant._id);
                      return <option key={variant._id} value={variant._id} disabled={left <= 0}>{variant.colorName} · {variant.size} — {left <= 0 ? "out of stock" : `${left} in stock`}</option>;
                    })}
                  </Select>
                </Field>
                <Field label="Qty">
                  <Input type="number" min="1" max="50" value={picker.quantity} onChange={(event) => setPicker({ ...picker, quantity: event.target.value })} />
                </Field>
                <Button icon={Plus} onClick={addLine} disabled={!chosenVariant}>Add</Button>
              </div>
            )}
            {errors.items && <p className="mt-3 text-xs text-[#ff8b8b]">{errors.items}</p>}
            {lines.length > 0 && (
              <ul className="mt-5 divide-y divide-white/[0.06] border-t border-white/[0.08]">
                {lines.map((line) => (
                  <li key={line.variantId} className="flex items-center gap-3 py-3">
                    <Thumb src={line.image} className="size-12 rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink">{line.name}</p>
                      <p className="text-xs text-ink-3">{line.label} · {money(line.price)} each</p>
                    </div>
                    <Input type="number" min="1" max={line.stock} value={line.quantity} onChange={(event) => setLines(lines.map((entry) => (entry === line ? { ...entry, quantity: Math.min(line.stock, Math.max(1, Number(event.target.value) || 1)) } : entry)))} className="w-20 text-center" aria-label={`Quantity of ${line.name}`} />
                    <p className="w-24 text-right font-semibold text-ink tabular-nums">{money(line.price * line.quantity)}</p>
                    <IconButton icon={Trash2} label={`Remove ${line.name}`} onClick={() => setLines(lines.filter((entry) => entry !== line))} className="size-9 hover:text-[#ff8b8b]" />
                  </li>
                ))}
              </ul>
            )}
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.05}>
            <CardHeader icon={User} title="Customer" subtitle="Search existing customers or enter a new one. Customers are matched by email." className="mb-4" />
            <div className="relative mb-4">
              <Input value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} placeholder="Search customers by name, email or phone…" />
              {customerQuery.trim().length >= 2 && customerMatches?.items?.length > 0 && (
                <div className="glass-strong absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl">
                  {customerMatches.items.map((match) => (
                    <button key={match._id} type="button" onClick={() => pickCustomer(match)} className="block w-full px-4 py-2.5 text-left text-sm hover:bg-white/[0.07]">
                      <span className="text-ink">{match.name}</span> <span className="text-ink-3">· {match.email}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Name" required error={errors["customer.name"]}><Input value={customer.name} onChange={(event) => setCustomer({ ...customer, name: event.target.value })} error={errors["customer.name"]} maxLength={120} /></Field>
              <Field label="Email" required error={errors["customer.email"]}><Input type="email" value={customer.email} onChange={(event) => setCustomer({ ...customer, email: event.target.value })} error={errors["customer.email"]} maxLength={160} /></Field>
              <Field label="Phone"><Input type="tel" value={customer.phone} onChange={(event) => setCustomer({ ...customer, phone: event.target.value })} maxLength={20} /></Field>
            </div>
          </GlassCard>

          <GlassCard className="p-5 sm:p-6" delay={0.08}>
            <CardHeader icon={MapPin} title="Delivery address" className="mb-4" actions={savedAddresses.length > 1 && (
              <Select className="w-56" onChange={(event) => event.target.value !== "" && setAddress({ ...emptyAddress, ...savedAddresses[Number(event.target.value)] })} defaultValue="">
                <option value="">Use a saved address…</option>
                {savedAddresses.map((saved, index) => <option key={index} value={index}>{saved.line1}, {saved.city}</option>)}
              </Select>
            )} />
            <div className="grid gap-4 sm:grid-cols-2">
              {addressField("fullName", "Recipient name")}
              {addressField("phone", "Phone", { input: { type: "tel" } })}
              {addressField("line1", "Address line 1", { className: "sm:col-span-2" })}
              {addressField("line2", "Address line 2", { className: "sm:col-span-2" })}
              {addressField("city", "City")}
              {addressField("state", "State")}
              {addressField("postalCode", "PIN code", { input: { inputMode: "numeric" } })}
              {addressField("country", "Country")}
            </div>
          </GlassCard>
        </div>

        <div className="min-w-0 space-y-5">
          <GlassCard className="p-5 sm:p-6" delay={0.06}>
            <CardHeader icon={CreditCard} title="Payment" className="mb-4" />
            <div className="space-y-4">
              <Field label="Method">
                <Select value={payment.method} onChange={(event) => setPayment({ ...payment, method: event.target.value })}>
                  {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{PAYMENT_METHOD_LABELS[method]}</option>)}
                </Select>
              </Field>
              <Field label="Payment status">
                <Select value={payment.status} onChange={(event) => setPayment({ ...payment, status: event.target.value })}>
                  <option value="pending">Pending</option>
                  <option value="paid">Paid</option>
                </Select>
              </Field>
              {payment.status === "paid" && <Field label="Transaction / reference ID"><Input value={payment.transactionId} onChange={(event) => setPayment({ ...payment, transactionId: event.target.value })} maxLength={120} /></Field>}
              <Field label="Coupon code" hint="Validated when the order is created."><Input value={couponCode} onChange={(event) => setCouponCode(event.target.value.toUpperCase())} className="font-mono" maxLength={32} /></Field>
              <Field label="Internal note"><Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} /></Field>
            </div>
          </GlassCard>

          <GlassCard className="p-5 sm:p-6 xl:sticky xl:top-6" delay={0.1}>
            <CardHeader icon={ShoppingCart} title="Summary" className="mb-4" />
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-ink-2">Subtotal</dt><dd className="text-ink">{money(subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-2">Shipping (estimate)</dt><dd className="text-ink">{lines.length ? (shippingEstimate ? money(shippingEstimate) : "Free") : "—"}</dd></div>
              <div className="flex justify-between border-t border-white/[0.08] pt-2"><dt className="font-semibold text-ink">Estimated total</dt><dd className="font-semibold text-gradient">{money(subtotal + (lines.length ? shippingEstimate : 0))}</dd></div>
            </dl>
            <p className="mt-2 text-[11px] text-ink-3">Coupon discounts and the final total are calculated by the server when the order is created.</p>
            <Button type="submit" variant="primary" size="lg" className="mt-5 w-full" loading={saving} disabled={!lines.length}>Create order</Button>
          </GlassCard>
        </div>
      </div>
    </form>
  );
}
