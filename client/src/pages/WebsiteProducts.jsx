import { Eye, EyeOff, Globe, Loader2, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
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

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/avif";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MODEL_BYTES = 100 * 1024 * 1024;

/**
 * Preview URL for image and 3D paths saved in AD_STYLE_WEBSITE.
 * The API serves img/ & models/ under /website-files/* and saved uploads under /website-files/assets/*.
 */
export const previewSrc = (src) => {
  const value = String(src || "");
  if (!value) return "";
  if (/^(img|models)\//.test(value)) return `/website-files/${value}`;
  if (/^\/assets\/(products|3d-models)\//.test(value)) return `/website-files${value}`;
  return value;
};

const blankColour = () => ({ name: "", hex: "#cccccc", rack: "", images: [] });

/** Form state from a SQL website product returned by /api/admin/website-products. */
function formOf(p) {
  return {
    websiteCategory: p.websiteCategory || "shirts",
    displayName: p.displayName || p.name || "",
    sku: p.sku || "",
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
    websiteSizes: (p.websiteSizes || []).map((s) => ({ size: s.size })),
    colours: (p.colors || []).map((c) => ({
      name: c.name,
      hex: c.hex,
      rack: c.rackImage || "",
      images: (c.images || []).map((i) => ({ src: i.src, label: i.label || "", fit: Boolean(i.fit) })),
    })),
    images: {
      card: p.images?.card || "",
      gallery: [...(p.images?.gallery || [])],
      railCutout: p.images?.railCutout || "",
      detail: p.images?.detail || "",
    },
    model3d: p.model3d?.glbUrl
      ? { glbUrl: p.model3d.glbUrl, kind: p.model3d.kind || "tryon", validated: Boolean(p.model3d.validated) }
      : null,
    websiteVisible: p.websiteVisible === true,
    featuredOnRail: p.featuredOnRail === true,
    railOrder: p.railOrder ?? 0,
  };
}

/** Request body for PATCH /api/admin/website-products/:id (matches strict Zod schema). */
function bodyOf(f) {
  const number = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
  const payload = {
    displayName: f.displayName,
    sku: f.sku,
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
    websiteSizes: f.websiteSizes.filter((s) => s.size.trim()).map((s) => ({ size: s.size.trim() })),
    colours: f.colours,
    images: f.images,
    model3d: f.model3d?.glbUrl ? f.model3d : null,
    websiteVisible: f.websiteVisible,
    featuredOnRail: f.featuredOnRail,
    railOrder: Number(f.railOrder) || 0,
  };
  if (f.websiteCategory) payload.websiteCategory = f.websiteCategory;
  return payload;
}

/** Uploads product photos into products/<SigmaID>/ via POST /api/admin/website-products/files/:sigmaId/photos. */
function ProductPhotoUpload({ sigmaId, multiple = true, max = 12, label = "Upload photos", disabled, onUploaded }) {
  const inputRef = useRef(null);
  const toast = useToast();
  const [uploading, setUploading] = useState(false);

  const handleFiles = async (fileList) => {
    let files = Array.from(fileList || []);
    if (!files.length || !sigmaId) return;
    const tooBig = files.filter((file) => file.size > MAX_IMAGE_BYTES);
    if (tooBig.length) toast.error(`${tooBig.map((file) => file.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} over 5 MB.`);
    files = files.filter((file) => file.size <= MAX_IMAGE_BYTES).slice(0, multiple ? max : 1);
    if (!files.length) return;
    setUploading(true);
    try {
      const form = new FormData();
      for (const file of files) form.append("images", file);
      const data = await api.post(`/website-products/files/${encodeURIComponent(sigmaId)}/photos`, form);
      const urls = (data.files || []).map((file) => file.url).filter(Boolean);
      if (urls.length) {
        onUploaded(urls);
        toast.success(`${urls.length} photo${urls.length === 1 ? "" : "s"} uploaded.`);
      }
    } catch (err) {
      toast.error(err);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        icon={uploading ? Loader2 : Upload}
        loading={uploading}
        disabled={disabled || !sigmaId}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? "Uploading…" : label}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple={multiple}
        className="hidden"
        onChange={(event) => handleFiles(event.target.files)}
      />
    </>
  );
}

function PathOrUpload({ sigmaId, value, onChange, label, hint, disabled }) {
  return (
    <Field label={label} hint={hint || "Upload a photo, or type a path in the website's img/ folder (e.g. img/shirt-black.webp)."}>
      <div className="flex items-start gap-3">
        <Thumb src={previewSrc(value)} className="size-14 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="img/… or /assets/products/…" />
          <ProductPhotoUpload
            sigmaId={sigmaId}
            multiple={false}
            label="Upload"
            disabled={disabled}
            onUploaded={(urls) => urls[0] && onChange(urls[0])}
          />
        </div>
      </div>
    </Field>
  );
}

function SigmaStockInfo({ sigmaId }) {
  const { data: live, error: liveError } = useApi(sigmaId ? `/sigma/products/${encodeURIComponent(sigmaId)}` : null);
  return (
    <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
      <p className="text-sm font-semibold text-ink">Live stock from Sigma (read-only)</p>
      <p className="mb-2 text-xs text-ink-3">Every SQL website product is tied to one original Sigma product. Stock is never stored here or written back to Sigma.</p>
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
        <Badge tone="ok" dot>{sigmaId || "Unlinked"}</Badge>
        {!sigmaId ? (
          <span>No Sigma product ID.</span>
        ) : liveError ? (
          <span>{liveError.status === 503 ? "Sigma is offline right now; the website will show “Ask in store for stock”." : liveError.message}</span>
        ) : !live ? (
          <span>Checking live stock…</span>
        ) : (
          <span>
            <b className="text-ink">{live.product.shortName || live.product.name}</b> · stock <b className="text-ink">{num(live.product.stock)}</b>
            {!live.product.status && <Badge tone="bad" className="ml-2">Inactive in Sigma: hidden on the website</Badge>}
          </span>
        )}
      </div>
    </div>
  );
}

function CreateFromSigmaModal({ initialSigmaId = "", onClose, onCreated }) {
  const toast = useToast();
  const [sigmaId, setSigmaId] = useState(initialSigmaId);
  const [displayName, setDisplayName] = useState("");
  const [sku, setSku] = useState("");
  const [websiteCategory, setWebsiteCategory] = useState("shirts");
  const [price, setPrice] = useState("");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const prefilledForRef = useRef("");

  const trimmed = sigmaId.trim();
  const debounced = useDebounced(trimmed.length >= 3 ? trimmed : "", 350);
  const { data: preview, error: previewError, loading: previewLoading } = useApi(
    debounced ? `/sigma/products/${encodeURIComponent(debounced)}` : null,
  );
  const previewOk = Boolean(debounced && debounced === trimmed && preview?.product && preview.product.id === trimmed);

  useEffect(() => {
    if (!previewOk || prefilledForRef.current === preview.product.id) return;
    prefilledForRef.current = preview.product.id;
    setDisplayName(preview.product.shortName || preview.product.name || "");
    setSku(String(preview.product.id).replace(/[^A-Za-z0-9._-]/g, "-").toUpperCase());
  }, [previewOk, preview]);

  const submit = async () => {
    if (!previewOk) return;
    setSaving(true);
    setErrors({});
    try {
      const payload = {
        displayName: displayName.trim(),
        sku: sku.trim().toUpperCase(),
        websiteCategory,
        ...(price !== "" ? { price: Number(price) } : {}),
        websiteVisible: false,
      };
      const result = await api.post(`/website-products/from-sigma/${encodeURIComponent(trimmed)}`, payload);
      toast.success(`Added ${result.product.displayName || result.product.name} as a hidden website draft.`);
      onCreated(result.product);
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
      size="md"
      title="Add website product from Sigma"
      subtitle="Creates a hidden draft in AD_STYLE_WEBSITE linked to the exact Sigma product ID."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} disabled={!previewOk || !displayName.trim() || !sku.trim()} onClick={submit}>Create draft</Button></>}
    >
      <div className="space-y-4">
        <Field label="Sigma product ID (exact)" hint="Letters, hyphens and case must match Sigma exactly (e.g. BA-3243).">
          <Input value={sigmaId} onChange={(e) => setSigmaId(e.target.value)} maxLength={16} className="font-mono" placeholder="e.g. BA-3243" autoFocus={!initialSigmaId} />
        </Field>
        {trimmed && (
          <p className="rounded-xl bg-black/20 px-3 py-2 text-sm text-ink-2" aria-live="polite">
            {trimmed.length < 3 || debounced !== trimmed || previewLoading ? "Looking up this Sigma ID…"
              : previewError ? (previewError.status === 404 ? <span className="text-[#ff9292]">No Sigma product has exactly this ID.</span>
                : previewError.status === 503 ? "Sigma is offline right now, so the ID cannot be verified." : previewError.message)
                : previewOk ? <>Sigma <b className="text-ink">{preview.product.id}</b> = <b className="text-ink">{preview.product.shortName || preview.product.name}</b> · {preview.product.category || "no category"} · stock <b className="text-ink">{num(preview.product.stock)}</b></> : null}
          </p>
        )}
        <Field label="Name on the website" error={errors.displayName}>
          <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={160} placeholder="Customer-facing product name" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="SKU" error={errors.sku}>
            <Input value={sku} onChange={(e) => setSku(e.target.value)} maxLength={40} placeholder="e.g. BA-3243" />
          </Field>
          <Field label="Website category" error={errors.websiteCategory}>
            <Select value={websiteCategory} onChange={(e) => setWebsiteCategory(e.target.value)}>
              {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Price (₹, optional)" error={errors.price} hint="Unconfirmed by default — customers see “Ask for price on WhatsApp” until confirmed.">
          <Input type="number" min="0" value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function WebsiteEditor({ productId, onClose, onSaved }) {
  const toast = useToast();
  const { can } = useAuth();
  const readOnly = !can("catalog:write");
  const canDelete = can("catalog:delete");
  const { data, error, reload } = useApi(`/website-products/${productId}`);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploadingModel, setUploadingModel] = useState(false);
  const [errors, setErrors] = useState({});
  const modelInputRef = useRef(null);

  useEffect(() => {
    if (data?.product) setForm(formOf(data.product));
  }, [data?.product?._id]);

  const product = data?.product;
  const sigmaId = product?.sigmaId || "";
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setColour = (i, patch) => set({ colours: form.colours.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const save = async () => {
    if (!form.websiteCategory) {
      setErrors({ websiteCategory: "Choose a website category." });
      return;
    }
    setSaving(true);
    setErrors({});
    try {
      await api.patch(`/website-products/${productId}`, bodyOf(form));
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

  const removeProduct = async () => {
    if (!product || !window.confirm(`Delete “${product.displayName || product.name}” from the website catalogue? Its files will be moved to _deleted-files (Sigma is never changed).`)) return;
    setDeleting(true);
    try {
      await api.del(`/website-products/${productId}`);
      toast.success("Website product deleted (files moved to _deleted-files).");
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setDeleting(false);
    }
  };

  const uploadModel = async (file) => {
    if (!file || !sigmaId) return;
    if (file.size > MAX_MODEL_BYTES) {
      toast.error("The 3D model must be 100 MB or smaller.");
      return;
    }
    setUploadingModel(true);
    try {
      const fd = new FormData();
      fd.append("model", file);
      const res = await api.put(`/website-products/files/${encodeURIComponent(sigmaId)}/model`, fd);
      const url = res.file?.url || res.product?.model3d?.glbUrl || "";
      set({ model3d: { glbUrl: url, kind: form.model3d?.kind || "tryon", validated: false } });
      toast.success("3D model uploaded. Mark it as validated after checking it.");
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setUploadingModel(false);
      if (modelInputRef.current) modelInputRef.current.value = "";
    }
  };

  const removeModel = async () => {
    if (!sigmaId || !window.confirm("Remove the uploaded 3D model for this product? It will be moved to _deleted-files.")) return;
    setUploadingModel(true);
    try {
      await api.del(`/website-products/files/${encodeURIComponent(sigmaId)}/model`);
      set({ model3d: null });
      toast.success("3D model removed.");
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setUploadingModel(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={product ? `Website: ${product.displayName || product.name}` : "Website product"}
      subtitle={product ? `${product.sku} · Sigma ${product.sigmaId || "—"} · stored in AD_STYLE_WEBSITE (never writes Sigma stock)` : ""}
      footer={form && (
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {canDelete && (
              <Button variant="ghost" icon={Trash2} loading={deleting} onClick={removeProduct} className="text-[#ff9292] hover:text-[#ffb4b4]">
                Delete
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            {!readOnly && <Button variant="primary" loading={saving} onClick={save}>Save</Button>}
          </div>
        </div>
      )}
    >
      {error ? <ErrorState error={error} onRetry={reload} /> : !form ? <Skeleton className="h-96" /> : (
        <fieldset disabled={readOnly} className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2">
            <Toggle checked={form.websiteVisible} onChange={(websiteVisible) => set({ websiteVisible })} label="Show on the website" description="Hidden until you switch this on. Needs a website category." />
            <Toggle checked={form.priceConfirmed} onChange={(priceConfirmed) => set({ priceConfirmed })} label="Price confirmed" description="Off: the website shows “Ask for price on WhatsApp”. Changing the price switches this off again." />
          </div>

          <SigmaStockInfo sigmaId={sigmaId} />

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Website category" error={errors.websiteCategory}>
              <Select value={form.websiteCategory} onChange={(e) => set({ websiteCategory: e.target.value })}>
                {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="Price (₹)" error={errors.price}><Input type="number" min="0" value={form.price} onChange={(e) => set({ price: e.target.value })} /></Field>
            <Field label="MRP (₹, optional)" error={errors.mrp}><Input type="number" min="0" value={form.mrp} onChange={(e) => set({ mrp: e.target.value })} /></Field>
            <Field label="Name on the website" className="sm:col-span-2" error={errors.displayName}><Input value={form.displayName} maxLength={160} onChange={(e) => set({ displayName: e.target.value })} /></Field>
            <Field label="SKU" error={errors.sku}><Input value={form.sku} maxLength={40} onChange={(e) => set({ sku: e.target.value })} /></Field>
            <Field label="Main colour"><Input value={form.colour} maxLength={60} onChange={(e) => set({ colour: e.target.value })} /></Field>
            <Field label="Brand"><Input value={form.brand} maxLength={80} onChange={(e) => set({ brand: e.target.value })} /></Field>
            <Field label="Fabric"><Input value={form.fabric} maxLength={120} onChange={(e) => set({ fabric: e.target.value })} /></Field>
            <Field label="Fit"><Input value={form.fit} maxLength={60} onChange={(e) => set({ fit: e.target.value })} /></Field>
            <Field label="Badge (optional)" hint="e.g. New, Bestseller"><Input value={form.badge} maxLength={40} onChange={(e) => set({ badge: e.target.value })} /></Field>
            <Field label="Description" className="sm:col-span-3"><Textarea rows={3} value={form.description} maxLength={2000} onChange={(e) => set({ description: e.target.value })} /></Field>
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
            <CardHeader title="Sizes" subtitle="Sizes offered on the website. Stock is read live from Sigma only." className="mb-2"
              actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => set({ websiteSizes: [...form.websiteSizes, { size: "" }] })}>Add size</Button>} />
            <div className="flex flex-wrap gap-2">
              {form.websiteSizes.map((s, i) => (
                <div key={i} className="flex items-center gap-1 rounded-xl bg-white/[0.04] p-1.5 ring-1 ring-white/[0.07]">
                  <Input className="w-20" value={s.size} maxLength={12} placeholder="Size" onChange={(e) => set({ websiteSizes: form.websiteSizes.map((x, j) => (j === i ? { size: e.target.value } : x)) })} />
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
                    <Field label="Colour name" className="w-44"><Input value={c.name} maxLength={60} onChange={(e) => setColour(i, { name: e.target.value })} /></Field>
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
                          <Input value={img.src} placeholder="img/… or /assets/products/…" onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, src: e.target.value } : x)) })} />
                        </div>
                        <label className="flex items-center gap-1 text-[11px] text-ink-3"><input type="checkbox" checked={img.fit} onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, fit: e.target.checked } : x)) })} />Cut-out</label>
                        <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove photo" onClick={() => setColour(i, { images: c.images.filter((_, j) => j !== k) })} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" icon={Plus} onClick={() => setColour(i, { images: [...c.images, { src: "", label: "", fit: false }] })}>Add photo path</Button>
                    <ProductPhotoUpload
                      sigmaId={sigmaId}
                      multiple
                      max={12}
                      label="Upload photos"
                      disabled={readOnly}
                      onUploaded={(urls) => setColour(i, { images: [...c.images, ...urls.map((src) => ({ src, label: "", fit: false }))] })}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <PathOrUpload sigmaId={sigmaId} label="Card photo" value={form.images.card} disabled={readOnly} onChange={(card) => set({ images: { ...form.images, card } })} />
            <PathOrUpload sigmaId={sigmaId} label="Detail photo" value={form.images.detail} disabled={readOnly} onChange={(detail) => set({ images: { ...form.images, detail } })} />
            <PathOrUpload sigmaId={sigmaId} label="Rail cut-out (transparent)" value={form.images.railCutout} disabled={readOnly} onChange={(railCutout) => set({ images: { ...form.images, railCutout } })} />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Toggle checked={form.featuredOnRail} onChange={(featuredOnRail) => set({ featuredOnRail })} label="Featured on the rail" description="Hang this on the 3D/hanger rail (needs a rail photo)." />
            <Field label="Rail order" hint="Lower numbers hang first."><Input type="number" min="0" value={form.railOrder} onChange={(e) => set({ railOrder: e.target.value })} /></Field>
            <div />
            <Field label="3D model (.glb, optional)" className="sm:col-span-2" hint="e.g. /assets/3d-models/BA-3243.glb. Shown on the website only when marked as validated.">
              <div className="space-y-2">
                <Input value={form.model3d?.glbUrl || ""} onChange={(e) => set({ model3d: e.target.value ? { kind: "tryon", validated: false, ...form.model3d, glbUrl: e.target.value } : null })} />
                {!readOnly && sigmaId && (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="ghost" icon={uploadingModel ? Loader2 : Upload} loading={uploadingModel} onClick={() => modelInputRef.current?.click()}>
                      Upload .glb
                    </Button>
                    {form.model3d?.glbUrl && (
                      <Button type="button" size="sm" variant="ghost" icon={Trash2} disabled={uploadingModel} onClick={removeModel}>
                        Remove .glb
                      </Button>
                    )}
                    <input
                      ref={modelInputRef}
                      type="file"
                      accept=".glb,model/gltf-binary"
                      className="hidden"
                      onChange={(event) => uploadModel(event.target.files?.[0])}
                    />
                  </div>
                )}
              </div>
            </Field>
            <div className="space-y-2">
              <Field label="3D type">
                <Select value={form.model3d?.kind || "tryon"} disabled={!form.model3d} onChange={(e) => set({ model3d: { ...form.model3d, kind: e.target.value } })}>
                  <option value="tryon">Try-on (on the avatar)</option>
                  <option value="display">Display only</option>
                </Select>
              </Field>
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
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState("any");
  const [category, setCategory] = useState("");
  const [editing, setEditing] = useState(null);
  const [creatingSigmaId, setCreatingSigmaId] = useState(null);

  const { data, error, reload } = useApi("/website-products", {
    website: filter,
    websiteCategory: category || undefined,
    limit: 200,
  });

  useEffect(() => {
    const editParam = searchParams.get("edit");
    const addParam = searchParams.get("addSigma");
    if (editParam) {
      setEditing(editParam);
      setSearchParams({}, { replace: true });
    } else if (addParam && can("catalog:write")) {
      setCreatingSigmaId(addParam);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, can]);

  const quick = async (product, patch, message) => {
    try {
      await api.patch(`/website-products/${product._id}`, patch);
      toast.success(message);
      reload();
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="Website"
        subtitle="Products for the AD STYLES website (stored in AD_STYLE_WEBSITE). Hidden until you switch them on; stock comes live from Sigma; prices show only when confirmed."
        actions={can("catalog:write") && (
          <Button variant="primary" icon={Plus} onClick={() => setCreatingSigmaId("")}>
            Add from Sigma
          </Button>
        )}
      />
      <GlassCard className="mb-5 flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <Segmented size="sm" layoutId="website-filter" value={filter} onChange={setFilter}
          options={[{ value: "any", label: "All website products" }, { value: "visible", label: "Visible" }, { value: "hidden", label: "Hidden" }]} />
        <Select className="w-48" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Website category">
          <option value="">All categories</option>
          {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
      </GlassCard>
      {data && data.stockLive === false && (
        <p className="mb-4 rounded-xl bg-warn/10 px-4 py-2.5 text-xs text-[#ffd27a] ring-1 ring-warn/25">
          Sigma is offline right now; live stock could not be fetched.
        </p>
      )}
      <GlassCard className="p-5 sm:p-6">
        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton className="h-96" /> : data.items.length === 0 ? (
          <EmptyState icon={Globe} title="No products here" description="Add a product from Sigma to start publishing it on the website." />
        ) : (
          <Table minWidth={900}>
            <thead><tr><Th>Product</Th><Th>Category</Th><Th>Sigma stock link</Th><Th align="right">Price</Th><Th>Rail</Th><Th>On website</Th><Th align="right"><span className="sr-only">Edit</span></Th></tr></thead>
            <tbody>
              {data.items.map((p) => {
                const name = p.displayName || p.name;
                const cat = p.websiteCategory;
                const visible = Boolean(p.websiteVisible);
                return (
                  <Tr key={p._id}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <Thumb src={previewSrc(p.cardImage)} className="size-11 rounded-xl" />
                        <div className="min-w-0"><p className="truncate font-medium text-ink">{name}</p><p className="text-xs text-ink-3">{p.sku}</p></div>
                      </div>
                    </Td>
                    <Td>{CATEGORY_LABEL[cat] || "—"}</Td>
                    <Td className="max-w-56">
                      {p.sigmaId ? (
                        <div className="min-w-0">
                          <Badge tone={p.sigmaFound === false ? "bad" : "ok"} dot>{p.sigmaId}</Badge>
                          <p className="mt-0.5 truncate text-xs text-ink-3">
                            {p.sigmaFound === false
                              ? "Not found in Sigma"
                              : typeof p.liveStock === "number"
                                ? `Live stock ${num(p.liveStock)}`
                                : "Sigma offline"}
                          </p>
                        </div>
                      ) : <Badge tone="warn">Not linked</Badge>}
                    </Td>
                    <Td align="right">{p.priceConfirmed ? <span className="font-semibold text-ink">{money(p.price)}</span> : <span className="text-xs text-ink-3">Not confirmed</span>}</Td>
                    <Td>{p.featuredOnRail ? <Badge tone="info">On rail</Badge> : <span className="text-ink-3">—</span>}</Td>
                    <Td>
                      {can("catalog:write") ? (
                        <button type="button" onClick={() => quick(p, { websiteVisible: !visible }, visible ? `${name} hidden from the website.` : `${name} is now on the website.`)}
                          className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 transition", visible ? "bg-ok/15 text-[#6fe0ad] ring-ok/30" : "bg-white/[0.04] text-ink-3 ring-white/10 hover:text-ink")}>
                          {visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}{visible ? "Visible" : "Hidden"}
                        </button>
                      ) : <Badge tone={visible ? "ok" : "neutral"}>{visible ? "Visible" : "Hidden"}</Badge>}
                    </Td>
                    <Td align="right"><Button size="sm" variant="ghost" onClick={() => setEditing(p._id)}>Edit</Button></Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </GlassCard>
      {creatingSigmaId !== null && (
        <CreateFromSigmaModal
          initialSigmaId={creatingSigmaId}
          onClose={() => setCreatingSigmaId(null)}
          onCreated={(created) => {
            setCreatingSigmaId(null);
            reload();
            if (created?._id) setEditing(created._id);
          }}
        />
      )}
      {editing && <WebsiteEditor productId={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}
