/*
 * Admin-only, read-only Sigma API: /api/admin/sigma/*
 * Mounted behind requireAuth. SQL Server is reached only from here (never from the browser), as the
 * read-only login adstyle_web_ro. If SQL Server is unavailable, these routes answer 503 and nothing
 * else in the dashboard is affected.
 */
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { getSettings } from "../models/misc.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import SigmaListing from "../models/SigmaListing.js";
import SigmaProductLink from "../models/SigmaProductLink.js";
import * as sigma from "../services/sigma.js";
import { displayLabel } from "../services/sigmaCatalog.js";
import { badRequest, notFound } from "../utils/http.js";

const router = Router();

/** Wraps a handler: SQL connectivity problems become 503; other SQL errors a generic 500 (logged server-side). */
const sigmaRoute = (handler) => async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (error) {
    if (sigma.isSigmaUnavailable(error)) {
      console.warn(`Sigma SQL unavailable (${error.code || error.name}): ${req.method} ${req.originalUrl}`);
      return res.status(503).json({ error: "Sigma database unavailable. The rest of the dashboard keeps working; try again shortly.", sigma: "unavailable" });
    }
    if (error?.name === "RequestError" || error?.name === "TransactionError") {
      console.error(`Sigma query failed: ${req.method} ${req.originalUrl}: ${error.message}`);
      return res.status(500).json({ error: "The Sigma query failed." });
    }
    return next(error);
  }
};

