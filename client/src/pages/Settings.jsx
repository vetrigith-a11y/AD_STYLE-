import { Bell, KeyRound, LogOut, Palette, Plus, Store, User, UsersRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar } from "../components/layout/Sidebar.jsx";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import { Modal } from "../components/ui/overlays.jsx";
import { Badge, Button, CardHeader, ErrorState, Field, GlassCard, Input, PageHeader, Segmented, Select, Skeleton, Table, Td, Textarea, Th, Toggle, Tr } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { dateTime, titleCase } from "../lib/format.js";
import { useApi, useUrlFilters } from "../lib/hooks.js";
import { useStore } from "../lib/store.jsx";
import { useToast } from "../lib/toast.jsx";

function StoreSettings({ appearance = false }) {
  const { can } = useAuth();
  const toast = useToast();
  const { settings, setSettings } = useStore();
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const readOnly = !can("settings:write");

  useEffect(() => {
    if (settings && !form) setForm({ ...settings });
  }, [settings, form]);

  if (!form) return <Skeleton className="h-96" />;
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const body = {
        storeName: form.storeName.trim(), tagline: form.tagline.trim(), logo: form.logo, email: form.email.trim(), phone: form.phone.trim(),
        whatsapp: form.whatsapp.trim(), address: form.address.trim(), gstin: form.gstin.trim(), shippingFee: Number(form.shippingFee) || 0,
        freeShippingThreshold: Number(form.freeShippingThreshold) || 0, defaultLowStockThreshold: Number(form.defaultLowStockThreshold) || 0,
        sigmaLowStockThreshold: form.sigmaLowStockThreshold === "" || form.sigmaLowStockThreshold == null ? 5 : Number(form.sigmaLowStockThreshold),
        sigmaPricesEnabled: Boolean(form.sigmaPricesEnabled),
        invoiceFooter: form.invoiceFooter.trim(), dashboardBackground: form.dashboardBackground,
      };
      const result = await api.put("/settings", body);
      setSettings(result.settings);
      setErrors({});
      toast.success("Settings saved.");
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const footer = !readOnly && <div className="mt-6 flex justify-end"><Button type="submit" variant="primary" loading={saving}>Save settings</Button></div>;

  if (appearance) {
    return (
      <form onSubmit={save}>
        <GlassCard className="p-5 sm:p-6">
          <CardHeader icon={Palette} title="Dashboard background" subtitle="A photo shown behind the glass panels, dimmed and blurred. Leave empty for the built-in interior." className="mb-5" />
          <fieldset disabled={readOnly} className="max-w-2xl">
            <ImageUploader multiple={false} value={form.dashboardBackground ? [form.dashboardBackground] : []} onChange={(urls) => set({ dashboardBackground: urls[0] || "" })} aspect="aspect-video" label="Upload background photo" />
          </fieldset>
          {footer}
        </GlassCard>
      </form>
    );
  }

  return (
    <form onSubmit={save} noValidate>
      {readOnly && <p className="mb-5 rounded-2xl bg-info/10 px-4 py-3 text-sm text-[#9cc4ff] ring-1 ring-info/25">Only the store owner can change store settings.</p>}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-5 xl:grid-cols-3">
        <GlassCard className="p-5 sm:p-6 xl:col-span-2">
          <CardHeader icon={Store} title="Store information" subtitle="Shown on invoices and the storefront" className="mb-5" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Store name" error={errors.storeName}><Input value={form.storeName} onChange={(event) => set({ storeName: event.target.value })} maxLength={80} /></Field>
            <Field label="Tagline"><Input value={form.tagline} onChange={(event) => set({ tagline: event.target.value })} maxLength={120} /></Field>
            <Field label="Contact email" error={errors.email}><Input type="email" value={form.email} onChange={(event) => set({ email: event.target.value })} maxLength={160} /></Field>
            <Field label="Phone"><Input type="tel" value={form.phone} onChange={(event) => set({ phone: event.target.value })} maxLength={20} /></Field>
            <Field label="WhatsApp"><Input type="tel" value={form.whatsapp} onChange={(event) => set({ whatsapp: event.target.value })} maxLength={20} /></Field>
            <Field label="GSTIN" error={errors.gstin}><Input value={form.gstin} onChange={(event) => set({ gstin: event.target.value.toUpperCase() })} maxLength={15} className="font-mono" /></Field>
            <Field label="Address" className="sm:col-span-2"><Textarea rows={3} value={form.address} onChange={(event) => set({ address: event.target.value })} maxLength={400} /></Field>
            <Field label="Invoice footer" className="sm:col-span-2"><Input value={form.invoiceFooter} onChange={(event) => set({ invoiceFooter: event.target.value })} maxLength={300} /></Field>
          </div>
        </GlassCard>
        <div className="min-w-0 space-y-5">
          <GlassCard className="p-5 sm:p-6">
            <CardHeader icon={Store} title="Store logo" className="mb-4" />
            <ImageUploader multiple={false} value={form.logo ? [form.logo] : []} onChange={(urls) => set({ logo: urls[0] || "" })} label="Upload logo" />
          </GlassCard>
          <GlassCard className="p-5 sm:p-6">
            <CardHeader title="Shipping & stock" className="mb-4" />
            <div className="space-y-4">
              <Field label="Shipping fee (₹)" error={errors.shippingFee}><Input type="number" min="0" value={form.shippingFee} onChange={(event) => set({ shippingFee: event.target.value })} /></Field>
              <Field label="Free shipping from (₹)" hint="0 means always charge the shipping fee." error={errors.freeShippingThreshold}><Input type="number" min="0" value={form.freeShippingThreshold} onChange={(event) => set({ freeShippingThreshold: event.target.value })} /></Field>
              <Field label="Default low-stock threshold" hint="Used for new products." error={errors.defaultLowStockThreshold}><Input type="number" min="0" value={form.defaultLowStockThreshold} onChange={(event) => set({ defaultLowStockThreshold: event.target.value })} /></Field>
              <Field label="Sigma low-stock threshold" hint="Sigma products with 1 to this many units count as low stock. Sigma's own reorder levels are not set." error={errors.sigmaLowStockThreshold}><Input type="number" min="0" value={form.sigmaLowStockThreshold ?? 5} onChange={(event) => set({ sigmaLowStockThreshold: event.target.value })} /></Field>
              <div className="rounded-2xl bg-warn/[0.07] p-3 ring-1 ring-warn/20">
                <Toggle checked={Boolean(form.sigmaPricesEnabled)} onChange={(value) => set({ sigmaPricesEnabled: value })}
                  label="Show Sigma prices on the website"
                  description="Only turn this on after checking in Sigma's product screen that OtherInfo3 is the MRP and OtherInfo5 is the selling price. Purchase cost is never shown." />
              </div>
            </div>
          </GlassCard>
        </div>
      </fieldset>
      {footer}
    </form>
  );
}

