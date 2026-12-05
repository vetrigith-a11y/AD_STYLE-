import { Eye, EyeOff, Globe, Link2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Modal } from "../components/ui/overlays.jsx";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import {
  Badge, Button, CardHeader, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Segmented, Select, Skeleton,
  Table, Td, Textarea, Th, Thumb, Toggle, Tr, cx,
} from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { money, num } from "../lib/format.js";
import { useApi, useDebounced } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

export const WEBSITE_CATEGORIES = [
  { value: "shirts", label: "Shirts" },
  { value: "tshirts", label: "T-Shirts" },
  { value: "trousers", label: "Trousers" },
  { value: "jeans", label: "Jeans" },
  { value: "shoes", label: "Shoes" },
];
const CATEGORY_LABEL = Object.fromEntries(WEBSITE_CATEGORIES.map((c) => [c.value, c.label]));

/** "img/x.webp" and "models/x.glb" live in the website folder; the API serves them under /website-files for previews. */
export const previewSrc = (src) => (/^(img|models)\//.test(src || "") ? `/website-files/${src}` : src || "");

const blankColour = () => ({ name: "", hex: "#cccccc", rack: "", images: [] });

/** Form state from a product document. */
function formOf(p) {
  return {
    websiteCategory: p.websiteCategory || "",
    displayName: p.displayName || p.name || "",
    colour: p.colour || "",
    brand: p.brand || "",
    badge: p.badge || "",
    description: p.description || "",
    fabric: p.fabric || "",
    fit: p.fit || "",
    details: (p.details || []).map((d) => ({ ...d })),
    price: p.price ?? "",
    mrp: p.compareAtPrice || "",
    priceConfirmed: p.priceConfirmed === true,
    websiteSizes: (p.websiteSizes || []).map((s) => ({ size: s.size, stock: s.stock ?? "" })),
    colours: (p.colors || []).map((c) => ({ name: c.name, hex: c.hex, rack: c.rackImage || "", images: (c.images || []).map((i) => ({ src: i.src, label: i.label || "", fit: Boolean(i.fit) })) })),
    images: { card: p.images?.card || "", gallery: [...(p.images?.gallery || [])], railCutout: p.images?.railCutout || "", detail: p.images?.detail || "" },
    model3d: p.model3d?.glbUrl ? { glbUrl: p.model3d.glbUrl, kind: p.model3d.kind || "display", validated: Boolean(p.model3d.validated) } : null,
    websiteVisible: p.websiteVisible === true,
    featuredOnRail: p.featuredOnRail === true,
    railOrder: p.railOrder ?? 0,
  };
}

/** Request body for PATCH /products/:id/website. */
function bodyOf(f) {
  const number = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
  return {
    websiteCategory: f.websiteCategory || null,
    displayName: f.displayName,
    colour: f.colour,
    brand: f.brand,
    badge: f.badge,
    description: f.description,
    fabric: f.fabric,
    fit: f.fit,
    details: f.details.filter((d) => d.label.trim() && d.value.trim()),
    price: number(f.price),
    mrp: number(f.mrp),
    priceConfirmed: f.priceConfirmed,
    websiteSizes: f.websiteSizes.filter((s) => s.size.trim()).map((s) => ({ size: s.size.trim(), stock: number(s.stock) })),
    ...(f.colours.length ? { colours: f.colours } : {}),
    images: f.images,
    model3d: f.model3d?.glbUrl ? f.model3d : null,
    websiteVisible: f.websiteVisible,
    featuredOnRail: f.featuredOnRail,
    railOrder: Number(f.railOrder) || 0,
  };
}

function PathOrUpload({ value, onChange, label, hint }) {
  return (
    <Field label={label} hint={hint || "Upload a photo, or type a path in the website's img/ folder (e.g. img/shirt-black.webp)."}>
      <div className="flex items-start gap-3">
        <Thumb src={previewSrc(value)} className="size-14 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="img/… or upload" />
          <ImageUploader value={[]} multiple={false} label="Upload" onChange={(urls) => urls[0] && onChange(urls[0])} />
        </div>
      </div>
    </Field>
  );
}

function SigmaLink({ product, link, onChanged, readOnly }) {
  const toast = useToast();
  const [value, setValue] = useState(link?.sigmaId || "");
  const [busy, setBusy] = useState(false);
  const linkedId = link?.sigmaId || null;
  const { data: live, error: liveError } = useApi(linkedId ? `/sigma/products/${encodeURIComponent(linkedId)}` : null);
  // Preview of the ID being typed (exact match, read-only), so the name is checked BEFORE linking.
  const typed = useDebounced(value.length >= 3 && value !== linkedId ? value : "", 350);
  const { data: preview, error: previewError, loading: previewLoading } = useApi(typed ? `/sigma/products/${encodeURIComponent(typed)}` : null);
  const previewOk = Boolean(typed && typed === value && preview?.product && preview.product.id === value);

  const save = async () => {
    if (!previewOk) return;
    const sigmaName = preview.product.shortName || preview.product.name;
    if (!window.confirm(`Link the website product
  “${product.name}” (${product.sku})
to Sigma ${value}
  “${sigmaName}” (${preview.product.variety || "no type"}, stock ${preview.product.stock})?

The website will show this Sigma product's live stock.`)) return;
    setBusy(true);
    try {
      await api.put(`/sigma/mapping/${product._id}`, { sigmaId: value });
      toast.success(`Linked to Sigma ${value}.`);
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/sigma/mapping/${product._id}`);
      setValue("");
      toast.success("Sigma link removed. Stock now shows as “Ask in store”.");
      onChanged();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
      <p className="text-sm font-semibold text-ink">Stock from Sigma</p>
      <p className="mb-3 text-xs text-ink-3">The website shows stock only from the linked Sigma product (live, read-only). Without a link it says “Ask in store for stock”. Several designs can share one Sigma lot.</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Sigma product ID (exact)" className="w-48"><Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. BA-3631" maxLength={16} disabled={readOnly} /></Field>
        {!readOnly && <Button size="sm" variant="primary" icon={Link2} loading={busy} disabled={!previewOk} onClick={save}>{linkedId ? "Change link" : "Link"}</Button>}
        {!readOnly && linkedId && <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} onClick={remove}>Unlink</Button>}
      </div>
      {value && value !== linkedId && (
        <p className="mt-3 rounded-xl bg-black/20 px-3 py-2 text-sm text-ink-2" aria-live="polite">
          {value.length < 3 || typed !== value || previewLoading ? "Looking up this Sigma ID…"
            : previewError ? (previewError.status === 404 ? <span className="text-[#ff9292]">No Sigma product has exactly this ID (letters, hyphens and case must match).</span>
              : previewError.status === 503 ? "Sigma is offline right now, so the ID can't be checked." : previewError.message)
              : previewOk ? <>Sigma <b className="text-ink">{preview.product.id}</b> = <b className="text-ink">{preview.product.shortName || preview.product.name}</b>{preview.product.shortName && preview.product.shortName !== preview.product.name ? ` (${preview.product.name})` : ""} · {preview.product.variety || "no type"} · {preview.product.kind || "no brand"} · stock <b className="text-ink">{num(preview.product.stock)}</b>{!preview.product.status && <Badge tone="bad" className="ml-2">Inactive in Sigma</Badge>}<br /><span className="text-xs text-ink-3">Check this is the same product as “{product.name}” before linking.</span></> : null}
        </p>
      )}
      {linkedId && (
        <p className="mt-3 text-sm text-ink-2">
          {liveError ? (liveError.status === 503 ? "Sigma is offline right now; the website will show “Ask in store for stock”." : liveError.message)
            : !live ? "Checking live stock…"
              : <>Live: <b className="text-ink">{live.product.shortName || live.product.name}</b> · stock <b className="text-ink">{num(live.product.stock)}</b>{!live.product.status && <Badge tone="bad" className="ml-2">Inactive in Sigma: hidden on the website</Badge>}</>}
        </p>
      )}
    </div>
  );
}

function WebsiteEditor({ productId, link, onClose, onSaved }) {
  const toast = useToast();
  const { can } = useAuth();
  const readOnly = !can("catalog:write");
  const { data, error, reload } = useApi(`/products/${productId}`);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  if (data && !form) setForm(formOf(data.product));
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setColour = (i, patch) => set({ colours: form.colours.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      await api.patch(`/products/${productId}/website`, bodyOf(form));
      toast.success(form.websiteVisible ? "Saved. This product is visible on the website." : "Saved. Hidden from the website.");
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
    <Modal open onClose={onClose} size="xl" title={data ? `Website: ${data.product.name}` : "Website product"}
      subtitle={data ? `${data.product.sku} · only website fields are edited here (never stock, status or Sigma)` : ""}
      footer={!readOnly && form && <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save}>Save</Button></>}>
      {error ? <ErrorState error={error} onRetry={reload} /> : !form ? <Skeleton className="h-96" /> : (
        <fieldset disabled={readOnly} className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2">
            <Toggle checked={form.websiteVisible} onChange={(websiteVisible) => set({ websiteVisible })} label="Show on the website" description="Hidden until you switch this on. Needs a website category." />
            <Toggle checked={form.priceConfirmed} onChange={(priceConfirmed) => set({ priceConfirmed })} label="Price confirmed" description="Off: the website shows “Ask for price on WhatsApp”. Changing the price switches this off again." />
          </div>

          <SigmaLink product={data.product} link={link} onChanged={onSaved} readOnly={readOnly} />

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Website category" error={errors.websiteCategory}>
              <Select value={form.websiteCategory} onChange={(e) => set({ websiteCategory: e.target.value })}>
                <option value="">Not on the website</option>
                {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="Price (₹)" error={errors.price}><Input type="number" min="1" value={form.price} onChange={(e) => set({ price: e.target.value })} /></Field>
            <Field label="MRP (₹, optional)" error={errors.mrp}><Input type="number" min="1" value={form.mrp} onChange={(e) => set({ mrp: e.target.value })} /></Field>
            <Field label="Name on the website" className="sm:col-span-2"><Input value={form.displayName} maxLength={160} onChange={(e) => set({ displayName: e.target.value })} /></Field>
            <Field label="Main colour"><Input value={form.colour} maxLength={60} onChange={(e) => set({ colour: e.target.value })} /></Field>
            <Field label="Brand"><Input value={form.brand} maxLength={60} onChange={(e) => set({ brand: e.target.value })} /></Field>
            <Field label="Fabric"><Input value={form.fabric} maxLength={80} onChange={(e) => set({ fabric: e.target.value })} /></Field>
            <Field label="Fit"><Input value={form.fit} maxLength={60} onChange={(e) => set({ fit: e.target.value })} /></Field>
            <Field label="Badge (optional)" hint="e.g. New, Bestseller"><Input value={form.badge} maxLength={30} onChange={(e) => set({ badge: e.target.value })} /></Field>
            <Field label="Description" className="sm:col-span-3"><Textarea rows={3} value={form.description} maxLength={4000} onChange={(e) => set({ description: e.target.value })} /></Field>
          </div>

          <div>
            <CardHeader title="Details" subtitle="Label and value pairs shown in the product viewer (Fabric, Fit, Sleeve…)" className="mb-2"
              actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => set({ details: [...form.details, { label: "", value: "" }] })}>Add</Button>} />
            <div className="space-y-2">
              {form.details.map((d, i) => (
                <div key={i} className="flex gap-2">
                  <Input className="w-40" placeholder="Label" value={d.label} maxLength={40} onChange={(e) => set({ details: form.details.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                  <Input className="flex-1" placeholder="Value" value={d.value} maxLength={200} onChange={(e) => set({ details: form.details.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove" onClick={() => set({ details: form.details.filter((_, j) => j !== i) })} />
                </div>
              ))}
            </div>
          </div>

          <div>
            <CardHeader title="Sizes" subtitle="Sizes offered on the website. The per-size count is for your records only; the website shows stock from Sigma." className="mb-2"
              actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => set({ websiteSizes: [...form.websiteSizes, { size: "", stock: "" }] })}>Add size</Button>} />
            <div className="flex flex-wrap gap-2">
              {form.websiteSizes.map((s, i) => (
                <div key={i} className="flex items-center gap-1 rounded-xl bg-white/[0.04] p-1.5 ring-1 ring-white/[0.07]">
                  <Input className="w-16" value={s.size} maxLength={12} placeholder="Size" onChange={(e) => set({ websiteSizes: form.websiteSizes.map((x, j) => (j === i ? { ...x, size: e.target.value } : x)) })} />
                  <Input className="w-20" type="number" min="0" value={s.stock} placeholder="count" title="Count for your records (not shown on the website)" onChange={(e) => set({ websiteSizes: form.websiteSizes.map((x, j) => (j === i ? { ...x, stock: e.target.value } : x)) })} />
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove size ${s.size}`} onClick={() => set({ websiteSizes: form.websiteSizes.filter((_, j) => j !== i) })} />
                </div>
              ))}
            </div>
          </div>

          <div>
            <CardHeader title="Colours and photos" subtitle="Each colour has its own photos; the first photo is the card image. “Cut-out” photos are shown whole on the studio background." className="mb-2"
              actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => set({ colours: [...form.colours, blankColour()] })}>Add colour</Button>} />
            {errors.colours && <p className="mb-2 text-xs text-[#ff9292]">{errors.colours}</p>}
            <div className="space-y-4">
              {form.colours.map((c, i) => (
                <div key={i} className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Colour name" className="w-44"><Input value={c.name} maxLength={40} onChange={(e) => setColour(i, { name: e.target.value })} /></Field>
                    <Field label="Swatch"><input type="color" value={c.hex} onChange={(e) => setColour(i, { hex: e.target.value })} className="h-10 w-14 cursor-pointer rounded-lg bg-transparent" aria-label="Swatch colour" /></Field>
                    <Field label="Rail photo key (optional)" hint="Name used by the hanger rail, e.g. shirt-black" className="w-56"><Input value={c.rack} maxLength={80} onChange={(e) => setColour(i, { rack: e.target.value })} /></Field>
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => set({ colours: form.colours.filter((_, j) => j !== i) })}>Remove colour</Button>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {c.images.map((img, k) => (
                      <div key={k} className="flex items-center gap-2 rounded-xl bg-black/20 p-2">
                        <Thumb src={previewSrc(img.src)} className="size-12 shrink-0 rounded-lg" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <Input value={img.label} placeholder="Label (e.g. Front, on hanger)" maxLength={80} onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} />
                          <Input value={img.src} placeholder="img/… or uploaded link" onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, src: e.target.value } : x)) })} />
                        </div>
                        <label className="flex items-center gap-1 text-[11px] text-ink-3"><input type="checkbox" checked={img.fit} onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, fit: e.target.checked } : x)) })} />Cut-out</label>
                        <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove photo" onClick={() => setColour(i, { images: c.images.filter((_, j) => j !== k) })} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" icon={Plus} onClick={() => setColour(i, { images: [...c.images, { src: "", label: "", fit: false }] })}>Add photo path</Button>
                    <div className="w-60"><ImageUploader value={[]} multiple max={12} label="Upload photos" onChange={(urls) => setColour(i, { images: [...c.images, ...urls.map((src) => ({ src, label: "", fit: false }))] })} /></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <PathOrUpload label="Card photo" value={form.images.card} onChange={(card) => set({ images: { ...form.images, card } })} />
            <PathOrUpload label="Detail photo" value={form.images.detail} onChange={(detail) => set({ images: { ...form.images, detail } })} />
            <PathOrUpload label="Rail cut-out (transparent)" value={form.images.railCutout} onChange={(railCutout) => set({ images: { ...form.images, railCutout } })} />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Toggle checked={form.featuredOnRail} onChange={(featuredOnRail) => set({ featuredOnRail })} label="Featured on the rail" description="Hang this on the 3D/hanger rail (needs a rail photo)." />
            <Field label="Rail order" hint="Lower numbers hang first."><Input type="number" min="0" value={form.railOrder} onChange={(e) => set({ railOrder: e.target.value })} /></Field>
            <div />
            <Field label="3D model (.glb, optional)" className="sm:col-span-2" hint="e.g. models/garments/tee-black-oversized.glb. Shown on the website only when marked as validated.">
              <Input value={form.model3d?.glbUrl || ""} onChange={(e) => set({ model3d: e.target.value ? { kind: "tryon", validated: false, ...form.model3d, glbUrl: e.target.value } : null })} />
            </Field>
            <div className="space-y-2">
              <Field label="3D type"><Select value={form.model3d?.kind || "tryon"} disabled={!form.model3d} onChange={(e) => set({ model3d: { ...form.model3d, kind: e.target.value } })}><option value="tryon">Try-on (on the avatar)</option><option value="display">Display only</option></Select></Field>
              <Toggle checked={Boolean(form.model3d?.validated)} disabled={!form.model3d} onChange={(validated) => set({ model3d: { ...form.model3d, validated } })} label="Validated" />
            </div>
          </div>
        </fieldset>
      )}
    </Modal>
  );
}

