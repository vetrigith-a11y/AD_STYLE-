/*
 * Public, READ-ONLY product API for ad-styles-website: /api/public/website/*
 *   GET /products     JSON
 *   GET /catalog.js   the same data as a script (window.ADS_CATALOG = {...}), so the static site can load
 *                     it with a plain <script> tag before its own code runs (no CORS setup needed).
 * Only GET is routed; any other method falls through to 404. Nothing here writes anywhere.
 */
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readCatalogSnapshot, websiteCatalog, writeCatalogSnapshot } from "../services/websiteCatalog.js";
import { r2Configured, storageMode } from "../config/r2.js";
import { defaultObjectStorage } from "../services/objectStorage.js";
import { isWebDbUnavailable, listVisibleProducts } from "../services/webDb.js";
import { assetCandidateUrls, streamRemoteAsset } from "../services/websiteAssetProxy.js";
import mongoose from "mongoose";
import { offlineCatalogMirrorEnabled, offlineCloudCheckoutEnabled, offlineSnapshotMaxAgeHours } from "../config/customerCommerce.js";
import { mirrorLiveCatalogToCloud } from "../services/cloudCatalogMirror.js";
import { readSanitizedCloudCatalog } from "../services/cloudCheckoutService.js";
import { sqlHealthBreakers } from "../services/sqlHealthBreaker.js";
import { stockByIds } from "../services/sigma.js";
import { fileOfWebPath } from "../services/websiteFiles.js";

const SNAPSHOT_MIN_INTERVAL_MS = 60 * 1000;
const CATALOG_FRESH_MS = 20 * 1000;
const CATALOG_STALE_MS = 120 * 1000;
let lastSnapshotWriteAt = 0;
let lastSnapshotHash = "";
let cachedCatalog = null;
let cachedCatalogAt = 0;
let catalogInFlight = null;
let cachedVisibleProducts = null;
let cachedVisibleProductsAt = 0;
let visibleProductsInFlight = null;

function weakEtagOf(payload) {
  return `W/"${createHash("sha256").update(payload).digest("hex").slice(0, 20)}"`;
}

function sendIfFreshEtag(req, res, payload) {
  const etag = weakEtagOf(payload);
  res.set("ETag", etag);
  const inm = String(req.get("if-none-match") || "").trim();
  if (inm && inm.split(",").map((v) => v.trim()).includes(etag)) {
    res.status(304).end();
    return true;
  }
  return false;
}

function refreshVisibleProductsInBackground() {
  if (visibleProductsInFlight) return visibleProductsInFlight;
  visibleProductsInFlight = listVisibleProducts()
    .then((rows) => {
      cachedVisibleProducts = rows;
      cachedVisibleProductsAt = Date.now();
      return rows;
    })
    .finally(() => {
      visibleProductsInFlight = null;
    });
  return visibleProductsInFlight;
}

async function getCachedVisibleProducts() {
  const age = Date.now() - cachedVisibleProductsAt;
  if (cachedVisibleProducts && age < CATALOG_FRESH_MS) return cachedVisibleProducts;
  if (cachedVisibleProducts && age < CATALOG_STALE_MS) {
    refreshVisibleProductsInBackground().catch(() => {});
    return cachedVisibleProducts;
  }
  return refreshVisibleProductsInBackground();
}

function catalogSnapshotOptions() {
  const useR2 = storageMode() !== "local" && r2Configured();
  const storage = useR2 ? defaultObjectStorage : null;
  return {
    useSnapshotFallback: process.env.CATALOG_SNAPSHOT_FALLBACK !== "false",
    ...(offlineCloudCheckoutEnabled() ? {
      loadProducts: () => sqlHealthBreakers.webSql.run(() => listVisibleProducts()),
      lookup: (ids) => sqlHealthBreakers.sigmaSql.run(() => stockByIds(ids)),
    } : {}),
    cloudMirrorWriter: offlineCatalogMirrorEnabled()
      ? async ({ products, stockRowsBySigmaId, stockAsOf }) => {
        if (mongoose.connection.readyState !== 1) return;
        await mirrorLiveCatalogToCloud({ products, stockRowsBySigmaId, stockAsOf });
      }
      : null,
    cloudFallbackReader: offlineCloudCheckoutEnabled()
      ? async () => {
        if (mongoose.connection.readyState !== 1) return null;
        return readSanitizedCloudCatalog({ maxAgeHours: offlineSnapshotMaxAgeHours() });
      }
      : null,
    snapshotReader: () => readCatalogSnapshot({ storage }),
    snapshotWriter: async (cleanCatalog) => {
      const now = Date.now();
      if (now - lastSnapshotWriteAt < SNAPSHOT_MIN_INTERVAL_MS) return;
      const hash = createHash("sha256").update(JSON.stringify(cleanCatalog.products)).digest("hex");
      if (hash === lastSnapshotHash) return;
      lastSnapshotWriteAt = now;
      lastSnapshotHash = hash;
      writeCatalogSnapshot(cleanCatalog, { storage }).catch((err) => {
        console.warn(`Public catalogue snapshot write skipped: ${err?.message || "unknown error"}`);
      });
    },
  };
}