function Profile() {
  const { user, setUser } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState({ name: user.name, username: user.username || "", email: user.email || "", avatar: user.avatar || "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await api.put("/auth/profile", { name: form.name.trim(), username: form.username.trim(), email: form.email.trim(), avatar: form.avatar });
      setUser(result.user);
      setErrors({});
      toast.success("Profile updated.");
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={save}>
      <GlassCard className="max-w-3xl p-5 sm:p-6">
        <CardHeader icon={User} title="Admin profile" subtitle={`${titleCase(user.role)} · last sign-in ${dateTime(user.lastLoginAt)}`} className="mb-5" />
        <div className="grid gap-5 sm:grid-cols-[160px_1fr]">
          <div>
            <p className="mb-1.5 text-xs font-medium text-ink-2">Photo</p>
            {form.avatar ? (
              <ImageUploader multiple={false} value={[form.avatar]} onChange={(urls) => setForm({ ...form, avatar: urls[0] || "" })} />
            ) : (
              <div className="space-y-3">
                <Avatar user={user} size="size-20" />
                <ImageUploader multiple={false} value={[]} onChange={(urls) => setForm({ ...form, avatar: urls[0] || "" })} label="Upload photo" aspect="aspect-[4/3]" />
              </div>
            )}
          </div>
          <div className="space-y-4">
            <Field label="Name" error={errors.name}><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={80} /></Field>
            <Field label="Username" error={errors.username} hint="Used to sign in (not case-sensitive)."><Input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} autoCapitalize="none" maxLength={40} /></Field>
            <Field label="Email" error={errors.email} hint="Optional. You can also sign in with it."><Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} maxLength={160} /></Field>
            <div className="flex justify-end"><Button type="submit" variant="primary" loading={saving}>Save profile</Button></div>
          </div>
        </div>
      </GlassCard>
    </form>
  );
}

