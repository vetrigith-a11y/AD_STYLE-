import { Pencil, Plus, TicketPercent, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, Modal } from "../components/ui/overlays.jsx";
import { Button, cx, EmptyState, ErrorState, Field, GlassCard, IconButton, Input, PageHeader, Pagination, SearchInput, Segmented, Select, Skeleton, StatusBadge, Toggle } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date, localDay, money, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { search: "", state: "", page: 1 };

const describe = (coupon) => (coupon.type === "percentage"
  ? `${coupon.value}% off${coupon.maxDiscount ? ` (up to ${money(coupon.maxDiscount)})` : ""}`
  : `${money(coupon.value)} off`);

function CouponModal({ coupon, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !coupon;
  const [form, setForm] = useState(() => ({
    code: coupon?.code || "",
    description: coupon?.description || "",
    type: coupon?.type || "percentage",
    value: coupon?.value ?? "",
    minOrderAmount: coupon?.minOrderAmount ?? 0,
    maxDiscount: coupon?.maxDiscount ?? 0,
    startsAt: coupon ? localDay(coupon.startsAt) : localDay(),
    expiresAt: coupon ? localDay(coupon.expiresAt) : localDay(Date.now() + 30 * 86400000),
    usageLimit: coupon?.usageLimit ?? 0,
    active: coupon?.active ?? true,
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(form.code.trim())) next.code = "Use 3–32 letters, numbers, dashes or underscores.";
    if (!(Number(form.value) > 0)) next.value = "Enter a discount above 0.";
    if (form.type === "percentage" && Number(form.value) > 100) next.value = "A percentage cannot exceed 100.";
    if (form.expiresAt < form.startsAt) next.expiresAt = "The expiry must be on or after the start date.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const body = {
        code: form.code.trim().toUpperCase(),
        description: form.description.trim(),
        type: form.type,
        value: Number(form.value),
        minOrderAmount: Number(form.minOrderAmount) || 0,
        maxDiscount: form.type === "percentage" ? Number(form.maxDiscount) || 0 : 0,
        startsAt: new Date(`${form.startsAt}T00:00:00`).toISOString(),
        expiresAt: new Date(`${form.expiresAt}T23:59:59`).toISOString(),
        usageLimit: Number(form.usageLimit) || 0,
        active: form.active,
      };
      await (isNew ? api.post("/coupons", body) : api.put(`/coupons/${coupon._id}`, body));
      toast.success(isNew ? `Coupon ${body.code} created.` : "Coupon updated.");
      onSaved();
      onClose();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? "Create coupon" : `Edit ${coupon.code}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="coupon-form" loading={saving}>{isNew ? "Create coupon" : "Save"}</Button></>}>
      <form id="coupon-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Code" required error={errors.code} hint={coupon?.usedCount ? "Used coupons keep their code." : undefined}>
          <Input value={form.code} onChange={(event) => set({ code: event.target.value.toUpperCase() })} className="font-mono tracking-wider" placeholder="WELCOME10" disabled={coupon?.usedCount > 0} maxLength={32} autoFocus />
        </Field>
        <Field label="Discount type">
          <Select value={form.type} onChange={(event) => set({ type: event.target.value })}>
            <option value="percentage">Percentage (%)</option>
            <option value="fixed">Fixed amount (₹)</option>
          </Select>
        </Field>
        <Field label={form.type === "percentage" ? "Discount (%)" : "Discount (₹)"} required error={errors.value}><Input type="number" min="0" value={form.value} onChange={(event) => set({ value: event.target.value })} /></Field>
        {form.type === "percentage" ? (
          <Field label="Maximum discount (₹)" hint="0 means no cap." error={errors.maxDiscount}><Input type="number" min="0" value={form.maxDiscount} onChange={(event) => set({ maxDiscount: event.target.value })} /></Field>
        ) : <div className="hidden sm:block" />}
        <Field label="Minimum order (₹)" hint="0 means no minimum." error={errors.minOrderAmount}><Input type="number" min="0" value={form.minOrderAmount} onChange={(event) => set({ minOrderAmount: event.target.value })} /></Field>
        <Field label="Usage limit" hint="Total uses across all customers. 0 means unlimited." error={errors.usageLimit}><Input type="number" min="0" value={form.usageLimit} onChange={(event) => set({ usageLimit: event.target.value })} /></Field>
        <Field label="Starts" error={errors.startsAt}><Input type="date" value={form.startsAt} onChange={(event) => set({ startsAt: event.target.value })} /></Field>
        <Field label="Expires" error={errors.expiresAt}><Input type="date" value={form.expiresAt} min={form.startsAt} onChange={(event) => set({ expiresAt: event.target.value })} /></Field>
        <Field label="Description (internal)" className="sm:col-span-2"><Input value={form.description} onChange={(event) => set({ description: event.target.value })} placeholder="e.g. Diwali sale for newsletter subscribers" maxLength={300} /></Field>
        <div className="sm:col-span-2"><Toggle checked={form.active} onChange={(active) => set({ active })} label="Active" description="Inactive coupons cannot be redeemed." /></div>
      </form>
    </Modal>
  );
}

export default function Coupons() {
  const { can } = useAuth();
  const toast = useToast();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const { data, error, reload, setData } = useApi("/coupons", { ...filters, limit: 12 });
  const [editing, setEditing] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const canWrite = can("marketing:write");

  const toggle = async (coupon) => {
    try {
      const result = await api.patch(`/coupons/${coupon._id}/active`, { active: !coupon.active });
      setData((current) => ({ ...current, items: current.items.map((item) => (item._id === coupon._id ? result.coupon : item)) }));
    } catch (err) {
      toast.error(err);
    }
  };

  const remove = async () => {
    try {
      await api.del(`/coupons/${toDelete._id}`);
      toast.success(`Coupon ${toDelete.code} deleted.`);
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  return (
    <div>
      <PageHeader title="Coupons & Offers" subtitle="Discount codes customers can apply at checkout." actions={canWrite && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Create coupon</Button>} />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <SearchInput value={searchText} onChange={setSearchText} placeholder="Search codes…" className="w-full sm:w-64" />
        <Segmented size="sm" layoutId="coupon-state" value={filters.state} onChange={(state) => setFilters({ state })} options={[{ value: "", label: "All" }, { value: "live", label: "Live" }, { value: "scheduled", label: "Scheduled" }, { value: "expired", label: "Expired" }, { value: "inactive", label: "Inactive" }]} />
      </div>
      {error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-52 rounded-3xl" />)}</div>
      ) : data.items.length === 0 ? (
        <GlassCard><EmptyState icon={TicketPercent} title={filters.search || filters.state ? "No coupons match" : "No coupons yet"} description="Create percentage or fixed-amount codes with minimum orders, caps, dates and usage limits." action={canWrite && !filters.state && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Create coupon</Button>} /></GlassCard>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {data.items.map((coupon, index) => (
              <GlassCard key={coupon._id} hover delay={Math.min(index * 0.03, 0.3)} className="overflow-hidden">
                <div className="relative border-b border-dashed border-white/15 p-5">
                  <span className="absolute -bottom-3 -left-3 size-6 rounded-full bg-[#0c0b0a]" />
                  <span className="absolute -bottom-3 -right-3 size-6 rounded-full bg-[#0c0b0a]" />
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xl font-semibold tracking-widest text-gradient">{coupon.code}</p>
                      <p className="mt-1 text-sm text-ink">{describe(coupon)}</p>
                      {coupon.description && <p className="mt-0.5 truncate text-xs text-ink-3">{coupon.description}</p>}
                    </div>
                    <StatusBadge status={coupon.state} />
                  </div>
                </div>
                <div className="space-y-3 p-5 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div><p className="text-ink-3">Minimum order</p><p className="mt-0.5 text-sm text-ink">{coupon.minOrderAmount ? money(coupon.minOrderAmount) : "None"}</p></div>
                    <div><p className="text-ink-3">Valid</p><p className="mt-0.5 text-sm text-ink">{date(coupon.startsAt)} – {date(coupon.expiresAt)}</p></div>
                  </div>
                  <div>
                    <div className="mb-1 flex justify-between text-ink-3"><span>Used</span><span className="text-ink">{num(coupon.usedCount)}{coupon.usageLimit ? ` / ${num(coupon.usageLimit)}` : " · unlimited"}</span></div>
                    {coupon.usageLimit > 0 && (
                      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                        <div className={cx("h-full rounded-full", coupon.usedCount >= coupon.usageLimit ? "bg-warn" : "bg-gradient-to-r from-[#ffb15c] to-[#ff6514]")} style={{ width: `${Math.min(100, (coupon.usedCount / coupon.usageLimit) * 100)}%` }} />
                      </div>
                    )}
                  </div>
                  {canWrite && (
                    <div className="flex items-center justify-between border-t border-white/[0.07] pt-3">
                      <Toggle checked={coupon.active} onChange={() => toggle(coupon)} label="Active" />
                      <div className="flex gap-1">
                        <IconButton icon={Pencil} label={`Edit ${coupon.code}`} onClick={() => setEditing(coupon)} className="size-9" />
                        <IconButton icon={Trash2} label={`Delete ${coupon.code}`} onClick={() => setToDelete(coupon)} className="size-9 hover:bg-bad/15 hover:text-[#ff8b8b]" />
                      </div>
                    </div>
                  )}
                </div>
              </GlassCard>
            ))}
          </div>
          <Pagination {...data} onChange={(page) => setFilters({ page })} />
        </>
      )}
      {editing && <CouponModal coupon={editing._id ? editing : null} onClose={() => setEditing(null)} onSaved={reload} />}
      <ConfirmDialog open={Boolean(toDelete)} onClose={() => setToDelete(null)} onConfirm={remove} title="Delete coupon?" message={`${toDelete?.code} will be deleted. Coupons that orders have used are kept for their records; deactivate those instead.`} />
    </div>
  );
}
