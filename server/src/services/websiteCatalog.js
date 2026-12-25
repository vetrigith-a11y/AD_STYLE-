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
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { env } from "../config/env.js";
import { isAllowedR2Url } from "../config/r2.js";
import { isWebDbUnavailable, listVisibleProducts } from "./webDb.js";
import { isSigmaUnavailable, stockByIds } from "./sigma.js";

export const CATALOG_SNAPSHOT_KEY = "snapshots/catalog-public.json";
export const defaultSnapshotPath = () => resolve(env.serverRoot, process.env.CATALOG_SNAPSHOT_PATH || CATALOG_SNAPSHOT_KEY);

const ASK_PRICE = "Ask for price on WhatsApp";
const DEFAULT_SIGMA_LOW_STOCK_THRESHOLD = 5;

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
  if (isAllowedR2Url(value)) return value;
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
  const rawModelUrl = cleanUrl(product.model3d?.glbUrl);
  const publicModelUrl = product.model3d?.validated && rawModelUrl
    ? (isAllowedR2Url(rawModelUrl) ? rawModelUrl : `/api/public/website/models/${encodeURIComponent(product.id)}.glb`)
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

const FORBIDDEN_SNAPSHOT_TEXT_RE = /(sigmaId|OtherInfo|adstyle_web_ro|mongodb:\/\/|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|aws4_request)/i;

function sanitizeProductItem(item) {
  if (!item || typeof item !== "object") return null;
  const id = cleanUrl(item.id);
  if (!id || !/^web-[A-Za-z0-9]+$/.test(id)) return null;
  const confirmed = item.priceConfirmed === true && Number(item.price) > 0;
  const avail = item.availability && typeof item.availability === "object"
    ? {
      status: ["in_stock", "low_stock", "out_of_stock", "unknown"].includes(item.availability.status) ? item.availability.status : "unknown",
      label: String(item.availability.label || UNKNOWN.label).slice(0, 80),
      inStock: typeof item.availability.inStock === "boolean" ? item.availability.inStock : null,
      quantity: item.availability.status === "low_stock" && Number.isFinite(Number(item.availability.quantity))
        ? Number(item.availability.quantity)
        : (item.availability.status === "out_of_stock" ? 0 : null),
    }
    : UNKNOWN;
  const safeImages = (arr) => (Array.isArray(arr) ? arr.map(cleanUrl).filter(Boolean).slice(0, 12) : []);
  const colours = Array.isArray(item.colours)
    ? item.colours.slice(0, 20).map((col) => ({
      name: String(col?.name || "").slice(0, 60),
      hex: /^#[0-9a-fA-F]{6}$/.test(String(col?.hex || "")) ? col.hex : "#cccccc",
      rack: cleanUrl(col?.rack),
      images: Array.isArray(col?.images)
        ? col.images.slice(0, 12).map((img) => ({
          label: String(img?.label || "").slice(0, 80),
          src: cleanUrl(img?.src),
          fit: Boolean(img?.fit),
        })).filter((img) => img.src)
        : [],
    }))
    : [];
  const modelGlb = cleanUrl(item.model3d?.glbUrl);
  const out = {
    id,
    code: id,
    category: String(item.category || "").slice(0, 20),
    kind: String(item.kind || "").slice(0, 60),
    type: String(item.type || "").slice(0, 60),
    sub: String(item.sub || "").slice(0, 60),
    name: String(item.name || "").slice(0, 160),
    colour: String(item.colour || "").slice(0, 60),
    brand: String(item.brand || "").slice(0, 80),
    badge: String(item.badge || "").slice(0, 40),
    description: String(item.description || "").slice(0, 2000),
    fabric: String(item.fabric || "").slice(0, 120),
    fit: String(item.fit || "").slice(0, 60),
    details: Array.isArray(item.details)
      ? item.details.slice(0, 20).map((d) => ({ label: String(d?.label || "").slice(0, 40), value: String(d?.value || "").slice(0, 200) }))
      : [],
    sizes: Array.isArray(item.sizes) ? item.sizes.map((s) => String(s || "").slice(0, 16)).filter(Boolean).slice(0, 30) : [],
    colours,
    images: {
      card: cleanUrl(item.images?.card),
      gallery: safeImages(item.images?.gallery),
      railCutout: cleanUrl(item.images?.railCutout),
      detail: cleanUrl(item.images?.detail),
    },
    model3d: modelGlb ? { glbUrl: modelGlb, kind: item.model3d?.kind === "display" ? "display" : "tryon" } : null,
    featuredOnRail: Boolean(item.featuredOnRail),
    railOrder: Number(item.railOrder) || 0,
    priceConfirmed: confirmed,
    price: confirmed ? Number(item.price) : null,
    mrp: confirmed && Number(item.mrp) > Number(item.price) ? Number(item.mrp) : null,
    priceLabel: confirmed ? null : ASK_PRICE,
    availability: avail,
    stockSource: ["sigma-live", "sigma-unavailable", "snapshot-stale", "snapshot-cached"].includes(item.stockSource) ? item.stockSource : "sigma-unavailable",
    purchasable: confirmed && avail.inStock === true && (item.stockSource === "sigma-live" || item.stockSource === "snapshot-cached"),
  };
  if (FORBIDDEN_SNAPSHOT_TEXT_RE.test(JSON.stringify(out))) return null;
  return out;
}

/**
 * Strips any non-public field (Sigma IDs, costs, customer PII, secrets) from a catalogue snapshot.
 */
