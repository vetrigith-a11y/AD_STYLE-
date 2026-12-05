/*
 * Customer catalogue built from Sigma (live, read-only) + admin listings (MongoDB).
 *
 * Only Sigma products that an admin has PUBLISHED appear. Every value shown to customers is either
 * live from Sigma (ID, names, category, variety, stock, status) or entered by the admin (photos,
 * display name, brand confirmation, description). Nothing is invented.
 * Never exposed: Rack, Branch, Company, cost (OtherInfo4), accounts, customer data.
 * Prices (OtherInfo3 = MRP, OtherInfo5 = selling price; meanings still to be confirmed) are only
 * included when the owner has switched on "sigmaPricesEnabled" in Settings.
 */
import { getSettings } from "../models/misc.js";
import SigmaListing from "../models/SigmaListing.js";
import { readQuery } from "./sqlServer.js";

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

const priceValue = (raw) => {
  const n = Number(String(raw ?? "").trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

/** All Sigma products with the columns the catalogue may use (prices only when enabled). */
async function sigmaRows(withPrices) {
  return readQuery(`
    SELECT ID, Name, ShortName, Category, Variety, Kind, Stock, Status${withPrices ? ", OtherInfo3, OtherInfo5" : ""}
    FROM dbo.Master_Inventory_Product`);
}

function availability(stock, threshold) {
  if (stock <= 0) return { status: "out_of_stock", label: "Out of stock", purchasable: false, quantity: 0 };
  if (stock <= threshold) return { status: "low_stock", label: `Only ${stock} left`, purchasable: true, quantity: stock };
  return { status: "in_stock", label: "In stock", purchasable: true, quantity: null }; // exact count not disclosed when plentiful
}

/** One customer-safe product object. */
function toCatalogItem(row, listing, { threshold, withPrices }) {
  const category = listing.categoryOverride || displayLabel(row.Category) || "Other";
  const subcategory = listing.subcategoryOverride || displayLabel(row.Variety) || "";
  const item = {
    sigmaId: row.ID, // exact Sigma product number, never modified
    name: listing.displayName || (row.ShortName ?? "").trim() || row.Name,
    modelCode: row.Name,
    category,
    categorySlug: slugOf(category),
    subcategory,
    subcategorySlug: subcategory ? slugOf(subcategory) : "",
    brand: listing.brand || "",
    description: listing.description || "",
    images: listing.images || [],
    hasImages: (listing.images || []).length > 0,
    featured: Boolean(listing.featured),
    availability: availability(Number(row.Stock), threshold),
    publishedAt: listing.publishedAt || listing.updatedAt,
  };
  if (withPrices) {
    const mrp = priceValue(row.OtherInfo3);
    const price = priceValue(row.OtherInfo5);
    item.mrp = mrp;
    item.price = price;
  }
  return item;
}

/** Full published catalogue (live). Small enough (<= 878 products) to build per request. */
export async function publishedCatalog() {
  const settings = await getSettings();
  const threshold = settings.sigmaLowStockThreshold ?? 5;
  const withPrices = Boolean(settings.sigmaPricesEnabled);
  const listings = await SigmaListing.find({ published: true }).lean();
  if (!listings.length) return { items: [], withPrices, store: storeInfo(settings) };
  const rows = await sigmaRows(withPrices);
  const byId = new Map(rows.map((r) => [r.ID, r])); // exact string keys
  const items = [];
  for (const listing of listings) {
    const row = byId.get(listing.sigmaId);
    if (!row) continue; // listed ID no longer exists in Sigma: never shown
    if (!(row.Status === true || row.Status === 1)) continue; // inactive in Sigma: never shown
    items.push(toCatalogItem(row, listing, { threshold, withPrices }));
  }
  return { items, withPrices, store: storeInfo(settings) };
}

function storeInfo(settings) {
  return { name: settings.storeName, whatsapp: settings.whatsapp || "", phone: settings.phone || "" };
}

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
    && (!term || item.sigmaId === term || [item.name, item.modelCode, item.brand, item.subcategory, item.sigmaId].some((v) => String(v).toLowerCase().includes(lower))));
  const byName = (a, b) => a.name.localeCompare(b.name);
  const sorters = {
    featured: (a, b) => Number(b.featured) - Number(a.featured) || Number(b.hasImages) - Number(a.hasImages) || Number(b.availability.purchasable) - Number(a.availability.purchasable) || byName(a, b),
    name: byName,
    newest: (a, b) => new Date(b.publishedAt) - new Date(a.publishedAt) || byName(a, b),
    "price-asc": (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || byName(a, b),
    "price-desc": (a, b) => (b.price ?? -1) - (a.price ?? -1) || byName(a, b),
  };
  list = [...list].sort(sorters[sort] || sorters.featured);
  if (term) list.sort((a, b) => Number(b.sigmaId === term) - Number(a.sigmaId === term));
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
