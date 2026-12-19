/*
 * Pure formatting and filtering helpers retained for legacy Sigma catalogue tests.
 * The MongoDB-backed Sigma catalogue is disabled; the storefront uses the SQL website catalogue.
 */

/** "FOOTWEAR" / "Footwear" -> "Footwear", "F/S SHIRT" -> "F/S Shirt", "T-Shirt" -> "T-Shirt", "Unisex B&G" -> "Unisex B&G". */
export function displayLabel(value) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!text) return "";
  return text.split(" ").map((word) => {
    if (/[/&]/.test(word) && word.length <= 4) return word.toUpperCase();
    return word.split("-").map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part)).join("-");
  }).join(" ");
}

export const slugOf = (label) => label.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Categories -> sub-categories with counts, derived from the published catalogue. */
export function categoriesOf(items) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item.categorySlug) || { slug: item.categorySlug, name: item.category, count: 0, inStock: 0, subcategories: new Map() };
    group.count += 1;
    if (item.availability.purchasable) group.inStock += 1;
    if (item.subcategory) {
      const sub = group.subcategories.get(item.subcategorySlug) || { slug: item.subcategorySlug, name: item.subcategory, count: 0 };
      sub.count += 1;
      group.subcategories.set(item.subcategorySlug, sub);
    }
    groups.set(item.categorySlug, group);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, subcategories: [...g.subcategories.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Filter, sort and paginate the published catalogue. Exact Sigma ID matches come first in search. */
export function queryCatalog(items, { category = "", subcategory = "", search = "", availability: avail = "all", sort = "featured", page = 1, limit = 24 }) {
  const term = search.trim();
  const lower = term.toLowerCase();
  let list = items.filter((item) =>
    (!category || item.categorySlug === category)
    && (!subcategory || item.subcategorySlug === subcategory)
    && (avail === "all" || item.availability.purchasable)
    && (!term || item.id === term || [item.name, item.brand, item.subcategory].some((v) => String(v).toLowerCase().includes(lower))));
  const byName = (a, b) => a.name.localeCompare(b.name);
  const sorters = {
    featured: (a, b) => Number(b.featured) - Number(a.featured) || Number(b.hasImages) - Number(a.hasImages) || Number(b.availability.purchasable) - Number(a.availability.purchasable) || byName(a, b),
    name: byName,
    newest: (a, b) => new Date(b.publishedAt) - new Date(a.publishedAt) || byName(a, b),
    "price-asc": (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || byName(a, b),
    "price-desc": (a, b) => (b.price ?? -1) - (a.price ?? -1) || byName(a, b),
  };
  list = [...list].sort(sorters[sort] || sorters.featured);
  if (term) list.sort((a, b) => Number(b.id === term) - Number(a.id === term));
  const total = list.length;
  const start = (page - 1) * limit;
  return { items: list.slice(start, start + limit), total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

/** Suggested listing values for a Sigma product (pre-filled in the admin review form). */
export function suggestedListing(row) {
  return {
    displayName: (row.ShortName ?? "").trim() || row.Name,
    brand: (row.Kind ?? "").trim(), // Sigma "Kind" holds brand names (Bata, Campus, …); kept as spelled

    category: displayLabel(row.Category),
    subcategory: displayLabel(row.Variety),
  };
}
