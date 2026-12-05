import { Pencil, Plus, Shirt, Sparkles, Star, Trash2 } from "lucide-react";
import { useState } from "react";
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

const DEFAULTS = { search: "", category: "", status: "", stock: "", flag: "", sort: "newest", page: 1 };

export default function Products() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const [toDelete, setToDelete] = useState(null);
  const params = { ...filters, limit: 15 };
  const { data, error, loading, reload, setData } = useApi("/products", params);
  const { data: categoryData } = useApi("/categories");
  const categories = categoryData?.categories || [];
  const categoryName = (slug) => categories.find((category) => category.slug === slug)?.name || slug;

  const patchItem = (updated) => setData((current) => ({ ...current, items: current.items.map((item) => (item._id === updated._id ? { ...item, ...updated } : item)) }));

  const toggleStatus = async (product) => {
    const status = product.status === "published" ? "draft" : "published";
    patchItem({ ...product, status });
    try {
      await api.patch(`/products/${product._id}/status`, { status });
      toast.success(status === "published" ? `${product.name} is now live on the store.` : `${product.name} is hidden from the store.`);
    } catch (err) {
      patchItem(product);
      toast.error(err);
    }
  };

  const remove = async () => {
    try {
      await api.del(`/products/${toDelete._id}`);
      toast.success(`${toDelete.name} was deleted.`);
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  const filtered = Boolean(filters.search || filters.category || filters.status || filters.stock || filters.flag);

  return (
    <div>
      <PageHeader
        title="Products"
        subtitle={data ? `${num(data.total)} product${data.total === 1 ? "" : "s"}${filtered ? " match your filters" : " in your catalogue"}` : "Your catalogue"}
        actions={can("catalog:write") && <Link to="/products/new"><Button variant="primary" icon={Plus}>Add product</Button></Link>}
      />
      <GlassCard className="p-4 sm:p-6">
        <div className="mb-5 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={searchText} onChange={setSearchText} placeholder="Search name, SKU or brand…" className="w-full sm:w-72" />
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
              {categories.map((category) => <option key={category._id} value={category.slug}>{category.name}</option>)}
            </Select>
            <Select value={filters.stock} onChange={(event) => setFilters({ stock: event.target.value })} aria-label="Stock">
              <option value="">Any stock level</option>
              <option value="in">In stock</option>
              <option value="low">Low stock</option>
              <option value="out">Has sold-out variants</option>
              <option value="untracked">Stock not set up</option>
            </Select>
            <Select value={filters.flag} onChange={(event) => setFilters({ flag: event.target.value })} aria-label="Collection">
              <option value="">All collections</option>
              <option value="featured">Featured</option>
              <option value="newArrival">New arrivals</option>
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

        {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <TableSkeleton /> : data.items.length === 0 ? (
          filtered ? (
            <EmptyState icon={Shirt} title="No products match these filters" action={<Button size="sm" onClick={() => { setSearchText(""); setFilters({ search: "", category: "", status: "", stock: "", flag: "" }); }}>Clear filters</Button>} />
          ) : (
            <EmptyState icon={Shirt} title="Your catalogue is empty" description="Add your first product, or seed the storefront's existing catalogue (see the README)." action={can("catalog:write") && <Link to="/products/new"><Button variant="primary" icon={Plus}>Add product</Button></Link>} />
          )
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : ""}>
            <Table minWidth={900}>
              <thead>
                <tr><Th>Product</Th><Th>Category</Th><Th align="right">Price</Th><Th>Stock</Th><Th>Collections</Th><Th>Published</Th><Th align="right"><span className="sr-only">Actions</span></Th></tr>
              </thead>
              <tbody>
                {data.items.map((product) => (
                  <Tr key={product._id} onClick={() => navigate(`/products/${product._id}`)}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <Thumb src={product.image} alt="" className="size-12 rounded-xl" />
                        <div className="min-w-0">
                          <p className="max-w-60 truncate font-medium text-ink">{product.name}</p>
                          <p className="text-xs text-ink-3">{product.sku} · {product.brand}</p>
                        </div>
                      </div>
                    </Td>
                    <Td>{categoryName(product.category)}</Td>
                    <Td align="right" className="whitespace-nowrap">
                      <span className="font-semibold text-ink">{money(product.price)}</span>
                      {product.compareAtPrice > 0 && <span className="ml-1.5 text-xs text-ink-3 line-through">{money(product.compareAtPrice)}</span>}
                    </Td>
                    <Td>
                      {!product.inventoryTracked ? <Badge>Not set up</Badge> : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-ink tabular-nums">{num(product.totalStock)}</span>
                          {product.outOfStockVariants > 0 && <StatusBadge status="out" label={`${product.outOfStockVariants} sold out`} />}
                          {product.lowStockVariants > 0 && <StatusBadge status="low" label={`${product.lowStockVariants} low`} />}
                        </div>
                      )}
                    </Td>
                    <Td>
                      <div className="flex gap-1.5">
                        {product.featured && <Badge tone="accent"><Star className="size-3" />Featured</Badge>}
                        {product.newArrival && <Badge tone="info"><Sparkles className="size-3" />New</Badge>}
                        {!product.featured && !product.newArrival && <span className="text-ink-3">—</span>}
                      </div>
                    </Td>
                    <Td onClick={(event) => event.stopPropagation()}>
                      {can("catalog:write") ? <Toggle checked={product.status === "published"} onChange={() => toggleStatus(product)} /> : <StatusBadge status={product.status} />}
                    </Td>
                    <Td align="right" onClick={(event) => event.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        <IconButton icon={Pencil} label={can("catalog:write") ? `Edit ${product.name}` : `View ${product.name}`} onClick={() => navigate(`/products/${product._id}`)} className="size-9" />
                        {can("catalog:delete") && <IconButton icon={Trash2} label={`Delete ${product.name}`} onClick={() => setToDelete(product)} className="size-9 hover:bg-bad/15 hover:text-[#ff8b8b]" />}
                      </div>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <Pagination {...data} onChange={(page) => setFilters({ page })} />
          </div>
        )}
      </GlassCard>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title="Delete product?"
        confirmLabel="Delete product"
        message={<>“{toDelete?.name}” will be removed from the store along with its reviews. Past orders keep their own copy of the product details. This cannot be undone. To hide it temporarily, unpublish it instead.</>}
      />
    </div>
  );
}
