import { Box, Check, Eye, EyeOff, ExternalLink, Globe, Info, Loader2, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Modal } from "../components/ui/overlays.jsx";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import {
  Badge, Button, CardHeader, EmptyState, ErrorState, Field, GlassCard, Input, PageHeader, Segmented, Select, Skeleton,
  Table, Td, Textarea, Th, Thumb, Toggle, Tr, cx,
} from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { money, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

/*
 * Website products (ad-styles-website), stored in SQL Server: database AD_STYLE_WEBSITE (API: /website-products).
 * Photos are saved in the website folder under products/<SigmaID>/, the 3D model as 3d-models/<SigmaID>.glb.
 * Stock is never entered here: it comes live from the linked Sigma product.
 */

export const WEBSITE_CATEGORIES = [
  { value: "shirts", label: "Shirts" },
  { value: "tshirts", label: "T-Shirts" },
  { value: "trousers", label: "Trousers" },
  { value: "jeans", label: "Jeans" },
  { value: "shoes", label: "Shoes" },
];
const CATEGORY_LABEL = Object.fromEntries(WEBSITE_CATEGORIES.map((c) => [c.value, c.label]));

/** Website-folder paths -> admin preview URLs (the API serves the website's files under /website-files). */
export const previewSrc = (src) => {
  const s = src || "";
  if (/^(img|models)\//.test(s)) return `/website-files/${s}`;
  if (/^\/assets\/(products|3d-models)\//.test(s)) return `/website-files${s}`;
  if (s.startsWith("/assets/images/")) return `/website-files/img/${s.slice(15)}`;
  if (s.startsWith("/assets/models/")) return `/website-files/models/${s.slice(15)}`;
  return s;
};

const filesPath = (sigmaId) => `/website-products/files/${encodeURIComponent(sigmaId)}`;
const kb = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const blankColour = () => ({ name: "", hex: "#cccccc", rack: "", images: [] });

/** Form state from a product. */
function formOf(p) {
  return {
    websiteCategory: p.websiteCategory || "",
    displayName: p.displayName || p.name || "",
    sku: p.sku || "",
    colour: p.colour || "",
    brand: p.brand || "",
    badge: p.badge || "",
    description: p.description || "",
    fabric: p.fabric || "",
    fit: p.fit || "",
    details: (p.details || []).map((d) => ({ ...d })),
    price: p.price ? p.price : "",
    mrp: p.compareAtPrice || "",
    priceConfirmed: p.priceConfirmed === true,
    websiteSizes: (p.websiteSizes || []).map((s) => ({ size: s.size })),
    colours: (p.colors || []).map((c) => ({ name: c.name, hex: c.hex, rack: c.rackImage || "", images: (c.images || []).map((i) => ({ src: i.src, label: i.label || "", fit: Boolean(i.fit) })) })),
    images: { card: p.images?.card || "", gallery: [...(p.images?.gallery || [])], railCutout: p.images?.railCutout || "", detail: p.images?.detail || "" },
    model3d: p.model3d?.glbUrl ? { glbUrl: p.model3d.glbUrl, kind: p.model3d.kind || "tryon", validated: Boolean(p.model3d.validated) } : null,
    websiteVisible: p.websiteVisible === true,
    featuredOnRail: p.featuredOnRail === true,
    railOrder: p.railOrder ?? 0,
  };
}

/** Website category suggested from Sigma's variety/category (the admin can change it). */
function guessCategory(product) {
  const text = `${product.variety || ""} ${product.category || ""} ${product.shortName || ""}`.toUpperCase();
  if (/JEAN/.test(text)) return "jeans";
  if (/T[\s-]?SHIRT|TEE\b/.test(text)) return "tshirts";
  if (/SHIRT/.test(text)) return "shirts";
  if (/TROUSER|PANT|CARGO|CHINO/.test(text)) return "trousers";
  if (/SHOE|FOOTWEAR|SNEAKER|SANDAL|CHAPPAL/.test(text)) return "shoes";
  return "";
}

/** Swatch colour guessed from a Sigma colour name (N.BLUE, MEROON /BLK, SKY BLUE…). The admin can change it. */
const COLOUR_HEX = [
  [/SKY|LIGHT ?BLUE|L\.?BLUE/, "#87ceeb"], [/N\.?BLUE|NAVY/, "#1f2a52"], [/ROYAL/, "#2a4fbf"], [/BLUE/, "#2f5fb3"],
  [/BLACK|BLK/, "#111111"], [/WHITE|WHT/, "#f5f5f5"], [/OFF ?WHITE|CREAM|IVORY/, "#f3ecd9"],
  [/D(ARK)?\.? ?GREY|CHARCOAL/, "#3d3f45"], [/GREY|GRAY/, "#8a8d93"], [/SILVER/, "#c0c0c0"],
  [/MAROON|MEROON|WINE/, "#6b1726"], [/RED/, "#c62828"], [/PINK/, "#f2a5c0"], [/PEACH/, "#ffcba4"], [/ORANGE/, "#f57c00"],
  [/YELLOW|MUSTARD/, "#e0b020"], [/L\.?GRN|LIGHT ?GREEN|MINT/, "#9ed9a5"], [/OLIVE/, "#6b6b2f"], [/BOTTLE|D\.?GREEN|DARK ?GREEN/, "#1f4d2b"], [/GREEN|GRN/, "#2e7d32"],
  [/LAVENDER|LILAC/, "#b9a7e0"], [/PURPLE|VIOLET/, "#6a3d9a"], [/BEIGE|KHAKI|SAND/, "#d8c3a0"],
  [/D(ARK)?\.? ?TAN/, "#8b5a2b"], [/TAN|CAMEL/, "#c19a6b"], [/BROWN|COFFEE|CHOCO/, "#5d4037"], [/GOLD/, "#c9a227"],
];
export const guessHex = (name) => {
  const n = String(name || "").toUpperCase();
  return COLOUR_HEX.find(([re]) => re.test(n))?.[1] || "#cccccc";
};
const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "XXXL", "4XL", "5XL", "6XL"];
function compareSizes(a, b) {
  const x = String(a).toUpperCase();
  const y = String(b).toUpperCase();
  const nx = /^\d+(\.\d+)?$/.test(x) ? Number(x) : null;
  const ny = /^\d+(\.\d+)?$/.test(y) ? Number(y) : null;
  if (nx != null && ny != null) return nx - ny;
  if (nx != null || ny != null) return nx != null ? -1 : 1;
  const ix = SIZE_ORDER.indexOf(x);
  const iy = SIZE_ORDER.indexOf(y);
  if (ix >= 0 && iy >= 0) return ix - iy;
  if (ix >= 0 || iy >= 0) return ix >= 0 ? -1 : 1;
  return x.localeCompare(y);
}

/** Sigma colour names that are not real colours (bags, mixed packs). */
const isRealColour = (c) => c && !/^(ALL|-|NONE|NEUTRAL)$/i.test(c.trim());

function sigmaFormOf(product) {
  return {
    websiteCategory: guessCategory(product),
    displayName: product.shortName || product.name || "",
    sku: product.id || "",
    colour: "",
    brand: product.company || "",
    badge: "",
    description: "",
    fabric: "",
    fit: "",
    details: product.model ? [{ label: "Model", value: product.model }] : [],
    price: "",
    mrp: "",
    priceConfirmed: false,
    websiteSizes: [],
    colours: [],
    images: { card: "", gallery: [], railCutout: "", detail: "" },
    model3d: null,
    websiteVisible: false,
    featuredOnRail: false,
    railOrder: 0,
  };
}

/** Request body for create / PATCH. */
function bodyOf(f) {
  const number = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
  return {
    ...(f.websiteCategory ? { websiteCategory: f.websiteCategory } : {}),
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
}

function ImageDiscoveryPanel({ productId, sigmaId, form, set, photosPath, readOnly }) {
  const toast = useToast();
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [referenceOverride, setReferenceOverride] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [rejected, setRejected] = useState(() => new Set());
  const [dimensions, setDimensions] = useState({});
  const referenceImageSrc = referenceOverride || form.images.card
    || form.colours.find((colour) => colour.images.length)?.images[0]?.src
    || form.images.detail || form.images.gallery[0] || "";
  const visibleMatches = results?.possibleMatches.filter((candidate) => !rejected.has(candidate.id)) || [];
  const selectedCount = visibleMatches.filter((candidate) => selected.has(candidate.id)).length;
  const model = form.details.find((detail) => /^model(?:\s*(?:no|number|#))?$/i.test(detail.label.trim()))?.value
    || results?.target.model || "";
  const design = form.details.find((detail) => /^(design|pattern|print|graphic|motif)$/i.test(detail.label.trim()))?.value
    || results?.target.design || "";

  const discover = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.post(`/website-products/${productId}/image-discovery`, { referenceImageSrc });
      setResults(data);
      setSelected(new Set());
      setRejected(new Set());
      setDimensions({});
    } catch (err) {
      setError(err.message || "Image discovery failed.");
      toast.error(err);
    } finally {
      setLoading(false);
    }
  };
  const toggleSelected = (id) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const reject = (id) => {
    setRejected((current) => new Set([...current, id]));
    setSelected((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  return (
    <section className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.08]">
      <CardHeader
        title="AI Find Exact Product Images"
        subtitle="Uses the reference photo for Web Detection and the saved product details as the verification target. Results are leads, never automatic exact matches."
        icon={Search}
        actions={<Button size="sm" variant="primary" icon={Search} loading={loading} disabled={loading || readOnly || !referenceImageSrc || !productId} onClick={discover}>Find images</Button>}
      />
      {referenceImageSrc ? (
        <div className="mt-3 flex items-center gap-3 text-xs text-ink-3">
          <Thumb src={previewSrc(referenceImageSrc)} className="size-14 rounded-lg" />
          <span>
            Reference photo · Brand: {form.brand || results?.target.brand || "not recorded"} · Product: {form.displayName || results?.target.name || "not recorded"}
            {" · "}Model: {model || "not recorded"} · Design: {design || "not recorded"}
            {" · "}Colour: {form.colour || results?.target.colour || "not recorded"} · Sigma {sigmaId}
          </span>
        </div>
      ) : (
        <div className="mt-3 rounded-xl bg-black/20 p-3">
          <p className="mb-2 text-sm text-ink-2">This product has no reference photo. Upload one to this product folder to search.</p>
          <ImageUploader
            value={[]}
            multiple={false}
            label="Upload reference photo"
            uploadPath={photosPath}
            onChange={(urls) => {
              const src = urls[0];
              if (!src) return;
              setReferenceOverride(src);
              set({ images: { ...form.images, card: src } });
            }}
          />
        </div>
      )}
      {error && <p role="alert" className="mt-3 rounded-xl bg-[#ff9292]/10 px-3 py-2 text-xs text-[#ff9292]">{error}</p>}
      {results && (
        <div className="mt-4 space-y-4">
          <div className="rounded-xl bg-[#ffb45c]/10 px-3 py-2 text-xs text-ink-2 ring-1 ring-[#ffb45c]/20">
            {results.notice}
            {results.target.missingFields.length > 0 && (
              <span className="mt-1 block text-[#ffcf91]">
                Exact matching cannot be verified: the existing record has no {results.target.missingFields.join(", ")} information.
              </span>
            )}
          </div>
          <div>
            <p className="text-sm font-semibold text-ink">Verified exact matches</p>
            <p className="mt-1 text-xs text-ink-3">No verified exact product images found.</p>
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold text-ink">Possible matches for manual verification</p>
            {visibleMatches.length === 0 ? (
              <p className="text-xs text-ink-3">No possible images were returned for this reference.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {visibleMatches.map((candidate) => (
                  <article key={candidate.id} className="overflow-hidden rounded-xl bg-black/25 ring-1 ring-white/[0.08]">
                    <a href={candidate.imageUrl} target="_blank" rel="noreferrer" referrerPolicy="no-referrer" className="block bg-black/20">
                      <img
                        src={candidate.imageUrl}
                        alt="Possible product image preview"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="h-52 w-full object-contain"
                        onLoad={(event) => {
                          const { naturalWidth, naturalHeight } = event.currentTarget;
                          setDimensions((current) => ({ ...current, [candidate.id]: `${naturalWidth} × ${naturalHeight}px` }));
                        }}
                      />
                    </a>
                    <div className="space-y-2 p-3 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded-full bg-[#ffb45c]/10 px-2 py-1 text-[#ffcf91]">Possible · not verified</span>
                        <span className="text-right text-ink-3">{candidate.matchType.replaceAll("_", " ")}</span>
                      </div>
                      {candidate.sourceTitle && <p className="line-clamp-2 text-ink-2">{candidate.sourceTitle}</p>}
                      <p className="text-ink-3">Brand / model / design / colour: not verified by provider</p>
                      <p className="text-ink-3">Image quality: {dimensions[candidate.id] || "not reported"} · Match confidence: not provided</p>
                      <p className="text-[#ffcf91]">Usage permission: unknown · preview only</p>
                      <a href={candidate.sourceUrl} target="_blank" rel="noreferrer" referrerPolicy="no-referrer" className="inline-flex items-center gap-1 text-accent-2 hover:underline">
                        {candidate.sourceWebsite} <ExternalLink className="size-3" />
                      </a>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <a href={candidate.imageUrl} target="_blank" rel="noreferrer" referrerPolicy="no-referrer" className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-ink-2 hover:bg-white/[0.07]">
                          Preview <ExternalLink className="size-3" />
                        </a>
                        <Button size="sm" variant="ghost" icon={selected.has(candidate.id) ? Check : Plus} onClick={() => toggleSelected(candidate.id)}>
                          {selected.has(candidate.id) ? "Deselect" : "Select"}
                        </Button>
                        <Button size="sm" variant="ghost" icon={X} onClick={() => reject(candidate.id)}>Reject</Button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" icon={Plus} disabled title="Google Web Detection does not provide image reuse permissions.">
              Add to Product Gallery
            </Button>
            <span className="text-xs text-ink-3">
              {selectedCount ? `${selectedCount} selected for review. ` : ""}
              Google results cannot be imported until reuse rights are verified. Use the existing gallery upload for images you are authorized to use.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}

function PathOrUpload({ value, onChange, label, hint, uploadPath }) {
  return (
    <Field label={label} hint={hint || "Upload a photo (saved in this product's folder), or type a path."}>
      <div className="flex items-start gap-3">
        <Thumb src={previewSrc(value)} className="size-14 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="/assets/products/… or upload" />
          <ImageUploader value={[]} multiple={false} label="Upload" uploadPath={uploadPath} onChange={(urls) => urls[0] && onChange(urls[0])} />
        </div>
      </div>
    </Field>
  );
}

/** Read-only: the original Sigma product and its live stock (the only stock the website shows). */
function SigmaInfo({ sigmaId }) {
  const { data, error } = useApi(sigmaId ? `/sigma/products/${encodeURIComponent(sigmaId)}` : null);
  return (
    <div className="rounded-2xl bg-white/[0.04] p-4 text-sm ring-1 ring-white/[0.07]">
      <p className="font-semibold text-ink">Original Sigma product</p>
      <p className="mt-1 text-ink-2">
        Sigma ID <b className="font-mono text-ink">{sigmaId || "—"}</b>{" · "}
        {error ? (error.status === 503 ? "Sigma is offline right now; the website shows “Ask in store for stock”." : error.message)
          : !data ? "Checking live stock…"
            : <><b className="text-ink">{data.product.shortName || data.product.name}</b> · live stock <b className="text-ink">{num(data.product.stock)}</b>{!data.product.status && <Badge tone="bad" className="ml-2">Inactive in Sigma</Badge>}</>}
      </p>
      <p className="mt-1 text-xs text-ink-3">Stock is read live from Sigma and is never saved in the website database.</p>
    </div>
  );
}

/** 3D model: one .glb per product, saved as 3d-models/<SigmaID>.glb in the website folder. */
function Model3DField({ sigmaId, value, onChange, productId, onSaved, disabled }) {
  const toast = useToast();
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const { data: fileInfo, reload } = useApi(sigmaId ? filesPath(sigmaId) : null);
  const onDisk = fileInfo?.model;
  // A model already in 3d-models/<SigmaID>.glb (e.g. placed there before the product was saved) is picked up automatically.
  useEffect(() => {
    if (onDisk?.url && !value?.glbUrl) onChange({ kind: "tryon", validated: false, glbUrl: onDisk.url });
  }, [onDisk?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (file) => {
    if (!file) return;
    if (!/\.glb$/i.test(file.name)) return toast.error("Choose a .glb file.");
    if (file.size > 100 * 1024 * 1024) return toast.error("The 3D model must be 100 MB or smaller.");
    setBusy(true);
    try {
      const res = await api.uploadFile(`${filesPath(sigmaId)}/model`, file, "model");
      onChange({ kind: value?.kind || "tryon", validated: false, glbUrl: res.file.url });
      toast.success(res.file.replaced ? "3D model replaced (the old file was moved to _deleted-files)." : `3D model saved as ${res.file.url}.`);
      reload();
      if (productId) onSaved?.();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
    return undefined;
  };
  const remove = async () => {
    if (!window.confirm(`Remove the 3D model of ${sigmaId}?\n\nThe file is moved to the _deleted-files folder (not destroyed).`)) return;
    setBusy(true);
    try {
      await api.del(`${filesPath(sigmaId)}/model`);
      onChange(null);
      toast.success("3D model removed.");
      reload();
      if (productId) onSaved?.();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
      <CardHeader title="3D model (.glb)" subtitle={`Saved separately as 3d-models/${sigmaId || "<SigmaID>"}.glb. Shown on the website only when marked “Validated”.`} className="mb-3" />
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-12 place-items-center rounded-xl bg-black/30 ring-1 ring-white/10"><Box className="size-5 text-ink-3" /></span>
        <div className="min-w-0 flex-1">
          {value?.glbUrl ? (
            <p className="truncate text-sm text-ink"><a className="underline decoration-white/30 hover:decoration-white" href={previewSrc(value.glbUrl)} target="_blank" rel="noreferrer">{value.glbUrl}</a>{onDisk ? <span className="text-ink-3"> · {kb(onDisk.size)}</span> : null}</p>
          ) : <p className="text-sm text-ink-3">No 3D model yet.</p>}
        </div>
        <Button size="sm" icon={busy ? Loader2 : Upload} disabled={disabled || busy || !sigmaId} onClick={() => input.current?.click()}>{value?.glbUrl ? "Replace .glb" : "Upload .glb"}</Button>
        {value?.glbUrl && <Button size="sm" variant="ghost" icon={Trash2} disabled={disabled || busy} onClick={remove}>Remove</Button>}
        <input ref={input} type="file" accept=".glb,model/gltf-binary" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="3D type"><Select value={value?.kind || "tryon"} disabled={disabled || !value} onChange={(e) => onChange({ ...value, kind: e.target.value })}><option value="tryon">Try-on (on the avatar)</option><option value="display">Display only</option></Select></Field>
        <Toggle checked={Boolean(value?.validated)} disabled={disabled || !value} onChange={(validated) => onChange({ ...value, validated })} label="Validated" description="Switch on after you have checked the model in the 3D Studio." />
      </div>
    </div>
  );
}

/**
 * Prices that exist in Sigma for this product (read-only): its selling rate and MRP from the product record,
 * and the price on its latest sales bill. "Use" copies one into the form; you can still type any price yourself.
 */
function SigmaPriceBox({ prices, loading, current, onUse, disabled }) {
  const inr = (v) => `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const last = prices?.lastSale;
  const choices = [
    prices?.sellingRate && { key: "rate", title: "Sigma selling rate", price: prices.sellingRate, mrp: prices.mrp, note: prices.mrp ? `MRP ${inr(prices.mrp)}` : "" },
    last?.price && { key: "bill", title: "Last bill price", price: last.price, mrp: last.mrp || prices?.mrp, note: `${last.billNo} · ${new Date(last.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}${last.mrp ? ` · MRP ${inr(last.mrp)}` : ""}` },
  ].filter(Boolean);
  return (
    <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
      <p className="text-sm font-semibold text-ink">Price from Sigma</p>
      <p className="mb-3 text-xs text-ink-3">Click “Use” to fill the price from Sigma, or type your own price below.</p>
      {loading ? <Skeleton className="h-14" /> : !choices.length ? <p className="text-sm text-ink-3">Sigma has no price for this product. Type the price below.</p> : (
        <div className="grid gap-2 sm:grid-cols-2">
          {choices.map((c) => (
            <div key={c.key} className={cx("flex items-center gap-3 rounded-xl bg-black/20 px-3 py-2 ring-1", current === c.price ? "ring-accent/50" : "ring-white/[0.06]")}>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-ink-3">{c.title}</p>
                <p className="text-lg font-semibold text-ink">{inr(c.price)}</p>
                {c.note && <p className="truncate text-[11px] text-ink-3">{c.note}</p>}
              </div>
              <Button size="sm" variant={current === c.price ? "ghost" : "primary"} disabled={disabled} onClick={() => onUse(c.price, c.mrp)}>{current === c.price ? "In use" : "Use"}</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Shows the editor on the page (Add product) instead of in a pop-up; the action buttons stay in a bar at the bottom. */
function InlineShell({ title, subtitle, children, footer }) {
  return (
    <>
      <GlassCard className="p-5 sm:p-6">
        <CardHeader title={title} subtitle={subtitle} className="mb-5" />
        {children}
      </GlassCard>
      {footer && <div className="glass-strong no-print fixed inset-x-4 bottom-4 z-30 flex flex-wrap items-center justify-end gap-2 rounded-2xl px-4 py-3 lg:left-auto lg:right-8 lg:w-auto">{footer}</div>}
    </>
  );
}

export function WebsiteEditor({ productId, sigmaProduct, inline = false, defaults = null, onClose, onSaved }) {
  const Shell = inline ? InlineShell : Modal;
  const toast = useToast();
  const { can } = useAuth();
  const readOnly = !can("catalog:write");
  const [createdProductId, setCreatedProductId] = useState(null);
  const activeProductId = productId || createdProductId;
  const { data, error, reload } = useApi(activeProductId ? `/website-products/${activeProductId}` : null);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  if (data && !form) setForm(formOf(data.product));
  if (!productId && sigmaProduct && !form) setForm({ ...sigmaFormOf(sigmaProduct), ...(defaults || {}) });
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setColour = (i, patch) => set({ colours: form.colours.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const sigmaId = sigmaProduct?.id || data?.product?.sigmaId || "";
  const photosPath = sigmaId ? `${filesPath(sigmaId)}/photos` : "/uploads";
  const editing = Boolean(activeProductId);
  const { data: sigmaLive } = useApi(sigmaId ? `/sigma/products/${encodeURIComponent(sigmaId)}` : null);
  const sigmaPrices = sigmaLive?.prices || null;
  /** Fills the price (and MRP when it is higher) with a price that exists in Sigma; nothing is calculated. */
  const usePrice = (price, mrp) => set({ price: price ?? "", mrp: mrp && price && mrp > price ? mrp : "" });
  // Sizes and colours of this product in Sigma (one batch = one size / colour), with live stock.
  const sigmaBatches = sigmaLive?.batches || null;
  const sigmaSizes = (() => {
    if (!sigmaBatches) return [];
    const m = new Map();
    for (const g of sigmaBatches.sizes) if (g.size) m.set(g.size, (m.get(g.size) || 0) + g.stock);
    return [...m.entries()].map(([size, stock]) => ({ size, stock })).sort((a, b) => compareSizes(a.size, b.size));
  })();
  const sigmaColours = (() => {
    if (!sigmaBatches) return [];
    const m = new Map();
    for (const g of sigmaBatches.sizes) if (isRealColour(g.colour)) m.set(g.colour, (m.get(g.colour) || 0) + g.stock);
    return [...m.entries()].map(([name, stock]) => ({ name, stock }));
  })();

  // New product: fill price, MRP, sizes and colours from Sigma once, so nothing has to be typed.
  const autoFilled = useRef(false);
  useEffect(() => {
    if (editing || !form || !sigmaLive || autoFilled.current) return;
    autoFilled.current = true;
    const patch = {};
    const rate = sigmaLive.prices?.sellingRate;
    const mrp = sigmaLive.prices?.mrp;
    if (!(Number(form.price) > 0) && rate) {
      patch.price = rate;
      patch.mrp = mrp && mrp > rate ? mrp : "";
      patch.priceConfirmed = true;
    }
    if (!form.websiteSizes.length && sigmaSizes.length) {
      const inStock = sigmaSizes.filter((s) => s.stock > 0);
      patch.websiteSizes = (inStock.length ? inStock : sigmaSizes).map((s) => ({ size: s.size }));
    }
    if (!form.colours.length && sigmaColours.length) {
      const inStock = sigmaColours.filter((c) => c.stock > 0);
      patch.colours = (inStock.length ? inStock : sigmaColours).map((c) => ({ ...blankColour(), name: c.name, hex: guessHex(c.name) }));
    }
    if (!form.colour && (patch.colours?.[0] || sigmaColours[0])) patch.colour = (patch.colours?.[0] || sigmaColours[0]).name;
    if (Object.keys(patch).length) set(patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sigmaLive, form, editing]);

  const hasSize = (size) => form.websiteSizes.some((s) => s.size === size);
  const toggleSize = (size) => set({ websiteSizes: hasSize(size) ? form.websiteSizes.filter((s) => s.size !== size) : [...form.websiteSizes, { size }] });
  const hasColour = (name) => form.colours.some((c) => c.name.trim().toUpperCase() === name.toUpperCase());
  const toggleColour = (name) => {
    if (hasColour(name)) {
      const c = form.colours.find((x) => x.name.trim().toUpperCase() === name.toUpperCase());
      if (c.images.length && !window.confirm(`Remove colour “${name}” and its ${c.images.length} photo(s) from this product?`)) return;
      set({ colours: form.colours.filter((x) => x !== c) });
    } else set({ colours: [...form.colours, { ...blankColour(), name, hex: guessHex(name) }], ...(form.colour ? {} : { colour: name }) });
  };

  const togglePriceConfirmed = (on) => {
    if (on && !(Number(form.price) > 0) && sigmaPrices?.sellingRate) {
      set({ priceConfirmed: true, price: sigmaPrices.sellingRate, mrp: sigmaPrices.mrp > sigmaPrices.sellingRate ? sigmaPrices.mrp : "" });
      toast.success(`Price filled from Sigma: ₹${sigmaPrices.sellingRate}. You can still change it.`);
    } else set({ priceConfirmed: on });
  };

  const save = async (websiteVisible = form.websiteVisible, { continueToDiscovery = false } = {}) => {
    setSaving(true);
    setErrors({});
    try {
      const body = { ...bodyOf(form), websiteVisible };
      if (editing) await api.patch(`/website-products/${activeProductId}`, body);
      else {
        const result = await api.post(`/website-products/from-sigma/${encodeURIComponent(sigmaId)}`, body);
        if (continueToDiscovery) {
          setCreatedProductId(String(result.product._id));
          setForm(formOf(result.product));
        }
      }
      toast.success(continueToDiscovery
        ? "Draft saved. Upload a reference photo, then click Find images."
        : websiteVisible ? "Saved and shown on the website." : "Saved (hidden from the website).");
      onSaved();
      if (!continueToDiscovery) onClose();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    const name = data?.product?.displayName || data?.product?.name || "this product";
    if (!window.confirm(`Delete “${name}” (Sigma ${sigmaId}) from the website database?\n\nIts photo folder and 3D model are moved to the _deleted-files folder (not destroyed). Sigma is not changed.`)) return;
    setSaving(true);
    try {
      await api.del(`/website-products/${activeProductId}`);
      toast.success(`${name} deleted.`);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const title = editing ? (data ? `Edit website product: ${data.product.displayName || data.product.name}` : "Website product")
    : `Add to website: ${sigmaProduct?.shortName || sigmaProduct?.name || ""}`;
  const subtitle = editing ? (data ? `${data.product.sku} · Sigma ${data.product.sigmaId} · saved in SQL Server (AD_STYLE_WEBSITE)` : "")
    : sigmaProduct ? `Original Sigma ID ${sigmaProduct.id} · live stock ${num(sigmaProduct.stock)} · ${sigmaProduct.status ? "Active" : "Inactive in Sigma"}` : "";

  return (
    <Shell open onClose={onClose} size="xl" title={title} subtitle={subtitle}
      footer={!readOnly && form && <>
        {editing && can("catalog:delete") && <Button variant="ghost" icon={Trash2} disabled={saving} onClick={remove} className="mr-auto">Delete</Button>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        {!editing && <Button loading={saving} disabled={saving} onClick={() => save(false, { continueToDiscovery: true })}>Save Draft & Find Images</Button>}
        <Button loading={saving} disabled={saving} onClick={() => save(false)}>{editing && form.websiteVisible ? "Save & hide" : "Save as Draft"}</Button>
        <Button variant="primary" loading={saving} disabled={saving || (sigmaProduct && !sigmaProduct.status)} onClick={() => save(true)}>{editing && form.websiteVisible ? "Save" : "Publish to Website"}</Button>
      </>}>
      {error ? <ErrorState error={error} onRetry={reload} /> : !form ? <Skeleton className="h-96" /> : (
        <fieldset disabled={readOnly || saving} className="space-y-6">
          {sigmaProduct && (
            <div className="grid gap-3 rounded-2xl bg-white/[0.04] p-4 text-sm ring-1 ring-white/[0.07] sm:grid-cols-4">
              <div><p className="text-[11px] text-ink-3">Original Sigma ID</p><p className="font-mono font-semibold text-ink">{sigmaProduct.id}</p></div>
              <div><p className="text-[11px] text-ink-3">Product name</p><p className="text-ink">{sigmaProduct.name}</p></div>
              <div><p className="text-[11px] text-ink-3">Category / variety</p><p className="text-ink">{sigmaProduct.category || "—"} · {sigmaProduct.variety || "—"}</p></div>
              <div><p className="text-[11px] text-ink-3">Live stock / Sigma status</p><p className="text-ink">{num(sigmaProduct.stock)} · {sigmaProduct.status ? "Active" : "Inactive"}</p></div>
            </div>
          )}
          {editing && <SigmaInfo sigmaId={sigmaId} />}

          {editing && (
            <ImageDiscoveryPanel
              productId={activeProductId}
              sigmaId={sigmaId}
              form={form}
              set={set}
              photosPath={photosPath}
              readOnly={readOnly || saving}
            />
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Toggle checked={form.priceConfirmed} onChange={togglePriceConfirmed} label="Price confirmed" description="On: the website shows the price. If the price is empty, Sigma's price is filled in. Off: “Ask for price on WhatsApp”." />
            <div className="rounded-2xl bg-white/[0.03] px-4 py-3 text-xs text-ink-3 ring-1 ring-white/[0.07]">
              Photos are saved in the website folder <b className="font-mono text-ink-2">products/{sigmaId || "<SigmaID>"}/</b>, the 3D model as <b className="font-mono text-ink-2">3d-models/{sigmaId || "<SigmaID>"}.glb</b>.
            </div>
          </div>

          <SigmaPriceBox prices={sigmaPrices} loading={Boolean(sigmaId) && !sigmaLive} current={Number(form.price) || 0} onUse={usePrice} disabled={readOnly || saving} />

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Website category" error={errors.websiteCategory}>
              <Select value={form.websiteCategory} onChange={(e) => set({ websiteCategory: e.target.value })}>
                <option value="">Choose…</option>
                {WEBSITE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="SKU" error={errors.sku}><Input value={form.sku} maxLength={40} onChange={(e) => set({ sku: e.target.value })} /></Field>
            <Field label="Price (₹)" error={errors.price} hint={sigmaPrices?.sellingRate && Number(form.price) === sigmaPrices.sellingRate ? "Same as the Sigma selling rate" : undefined}><Input type="number" min="0" value={form.price} onChange={(e) => set({ price: e.target.value })} /></Field>
            <Field label="MRP (₹, optional)" error={errors.mrp}><Input type="number" min="0" value={form.mrp} onChange={(e) => set({ mrp: e.target.value })} /></Field>
            <Field label="Name on the website" className="sm:col-span-2" error={errors.displayName}><Input value={form.displayName} maxLength={160} onChange={(e) => set({ displayName: e.target.value })} /></Field>
            <Field label="Main colour" hint={sigmaColours.length ? "From Sigma" : undefined}>
              {sigmaColours.length ? (
                <Select value={form.colour} onChange={(e) => set({ colour: e.target.value })}>
                  <option value="">Choose…</option>
                  {[...new Set([...sigmaColours.map((c) => c.name), ...form.colours.map((c) => c.name).filter(Boolean), form.colour].filter(Boolean))].map((name) => <option key={name} value={name}>{name}</option>)}
                </Select>
              ) : <Input value={form.colour} maxLength={60} onChange={(e) => set({ colour: e.target.value })} />}
            </Field>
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

          {sigmaSizes.length > 0 ? (
            <div>
              <CardHeader title="Sizes" subtitle="Sizes of this product in Sigma, with live stock. Tap to show or hide a size on the website." className="mb-2" />
              {errors.websiteSizes && <p className="mb-2 text-xs text-[#ff9292]">{errors.websiteSizes}</p>}
              <div className="flex flex-wrap gap-2">
                {sigmaSizes.map((s) => {
                  const on = hasSize(s.size);
                  return (
                    <button key={s.size} type="button" onClick={() => toggleSize(s.size)} aria-pressed={on}
                      className={cx("min-w-[68px] rounded-xl px-3 py-2 text-center ring-1 transition",
                        on ? "bg-accent/20 ring-accent/60" : "bg-white/[0.03] ring-white/[0.08] hover:bg-white/[0.07]")}>
                      <p className={cx("text-base font-semibold", on ? "text-ink" : "text-ink-2")}>{s.size}</p>
                      <p className={cx("text-[11px]", s.stock > 0 ? "text-[#6fe0ad]" : "text-ink-3")}>{s.stock > 0 ? `${num(s.stock)} in stock` : "out of stock"}</p>
                    </button>
                  );
                })}
                {form.websiteSizes.filter((w) => !sigmaSizes.some((s) => s.size === w.size)).map((w) => (
                  <button key={`x-${w.size}`} type="button" onClick={() => toggleSize(w.size)} title="Not a Sigma size: tap to remove"
                    className="min-w-[68px] rounded-xl bg-[#ff9292]/10 px-3 py-2 text-center ring-1 ring-[#ff9292]/40">
                    <p className="text-base font-semibold text-ink">{w.size || "?"}</p><p className="text-[11px] text-[#ff9292]">not in Sigma ✕</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
          <div>
            <CardHeader title="Sizes" subtitle={sigmaLive ? "Sigma has no sizes recorded for this product. Type the sizes offered." : "Loading sizes from Sigma…"} className="mb-2"
              actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => set({ websiteSizes: [...form.websiteSizes, { size: "" }] })}>Add size</Button>} />
            {errors.websiteSizes && <p className="mb-2 text-xs text-[#ff9292]">{errors.websiteSizes}</p>}
            <div className="flex flex-wrap gap-2">
              {form.websiteSizes.map((s, i) => (
                <div key={i} className="flex items-center gap-1 rounded-xl bg-white/[0.04] p-1.5 ring-1 ring-white/[0.07]">
                  <Input className="w-16" value={s.size} maxLength={12} placeholder="Size" onChange={(e) => set({ websiteSizes: form.websiteSizes.map((x, j) => (j === i ? { ...x, size: e.target.value } : x)) })} />
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove size ${s.size}`} onClick={() => set({ websiteSizes: form.websiteSizes.filter((_, j) => j !== i) })} />
                </div>
              ))}
            </div>
          </div>
          )}

          <div>
            {sigmaColours.length > 0 && (
              <div className="mb-3">
                <p className="mb-1.5 text-sm font-semibold text-ink">Colours in Sigma <span className="font-normal text-ink-3">· tap to add or remove</span></p>
                <div className="flex flex-wrap gap-2">
                  {sigmaColours.map((c) => {
                    const on = hasColour(c.name);
                    return (
                      <button key={c.name} type="button" onClick={() => toggleColour(c.name)} aria-pressed={on}
                        className={cx("flex items-center gap-2 rounded-xl px-3 py-2 ring-1 transition", on ? "bg-accent/20 ring-accent/60" : "bg-white/[0.03] ring-white/[0.08] hover:bg-white/[0.07]")}>
                        <span className="size-4 rounded-full ring-1 ring-white/30" style={{ background: guessHex(c.name) }} />
                        <span className="text-left"><span className="block text-sm font-semibold text-ink">{c.name}</span>
                          <span className={cx("block text-[11px]", c.stock > 0 ? "text-[#6fe0ad]" : "text-ink-3")}>{c.stock > 0 ? `${num(c.stock)} in stock` : "out of stock"}</span></span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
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
                          <Input value={img.src} placeholder="/assets/products/… or upload" onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, src: e.target.value } : x)) })} />
                        </div>
                        <label className="flex items-center gap-1 text-[11px] text-ink-3"><input type="checkbox" checked={img.fit} onChange={(e) => setColour(i, { images: c.images.map((x, j) => (j === k ? { ...x, fit: e.target.checked } : x)) })} />Cut-out</label>
                        <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove photo" onClick={() => setColour(i, { images: c.images.filter((_, j) => j !== k) })} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" icon={Plus} onClick={() => setColour(i, { images: [...c.images, { src: "", label: "", fit: false }] })}>Add photo path</Button>
                    <div className="w-60"><ImageUploader value={[]} multiple max={12} label="Upload photos" uploadPath={photosPath} onChange={(urls) => setColour(i, { images: [...c.images, ...urls.map((src) => ({ src, label: "", fit: false }))] })} /></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <PathOrUpload label="Card photo" uploadPath={photosPath} value={form.images.card} onChange={(card) => set({ images: { ...form.images, card } })} />
            <PathOrUpload label="Detail photo" uploadPath={photosPath} value={form.images.detail} onChange={(detail) => set({ images: { ...form.images, detail } })} />
            <PathOrUpload label="Rail cut-out (transparent)" uploadPath={photosPath} value={form.images.railCutout} onChange={(railCutout) => set({ images: { ...form.images, railCutout } })} />
          </div>

          <Field label="Additional gallery images" hint={`Saved in products/${sigmaId || "<SigmaID>"}/ in the website folder.`}>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {form.images.gallery.map((src, index) => (
                <div key={`${src}-${index}`} className="relative">
                  <Thumb src={previewSrc(src)} className="aspect-square w-full rounded-xl" />
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove gallery image ${index + 1}`}
                    className="absolute right-1 top-1 bg-black/70" onClick={() => set({ images: { ...form.images, gallery: form.images.gallery.filter((_, i) => i !== index) } })} />
                </div>
              ))}
              {form.images.gallery.length < 12 && <ImageUploader value={[]} multiple max={12 - form.images.gallery.length} uploadPath={photosPath} onChange={(urls) => set({ images: { ...form.images, gallery: [...form.images.gallery, ...urls] } })} label="Upload gallery images" />}
            </div>
          </Field>

          <div className="grid gap-4 sm:grid-cols-3">
            <Toggle checked={form.featuredOnRail} onChange={(featuredOnRail) => set({ featuredOnRail })} label="Featured on the rail" description="Hang this on the 3D/hanger rail (needs a rail photo)." />
            <Field label="Rail order" hint="Lower numbers hang first."><Input type="number" min="0" value={form.railOrder} onChange={(e) => set({ railOrder: e.target.value })} /></Field>
          </div>

          <Model3DField sigmaId={sigmaId} value={form.model3d} onChange={(model3d) => set({ model3d })} productId={activeProductId} disabled={readOnly || saving} />
          <p className="text-xs text-ink-3">Removed photos are moved to the website's <b className="font-mono text-ink-2">_deleted-files</b> folder when you save (nothing is destroyed).</p>
        </fieldset>
      )}
    </Shell>
  );
}

export default function WebsiteProducts() {
  const toast = useToast();
  const { can } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState("any");
  const [category, setCategory] = useState("");
  const [editing, setEditing] = useState(null);
  const { data, error, reload } = useApi("/website-products", { website: filter, websiteCategory: category || undefined, limit: 300 });

  useEffect(() => {
    const editParam = searchParams.get("edit");
    if (editParam) {
      setEditing(editParam);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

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
      <PageHeader title="Website" subtitle="Products for the AD STYLES website, stored in SQL Server (AD_STYLE_WEBSITE). Stock comes live from Sigma; prices show only when confirmed." />
      <GlassCard className="mb-5 flex gap-3 px-5 py-4">
        <Info className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden="true" />
        <ul className="space-y-1 text-sm text-ink-2">
          <li>Add products with <b className="text-ink">Products → Add product</b>: choose the Sigma product first, then add photos and details.</li>
          <li>Photos are saved in the website folder <b className="font-mono text-ink">products/&lt;SigmaID&gt;/</b>; 3D models in <b className="font-mono text-ink">3d-models/&lt;SigmaID&gt;.glb</b>.</li>
          <li>Deleted photos, models and products are moved to <b className="font-mono text-ink">_deleted-files</b>, never destroyed.</li>
        </ul>
      </GlassCard>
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
          <EmptyState icon={Globe} title="No website products yet" description="Use Products → Add product to add one from Sigma." />
        ) : (
          <Table minWidth={900}>
            <thead><tr><Th>Product</Th><Th>Category</Th><Th>Sigma (live stock)</Th><Th align="right">Price</Th><Th>3D</Th><Th>On website</Th><Th align="right"><span className="sr-only">Edit</span></Th></tr></thead>
            <tbody>
              {data.items.map((p) => (
                <Tr key={p._id}>
                  <Td>
                    <div className="flex items-center gap-3">
                      <Thumb src={previewSrc(p.cardImage)} className="size-11 rounded-xl" />
                      <div className="min-w-0"><p className="truncate font-medium text-ink">{p.displayName || p.name}</p><p className="text-xs text-ink-3">{p.sku}</p></div>
                    </div>
                  </Td>
                  <Td>{CATEGORY_LABEL[p.websiteCategory] || "—"}</Td>
                  <Td>
                    <Badge tone={p.sigmaFound === false ? "bad" : "ok"} dot>{p.sigmaId}</Badge>
                    <p className="mt-0.5 text-xs text-ink-3">{p.liveStock === undefined ? "Sigma offline" : p.sigmaFound === false ? "Not found in Sigma" : `stock ${num(p.liveStock)}`}</p>
                  </Td>
                  <Td align="right">{p.priceConfirmed ? <span className="font-semibold text-ink">{money(p.price)}</span> : <span className="text-xs text-ink-3">Not confirmed</span>}</Td>
                  <Td>{p.model3d ? <Badge tone={p.model3d.validated ? "info" : "warn"}>{p.model3d.validated ? "3D ready" : "3D not checked"}</Badge> : <span className="text-ink-3">—</span>}</Td>
                  <Td>
                    {can("catalog:write") ? (
                      <button type="button" onClick={() => quick(p, { websiteVisible: !p.websiteVisible }, p.websiteVisible ? `${p.displayName || p.name} hidden from the website.` : `${p.displayName || p.name} is now on the website.`)}
                        className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 transition", p.websiteVisible ? "bg-ok/15 text-[#6fe0ad] ring-ok/30" : "bg-white/[0.04] text-ink-3 ring-white/10 hover:text-ink")}>
                        {p.websiteVisible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}{p.websiteVisible ? "Visible" : "Hidden"}
                      </button>
                    ) : <Badge tone={p.websiteVisible ? "ok" : "neutral"}>{p.websiteVisible ? "Visible" : "Hidden"}</Badge>}
                  </Td>
                  <Td align="right"><Button size="sm" variant="ghost" onClick={() => setEditing(p._id)}>Edit</Button></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </GlassCard>
      {editing && <WebsiteEditor productId={editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}
