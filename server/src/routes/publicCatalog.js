/*
 * Public, read-only storefront catalogue: /api/public/catalog/*
 * Serves only Sigma products an admin has published, with live stock and customer-safe fields.
 * CORS is limited to CLIENT_ORIGIN (the storefront). If SQL Server is down: 503, nothing else breaks.
 */
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import { isSigmaUnavailable } from "../services/sigma.js";
import { categoriesOf, publishedCatalog, queryCatalog } from "../services/sigmaCatalog.js";
import { notFound } from "../utils/http.js";

const router = Router();

router.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again in a minute." },
}));
router.use((_req, res, next) => {
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=300");
  next();
});

const unavailable = (res) => res.status(503).json({ error: "The live catalogue is temporarily unavailable. Please try again shortly.", catalog: "unavailable" });
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (isSigmaUnavailable(error)) return unavailable(res);
    if (error?.name === "RequestError" || error?.name === "TransactionError") {
      console.error(`Public catalogue query failed: ${error.message}`);
      return res.status(500).json({ error: "The catalogue could not be loaded." });
    }
    return next(error);
  }
};

router.get("/categories", handle(async (_req, res) => {
  const { items, store } = await publishedCatalog();
  res.json({ total: items.length, categories: categoriesOf(items), store });
}));

const listQuery = z.object({
  category: z.string().max(80).optional().default(""),
  subcategory: z.string().max(80).optional().default(""),
  search: z.string().max(100).optional().default(""),
  availability: z.enum(["all", "in_stock"]).default("all"),
  sort: z.enum(["featured", "name", "newest", "price-asc", "price-desc"]).default("featured"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(60).default(24),
}).passthrough();

router.get("/products", validate(listQuery, "query"), handle(async (req, res) => {
  const { items, withPrices, store } = await publishedCatalog();
  const q = req.q;
  const result = queryCatalog(items, { ...q, availability: q.availability === "in_stock" ? "in" : "all" });
  res.json({ ...result, pricesShown: withPrices, store });
}));

// Public opaque ID only. Sigma identifiers are never accepted or returned.
router.get("/products/:id", handle(async (req, res) => {
  const { items, withPrices, store } = await publishedCatalog();
  const item = items.find((p) => p.id === req.params.id);
  if (!item) throw notFound("Product");
  res.json({ product: item, pricesShown: withPrices, store });
}));

export default router;