function refreshCatalogInBackground() {
  if (catalogInFlight) return catalogInFlight;
  catalogInFlight = websiteCatalog(catalogSnapshotOptions())
    .then((data) => {
      cachedCatalog = data;
      cachedCatalogAt = Date.now();
      return data;
    })
    .finally(() => {
      catalogInFlight = null;
    });
  return catalogInFlight;
}

async function getCachedPublicCatalog() {
  const age = Date.now() - cachedCatalogAt;
  if (cachedCatalog && age < CATALOG_FRESH_MS) return cachedCatalog;
  if (cachedCatalog && age < CATALOG_STALE_MS) {
    // Serve instantaneously from RAM and refresh live SQL/Sigma in the background.
    refreshCatalogInBackground().catch(() => {});
    return cachedCatalog;
  }
  return refreshCatalogInBackground();
}

export function warmPublicCatalogCache() {
  return getCachedPublicCatalog().catch(() => null);
}

const router = Router();

const staticAssetRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many asset requests. Please try again in a minute." },
});

const catalogRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 180,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again in a minute." },
});

router.use((req, res, next) => {
  if (req.path.startsWith("/images/") || req.path.startsWith("/models/")) {
    return staticAssetRateLimit(req, res, next);
  }
  return catalogRateLimit(req, res, next);
});

const fail = (res, error, next) => {
  if (isWebDbUnavailable(error)) {
    console.error(`Website catalogue: website database unavailable (${error.code || error.name}).`);
    return res.status(503).json({ error: "The product list is temporarily unavailable." });
  }
  if (error?.name === "RequestError" || error?.name === "TransactionError") {
    console.error(`Website catalogue query failed: ${error.message}`);
    return res.status(500).json({ error: "The product list could not be loaded." });
  }
  return next(error);
};

