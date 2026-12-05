import { motion } from "framer-motion";
import { ArrowLeft, Boxes, Eye, ImageIcon, IndianRupee, Palette, Plus, Ruler, Save, Settings2, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import { ConfirmDialog } from "../components/ui/overlays.jsx";
import { Badge, Button, CardHeader, cx, ErrorState, Field, GlassCard, Input, PageHeader, Select, Skeleton, Textarea, Toggle } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { APPAREL_SIZES, FOOTWEAR_SIZES, LEGACY_FOOTWEAR_SIZES, WAIST_SIZES } from "../lib/constants.js";
import { money, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useStore } from "../lib/store.jsx";
import { useToast } from "../lib/toast.jsx";

let localId = 1;
const uid = () => `c${localId++}`;

const SIZE_PRESETS = [
  { label: "Clothing", sizes: APPAREL_SIZES },
  { label: "Waist", sizes: WAIST_SIZES },
  { label: "Footwear (UK)", sizes: FOOTWEAR_SIZES },
  { label: "Footwear (numeric)", sizes: LEGACY_FOOTWEAR_SIZES },
];

const skuPart = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 6) || "X";
const variantSku = (base, colorName, size) => `${(base || "SKU").toUpperCase()}-${skuPart(colorName)}-${skuPart(size)}`;
const key = (colorId, size) => `${colorId}::${size}`;

function emptyForm(lowStockThreshold = 5) {
  return {
    name: "", description: "", sku: "", category: "", brand: "AD STYLE", regularPrice: "", salePrice: "",
    fabric: "", fit: "", badge: "",
    sizes: ["S", "M", "L", "XL", "XXL"],
    colors: [{ id: uid(), name: "", hex: "#1a1a1a", images: [] }],
    tracked: true,
    variants: {},
    lowStockThreshold,
    status: "draft", featured: false, newArrival: false,
  };
}

/** Converts an API product into form state. */
function toForm(product) {
  const colors = (product.colors || []).map((color) => ({ id: uid(), name: color.name, hex: color.hex, images: color.images || [] }));
  const variants = {};
  for (const variant of product.variants || []) {
    const color = colors.find((entry) => entry.name === variant.colorName);
    if (color) variants[key(color.id, variant.size)] = { _id: variant._id, sku: variant.sku, stock: String(variant.stock), stockOriginal: variant.stock };
  }
  const onSale = product.compareAtPrice > product.price;
  return {
    name: product.name || "", description: product.description || "", sku: product.sku || "", category: product.category || "",
    brand: product.brand || "AD STYLE",
    regularPrice: String(onSale ? product.compareAtPrice : product.price ?? ""),
    salePrice: onSale ? String(product.price) : "",
    fabric: product.fabric || "", fit: product.fit || "", badge: product.badge || "",
    sizes: product.sizes || [],
    colors: colors.length ? colors : [{ id: uid(), name: "", hex: "#1a1a1a", images: [] }],
    tracked: Boolean(product.inventoryTracked),
    variants,
    lowStockThreshold: product.lowStockThreshold ?? 5,
    status: product.status || "published", featured: Boolean(product.featured), newArrival: Boolean(product.newArrival),
  };
}

function Section({ icon, title, subtitle, children, delay, actions }) {
  return (
    <GlassCard className="p-5 sm:p-6" delay={delay}>
      <CardHeader icon={icon} title={title} subtitle={subtitle} actions={actions} className="mb-5" />
      {children}
    </GlassCard>
  );
}

