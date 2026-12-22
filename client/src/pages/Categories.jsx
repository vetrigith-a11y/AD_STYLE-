import { Tags } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { EmptyState, ErrorState, GlassCard, PageHeader, Skeleton } from "../components/ui/primitives.jsx";
import { num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";
import { WEBSITE_CATEGORIES } from "./WebsiteProducts.jsx";

export default function Categories() {
  const { data, error, reload } = useApi("/website-products", { limit: 500 });

  const categories = useMemo(() => {
    const items = data?.items || [];
    const counts = {};
    const visibleCounts = {};
    for (const product of items) {
      const key = product.websiteCategory;
      if (!key) continue;
      counts[key] = (counts[key] || 0) + 1;
      if (product.websiteVisible) visibleCounts[key] = (visibleCounts[key] || 0) + 1;
    }
    return WEBSITE_CATEGORIES.map((cat) => ({
      slug: cat.value,
      name: cat.label,
      productCount: counts[cat.value] || 0,
      visibleCount: visibleCounts[cat.value] || 0,
    }));
  }, [data]);

  return (
    <div>
      <PageHeader
        title="Categories"
        subtitle="SQL website catalogue categories. Products are grouped by each category's key."
      />
      {error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-52 rounded-3xl" />)}</div>
      ) : categories.length === 0 ? (
        <GlassCard>
          <EmptyState icon={Tags} title="No categories yet" description="Website categories appear here once products are added." />
        </GlassCard>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {categories.map((category, index) => (
            <GlassCard key={category.slug} hover delay={Math.min(index * 0.02, 0.08)} className="group overflow-hidden">
              <div className="relative aspect-[16/9] overflow-hidden rounded-t-3xl">
                <div className="grid size-full place-items-center bg-gradient-to-br from-[#2a231d] to-[#151210]">
                  <span className="font-display text-3xl text-gradient">{category.name.slice(0, 2)}</span>
                </div>
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
                <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-lg font-semibold text-white">{category.name}</p>
                    <p className="font-mono text-[11px] text-white/60">{category.slug}</p>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 p-4">
                <Link to={`/products?category=${encodeURIComponent(category.slug)}`} className="text-sm text-ink-2 hover:text-accent-2">
                  <b className="text-ink">{num(category.productCount)}</b> product{category.productCount === 1 ? "" : "s"}
                </Link>
                <span className="text-xs text-ink-3">{num(category.visibleCount)} live</span>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}