router.get("/images/:websiteId/:hash", async (req, res, next) => {
  try {
    const product = (await getCachedVisibleProducts()).find((item) => item.id === req.params.websiteId);
    if (!product) return res.sendStatus(404);
    const sources = [
      product.images?.card,
      product.images?.detail,
      product.images?.railCutout,
      ...(product.images?.gallery || []),
      ...(product.colors || []).flatMap((colour) => [
        colour.rackImage,
        ...(colour.images || []).map((image) => image.src),
      ]),
    ].filter((src) => /^\/assets\/products\//.test(String(src || "")));
    const source = sources.find((src) => createHash("sha256").update(src).digest("hex").slice(0, 16) === req.params.hash);
    if (!source) return res.sendStatus(404);
    const webpSource = source.replace(/\.(jpg|jpeg|png)$/i, ".webp");
    const webpAbsolute = fileOfWebPath(webpSource);
    const absolute = webpAbsolute && existsSync(webpAbsolute) ? webpAbsolute : fileOfWebPath(source);
    if (!absolute || !existsSync(absolute)) {
      const candidates = [webpSource, source].flatMap((p) => assetCandidateUrls(p));
      const streamed = await streamRemoteAsset(res, candidates, {
        cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
        timeoutMs: 15000,
      });
      if (streamed) return undefined;
      // Fallback: if this legacy hash path is missing everywhere, serve an allowlisted R2 image
      // belonging to the exact same product so old cached/SQL slots do not return 404 errors.
      const sameProductR2 = [...new Set([
        product.images?.card,
        product.images?.detail,
        ...(product.images?.gallery || []),
        ...(product.colors || []).flatMap((colour) => (colour.images || []).map((image) => image.src)),
      ].filter((src) => /^https:\/\//i.test(String(src || ""))))];
      if (sameProductR2.length) {
        const fallbackStreamed = await streamRemoteAsset(res, sameProductR2, {
          cacheControl: "public, max-age=300, stale-while-revalidate=3600",
          timeoutMs: 15000,
        });
        if (fallbackStreamed) return undefined;
      }
      return res.sendStatus(404);
    }
    res.set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(absolute, (error) => {
      if (!error) return;
      if (error.code === "ENOENT") {
        if (!res.headersSent) res.sendStatus(404);
        return;
      }
      next(error);
    });
  } catch (error) {
    fail(res, error, next);
  }
});

router.get("/models/:websiteId.glb", async (req, res, next) => {
  try {
    const websiteId = String(req.params.websiteId || "").slice(0, 80);
    if (!/^web-[A-Za-z0-9]+$/.test(websiteId)) return res.sendStatus(404);
    const product = (await getCachedVisibleProducts()).find((item) => item.id === websiteId);
    const modelUrl = product?.model3d?.validated ? product.model3d.glbUrl : "";
    const absolute = fileOfWebPath(modelUrl);
    if (!absolute || !existsSync(absolute)) {
      if (!modelUrl) return res.sendStatus(404);
      const streamed = await streamRemoteAsset(res, assetCandidateUrls(modelUrl), {
        contentType: "model/gltf-binary",
        cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
        timeoutMs: 30000,
      });
      if (streamed) return undefined;
      return res.sendStatus(404);
    }
    res.set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    res.set("X-Content-Type-Options", "nosniff");
    return res.type("model/gltf-binary").sendFile(absolute, (error) => {
      if (!error) return;
      if (error.code === "ENOENT") {
        if (!res.headersSent) res.sendStatus(404);
        return;
      }
      next(error);
    });
  } catch (error) {
    fail(res, error, next);
  }
});

const productsQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(1000).default(1000),
  category: z.string().trim().max(20).optional().default(""),
  search: z.string().trim().max(100).optional().default(""),
}).passthrough();

router.get("/products", validate(productsQuery, "query"), async (req, res, next) => {
  try {
    res.set("Cache-Control", "public, max-age=30, s-maxage=30, stale-while-revalidate=300");
    const catalog = await getCachedPublicCatalog();
    if (catalog.stockStale) res.set("X-Stock-Stale", "true");
    const category = req.q.category.toLowerCase();
    const term = req.q.search.toLowerCase();
    let products = catalog.products.filter((product) =>
      (!category || product.category === category)
      && (!term || [product.id, product.code, product.name, product.brand, product.category].some((value) =>
        String(value || "").toLowerCase().includes(term))));
    const total = products.length;
    const start = (req.q.page - 1) * req.q.limit;
    products = products.slice(start, start + req.q.limit);
    const body = JSON.stringify({
      ...catalog,
      products,
      total,
      page: req.q.page,
      limit: req.q.limit,
      pages: Math.max(1, Math.ceil(total / req.q.limit)),
    });
    if (sendIfFreshEtag(req, res, body)) return undefined;
    res.type("application/json").send(body);
  } catch (error) {
    fail(res, error, next);
  }
});

router.get("/catalog.js", async (req, res, next) => {
  try {
    res.set("Cache-Control", "public, max-age=30, s-maxage=30, stale-while-revalidate=300");
    const data = await getCachedPublicCatalog();
    if (data.stockStale) res.set("X-Stock-Stale", "true");
    // JSON.stringify output is valid JS; escape "<" so no value can close the script context.
    const LS = String.fromCharCode(0x2028);
    const PS = String.fromCharCode(0x2029);
    const body = JSON.stringify(data).replace(/</g, "\\u003c").split(LS).join("\\u2028").split(PS).join("\\u2029");
    const script = `window.ADS_CATALOG=${body};\n`;
    if (sendIfFreshEtag(req, res, script)) return undefined;
    res.type("application/javascript").send(script);
  } catch (error) {
    fail(res, error, next);
  }
});

export default router;
