import { Pencil, Plus, Shirt, Star, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ConfirmDialog } from "../components/ui/overlays.jsx";
import {
  Badge, Button, EmptyState, ErrorState, GlassCard, IconButton, PageHeader, Pagination, SearchInput, Segmented, Select,
  StatusBadge, Table, TableSkeleton, Td, Th, Thumb, Toggle, Tr,
} from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { money, num } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";
import { previewSrc, WEBSITE_CATEGORIES } from "./WebsiteProducts.jsx";

const DEFAULTS = { search: "", category: "", status: "", stock: "", flag: "", sort: "newest", page: 1 };
const PAGE_SIZE = 15;
const LOW_STOCK_THRESHOLD = 5;
const CATEGORY_LABEL = Object.fromEntries(WEBSITE_CATEGORIES.map((c) => [c.value, c.label]));
const WEBSITE_STATUS = { "": "any", published: "visible", draft: "hidden" };

const stockState = (product) => {
  if (typeof product.liveStock !== "number") return "unavailable";
  if (product.liveStock <= 0) return "out";
  if (product.liveStock <= LOW_STOCK_THRESHOLD) return "low";
  return "in";
};

export default function Products() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [toDelete, setToDelete] = useState(null);

  const params = {
    website: WEBSITE_STATUS[filters.status] || "any",
    websiteCategory: filters.category || undefined,
    search: filters.search || undefined,
    limit: 500,
  };
  const { data, error, loading, reload, setData } = useApi("/website-products", params);

  const patchItem = (updated) => setData((current) => (
    current
      ? { ...current, items: current.items.map((item) => (item._id === updated._id ? { ...item, ...updated } : item)) }
      : current
  ));

  const togglePublished = async (product) => {
    const websiteVisible = !product.websiteVisible;
    patchItem({ ...product, websiteVisible });
    try {
      await api.patch(`/website-products/${product._id}`, { websiteVisible });
      toast.success(
        websiteVisible
          ? `${product.displayName || product.name} is now live on the store.`
          : `${product.displayName || product.name} is hidden from the store.`,
      );
    } catch (err) {
      patchItem(product);
      toast.error(err);
    }
  };

  const remove = async () => {
    try {
      await api.del(`/website-products/${toDelete._id}`);
      toast.success(`${toDelete.displayName || toDelete.name} was deleted.`);
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  const view = useMemo(() => {
    const allItems = data?.items || [];
    const matched = allItems.filter((product) => {
      if (filters.stock && stockState(product) !== filters.stock) return false;
      if (filters.flag === "featured" && !product.featuredOnRail) return false;
      return true;
    });

    const sorted = [...matched].sort((a, b) => {
      const nameA = a.displayName || a.name || "";
      const nameB = b.displayName || b.name || "";
      if (filters.sort === "name") return nameA.localeCompare(nameB);
      if (filters.sort === "price-asc") return (Number(a.price) || 0) - (Number(b.price) || 0);
      if (filters.sort === "price-desc") return (Number(b.price) || 0) - (Number(a.price) || 0);
      if (filters.sort === "stock-asc") {
        const sA = typeof a.liveStock === "number" ? a.liveStock : Number.MAX_SAFE_INTEGER;
        const sB = typeof b.liveStock === "number" ? b.liveStock : Number.MAX_SAFE_INTEGER;
        return sA - sB;
      }
      return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
    });

    const total = sorted.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(Number(filters.page) || 1, 1), pages);
    const start = (page - 1) * PAGE_SIZE;
    return { items: sorted.slice(start, start + PAGE_SIZE), total, page, pages, limit: PAGE_SIZE };
  }, [data, filters.flag, filters.page, filters.sort, filters.stock]);

  const filtered = Boolean(filters.search || filters.category || filters.status || filters.stock || filters.flag);

  return (
    <div>
      <PageHeader
        title="Products"
        subtitle={data ? `${num(view.total)} product${view.total === 1 ? "" : "s"}${filtered ? " match your filters" : " in your catalogue"}` : "Your catalogue"}
        actions={can("catalog:write") && <Link to="/products/new"><Button variant="primary" icon={Plus}>Add product</Button></Link>}
      />
      <GlassCard className="p-4 sm:p-6">
        <div className="mb-5 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={searchText} onChange={setSearchText} placeholder="Search name, SKU or Sigma ID…" className="w-full sm:w-72" />
            <Segmented
              size="sm"
              layoutId="product-status"
              value={filters.status}
              onChange={(status) => setFilters({ status })}
              options={[{ value: "", label: "All" }, { value: "published", label: "Published" }, { value: "draft", label: "Drafts" }]}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Select value={filters.category} onChange={(event) => setFilters({ category: event.target.value })} aria-label="Category">
              <option value="">All categories</option>
              {WEBSITE_CATEGORIES.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
            </Select>
            <Select value={filters.stock} onChange={(event) => setFilters({ stock: event.target.value })} aria-label="Stock">
              <option value="">Any stock level</option>
              <option value="in">In stock</option>
              <option value="low">Low stock</option>
              <option value="out">Out of stock</option>
              <option value="unavailable">Stock unavailable</option>
            </Select>
            <Select value={filters.flag} onChange={(event) => setFilters({ flag: event.target.value })} aria-label="Collection">
              <option value="">All collections</option>
              <option value="featured">Featured on rail</option>
            </Select>
            <Select value={filters.sort} onChange={(event) => setFilters({ sort: event.target.value })} aria-label="Sort">
              <option value="newest">Newest first</option>
              <option value="name">Name A–Z</option>
              <option value="price-asc">Price: low to high</option>
              <option value="price-desc">Price: high to low</option>
              <option value="stock-asc">Stock: lowest first</option>
            </Select>
          </div>
        </div>

        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : view.items.length === 0 ? (
          filtered ? (
            <EmptyState icon={Shirt} title="No products match these filters" action={<Button size="sm" onClick={() => { setSearchText(""); setFilters({ search: "", category: "", status: "", stock: "", flag: "" }); }}>Clear filters</Button>} />
          ) : (
            <EmptyState icon={Shirt} title="Your catalogue is empty" description="Add your first product linked to Sigma stock." action={can("catalog:write") && <Link to="/products/new"><Button variant="primary" icon={Plus}>Add product</Button></Link>} />
          )
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : ""}>
            <Table minWidth={900}>
              <thead>
                <tr><Th>Product</Th><Th>Category</Th><Th align="right">Price</Th><Th>Stock</Th><Th>Collections</Th><Th>Published</Th><Th align="right"><span className="sr-only">Actions</span></Th></tr>
              </thead>
              <tbody>
                {view.items.map((product) => {
                  const title = product.displayName || product.name;
                  const state = stockState(product);
                  return (
                    <Tr key={product._id} onClick={() => navigate(`/website?edit=${encodeURIComponent(product._id)}`)}>
                      <Td>
                        <div className="flex items-center gap-3">
                          <Thumb src={previewSrc(product.cardImage)} alt="" className="size-12 rounded-xl" />
                          <div className="min-w-0">
                            <p className="max-w-60 truncate font-medium text-ink">{title}</p>
                            <p className="text-xs text-ink-3">{product.sku}{product.brand ? ` · ${product.brand}` : ""}{product.sigmaId ? ` · ${product.sigmaId}` : ""}</p>
                          </div>
                        </div>
                      </Td>
                      <Td>{CATEGORY_LABEL[product.websiteCategory] || product.websiteCategory || "—"}</Td>
                      <Td align="right" className="whitespace-nowrap">
                        <span className="font-semibold text-ink">{product.price > 0 ? money(product.price) : "—"}</span>
                        {product.compareAtPrice > product.price && product.price > 0 && <span className="ml-1.5 text-xs text-ink-3 line-through">{money(product.compareAtPrice)}</span>}
                        {!product.priceConfirmed && <span className="ml-1.5 text-[11px] text-ink-3">(unconfirmed)</span>}
                      </Td>
                      <Td>
                        {state === "unavailable" ? <Badge>Unavailable</Badge> : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-ink tabular-nums">{num(product.liveStock)}</span>
                            {state === "out" && <StatusBadge status="out" label="Out of stock" />}
                            {state === "low" && <StatusBadge status="low" label="Low stock" />}
                          </div>
                        )}
                      </Td>
                      <Td>
                        <div className="flex gap-1.5">
                          {product.featuredOnRail ? <Badge tone="accent"><Star className="size-3" />Featured</Badge> : <span className="text-ink-3">—</span>}
                        </div>
                      </Td>
                      <Td onClick={(event) => event.stopPropagation()}>
                        {can("catalog:write") ? <Toggle checked={Boolean(product.websiteVisible)} onChange={() => togglePublished(product)} /> : <StatusBadge status={product.websiteVisible ? "published" : "draft"} />}
                      </Td>
                      <Td align="right" onClick={(event) => event.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          <IconButton icon={Pencil} label={can("catalog:write") ? `Edit ${title}` : `View ${title}`} onClick={() => navigate(`/website?edit=${encodeURIComponent(product._id)}`)} className="size-9" />
                          {can("catalog:delete") && <IconButton icon={Trash2} label={`Delete ${title}`} onClick={() => setToDelete(product)} className="size-9 hover:bg-bad/15 hover:text-[#ff8b8b]" />}
                        </div>
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination {...view} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title="Delete product?"
        confirmLabel="Delete product"
        message={<>“{toDelete?.displayName || toDelete?.name}” will be removed from the website catalogue. Its uploaded files are moved aside safely (not permanently destroyed). To hide it temporarily, unpublish it instead.</>}
      />
    </div>
  );
}
