/*
 * Product list for the ad-styles-website (read-only).
 *
 * Rules:
 *  - Only products with websiteVisible: true are included (hidden by default; the admin approves each).
 *  - Stock comes ONLY from the linked Sigma product (sigma_product_links -> Master_Inventory_Product.Stock),
 *    read live. MongoDB stock (variants, websiteSizes[].stock) is never used as a replacement.
 *    No link, or Sigma unreachable -> availability "unknown" (enquire on WhatsApp, not purchasable).
 *  - A product whose linked Sigma product is inactive (Status = 0) is not shown.
 *  - Prices are sent only when priceConfirmed is true; otherwise price is null and the site shows
 *    "Ask for price on WhatsApp".
 *  - Never sent: Sigma IDs, exact stock counts (except "only N left" at or below the low-stock
 *    threshold), cost, rack, branch, company, MongoDB variants or any credentials.
 * Nothing here writes to MongoDB or to Sigma.
 */
import { getSettings } from "../models/misc.js";
import Product from "../models/Product.js";
import SigmaProductLink from "../models/SigmaProductLink.js";
import { isSigmaUnavailable, productsByIds } from "./sigma.js";

const ASK_PRICE = "Ask for price on WhatsApp";

function availability(stock, threshold) {
  if (stock <= 0) return { status: "out_of_stock", label: "Out of stock", inStock: false, quantity: 0 };
  if (stock <= threshold) return { status: "low_stock", label: `Only ${stock} left`, inStock: true, quantity: stock };
  return { status: "in_stock", label: "In stock", inStock: true, quantity: null };
}
const UNKNOWN = { status: "unknown", label: "Ask in store for stock", inStock: null, quantity: null };

const cleanUrl = (value) => (typeof value === "string" ? value.trim() : "");

/** Colours with their photos; falls back to the single `images` set when no colours are stored. */
function coloursOf(product) {
  const colours = (product.colors || []).map((col) => ({
    name: col.name,
    hex: col.hex,
    rack: col.rackImage || "",
    images: (col.images || []).filter((img) => cleanUrl(img.src)).map((img) => ({ label: img.label || "", src: cleanUrl(img.src), fit: Boolean(img.fit) })),
  }));
  if (colours.length) return colours;
  const set = product.images || {};
  const images = [set.card, set.detail, ...(set.gallery || [])].map(cleanUrl).filter(Boolean)
    .filter((src, i, all) => all.indexOf(src) === i)
    .map((src, i) => ({ label: i === 0 ? "Front" : "Detail", src, fit: false }));
  return [{ name: product.colour || "", hex: "#cccccc", rack: "", images }];
}

function toWebsiteItem(product, sigmaRow, { threshold, stockLive }) {
  const confirmed = product.priceConfirmed === true && Number(product.price) > 0;
  const avail = sigmaRow ? availability(Number(sigmaRow.stock), threshold) : UNKNOWN;
  const sizes = (product.websiteSizes || []).map((s) => s.size).filter(Boolean);
  const images = product.images || {};
  return {
    id: product.id,
    code: product.sku,
    category: product.websiteCategory,
    kind: product.kind || "",
    type: product.type || "",
    sub: product.subcategory || "",
    name: product.displayName || product.name,
    colour: product.colour || "",
    brand: product.brand || "",
    badge: product.badge || "",
    description: product.description || "",
    fabric: product.fabric || "",
    fit: product.fit || "",
    details: (product.details || []).map((d) => ({ label: d.label, value: d.value })),
    sizes: sizes.length ? sizes : (product.sizes || []),
    colours: coloursOf(product),
    images: { card: cleanUrl(images.card), gallery: (images.gallery || []).map(cleanUrl).filter(Boolean), railCutout: cleanUrl(images.railCutout), detail: cleanUrl(images.detail) },
    model3d: product.model3d?.validated && cleanUrl(product.model3d.glbUrl) ? { glbUrl: cleanUrl(product.model3d.glbUrl), kind: product.model3d.kind } : null,
    featuredOnRail: Boolean(product.featuredOnRail),
    railOrder: Number(product.railOrder) || 0,
    priceConfirmed: confirmed,
    price: confirmed ? Number(product.price) : null,
    mrp: confirmed && Number(product.compareAtPrice) > Number(product.price) ? Number(product.compareAtPrice) : null,
    priceLabel: confirmed ? null : ASK_PRICE,
    availability: avail,
    stockSource: sigmaRow ? "sigma-live" : stockLive ? "not-linked" : "sigma-unavailable",
    purchasable: confirmed && avail.inStock === true,
  };
}

/**
 * Visible products with live Sigma stock.
 * `lookup` is the Sigma read (default: productsByIds); tests pass a stand-in so cases such as an inactive
 * Sigma product can be checked without changing Sigma.
 */
export async function websiteCatalog({ lookup = productsByIds } = {}) {
  const settings = await getSettings();
  const threshold = settings.sigmaLowStockThreshold ?? 5;
  const products = await Product.find({ websiteVisible: true, websiteCategory: { $exists: true, $ne: null } })
    .sort({ websiteCategory: 1, railOrder: 1, name: 1 }).lean();
  const links = products.length ? await SigmaProductLink.find({ websiteProduct: { $in: products.map((p) => p._id) } }).lean() : [];
  const linkOf = new Map(links.map((l) => [String(l.websiteProduct), l.sigmaId]));

  let rows = new Map();
  let stockLive = true;
  if (links.length) {
    try {
      rows = new Map((await lookup(links.map((l) => l.sigmaId))).map((r) => [r.id, r])); // exact string keys
    } catch (error) {
      if (!isSigmaUnavailable(error)) throw error;
      stockLive = false;
    }
  }

  const items = [];
  for (const product of products) {
    const sigmaId = linkOf.get(String(product._id));
    const row = sigmaId ? rows.get(sigmaId) : undefined;
    if (row && !row.status) continue; // inactive in Sigma: never shown
    items.push(toWebsiteItem(product, row, { threshold, stockLive }));
  }
  return {
    generatedAt: new Date().toISOString(),
    stockLive,
    store: { name: settings.storeName || "AD STYLE", whatsapp: settings.whatsapp || "", phone: settings.phone || "" },
    total: items.length,
    products: items,
  };
}