const threshold = async () => (await getSettings()).sigmaLowStockThreshold ?? 5;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const defaultRange = () => {
  const to = new Date();
  const from = new Date(to.getTime() - 29 * 86400000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
};
const rangeQuery = z.object({ from: ymd.optional(), to: ymd.optional() }).passthrough();
function range(q) {
  const { from, to } = { ...defaultRange(), ...Object.fromEntries(Object.entries({ from: q.from, to: q.to }).filter(([, v]) => v)) };
  if (from > to) throw badRequest("The start date must be on or before the end date.");
  return { from, to };
}

/* ---------- health ---------- */
router.get("/health", sigmaRoute(async (_req, res) => {
  res.json(await sigma.health());
}));

/* ---------- products ---------- */
router.get("/categories", sigmaRoute(async (_req, res) => {
  res.json({ categories: await sigma.listCategories() });
}));

const productsQuery = z.object({
  search: z.string().max(100).optional().default(""),
  category: z.string().max(64).optional().default(""),
  stock: z.enum(["all", "in", "low", "out", "negative"]).default("all"),
  sort: z.enum(["id", "id-desc", "name", "stock-asc", "stock-desc"]).default("id"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).passthrough();

const websiteState = (listing) => ({
  published: Boolean(listing?.published),
  reviewed: Boolean(listing),
  imageCount: listing?.images?.length ?? 0,
});

router.get("/products", validate(productsQuery.extend({
  website: z.enum(["all", "published", "hidden", "published-no-images"]).default("all"),
}), "query"), sigmaRoute(async (req, res) => {
  const { website, ...q } = req.q;
  const thr = await threshold();
  let result;
  if (website === "all") {
    result = await sigma.listProducts({ ...q, threshold: thr });
  } else {
    // Website-state filters need the MongoDB listings: filter the full (<= 878) list, then paginate.
    const all = await sigma.listProducts({ ...q, threshold: thr, page: 1, limit: 100000 });
    const listings = new Map((await SigmaListing.find({ published: true }, { sigmaId: 1, images: 1 }).lean()).map((l) => [l.sigmaId, l]));
    const keep = all.items.filter((p) => {
      const l = listings.get(p.id);
      if (website === "published") return Boolean(l);
      if (website === "hidden") return !l;
      return Boolean(l) && !(l.images?.length);
    });
    const start = (q.page - 1) * q.limit;
    result = { items: keep.slice(start, start + q.limit), total: keep.length, page: q.page, limit: q.limit, pages: Math.max(1, Math.ceil(keep.length / q.limit)) };
  }
  const listings = new Map((await SigmaListing.find({ sigmaId: { $in: result.items.map((p) => p.id) } }).lean()).map((l) => [l.sigmaId, l]));
  result.items = result.items.map((p) => ({ ...p, website: websiteState(listings.get(p.id)) }));
  res.json(result);
}));

/* ---------- website listings (admin review / publish) ---------- */
const listingBody = z.object({
  published: z.boolean(),
  displayName: z.string().trim().max(160).default(""),
  brand: z.string().trim().max(80).default(""),
  categoryOverride: z.string().trim().max(60).default(""),
  subcategoryOverride: z.string().trim().max(60).default(""),
  description: z.string().trim().max(2000).default(""),
  images: z.array(z.string().trim().max(500).refine((v) => /^(https?:\/\/|\/)/.test(v), "Invalid image URL.")).max(12).default([]),
  featured: z.boolean().default(false),
});

router.get("/listings/:id", sigmaRoute(async (req, res) => {
  const id = req.params.id;
  const detail = id.length <= 16 ? await sigma.getProduct(id) : null;
  if (!detail) throw notFound("Sigma product");
  const listing = await SigmaListing.findOne({ sigmaId: id }).lean();
  const p = detail.product;
  res.json({
    sigma: { id: p.id, name: p.name, shortName: p.shortName, category: p.category, variety: p.variety, kind: p.kind, stock: p.stock, status: p.status },
    suggested: { displayName: p.shortName || p.name, brand: (p.kind || "").trim(), category: displayLabel(p.category), subcategory: displayLabel(p.variety) },
    listing,
  });
}));

router.put("/listings/:id", can("catalog:write"), validate(listingBody), sigmaRoute(async (req, res) => {
  const id = req.params.id; // exact Sigma ID from the URL, never altered
  const detail = id.length <= 16 ? await sigma.getProduct(id) : null;
  if (!detail) throw notFound("Sigma product");
  if (req.body.published && !detail.product.status) throw badRequest("This product is inactive in Sigma (Status = false), so it cannot be published.");
  const before = await SigmaListing.findOne({ sigmaId: id }).lean();
  const set = { ...req.body, updatedBy: req.user.name };
  if (req.body.published && !before?.published) Object.assign(set, { publishedBy: req.user.name, publishedAt: new Date() });
  const listing = await SigmaListing.findOneAndUpdate({ sigmaId: id }, { $set: set, $setOnInsert: { sigmaId: id } }, { upsert: true, new: true }).lean();
  res.json({ listing });
}));

router.post("/listings/bulk", can("catalog:write"), validate(z.object({
  ids: z.array(z.string().min(1).max(16)).min(1, "Select at least one product.").max(500),
  published: z.boolean(),
})), sigmaRoute(async (req, res) => {
  const ids = [...new Set(req.body.ids)];
  if (!req.body.published) {
    const result = await SigmaListing.updateMany({ sigmaId: { $in: ids } }, { $set: { published: false, updatedBy: req.user.name } });
    return res.json({ updated: result.modifiedCount, skipped: [] });
  }
  // Publishing: every ID must exist exactly in Sigma and be active.
  const rows = await sigma.productsByIds(ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const skipped = [];
  let updated = 0;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) { skipped.push({ id, reason: "not found in Sigma" }); continue; }
    if (!row.status) { skipped.push({ id, reason: "inactive in Sigma" }); continue; }
    const existing = await SigmaListing.findOne({ sigmaId: id }).lean();
    await SigmaListing.updateOne({ sigmaId: id }, {
      $set: { published: true, updatedBy: req.user.name, ...(existing?.published ? {} : { publishedBy: req.user.name, publishedAt: new Date() }) },
      // First publish: pre-fill the review fields from Sigma (admin can edit them later).
      $setOnInsert: { sigmaId: id, displayName: row.shortName || row.name, brand: (row.kind || "").trim() },
    }, { upsert: true });
    updated += 1;
  }
  res.json({ updated, skipped });
}));

// The id is taken verbatim from the URL path (Express decodes %XX); no trimming or case change.
router.get("/products/:id", sigmaRoute(async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 16) throw notFound("Sigma product");
  const detail = await sigma.getProduct(id);
  if (!detail) throw notFound("Sigma product");
  const link = await SigmaProductLink.findOne({ sigmaId: id }).lean();
  const linkedProduct = link ? await Product.findById(link.websiteProduct, { name: 1, sku: 1 }).lean() : null;
  res.json({ ...detail, threshold: await threshold(), websiteLink: linkedProduct ? { websiteProductId: linkedProduct._id, name: linkedProduct.name, sku: linkedProduct.sku } : null });
}));

router.get("/stock/summary", sigmaRoute(async (_req, res) => {
  res.json(await sigma.stockSummary(await threshold()));
}));

/* ---------- sales ---------- */
router.get("/sales/channels", validate(rangeQuery, "query"), sigmaRoute(async (req, res) => {
  const { from, to } = range(req.q);
  // Online = website orders (MongoDB). Read even if Sigma is down, so the online half still shows.
  const toExclusive = new Date(new Date(`${to}T00:00:00`).getTime() + 86400000);
  const [online] = await Order.aggregate([
    { $match: { createdAt: { $gte: new Date(`${from}T00:00:00`), $lt: toExclusive } } },
    { $group: {
      _id: null,
      orders: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, 1, 0] } },
      cancelled: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
      revenue: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, "$total", 0] } },
      units: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, { $sum: "$items.quantity" }, 0] } },
    } },
  ]);
  let offline;
  try {
    offline = { available: true, ...(await sigma.offlineSalesSummary(from, to)) };
  } catch (error) {
    if (!sigma.isSigmaUnavailable(error)) throw error;
    offline = { available: false, error: "Sigma database unavailable" };
  }
  res.json({
    from,
    to,
    online: { source: "Website orders (MongoDB), cancelled orders excluded", orders: online?.orders ?? 0, cancelled: online?.cancelled ?? 0, revenue: online?.revenue ?? 0, units: online?.units ?? 0 },
    offline,
    // Website orders never enter Sigma, so online + offline does not double-count.
    combined: offline.available
      ? { available: true, revenue: (online?.revenue ?? 0) + offline.netInvoiced, orders: (online?.orders ?? 0) + offline.bills }
      : { available: false, reason: "Offline (Sigma) is unavailable right now" },
  });
}));

