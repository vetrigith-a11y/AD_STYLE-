/*
 * Product list for the ad-styles-website (read-only).
 *
 * Rules:
 *  - Only PUBLISHED products are included: websiteVisible: true AND linked to one original Sigma product
 *    (sigma_product_links.sigmaId = Master_Inventory_Product.ID; each Sigma ID backs at most one product).
 *  - Stock comes ONLY from that Sigma product, read live on every request: the query reads just
 *    Master_Inventory_Product.ID and .Stock (stockByIds). Nothing from Sigma is stored in MongoDB, and
 *    MongoDB stock (variants, websiteSizes[].stock) is never used as a replacement.
 *  - A linked ID that Sigma no longer has is not shown. Sigma unreachable -> products are shown with
 *    availability "unknown" (enquire on WhatsApp, not purchasable).
 *  - Prices are sent only when priceConfirmed is true; otherwise price is null and the site shows
 *    "Ask for price on WhatsApp".
 *  - Never sent: Sigma IDs, exact stock counts (except "only N left" at or below the low-stock
 *    threshold), cost, rack, branch, company, MongoDB variants or any credentials.
 * Products come from SQL Server (AD_STYLE_WEBSITE, see services/webDb.js); each carries its exact Sigma ID.
 * Nothing here writes to the website database or to Sigma.
 */
import { getSettings } from "../models/misc.js";
import { listVisibleProducts } from "./webDb.js";
import { isSigmaUnavailable, stockByIds } from "./sigma.js";
import { createHash } from "node:crypto";

const ASK_PRICE = "Ask for price on WhatsApp";

function availability(stock, threshold) {
  if (stock <= 0) return { status: "out_of_stock", label: "Out of stock", inStock: false, quantity: 0 };
  if (stock <= threshold) return { status: "low_stock", label: `Only ${stock} left`, inStock: true, quantity: stock };
  return { status: "in_stock", label: "In stock", inStock: true, quantity: null };
}
const UNKNOWN = { status: "unknown", label: "Ask in store for stock", inStock: null, quantity: null };

const cleanUrl = (value) => (typeof value === "string" ? value.trim() : "");

function publicImageSrc(product, src) {
  const value = cleanUrl(src);
  if (!value) return "";
  if (!/^\/assets\/products\//.test(value)) return value;
  const hash = createHash("sha256").update(value).digest("hex").slice(0, 16);
  return `/api/public/website/images/${encodeURIComponent(product.id)}/${hash}`;
}

/** Colours with their photos; falls back to the single `images` set when no colours are stored. */
function coloursOf(product) {
  const colours = (product.colors || []).map((col) => ({
    name: col.name,
    hex: col.hex,
    rack: publicImageSrc(product, col.rackImage || ""),
    images: (col.images || []).filter((img) => cleanUrl(img.src)).map((img) => ({ label: img.label || "", src: publicImageSrc(product, img.src), fit: Boolean(img.fit) })),
  }));
  if (colours.length) return colours;
  const set = product.images || {};
  const images = [set.card, set.detail, ...(set.gallery || [])].map(cleanUrl).filter(Boolean)
    .filter((src, i, all) => all.indexOf(src) === i)
    .map((src, i) => ({ label: i === 0 ? "Front" : "Detail", src: publicImageSrc(product, src), fit: false }));
  return [{ name: product.colour || "", hex: "#cccccc", rack: "", images }];
}

function toWebsiteItem(product, sigmaRow, { threshold }) {
  const confirmed = product.priceConfirmed === true && Number(product.price) > 0;
  const avail = sigmaRow ? availability(Number(sigmaRow.stock), threshold) : UNKNOWN;
  const sizes = (product.websiteSizes || []).map((s) => s.size).filter(Boolean);
  const images = product.images || {};
  const publicCode = product.id || "";
  const publicModelUrl = product.model3d?.validated && cleanUrl(product.model3d.glbUrl)
    ? `/api/public/website/models/${encodeURIComponent(product.id)}.glb`
    : null;
  return {
    id: product.id,
    code: publicCode,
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
    images: {
      card: publicImageSrc(product, images.card),
      gallery: (images.gallery || []).map((src) => publicImageSrc(product, src)).filter(Boolean),
      railCutout: publicImageSrc(product, images.railCutout),
      detail: publicImageSrc(product, images.detail),
    },
    model3d: publicModelUrl ? { glbUrl: publicModelUrl, kind: product.model3d.kind } : null,
    featuredOnRail: Boolean(product.featuredOnRail),
    railOrder: Number(product.railOrder) || 0,
    priceConfirmed: confirmed,
    price: confirmed ? Number(product.price) : null,
    mrp: confirmed && Number(product.compareAtPrice) > Number(product.price) ? Number(product.compareAtPrice) : null,
    priceLabel: confirmed ? null : ASK_PRICE,
    availability: avail,
    stockSource: sigmaRow ? "sigma-live" : "sigma-unavailable",
    purchasable: confirmed && avail.inStock === true,
  };
}

/**
 * Published products with live Sigma stock.
 * `lookup` is the Sigma read (default: stockByIds, returns [{ id, stock }]); tests pass a stand-in so cases
 * such as an ID missing from Sigma can be checked without changing Sigma.
 */
export async function websiteCatalog({ lookup = stockByIds } = {}) {
  const settings = await getSettings();
  const threshold = settings.sigmaLowStockThreshold ?? 5;
  const products = await listVisibleProducts();
  const linkOf = new Map(products.map((p) => [p._id, p.sigmaId]));
  const links = products.filter((p) => p.sigmaId).map((p) => ({ sigmaId: p.sigmaId }));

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
    const sigmaId = linkOf.get(product._id);
    if (!sigmaId) continue; // not linked to an original Sigma product: not published
    const row = rows.get(sigmaId);
    if (stockLive && !row) continue; // Sigma no longer has this ID: never shown
    items.push(toWebsiteItem(product, row, { threshold }));
  }
  return {
    generatedAt: new Date().toISOString(),
    stockLive,
    store: { name: settings.storeName || "AD STYLE", whatsapp: settings.whatsapp || "", phone: settings.phone || "" },
    total: items.length,
    products: items,
  };
}
