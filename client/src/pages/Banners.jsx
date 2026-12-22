import { ArrowDown, ArrowUp, Eye, Image as ImageIcon, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import { ConfirmDialog, Modal } from "../components/ui/overlays.jsx";
import { Badge, Button, EmptyState, ErrorState, Field, GlassCard, IconButton, Input, PageHeader, Skeleton, Textarea, Thumb, Toggle } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

/** How the banner renders as a storefront hero. */
function BannerPreview({ banner }) {
  return (
    <div className="relative aspect-[21/9] min-h-52 overflow-hidden rounded-2xl bg-[#1a1714] ring-1 ring-white/10">
      {banner.image ? <img src={banner.image} alt="" className="absolute inset-0 size-full object-cover" /> : <div className="absolute inset-0 grid place-items-center text-xs text-ink-3">Upload an image to preview</div>}
      <div className="absolute inset-0 bg-gradient-to-r from-black/75 via-black/35 to-transparent" />
      <div className="relative flex h-full max-w-[65%] flex-col justify-center gap-2 p-5 sm:p-8">
        <p className="font-display text-xl leading-tight font-semibold text-white sm:text-3xl">{banner.title || "Banner title"}</p>
        {banner.description && <p className="line-clamp-3 text-xs text-white/80 sm:text-sm">{banner.description}</p>}
        {banner.buttonText && <span className="mt-2 inline-flex w-fit rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-black sm:text-sm">{banner.buttonText}</span>}
      </div>
    </div>
  );
}

function BannerModal({ banner, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !banner;
  const [form, setForm] = useState({ title: banner?.title || "", description: banner?.description || "", image: banner?.image || "", buttonText: banner?.buttonText || "", link: banner?.link || "", active: banner?.active ?? false });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event) => {
    event.preventDefault();
    const next = {};
    if (form.title.trim().length < 2) next.title = "Enter a title.";
    if (!form.image) next.image = "Upload a banner image.";
    if (form.buttonText.trim() && !form.link.trim()) next.link = "A button needs a destination link.";
    if (form.link.trim() && !/^(https?:\/\/|\/)/.test(form.link.trim())) next.link = "Use a path like /collections/shirts or a full https:// link.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const body = { title: form.title.trim(), description: form.description.trim(), image: form.image, buttonText: form.buttonText.trim(), link: form.link.trim(), active: form.active };
      await (isNew ? api.post("/banners", body) : api.put(`/banners/${banner._id}`, body));
      toast.success(form.active ? "Banner saved and live on the homepage." : "Banner saved as inactive.");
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
    <Modal open onClose={onClose} size="lg" title={isNew ? "Add banner" : "Edit banner"} subtitle="The preview updates as you type." footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="banner-form" loading={saving}>{form.active ? "Save & publish" : "Save"}</Button></>}>
      <form id="banner-form" onSubmit={submit} className="space-y-5" noValidate>
        <BannerPreview banner={form} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Banner image" required error={errors.image} hint="Wide images work best (about 2100 × 900)." className="sm:col-span-2">
            <ImageUploader multiple={false} value={form.image ? [form.image] : []} onChange={(urls) => set({ image: urls[0] || "" })} aspect="aspect-[21/9]" label="Upload banner image" />
          </Field>
          <Field label="Title" required error={errors.title}><Input value={form.title} onChange={(event) => set({ title: event.target.value })} maxLength={120} /></Field>
          <Field label="Button text"><Input value={form.buttonText} onChange={(event) => set({ buttonText: event.target.value })} placeholder="Shop now" maxLength={40} /></Field>
          <Field label="Description" className="sm:col-span-2"><Textarea rows={2} value={form.description} onChange={(event) => set({ description: event.target.value })} maxLength={400} /></Field>
          <Field label="Destination link" error={errors.link} className="sm:col-span-2"><Input value={form.link} onChange={(event) => set({ link: event.target.value })} placeholder="/#shirts or https://…" maxLength={500} /></Field>
          <div className="sm:col-span-2"><Toggle checked={form.active} onChange={(active) => set({ active })} label="Active" description="Active banners are shown on the storefront homepage, in display order." /></div>
        </div>
      </form>
    </Modal>
  );
}