router.get("/sales/daily", validate(rangeQuery, "query"), sigmaRoute(async (req, res) => {
  const { from, to } = range(req.q);
  res.json({ from, to, days: await sigma.offlineSalesDaily(from, to) });
}));

router.get("/sales/top-products", validate(rangeQuery.extend({ limit: z.coerce.number().int().min(1).max(50).default(10) }), "query"), sigmaRoute(async (req, res) => {
  const { from, to } = range(req.q);
  res.json({ from, to, products: await sigma.offlineTopProducts(from, to, req.q.limit) });
}));

/* ---------- website <-> Sigma product links ---------- */
router.get("/mapping", sigmaRoute(async (_req, res) => {
  const [products, links] = await Promise.all([
    Product.find({}, { name: 1, sku: 1, category: 1, status: 1, colors: { $slice: 1 } }).sort({ name: 1 }).lean(),
    SigmaProductLink.find().lean(),
  ]);
  const byProduct = new Map(links.map((l) => [String(l.websiteProduct), l]));
  let existing = null;
  let sigmaAvailable = true;
  try {
    // Read-only lookup, exact IDs: also gives the Sigma name and live stock to show next to each link.
    existing = new Map((await sigma.productsByIds(links.map((l) => l.sigmaId))).map((r) => [r.id, r]));
  } catch (error) {
    if (!sigma.isSigmaUnavailable(error)) throw error;
    sigmaAvailable = false;
  }
  const items = products.map((p) => {
    const link = byProduct.get(String(p._id));
    const state = !link ? "unmatched" : existing === null ? "unchecked" : existing.has(link.sigmaId) ? "linked" : "broken";
    return {
      websiteProductId: p._id,
      name: p.name,
      sku: p.sku,
      category: p.category,
      image: p.colors?.[0]?.images?.[0]?.src || "",
      sigmaId: link?.sigmaId ?? null,
      sigmaName: (link && existing?.get(link.sigmaId)) ? (existing.get(link.sigmaId).shortName || existing.get(link.sigmaId).name) : null,
      sigmaVariety: (link && existing?.get(link.sigmaId)?.variety) || null,
      sigmaStock: (link && existing?.get(link.sigmaId)) ? Number(existing.get(link.sigmaId).stock) : null,
      sigmaActive: (link && existing?.get(link.sigmaId)) ? existing.get(link.sigmaId).status : null,
      state,
      linkedBy: link?.linkedBy ?? "",
      linkedAt: link?.updatedAt ?? null,
    };
  });
  const count = (s) => items.filter((i) => i.state === s).length;
  res.json({ sigmaAvailable, items, counts: { total: items.length, linked: count("linked"), unmatched: count("unmatched"), broken: count("broken"), unchecked: count("unchecked") } });
}));

router.put("/mapping/:productId", can("catalog:write"), validate(z.object({
  sigmaId: z.string().min(1, "Enter a Sigma product ID.").max(16, "Sigma product IDs are at most 16 characters."),
})), sigmaRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.productId)) throw notFound("Website product");
  const product = await Product.findById(req.params.productId, { name: 1 }).lean();
  if (!product) throw notFound("Website product");
  const { sigmaId } = req.body; // used exactly as typed: no trim, no case change
  const found = await sigma.existingIds([sigmaId]);
  if (!found.has(sigmaId)) {
    throw badRequest(`Sigma product "${sigmaId}" does not exist (IDs must match exactly, including letters, hyphens and case).`, { sigmaId: "Not found in Sigma." });
  }
  // One Sigma product can be a lot covering several website designs, so several website products may
  // share one Sigma ID (they then share its live stock). Each website product has at most one link.
  const sharedWith = await SigmaProductLink.countDocuments({ sigmaId, websiteProduct: { $ne: product._id } });
  const link = await SigmaProductLink.findOneAndUpdate(
    { websiteProduct: product._id },
    { $set: { sigmaId, linkedBy: req.user.name } },
    { upsert: true, new: true },
  ).lean();
  res.json({ link: { websiteProductId: product._id, sigmaId: link.sigmaId, state: "linked", linkedBy: link.linkedBy, linkedAt: link.updatedAt, sharedWith } });
}));

router.delete("/mapping/:productId", can("catalog:write"), sigmaRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.productId)) throw notFound("Website product");
  await SigmaProductLink.deleteOne({ websiteProduct: req.params.productId });
  res.json({ ok: true });
}));

export default router;