export default function ProductForm() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const { settings } = useStore();
  const readOnly = !can("catalog:write");
  const { data: categoryData } = useApi("/categories");
  const { data, error, reload } = useApi(isNew ? null : `/products/${id}`);
  const [form, setForm] = useState(() => emptyForm());
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [customSize, setCustomSize] = useState("");
  const [showSkus, setShowSkus] = useState(false);
  const loadedFor = useRef(null);

  useEffect(() => {
    if (data?.product && loadedFor.current !== data.product._id + data.product.updatedAt) {
      loadedFor.current = data.product._id + data.product.updatedAt;
      setForm(toForm(data.product));
    }
  }, [data]);

  useEffect(() => {
    if (isNew && settings) setForm((current) => ({ ...current, lowStockThreshold: settings.defaultLowStockThreshold ?? 5 }));
  }, [isNew, settings]);

  const set = (patch) => setForm((current) => ({ ...current, ...patch }));
  const categories = categoryData?.categories || [];

  const updateColor = (colorId, patch) => set({ colors: form.colors.map((color) => (color.id === colorId ? { ...color, ...patch } : color)) });
  const removeColor = (colorId) => set({ colors: form.colors.filter((color) => color.id !== colorId) });
  const toggleSize = (size) => set({ sizes: form.sizes.includes(size) ? form.sizes.filter((entry) => entry !== size) : [...form.sizes, size] });
  const addCustomSize = () => {
    const size = customSize.trim().toUpperCase();
    if (size && !form.sizes.includes(size)) set({ sizes: [...form.sizes, size] });
    setCustomSize("");
  };
  const setVariant = (colorId, size, patch) => set({ variants: { ...form.variants, [key(colorId, size)]: { ...(form.variants[key(colorId, size)] || {}), ...patch } } });

  const totalStock = useMemo(() => {
    if (!form.tracked) return 0;
    return form.colors.reduce((sum, color) => sum + form.sizes.reduce((inner, size) => inner + (Number(form.variants[key(color.id, size)]?.stock) || 0), 0), 0);
  }, [form]);

  const regular = Number(form.regularPrice);
  const sale = Number(form.salePrice);
  const discount = form.salePrice && regular > 0 && sale < regular ? Math.round((1 - sale / regular) * 100) : 0;

  const existingVariants = (data?.product?.variants || []).length;
  const keptVariants = form.tracked ? form.colors.reduce((count, color) => count + form.sizes.filter((size) => form.variants[key(color.id, size)]?._id).length, 0) : 0;
  const removedVariants = existingVariants - keptVariants;

  const validate = () => {
    const next = {};
    if (form.name.trim().length < 2) next.name = "Enter the product name.";
    if (form.description.trim().length < 10) next.description = "Write at least 10 characters.";
    if (!/^[A-Za-z0-9._-]{2,40}$/.test(form.sku.trim())) next.sku = "Use 2–40 letters, numbers, dots, dashes or underscores.";
    if (!form.category) next.category = "Choose a category.";
    if (!(regular > 0)) next.regularPrice = "Enter a price above 0.";
    if (form.salePrice && !(sale > 0 && sale < regular)) next.salePrice = "The sale price must be above 0 and below the regular price.";
    if (!form.colors.length) next.colors = "Add at least one colour.";
    form.colors.forEach((color, index) => {
      if (!color.name.trim()) next[`colors.${index}.name`] = "Name this colour.";
    });
    const names = form.colors.map((color) => color.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) next.colors = "Colour names must be unique.";
    if (form.tracked && !form.sizes.length) next.sizes = "Choose at least one size to track stock.";
    if (form.tracked) {
      for (const color of form.colors) {
        for (const size of form.sizes) {
          const stock = form.variants[key(color.id, size)]?.stock;
          if (stock !== undefined && stock !== "" && !/^\d+$/.test(String(stock))) next.variants = "Stock quantities must be whole numbers of 0 or more.";
        }
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const payload = () => ({
    name: form.name.trim(),
    description: form.description.trim(),
    sku: form.sku.trim().toUpperCase(),
    category: form.category,
    brand: form.brand.trim() || "AD STYLE",
    regularPrice: regular,
    salePrice: form.salePrice ? sale : null,
    fabric: form.fabric.trim(),
    fit: form.fit.trim(),
    badge: form.badge.trim(),
    sizes: form.sizes,
    colors: form.colors.map((color) => ({ name: color.name.trim(), hex: color.hex, images: color.images.map((image) => ({ src: image.src, label: image.label || "", fit: Boolean(image.fit) })) })),
    variants: form.tracked
      ? form.colors.flatMap((color) => form.sizes.map((size) => {
        const variant = form.variants[key(color.id, size)] || {};
        return {
          ...(variant._id ? { _id: variant._id, stockOriginal: variant.stockOriginal } : {}),
          colorName: color.name.trim(),
          size,
          sku: (variant.sku || variantSku(form.sku, color.name, size)).toUpperCase(),
          stock: Number(variant.stock) || 0,
        };
      }))
      : [],
    lowStockThreshold: Number(form.lowStockThreshold) || 0,
    status: form.status,
    featured: form.featured,
    newArrival: form.newArrival,
  });

  const save = async (event) => {
    event?.preventDefault();
    if (!validate()) {
      toast.error("Please fix the highlighted fields.");
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        const result = await api.post("/products", payload());
        toast.success(`${result.product.name} was created.`);
        navigate(`/products/${result.product._id}`, { replace: true });
      } else {
        const result = await api.put(`/products/${id}`, payload());
        loadedFor.current = null;
        setForm(toForm(result.product));
        toast.success("Changes saved.");
      }
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    try {
      await api.del(`/products/${id}`);
      toast.success("Product deleted.");
      navigate("/products", { replace: true });
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  if (!isNew && error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!isNew && !data) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-5 xl:grid-cols-3"><Skeleton className="h-96 xl:col-span-2" /><Skeleton className="h-96" /></div>
      </div>
    );
  }

  return (
    <form onSubmit={save} noValidate className="pb-24">
      <PageHeader
        title={isNew ? "Add product" : form.name || "Edit product"}
        subtitle={isNew ? "Create a new product for the AD STYLE store." : `${data.product.sku} · last updated ${new Date(data.product.updatedAt).toLocaleString("en-IN")}`}
        actions={
          <>
            <Link to="/products"><Button variant="ghost" icon={ArrowLeft}>Products</Button></Link>
            {!isNew && can("catalog:delete") && <Button variant="danger" icon={Trash2} onClick={() => setConfirmDelete(true)}>Delete</Button>}
          </>
        }
      />
      {readOnly && <p className="mb-5 rounded-2xl bg-info/10 px-4 py-3 text-sm text-[#9cc4ff] ring-1 ring-info/25">You can view products, but your role cannot change them.</p>}

      <fieldset disabled={readOnly} className="grid min-w-0 gap-5 xl:grid-cols-3">
        <div className="min-w-0 space-y-5 xl:col-span-2">
          <Section icon={Settings2} title="Product details" subtitle="What customers see on the product page">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Product name" required error={errors.name} className="sm:col-span-2">
                <Input value={form.name} onChange={(event) => set({ name: event.target.value })} error={errors.name} placeholder="e.g. Striped Cotton Shirt" maxLength={120} />
              </Field>
              <Field label="Description" required error={errors.description} className="sm:col-span-2">
                <Textarea rows={5} value={form.description} onChange={(event) => set({ description: event.target.value })} error={errors.description} placeholder="Fabric, fit, details and styling notes…" maxLength={4000} />
              </Field>
              <Field label="Category" required error={errors.category}>
                <Select value={form.category} onChange={(event) => set({ category: event.target.value })} error={errors.category}>
                  <option value="">Choose a category</option>
                  {categories.map((category) => <option key={category._id} value={category.slug}>{category.name}{!category.active ? " (hidden)" : ""}</option>)}
                </Select>
              </Field>
              <Field label="Brand">
                <Input value={form.brand} onChange={(event) => set({ brand: event.target.value })} maxLength={60} />
              </Field>
              <Field label="Product SKU" required error={errors.sku} hint="Variant SKUs are generated from this.">
                <Input value={form.sku} onChange={(event) => set({ sku: event.target.value.toUpperCase() })} error={errors.sku} placeholder="SH-05" maxLength={40} />
              </Field>
              <Field label="Badge" hint="Optional label, e.g. Bestseller">
                <Input value={form.badge} onChange={(event) => set({ badge: event.target.value })} maxLength={30} />
              </Field>
              <Field label="Fabric / material">
                <Input value={form.fabric} onChange={(event) => set({ fabric: event.target.value })} placeholder="Cotton, linen blend, leather…" maxLength={80} />
              </Field>
              <Field label="Fit">
                <Input value={form.fit} onChange={(event) => set({ fit: event.target.value })} placeholder="Regular, slim, relaxed…" maxLength={60} />
              </Field>
            </div>
          </Section>

          <Section icon={Palette} title="Colours & images" subtitle="Each colour has its own photos. The first photo is the cover." delay={0.05}
            actions={<Button size="sm" icon={Plus} onClick={() => set({ colors: [...form.colors, { id: uid(), name: "", hex: "#888888", images: [] }] })}>Add colour</Button>}
          >
            {errors.colors && <p className="mb-3 text-xs text-[#ff8b8b]">{errors.colors}</p>}
            <div className="space-y-4">
              {form.colors.map((color, index) => (
                <motion.div key={color.id} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
                  <div className="mb-4 flex flex-wrap items-end gap-3">
                    <Field label={`Colour ${index + 1}`} error={errors[`colors.${index}.name`]} className="min-w-40 flex-1">
                      <Input value={color.name} onChange={(event) => updateColor(color.id, { name: event.target.value })} error={errors[`colors.${index}.name`]} placeholder="e.g. Navy" maxLength={40} />
                    </Field>
                    <Field label="Swatch">
                      <div className="flex items-center gap-2">
                        <input type="color" value={color.hex} onChange={(event) => updateColor(color.id, { hex: event.target.value })} className="h-10 w-12 cursor-pointer rounded-lg border border-white/10 bg-transparent" aria-label={`Swatch for ${color.name || `colour ${index + 1}`}`} />
                        <Input value={color.hex} onChange={(event) => /^#[0-9a-fA-F]{0,6}$/.test(event.target.value) && updateColor(color.id, { hex: event.target.value })} className="w-28 font-mono" />
                      </div>
                    </Field>
                    {form.colors.length > 1 && <Button variant="ghost" icon={X} onClick={() => removeColor(color.id)} aria-label={`Remove ${color.name || "colour"}`}>Remove</Button>}
                  </div>
                  <ImageUploader
                    value={color.images.map((image) => image.src)}
                    onChange={(urls) => updateColor(color.id, { images: urls.map((src) => color.images.find((image) => image.src === src) || { src, label: "", fit: false }) })}
                    max={8}
                  />
                </motion.div>
              ))}
            </div>
          </Section>

          <Section icon={Ruler} title="Sizes" subtitle="Pick a preset or add your own sizes." delay={0.08}>
            {errors.sizes && <p className="mb-3 text-xs text-[#ff8b8b]">{errors.sizes}</p>}
            <div className="space-y-4">
              {SIZE_PRESETS.map((preset) => (
                <div key={preset.label}>
                  <p className="mb-2 text-xs font-medium text-ink-3">{preset.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {preset.sizes.map((size) => (
                      <button key={size} type="button" onClick={() => toggleSize(size)} aria-pressed={form.sizes.includes(size)} className={cx("h-9 min-w-11 rounded-xl px-3 text-sm font-medium ring-1 transition", form.sizes.includes(size) ? "bg-accent/20 text-accent-2 ring-accent/50" : "bg-white/[0.04] text-ink-2 ring-white/10 hover:bg-white/[0.08]")}>
                        {size}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <Input value={customSize} onChange={(event) => setCustomSize(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCustomSize(); } }} placeholder="Custom size, e.g. FREE" className="w-48" maxLength={10} />
                <Button size="md" icon={Plus} onClick={addCustomSize} disabled={!customSize.trim()}>Add size</Button>
              </div>
              {form.sizes.length > 0 && (
                <div className="flex flex-wrap gap-2 border-t border-white/[0.07] pt-4">
                  <span className="text-xs text-ink-3">Selected:</span>
                  {form.sizes.map((size) => (
                    <Badge key={size} tone="accent">
                      {size}
                      <button type="button" onClick={() => toggleSize(size)} aria-label={`Remove size ${size}`} className="hover:text-white"><X className="size-3" /></button>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </Section>

          <Section icon={Boxes} title="Stock by colour & size" subtitle={form.tracked ? `${num(totalStock)} units across ${form.colors.length * form.sizes.length} variants` : "Stock tracking is off for this product"} delay={0.1}
            actions={<Toggle checked={form.tracked} onChange={(tracked) => set({ tracked })} label="Track stock" />}
          >
            {!form.tracked ? (
              <p className="text-sm text-ink-2">
                Turn on stock tracking to enter quantities for each colour and size. Tracked products can be sold through orders, are deducted automatically, and raise low-stock alerts.
                {existingVariants > 0 && <span className="mt-2 block text-[#ffd27a]">Turning tracking off removes the {existingVariants} existing stock records when you save.</span>}
              </p>
            ) : form.sizes.length === 0 || form.colors.length === 0 ? (
              <p className="text-sm text-ink-3">Add colours and sizes above to build the stock table.</p>
            ) : (
              <>
                {errors.variants && <p className="mb-3 text-xs text-[#ff8b8b]">{errors.variants}</p>}
                <div className="-mx-1 overflow-x-auto px-1">
                  <table className="w-full border-separate border-spacing-1.5 text-sm" style={{ minWidth: 120 + form.sizes.length * 96 }}>
                    <thead>
                      <tr>
                        <th className="text-left text-[11px] font-semibold tracking-wider text-ink-3 uppercase">Colour</th>
                        {form.sizes.map((size) => <th key={size} className="text-center text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{size}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {form.colors.map((color) => (
                        <tr key={color.id}>
                          <td className="pr-2">
                            <span className="flex items-center gap-2 whitespace-nowrap text-ink">
                              <span className="size-3.5 rounded-full ring-1 ring-white/30" style={{ background: color.hex }} />
                              {color.name || <span className="text-ink-3">Unnamed</span>}
                            </span>
                          </td>
                          {form.sizes.map((size) => {
                            const variant = form.variants[key(color.id, size)] || {};
                            const stock = Number(variant.stock) || 0;
                            return (
                              <td key={size} className="align-top">
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min="0"
                                  step="1"
                                  value={variant.stock ?? ""}
                                  placeholder="0"
                                  onChange={(event) => setVariant(color.id, size, { stock: event.target.value })}
                                  className={cx("field h-10 text-center tabular-nums", variant.stock !== undefined && variant.stock !== "" && (stock === 0 ? "border-bad/40" : stock <= Number(form.lowStockThreshold) ? "border-warn/40" : ""))}
                                  aria-label={`Stock for ${color.name || "colour"} size ${size}`}
                                />
                                {showSkus && (
                                  <input
                                    value={variant.sku ?? variantSku(form.sku, color.name, size)}
                                    onChange={(event) => setVariant(color.id, size, { sku: event.target.value.toUpperCase() })}
                                    className="field mt-1 h-8 px-2 text-center font-mono text-[10px]"
                                    aria-label={`SKU for ${color.name || "colour"} size ${size}`}
                                  />
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
                  <Field label="Low-stock alert at" hint="Alert when a variant has this many or fewer left." className="w-52">
                    <Input type="number" min="0" value={form.lowStockThreshold} onChange={(event) => set({ lowStockThreshold: event.target.value })} />
                  </Field>
                  <Button size="sm" variant="ghost" onClick={() => setShowSkus((value) => !value)}>{showSkus ? "Hide variant SKUs" : "Edit variant SKUs"}</Button>
                </div>
                {!isNew && removedVariants > 0 && (
                  <p className="mt-3 rounded-xl bg-warn/10 px-3 py-2 text-xs text-[#ffd27a] ring-1 ring-warn/25">
                    Saving will remove {removedVariants} variant{removedVariants === 1 ? "" : "s"} whose colour or size you deleted. Their stock is recorded in the inventory history.
                  </p>
                )}
                {!isNew && <p className="mt-3 text-[11px] text-ink-3">Stock edits here are saved as adjustments. Orders placed while this page is open are not overwritten.</p>}
              </>
            )}
          </Section>
        </div>

        <div className="min-w-0 space-y-5">
          <Section icon={IndianRupee} title="Pricing" subtitle="Prices in Indian rupees" delay={0.06}>
            <div className="space-y-4">
              <Field label="Regular price (MRP)" required error={errors.regularPrice}>
                <Input type="number" min="0" step="1" value={form.regularPrice} onChange={(event) => set({ regularPrice: event.target.value })} error={errors.regularPrice} placeholder="1999" />
              </Field>
              <Field label="Sale price" error={errors.salePrice} hint="Leave empty when not on sale.">
                <Input type="number" min="0" step="1" value={form.salePrice} onChange={(event) => set({ salePrice: event.target.value })} error={errors.salePrice} placeholder="1499" />
              </Field>
              {regular > 0 && (
                <div className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/[0.07]">
                  <p className="text-xs text-ink-3">Customers pay</p>
                  <p className="mt-1 flex items-baseline gap-2">
                    <span className="text-2xl font-semibold text-ink">{money(discount ? sale : regular)}</span>
                    {discount > 0 && <span className="text-sm text-ink-3 line-through">{money(regular)}</span>}
                    {discount > 0 && <Badge tone="ok">{discount}% off</Badge>}
                  </p>
                </div>
              )}
            </div>
          </Section>

          <Section icon={Eye} title="Visibility" subtitle="Where this product appears" delay={0.09}>
            <div className="space-y-5">
              <Toggle checked={form.status === "published"} onChange={(value) => set({ status: value ? "published" : "draft" })} label="Published" description="Visible and purchasable on the storefront." />
              <Toggle checked={form.featured} onChange={(featured) => set({ featured })} label="Featured" description="Highlight in featured collections." />
              <Toggle checked={form.newArrival} onChange={(newArrival) => set({ newArrival })} label="New arrival" description="Show in the New Arrivals collection." />
            </div>
          </Section>

          <Section icon={ImageIcon} title="Preview" subtitle="Cover image and price" delay={0.12}>
            <div className="overflow-hidden rounded-2xl bg-white/[0.04] ring-1 ring-white/[0.07]">
              <div className="aspect-[4/5] bg-black/30">
                {form.colors[0]?.images[0]?.src ? <img src={form.colors[0].images[0].src} alt="" className="size-full object-cover" /> : <div className="grid size-full place-items-center text-xs text-ink-3">No image yet</div>}
              </div>
              <div className="p-4">
                {form.badge && <Badge tone="accent">{form.badge}</Badge>}
                <p className="mt-2 font-medium text-ink">{form.name || "Product name"}</p>
                <p className="text-sm text-ink-2">{regular > 0 ? money(discount ? sale : regular) : "—"}</p>
                <div className="mt-2 flex gap-1.5">{form.colors.map((color) => <span key={color.id} className="size-4 rounded-full ring-1 ring-white/30" style={{ background: color.hex }} title={color.name} />)}</div>
              </div>
            </div>
          </Section>
        </div>
      </fieldset>

      {!readOnly && (
        <motion.div initial={{ y: 80 }} animate={{ y: 0 }} className="glass-strong no-print fixed inset-x-4 bottom-4 z-30 flex items-center justify-between gap-3 rounded-2xl px-4 py-3 lg:left-auto lg:right-8 lg:w-auto">
          <p className="hidden text-xs text-ink-3 sm:block">{form.status === "published" ? "Will be live on the store" : "Saved as a draft (hidden)"}</p>
          <div className="flex flex-1 justify-end gap-2 sm:flex-none">
            <Link to="/products"><Button variant="ghost">Cancel</Button></Link>
            <Button type="submit" variant="primary" icon={Save} loading={saving}>{isNew ? "Create product" : "Save changes"}</Button>
          </div>
        </motion.div>
      )}

      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={remove} title="Delete product?" confirmLabel="Delete product" message={`“${form.name}” and its reviews will be removed. Past orders keep their own copy of the product details. This cannot be undone.`} />
    </form>
  );
}