export default function Banners() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload, setData } = useApi("/banners");
  const [editing, setEditing] = useState(null);
  const [previewing, setPreviewing] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const canWrite = can("marketing:write");
  const sqlUnavailable = error?.status === 503;
  const banners = data?.banners || [];

  const move = async (index, delta) => {
    const next = [...banners];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    setData({ banners: next });
    try {
      const result = await api.put("/banners/order", { ids: next.map((banner) => banner._id) });
      setData(result);
    } catch (err) {
      toast.error(err);
      reload();
    }
  };

  const toggle = async (banner) => {
    try {
      const result = await api.patch(`/banners/${banner._id}/active`, { active: !banner.active });
      setData({ banners: banners.map((entry) => (entry._id === banner._id ? result.banner : entry)) });
      toast.success(result.banner.active ? "Banner is live." : "Banner hidden.");
    } catch (err) {
      toast.error(err);
    }
  };

  const remove = async () => {
    try {
      await api.del(`/banners/${toDelete._id}`);
      toast.success("Banner deleted.");
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  return (
    <div>
      <PageHeader title="Banners" subtitle="Homepage hero banners, shown on the storefront in this order." actions={canWrite && !sqlUnavailable && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Add banner</Button>} />
      {sqlUnavailable ? (
        <GlassCard><EmptyState icon={ImageIcon} title="Banners SQL setup pending" description="The SQL banner repository is not enabled yet. Once StoreBanners permissions are granted on AD_STYLE_WEBSITE, homepage banners can be managed here." action={<Button size="sm" onClick={reload}>Check again</Button>} /></GlassCard>
      ) : error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? (
        <div className="space-y-4">{[1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-3xl" />)}</div>
      ) : banners.length === 0 ? (
        <GlassCard><EmptyState icon={ImageIcon} title="No banners yet" description="Upload a homepage banner with a title, description and button link. Preview it before publishing." action={canWrite && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Add banner</Button>} /></GlassCard>
      ) : (
        <div className="space-y-4">
          {banners.map((banner, index) => (
            <GlassCard key={banner._id} delay={Math.min(index * 0.04, 0.3)} className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
              <Thumb src={banner.image} className="aspect-[21/9] w-full rounded-2xl sm:w-64" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-ink-3">#{index + 1}</span>
                  <p className="truncate font-semibold text-ink">{banner.title}</p>
                  <Badge tone={banner.active ? "ok" : "neutral"} dot>{banner.active ? "Live" : "Inactive"}</Badge>
                </div>
                {banner.description && <p className="mt-1 line-clamp-2 text-sm text-ink-2">{banner.description}</p>}
                {banner.buttonText && <p className="mt-1 text-xs text-ink-3">Button “{banner.buttonText}” → <span className="font-mono">{banner.link}</span></p>}
              </div>
              <div className="flex flex-wrap items-center gap-1 sm:flex-nowrap">
                {canWrite && <Toggle checked={banner.active} onChange={() => toggle(banner)} />}
                <IconButton icon={Eye} label="Preview" onClick={() => setPreviewing(banner)} className="size-9" />
                {canWrite && (
                  <>
                    <IconButton icon={ArrowUp} label="Move up" disabled={index === 0} onClick={() => move(index, -1)} className="size-9" />
                    <IconButton icon={ArrowDown} label="Move down" disabled={index === banners.length - 1} onClick={() => move(index, 1)} className="size-9" />
                    <IconButton icon={Pencil} label="Edit banner" onClick={() => setEditing(banner)} className="size-9" />
                    <IconButton icon={Trash2} label="Delete banner" onClick={() => setToDelete(banner)} className="size-9 hover:bg-bad/15 hover:text-[#ff8b8b]" />
                  </>
                )}
              </div>
            </GlassCard>
          ))}
        </div>
      )}
      {editing && <BannerModal banner={editing._id ? editing : null} onClose={() => setEditing(null)} onSaved={reload} />}
      <Modal open={Boolean(previewing)} onClose={() => setPreviewing(null)} size="xl" title="Banner preview" subtitle={previewing?.active ? "Live on the homepage" : "Not published"}>
        {previewing && <BannerPreview banner={previewing} />}
      </Modal>
      <ConfirmDialog open={Boolean(toDelete)} onClose={() => setToDelete(null)} onConfirm={remove} title="Delete banner?" message={`“${toDelete?.title}” will be removed from the homepage. This cannot be undone.`} />
    </div>
  );
}