function Security() {
  const toast = useToast();
  const { logout, passwordHint } = useAuth();
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const save = async (event) => {
    event.preventDefault();
    const next = {};
    if (!form.currentPassword) next.currentPassword = "Enter your current password.";
    if (!form.newPassword) next.newPassword = "Enter a new password."; // the server applies the store's password policy
    if (form.newPassword !== form.confirm) next.confirm = "The passwords do not match.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      await api.put("/auth/password", { currentPassword: form.currentPassword, newPassword: form.newPassword });
      setForm({ currentPassword: "", newPassword: "", confirm: "" });
      toast.success("Password changed. Other devices have been signed out.");
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="grid max-w-4xl gap-5 lg:grid-cols-2">
      <form onSubmit={save}>
        <GlassCard className="p-5 sm:p-6">
          <CardHeader icon={KeyRound} title="Change password" subtitle="Changing it signs out every other session." className="mb-5" />
          <div className="space-y-4">
            <Field label="Current password" error={errors.currentPassword}><Input type="password" autoComplete="current-password" value={form.currentPassword} onChange={(event) => setForm({ ...form, currentPassword: event.target.value })} /></Field>
            <Field label="New password" error={errors.newPassword} hint={passwordHint}><Input type="password" autoComplete="new-password" value={form.newPassword} onChange={(event) => setForm({ ...form, newPassword: event.target.value })} /></Field>
            <Field label="Repeat new password" error={errors.confirm}><Input type="password" autoComplete="new-password" value={form.confirm} onChange={(event) => setForm({ ...form, confirm: event.target.value })} /></Field>
            <div className="flex justify-end"><Button type="submit" variant="primary" loading={saving}>Change password</Button></div>
          </div>
        </GlassCard>
      </form>
      <GlassCard className="h-fit p-5 sm:p-6">
        <CardHeader icon={LogOut} title="Log out" subtitle="End your session on this device." className="mb-5" />
        <Button variant="danger" icon={LogOut} onClick={logout}>Log out</Button>
      </GlassCard>
    </div>
  );
}

function Notifications() {
  const { user, setUser } = useAuth();
  const toast = useToast();
  const [prefs, setPrefs] = useState(user.notificationPrefs || { newOrders: true, lowStock: true, reviews: true });
  const update = async (patch) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      const result = await api.put("/auth/notification-prefs", next);
      setUser(result.user);
      toast.success("Notification preferences saved.");
    } catch (err) {
      setPrefs(prefs);
      toast.error(err);
    }
  };
  return (
    <GlassCard className="max-w-2xl p-5 sm:p-6">
      <CardHeader icon={Bell} title="Notification preferences" subtitle="Choose what appears in your notification bell." className="mb-6" />
      <div className="space-y-5">
        <Toggle checked={prefs.newOrders} onChange={(value) => update({ newOrders: value })} label="New orders" description="When a customer places an order or one is created." />
        <Toggle checked={prefs.lowStock} onChange={(value) => update({ lowStock: value })} label="Low and out-of-stock alerts" description="When a variant drops to its threshold or sells out." />
        <Toggle checked={prefs.reviews} onChange={(value) => update({ reviews: value })} label="New reviews" description="When a customer submits a review for moderation." />
      </div>
    </GlassCard>
  );
}

