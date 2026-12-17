import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import ImageUploader from "../components/ui/ImageUploader.jsx";
import { ConfirmDialog, Modal } from "../components/ui/overlays.jsx";
import { Badge, Button, EmptyState, ErrorState, Field, GlassCard, IconButton, Input, PageHeader, Skeleton, Textarea, Thumb, Toggle } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const blank = { name: "", slug: "", description: "", image: "", active: true, sortOrder: 0 };

function CategoryModal({ category, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !category?._id;
  const [form, setForm] = useState(() => (category ? { ...blank, ...category } : blank));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const save = async (event) => {
    event.preventDefault();
    if (form.name.trim().length < 2) return setErrors({ name: "Enter the category name." });
    setSaving(true);
    try {
      const body = { name: form.name.trim(), slug: form.slug.trim() || undefined, description: form.description.trim(), image: form.image, active: form.active, sortOrder: Number(form.sortOrder) || 0 };
      const result = isNew ? await api.post("/categories", body) : await api.put(`/categories/${category._id}`, body);
      toast.success(isNew ? `${result.category.name} was added.` : result.movedProducts ? `Saved. ${result.movedProducts} products moved to the new key.` : "Category saved.");
      onSaved();
      onClose();
    } catch (err) {
      setErrors(err.fields || {});
      toast.error(err);
    } finally {
      setSaving(false);
    }
    return undefined;
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={isNew ? "Add category" : `Edit ${category.name}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="category-form" loading={saving}>{isNew ? "Add category" : "Save"}</Button></>}
    >
      <form id="category-form" onSubmit={save} className="space-y-4" noValidate>
        <Field label="Name" required error={errors.name}>
          <Input value={form.name} onChange={(event) => set({ name: event.target.value })} error={errors.name} placeholder="e.g. Sneakers" autoFocus maxLength={80} />
        </Field>
        <Field label="Key" hint={isNew ? "Used in links and to group products. Leave empty to generate it from the name." : `Changing it moves the ${num(category.productCount)} products in this category to the new key.`} error={errors.slug}>
          <Input value={form.slug} onChange={(event) => set({ slug: event.target.value.toLowerCase() })} placeholder="sneakers" className="font-mono" maxLength={80} />
        </Field>
        <Field label="Description">
          <Textarea rows={3} value={form.description} onChange={(event) => set({ description: event.target.value })} maxLength={500} />
        </Field>
        <Field label="Image">
          <ImageUploader multiple={false} value={form.image ? [form.image] : []} onChange={(urls) => set({ image: urls[0] || "" })} aspect="aspect-[16/9]" label="Upload category image" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Display order" hint="Lower numbers appear first.">
            <Input type="number" min="0" value={form.sortOrder} onChange={(event) => set({ sortOrder: event.target.value })} />
          </Field>
          <div className="pt-6"><Toggle checked={form.active} onChange={(active) => set({ active })} label="Visible on store" /></div>
        </div>
      </form>
    </Modal>
  );
}

export default function Categories() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, reload, setData } = useApi("/categories");
  const [editing, setEditing] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const canWrite = can("catalog:write");

  const toggleActive = async (category) => {
    const active = !category.active;
    setData((current) => ({ categories: current.categories.map((entry) => (entry._id === category._id ? { ...entry, active } : entry)) }));
    try {
      await api.put(`/categories/${category._id}`, { name: category.name, slug: category.slug, description: category.description, image: category.image, active, sortOrder: category.sortOrder });
    } catch (err) {
      toast.error(err);
      reload();
    }
  };

  const remove = async () => {
    try {
      await api.del(`/categories/${toDelete._id}`);
      toast.success(`${toDelete.name} was deleted.`);
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  return (
    <div>
      <PageHeader
        title="Categories"
        subtitle="Organise your catalogue. Products are grouped by each category's key."
        actions={canWrite && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Add category</Button>}
      />
      {error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-60 rounded-3xl" />)}</div>
      ) : data.categories.length === 0 ? (
        <GlassCard>
          <EmptyState icon={Tags} title="No categories yet" description="Add categories here, or create the standard AD STYLE list with npm run seed:categories." action={canWrite && <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>Add category</Button>} />
        </GlassCard>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {data.categories.map((category, index) => (
            <GlassCard key={category._id} hover delay={Math.min(index * 0.03, 0.3)} className="group overflow-hidden">
              <div className="relative aspect-[16/9] overflow-hidden rounded-t-3xl">
                {category.image ? <Thumb src={category.image} className="size-full transition-transform duration-500 group-hover:scale-105" /> : (
                  <div className="grid size-full place-items-center bg-gradient-to-br from-[#2a231d] to-[#151210]">
                    <span className="font-display text-3xl text-gradient">{category.name.slice(0, 2)}</span>
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
                <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-lg font-semibold text-white">{category.name}</p>
                    <p className="font-mono text-[11px] text-white/60">{category.slug}</p>
                  </div>
                  {!category.active && <Badge>Hidden</Badge>}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 p-4">
                <Link to={`/products?category=${encodeURIComponent(category.slug)}`} className="text-sm text-ink-2 hover:text-accent-2">
                  <b className="text-ink">{num(category.productCount)}</b> product{category.productCount === 1 ? "" : "s"}
                </Link>
                {canWrite && (
                  <div className="flex items-center gap-1">
                    <Toggle checked={category.active} onChange={() => toggleActive(category)} />
                    <IconButton icon={Pencil} label={`Edit ${category.name}`} onClick={() => setEditing(category)} className="size-9" />
                    {can("catalog:delete") && <IconButton icon={Trash2} label={`Delete ${category.name}`} onClick={() => setToDelete(category)} className="size-9 hover:bg-bad/15 hover:text-[#ff8b8b]" />}
                  </div>
                )}
              </div>
              {category.description && <p className="-mt-2 line-clamp-2 px-4 pb-4 text-xs text-ink-3">{category.description}</p>}
            </GlassCard>
          ))}
        </div>
      )}
      {editing && <CategoryModal category={editing._id ? editing : null} onClose={() => setEditing(null)} onSaved={reload} />}
      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title="Delete category?"
        message={toDelete?.productCount ? `${toDelete.name} still has ${toDelete.productCount} product(s). Move them to another category before deleting it.` : `“${toDelete?.name}” will be deleted. This cannot be undone.`}
      />
    </div>
  );
}