export function sanitizeCatalogSnapshot(catalog) {
  const generatedAt = typeof catalog?.generatedAt === "string" ? catalog.generatedAt : new Date().toISOString();
  const products = Array.isArray(catalog?.products) ? catalog.products.map(sanitizeProductItem).filter(Boolean) : [];
  const stockLive = Boolean(catalog?.stockLive);
  const stockStale = catalog?.stockStale !== undefined ? Boolean(catalog.stockStale) : !stockLive;
  const stockAsOf = typeof catalog?.stockAsOf === "string" ? catalog.stockAsOf : (stockLive ? generatedAt : null);
  return {
    version: 1,
    generatedAt,
    stockLive,
    stockStale,
    stockAsOf,
    store: { name: "AD STYLE", whatsapp: "", phone: "" },
    total: products.length,
    products,
  };
}

/** Marks a cached catalogue snapshot explicitly stale — never claims cached stock is live. */
export function markSnapshotStale(snapshot) {
  const clean = sanitizeCatalogSnapshot(snapshot);
  return {
    ...clean,
    stockLive: false,
    stockStale: true,
    stockAsOf: clean.stockAsOf || clean.generatedAt,
    fromSnapshot: true,
    products: clean.products.map((item) => ({
      ...item,
      availability: { ...UNKNOWN },
      stockSource: "snapshot-stale",
      purchasable: false,
    })),
  };
}

/** Writes a sanitized public catalogue snapshot atomically (local disk and/or R2 storage). */
export async function writeCatalogSnapshot(catalog, { path = defaultSnapshotPath(), storage = null } = {}) {
  const clean = sanitizeCatalogSnapshot(catalog);
  const json = `${JSON.stringify(clean, null, 2)}\n`;
  if (storage) {
    await storage.putObject(CATALOG_SNAPSHOT_KEY, Buffer.from(json, "utf8"), {
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=30, stale-while-revalidate=300",
      allowOverwrite: true,
      metadata: { kind: "catalog-snapshot" },
    });
  }
  if (path) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, json, "utf8");
    await rename(tmp, path);
  }
  return clean;
}

/** Reads and re-sanitizes the cached public catalogue snapshot; returns null if unavailable. */
export async function readCatalogSnapshot({ path = defaultSnapshotPath(), storage = null } = {}) {
  let raw = null;
  if (storage) {
    try {
      const obj = await storage.getObject(CATALOG_SNAPSHOT_KEY);
      if (obj?.exists && obj.buffer) raw = obj.buffer.toString("utf8");
    } catch {
      raw = null;
    }
  }
  if (!raw && path) {
    try {
      raw = await readFile(path, "utf8");
    } catch {
      return null;
    }
  }
  if (!raw) return null;
  try {
    return sanitizeCatalogSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Published products with live Sigma stock.
 * `lookup` is the Sigma read (default: stockByIds, returns [{ id, stock }]); tests pass a stand-in so cases
 * such as an ID missing from Sigma can be checked without changing Sigma.
 * When live AD_STYLE_WEBSITE SQL is unavailable (Shop PC OFF), returns the sanitized cached snapshot
 * with stockLive=false, stockStale=true, and stockAsOf clearly marked.
 */
export async function websiteCatalog({
  lookup = stockByIds,
  loadProducts = listVisibleProducts,
  snapshotReader = null,
  snapshotWriter = null,
  cloudMirrorWriter = null,
  cloudFallbackReader = null,
  useSnapshotFallback = false,
} = {}) {
  let products;
  try {
    products = await loadProducts();
  } catch (error) {
    if (isWebDbUnavailable(error)) {
      if (cloudFallbackReader) {
        const cloudCatalog = await cloudFallbackReader().catch(() => null);
        if (cloudCatalog) return cloudCatalog;
      }
      if (useSnapshotFallback) {
        const reader = snapshotReader || (() => readCatalogSnapshot());
        const cached = await reader();
        if (cached) return markSnapshotStale(cached);
      }
    }
    throw error;
  }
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

  if (!stockLive && cloudFallbackReader) {
    const cloudCatalog = await cloudFallbackReader().catch(() => null);
    if (cloudCatalog) return cloudCatalog;
  }

  const items = [];
  for (const product of products) {
    const sigmaId = linkOf.get(product._id);
    if (!sigmaId) continue; // not linked to an original Sigma product: not published
    const row = rows.get(sigmaId);
    if (stockLive && !row) continue; // Sigma no longer has this ID: never shown
    items.push(toWebsiteItem(product, row, { threshold: DEFAULT_SIGMA_LOW_STOCK_THRESHOLD }));
  }
  const generatedAt = new Date().toISOString();
  const result = {
    generatedAt,
    stockLive,
    stockStale: !stockLive,
    stockAsOf: stockLive ? generatedAt : null,
    store: { name: "AD STYLE", whatsapp: "", phone: "" },
    total: items.length,
    products: items,
  };
  if (stockLive && cloudMirrorWriter) {
    await cloudMirrorWriter({ products, stockRowsBySigmaId: rows, stockAsOf: generatedAt }).catch((err) => {
      console.warn(`Private cloud catalogue mirror skipped: ${err?.message || "unknown error"}`);
    });
  }
  if (snapshotWriter && stockLive) {
    await snapshotWriter(sanitizeCatalogSnapshot(result)).catch(() => {});
  }
  return result;
}