export default function WebsiteProducts() {
  const toast = useToast();
  const { can } = useAuth();
  const [filter, setFilter] = useState("any");
  const [category, setCategory] = useState("");
  const [editing, setEditing] = useState(null);
  const { data, error, reload } = useApi("/products", { website: filter, websiteCategory: category || undefined, sort: "name", limit: 100 });
  const { data: mapping, reload: reloadMapping } = useApi("/sigma/mapping");
  const linkOf = new Map((mapping?.items || []).map((i) => [String(i.websiteProductId), i]));
  const reloadAll = () => { reload(); reloadMapping(); };

  const quick = async (product, patch, message) => {
    try {
      await api.patch(`/products/${product._id}/website`, patch);
      toast.success(message);
      reload();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <div>
      <PageHeader title="Website" subtitle="Products for the AD STYLES website. Hidden until you switch them on; stock comes live from Sigma; prices show only when confirmed." />
      <GlassCard className="mb-5 flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <Segmented size="sm" layoutId="website-filter" value={filter} onChange={setFilter}
          options={[{ value: "any", label: "All website products" }, { value: "visible", label: "Visible" }, { value: "hidden", label: "Hidden" }]} />
        <Select className="w-48" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Website category">
          <option value="">All categories</option>
          {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
      </GlassCard>
      <GlassCard className="p-5 sm:p-6">
        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-96" /> : data.items.length === 0 ? (
          <EmptyState icon={Globe} title="No products here" description="Products get a website category in their Website settings." />
        ) : (
          <Table minWidth={900}>
            <thead><tr><Th>Product</Th><Th>Category</Th><Th>Sigma stock link</Th><Th align="right">Price</Th><Th>Rail</Th><Th>On website</Th><Th align="right"><span className="sr-only">Edit</span></Th></tr></thead>
            <tbody>
              {data.items.map((p) => {
                const link = linkOf.get(String(p._id));
                return (
                  <Tr key={p._id}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <Thumb src={previewSrc(p.website.card)} className="size-11 rounded-xl" />
                        <div className="min-w-0"><p className="truncate font-medium text-ink">{p.name}</p><p className="text-xs text-ink-3">{p.sku}</p></div>
                      </div>
                    </Td>
                    <Td>{CATEGORY_LABEL[p.website.category] || "—"}</Td>
                    <Td className="max-w-56">{!mapping ? "…" : link?.sigmaId ? (
                      <div className="min-w-0">
                        <Badge tone={link.state === "broken" ? "bad" : "ok"} dot>{link.sigmaId}</Badge>
                        <p className="mt-0.5 truncate text-xs text-ink-3" title={link.sigmaName || ""}>{link.state === "broken" ? "Not found in Sigma" : link.sigmaName ? `${link.sigmaName} · stock ${num(link.sigmaStock)}${link.sigmaActive === false ? " · inactive" : ""}` : "Sigma offline"}</p>
                      </div>
                    ) : <Badge tone="warn">Not linked</Badge>}</Td>
                    <Td align="right">{p.website.priceConfirmed ? <span className="font-semibold text-ink">{money(p.price)}</span> : <span className="text-xs text-ink-3">Not confirmed</span>}</Td>
                    <Td>{p.website.featuredOnRail ? <Badge tone="info">On rail</Badge> : <span className="text-ink-3">—</span>}</Td>
                    <Td>
                      {can("catalog:write") ? (
                        <button type="button" onClick={() => quick(p, { websiteVisible: !p.website.visible }, p.website.visible ? `${p.name} hidden from the website.` : `${p.name} is now on the website.`)}
                          className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 transition", p.website.visible ? "bg-ok/15 text-[#6fe0ad] ring-ok/30" : "bg-white/[0.04] text-ink-3 ring-white/10 hover:text-ink")}>
                          {p.website.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}{p.website.visible ? "Visible" : "Hidden"}
                        </button>
                      ) : <Badge tone={p.website.visible ? "ok" : "neutral"}>{p.website.visible ? "Visible" : "Hidden"}</Badge>}
                    </Td>
                    <Td align="right"><Button size="sm" variant="ghost" onClick={() => setEditing(p._id)}>Edit</Button></Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </GlassCard>
      {editing && <WebsiteEditor productId={editing} link={linkOf.get(String(editing))} onClose={() => setEditing(null)} onSaved={reloadAll} />}
    </div>
  );
}