function Team() {
  const { user, passwordHint } = useAuth();
  const toast = useToast();
  const { data, error, reload, setData } = useApi("/users");
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", username: "", email: "", role: "staff", password: "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  const create = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await api.post("/users", { ...form, name: form.name.trim(), username: form.username.trim(), email: form.email.trim() });
      toast.success(`${form.name} can now sign in.`);
      setAdding(false);
      setForm({ name: "", username: "", email: "", role: "staff", password: "" });
      reload();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const patch = async (member, body) => {
    try {
      const result = await api.patch(`/users/${member.id}`, body);
      setData((current) => ({ users: current.users.map((entry) => (entry.id === member.id ? result.user : entry)) }));
      toast.success("Team member updated.");
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <GlassCard className="p-5 sm:p-6">
      <CardHeader icon={UsersRound} title="Admin team" subtitle="Owners manage everything. Managers run the catalogue, orders and marketing. Staff handle orders, stock and reviews." className="mb-5" actions={<Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add admin</Button>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-40" /> : (
        <Table minWidth={640}>
          <thead><tr><Th>Admin</Th><Th>Role</Th><Th>Last sign-in</Th><Th>Access</Th></tr></thead>
          <tbody>
            {data.users.map((member) => {
              const self = member.id === user.id;
              return (
                <Tr key={member.id}>
                  <Td>
                    <div className="flex items-center gap-3">
                      <Avatar user={member} />
                      <div><p className="font-medium text-ink">{member.name} {self && <Badge tone="accent">You</Badge>}</p><p className="text-xs text-ink-3">{[member.username && `@${member.username}`, member.email].filter(Boolean).join(" · ")}</p></div>
                    </div>
                  </Td>
                  <Td>
                    <Select value={member.role} disabled={self} onChange={(event) => patch(member, { role: event.target.value })} className="w-36" aria-label={`Role of ${member.name}`}>
                      <option value="owner">Owner</option>
                      <option value="manager">Manager</option>
                      <option value="staff">Staff</option>
                    </Select>
                  </Td>
                  <Td className="text-xs">{member.lastLoginAt ? dateTime(member.lastLoginAt) : "Never"}</Td>
                  <Td><Toggle checked={member.active} disabled={self} onChange={(active) => patch(member, { active })} label={member.active ? "Active" : "Disabled"} /></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} size="sm" title="Add admin" footer={<><Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button><Button variant="primary" type="submit" form="team-form" loading={saving}>Add admin</Button></>}>
        <form id="team-form" onSubmit={create} className="space-y-4" noValidate>
          <Field label="Name" error={errors.name}><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={80} autoFocus /></Field>
          <Field label="Username" error={errors.username} hint="They sign in with this."><Input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} autoCapitalize="none" maxLength={40} /></Field>
          <Field label="Email (optional)" error={errors.email}><Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} maxLength={160} /></Field>
          <Field label="Role">
            <Select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
              <option value="staff">Staff</option>
              <option value="manager">Manager</option>
              <option value="owner">Owner</option>
            </Select>
          </Field>
          <Field label="Temporary password" error={errors.password} hint={`${passwordHint || ""} Share it privately; they can change it in Settings.`}><Input type="password" autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} /></Field>
        </form>
      </Modal>
    </GlassCard>
  );
}

export default function Settings() {
  const { can } = useAuth();
  const [filters, setFilters] = useUrlFilters({ tab: "store" });
  const tabs = [
    { value: "store", label: "Store" },
    { value: "profile", label: "Profile" },
    { value: "security", label: "Security" },
    { value: "notifications", label: "Notifications" },
    { value: "appearance", label: "Appearance" },
    ...(can("users:manage") ? [{ value: "team", label: "Team" }] : []),
  ];
  const tab = tabs.some((entry) => entry.value === filters.tab) ? filters.tab : "store";
  return (
    <div>
      <PageHeader title="Settings" subtitle="Store details, your profile and security." />
      <div className="mb-5"><Segmented layoutId="settings-tab" value={tab} onChange={(value) => setFilters({ tab: value })} options={tabs} /></div>
      {tab === "store" && <StoreSettings />}
      {tab === "appearance" && <StoreSettings appearance />}
      {tab === "profile" && <Profile />}
      {tab === "security" && <Security />}
      {tab === "notifications" && <Notifications />}
      {tab === "team" && <Team />}
    </div>
  );
}
