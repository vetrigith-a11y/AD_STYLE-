import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Category from "../models/Category.js";
import { Review } from "../models/misc.js";
import Product, { totalStock, WEBSITE_CATEGORIES } from "../models/Product.js";
import SigmaProductLink from "../models/SigmaProductLink.js";
import { changeStock, logMovement, syncAvailability } from "../services/inventory.js";
import * as sigma from "../services/sigma.js";
import { asyncHandler, badRequest, conflict, escapeRegex, HttpError, notFound, pagination, pageResult, slugify } from "../utils/http.js";

const router = Router();

router.use((_req, _res, next) => next(new HttpError(503, "This MongoDB product API is disabled; use the SQL-backed website-products API.")));

const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1a1a1a.");
const imageUrl = z.string().trim().min(1).max(500).refine((value) => /^(https?:\/\/|\/)/.test(value), "Invalid image URL.");

const productBody = z.object({
  name: z.string().trim().min(2, "Enter the product name.").max(120),
  description: z.string().trim().min(10, "Write a description of at least 10 characters.").max(4000),
  sku: z.string().trim().min(2, "Enter a SKU.").max(40).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes or underscores."),
  category: z.string().trim().min(1, "Choose a category."),
  brand: z.string().trim().max(60).default("AD STYLE"),
  regularPrice: z.number({ invalid_type_error: "Enter the regular price." }).positive("The regular price must be above 0.").max(10_000_000),
  salePrice: z.number().positive().max(10_000_000).nullable().optional(),
  fabric: z.string().trim().max(80).default(""),
  fit: z.string().trim().max(60).default(""),
  badge: z.string().trim().max(30).default(""),
  sizes: z.array(z.string().trim().min(1).max(10)).max(30).default([]),
  colors: z.array(z.object({
    name: z.string().trim().min(1, "Name every colour.").max(40),
    hex,
    images: z.array(z.object({ src: imageUrl, label: z.string().trim().max(80).default(""), fit: z.boolean().default(false) })).max(12).default([]),
  })).min(1, "Add at least one colour.").max(20),
  variants: z.array(z.object({
    _id: z.string().optional(),
    colorName: z.string().trim().min(1),
    size: z.string().trim().min(1),
    sku: z.string().trim().min(1, "Every variant needs a SKU.").max(60),
    stock: z.number().int("Stock must be a whole number.").min(0, "Stock cannot be negative.").max(1_000_000),
    // The stock value the admin's form was loaded with; only the difference is applied.
    stockOriginal: z.number().int().min(0).optional(),
  })).max(400).default([]),
  lowStockThreshold: z.number().int().min(0).max(100000).default(5),
  status: z.enum(["published", "draft"]).default("draft"),
  featured: z.boolean().default(false),
  newArrival: z.boolean().default(false),
}).superRefine((body, ctx) => {
  if (body.salePrice != null && body.salePrice >= body.regularPrice) {
    ctx.addIssue({ code: "custom", path: ["salePrice"], message: "The sale price must be lower than the regular price." });
  }
  const colorNames = body.colors.map((color) => color.name.toLowerCase());
  if (new Set(colorNames).size !== colorNames.length) ctx.addIssue({ code: "custom", path: ["colors"], message: "Colour names must be unique." });
  if (new Set(body.sizes).size !== body.sizes.length) ctx.addIssue({ code: "custom", path: ["sizes"], message: "Sizes must be unique." });
  const combos = new Set();
  const skus = new Set();
  body.variants.forEach((variant, index) => {
    if (!body.colors.some((color) => color.name === variant.colorName)) ctx.addIssue({ code: "custom", path: ["variants", index, "colorName"], message: `Variant colour ${variant.colorName} is not one of the product's colours.` });
    if (!body.sizes.includes(variant.size)) ctx.addIssue({ code: "custom", path: ["variants", index, "size"], message: `Variant size ${variant.size} is not one of the product's sizes.` });
    const combo = `${variant.colorName}::${variant.size}`;
    if (combos.has(combo)) ctx.addIssue({ code: "custom", path: ["variants", index], message: `Duplicate variant ${variant.colorName} / ${variant.size}.` });
    combos.add(combo);
    const sku = variant.sku.toUpperCase();
    if (skus.has(sku)) ctx.addIssue({ code: "custom", path: ["variants", index, "sku"], message: `Duplicate variant SKU ${variant.sku}.` });
    skus.add(sku);
  });
});

function pricing(body) {
  return body.salePrice != null
    ? { price: body.salePrice, compareAtPrice: body.regularPrice }
    : { price: body.regularPrice, compareAtPrice: 0 };
}

function scalarFields(body) {
  return {
    name: body.name,
    description: body.description,
    sku: body.sku.toUpperCase(),
    category: body.category,
    brand: body.brand,
    ...pricing(body),
    fabric: body.fabric,
    fit: body.fit,
    badge: body.badge,
    sizes: body.sizes,
    colors: body.colors.map((color) => ({ name: color.name, hex: color.hex, images: color.images })),
    lowStockThreshold: body.lowStockThreshold,
    status: body.status,
    featured: body.featured,
    newArrival: body.newArrival,
  };
}

async function assertCategory(slug) {
  if (!(await Category.exists({ slug }))) throw badRequest("Choose an existing category.", { category: "Unknown category." });
}

async function assertVariantSkusFree(variants, excludeProductId) {
  if (!variants.length) return;
  const skus = variants.map((variant) => variant.sku);
  const clash = await Product.findOne({ _id: { $ne: excludeProductId }, "variants.sku": { $in: skus } }, { name: 1, "variants.sku": 1 }).lean();
  if (clash) {
    const used = clash.variants.find((variant) => skus.includes(variant.sku))?.sku;
    throw conflict(`Variant SKU ${used} is already used by ${clash.name}.`);
  }
}

/** Shapes a product for list views. */
function summary(product) {
  const tracked = Boolean(product.inventoryTracked);
  const stock = totalStock(product);
  const threshold = product.lowStockThreshold ?? 5;
  return {
    _id: product._id,
    id: product.id,
    sku: product.sku,
    name: product.name,
    brand: product.brand || "",
    category: product.category,
    price: product.price,
    compareAtPrice: product.compareAtPrice || 0,
    status: product.status || "published",
    featured: Boolean(product.featured),
    newArrival: Boolean(product.newArrival),
    image: product.colors?.[0]?.images?.[0]?.src || "",
    colorsCount: product.colors?.length || 0,
    sizes: product.sizes || [],
    inventoryTracked: tracked,
    totalStock: tracked ? stock : null,
    lowStockVariants: tracked ? (product.variants || []).filter((variant) => variant.stock > 0 && variant.stock <= threshold).length : 0,
    outOfStockVariants: tracked ? (product.variants || []).filter((variant) => variant.stock === 0).length : 0,
    updatedAt: product.updatedAt,
    website: {
      category: product.websiteCategory || null,
      visible: product.websiteVisible === true,
      priceConfirmed: product.priceConfirmed === true,
      featuredOnRail: product.featuredOnRail === true,
      card: product.images?.card || product.colors?.[0]?.images?.[0]?.src || "",
    },
  };
}

const listQuery = z.object({
  search: z.string().trim().max(80).optional(),
  category: z.string().trim().max(80).optional(),
  status: z.enum(["published", "draft"]).optional(),
  flag: z.enum(["featured", "newArrival"]).optional(),
  stock: z.enum(["in", "low", "out", "untracked"]).optional(),
  sort: z.enum(["newest", "name", "price-asc", "price-desc", "stock-asc"]).default("newest"),
  website: z.enum(["visible", "hidden", "any"]).optional(),
  websiteCategory: z.enum(WEBSITE_CATEGORIES).optional(),
}).passthrough();

router.get("/", validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const { search, category, status, flag, stock, sort, website, websiteCategory } = req.q;
  const page = pagination(req.query);
  const match = {};
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    match.$or = [{ name: regex }, { sku: regex }, { brand: regex }, { "variants.sku": regex }];
  }
  if (category) match.category = category;
  if (status === "draft") match.status = "draft";
  if (status === "published") match.status = { $ne: "draft" }; // storefront-seeded products have no status: they are live
  if (flag) match[flag] = true;
  if (website === "visible") match.websiteVisible = true;
  if (website === "hidden") match.websiteVisible = { $ne: true };
  if (website === "any") match.websiteCategory = { $in: WEBSITE_CATEGORIES };
  if (websiteCategory) match.websiteCategory = websiteCategory;

  const stockExpr = { $sum: { $ifNull: ["$variants.stock", []] } };
  const pipeline = [{ $match: match }, { $addFields: { _totalStock: stockExpr, _threshold: { $ifNull: ["$lowStockThreshold", 5] } } }];
  if (stock === "untracked") pipeline.push({ $match: { inventoryTracked: { $ne: true } } });
  if (stock === "out") pipeline.push({ $match: { inventoryTracked: true, variants: { $elemMatch: { stock: 0 } } } });
  if (stock === "low") pipeline.push({ $match: { inventoryTracked: true, $expr: { $gt: [{ $size: { $filter: { input: "$variants", cond: { $and: [{ $gt: ["$$this.stock", 0] }, { $lte: ["$$this.stock", "$_threshold"] }] } } } }, 0] } } });
  if (stock === "in") pipeline.push({ $match: { inventoryTracked: true, _totalStock: { $gt: 0 } } });
  const sorts = {
    newest: { createdAt: -1, _id: -1 },
    name: { name: 1 },
    "price-asc": { price: 1 },
    "price-desc": { price: -1 },
    "stock-asc": { _totalStock: 1 },
  };
  pipeline.push({ $sort: sorts[sort] }, { $facet: { items: [{ $skip: page.skip }, { $limit: page.limit }], total: [{ $count: "n" }] } });
  const [result] = await Product.aggregate(pipeline);
  res.json(pageResult(result.items.map(summary), result.total[0]?.n || 0, page));
}));

router.get("/options", asyncHandler(async (_req, res) => {
  // Lightweight list for pickers (manual orders, reviews filter).
  const products = await Product.find({}, { name: 1, id: 1, sku: 1, price: 1, status: 1, inventoryTracked: 1, colors: { $slice: 1 }, variants: 1 }).sort({ name: 1 }).lean();
  res.json({
    products: products.map((product) => ({
      _id: product._id,
      id: product.id,
      name: product.name,
      sku: product.sku,
      price: product.price,
      status: product.status || "published",
      image: product.colors?.[0]?.images?.[0]?.src || "",
      inventoryTracked: Boolean(product.inventoryTracked),
      variants: (product.variants || []).map((variant) => ({ _id: variant._id, colorName: variant.colorName, size: variant.size, sku: variant.sku, stock: variant.stock })),
    })),
  });
}));

router.get("/:id", asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Product");
  const product = await Product.findById(req.params.id).lean();
  if (!product) throw notFound("Product");
  res.json({ product });
}));

router.post("/", can("catalog:write"), validate(productBody), asyncHandler(async (req, res) => {
  const body = req.body;
  await assertCategory(body.category);
  await assertVariantSkusFree(body.variants);
  const base = slugify(body.name) || "product";
  const id = (await Product.exists({ id: base })) ? `${base}-${randomBytes(3).toString("hex")}` : base;
  const product = new Product({
    id,
    ...scalarFields(body),
    inventoryTracked: body.variants.length > 0,
    variants: body.variants.map(({ colorName, size, sku, stock }) => ({ colorName, size, sku: sku.toUpperCase(), stock })),
  });
  product.syncAvailability();
  await product.save();
  const by = req.user.name;
  await Promise.all(product.variants.filter((variant) => variant.stock > 0).map((variant) => logMovement({ product, variant, before: 0, after: variant.stock }, { type: "initial", reason: "Product created", by })));
  res.status(201).json({ product });
}));

router.put("/:id", can("catalog:write"), validate(productBody), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Product");
  const product = await Product.findById(req.params.id);
  if (!product) throw notFound("Product");
  const body = req.body;
  if (body.category !== product.category) await assertCategory(body.category);
  await assertVariantSkusFree(body.variants, product._id);
  const by = req.user.name;

  const incomingIds = new Set(body.variants.filter((variant) => variant._id).map((variant) => variant._id));
  for (const id of incomingIds) {
    if (!product.variants.id(id)) throw badRequest("A variant in this form no longer exists. Reload the product and try again.");
  }
  const removed = product.variants.filter((variant) => !incomingIds.has(String(variant._id)));
  const added = body.variants.filter((variant) => !variant._id);
  const kept = body.variants.filter((variant) => variant._id);

  // 1. Product fields.
  await Product.updateOne({ _id: product._id }, { $set: { ...scalarFields(body), inventoryTracked: body.variants.length > 0 } }, { runValidators: true });
  // 2. Removed variants (history keeps a record of the stock that went with them).
  if (removed.length) {
    await Product.updateOne({ _id: product._id }, { $pull: { variants: { _id: { $in: removed.map((variant) => variant._id) } } } });
    await Promise.all(removed.filter((variant) => variant.stock > 0).map((variant) => logMovement({ product, variant, before: variant.stock, after: 0 }, { type: "variant-removed", reason: "Variant removed from product", by })));
  }
  // 3. Variant SKU edits and colour renames (a variant's size never changes; a new size is a new variant).
  for (const variant of kept) {
    const current = product.variants.id(variant._id);
    if (current.size !== variant.size) throw badRequest("A variant's size cannot be changed. Remove it and add the new size instead.");
    const set = {};
    if (current.sku !== variant.sku.toUpperCase()) set["variants.$.sku"] = variant.sku.toUpperCase();
    if (current.colorName !== variant.colorName) set["variants.$.colorName"] = variant.colorName;
    if (Object.keys(set).length) await Product.updateOne({ _id: product._id, "variants._id": current._id }, { $set: set });
  }
  // 4. New variants.
  if (added.length) {
    const docs = added.map(({ colorName, size, sku, stock }) => ({ _id: new mongoose.Types.ObjectId(), colorName, size, sku: sku.toUpperCase(), stock }));
    await Product.updateOne({ _id: product._id }, { $push: { variants: { $each: docs } } });
    await Promise.all(docs.filter((doc) => doc.stock > 0).map((doc) => logMovement({ product, variant: doc, before: 0, after: doc.stock }, { type: "initial", reason: "Variant added", by })));
  }
  // 5. Stock edits on existing variants are applied as deltas, so orders placed while the form was open are not overwritten.
  for (const variant of kept) {
    const original = variant.stockOriginal ?? product.variants.id(variant._id).stock;
    const delta = variant.stock - original;
    if (delta !== 0) {
      try {
        const result = await changeStock(product._id, variant._id, delta);
        await logMovement(result, { type: "adjustment", reason: "Edited in product form", by });
      } catch (error) {
        if (error.status === 409) throw conflict(`Stock for ${variant.sku} changed while you were editing. Reload and try again.`);
        throw error;
      }
    }
  }
  await syncAvailability(product._id);
  res.json({ product: await Product.findById(product._id).lean() });
}));

/* ----- Website fields (ad-styles-website) -----
 * Partial update of website-only fields. Never touches stock (variants), status, SKU, Sigma links or Sigma.
 * Image paths may be uploads (/uploads/...), https:// links, or files in the website's own img/ and models/ folders.
 */
const websitePath = z.string().trim().max(500).refine(
  (v) => v === "" || (!v.includes("..") && /^(https:\/\/[^\s"'<>]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>]+|\/uploads\/[\w.-]+|img\/[\w./-]+|models\/[\w./-]+)$/.test(v)),
  "Use an uploaded file, an https:// link, or a file in the website's img/ or models/ folder.",
);
const websiteSku = z.string().trim().min(2, "Enter a SKU.").max(40).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes or underscores.");
const websiteFields = {
  websiteCategory: z.enum(WEBSITE_CATEGORIES).nullable().optional(),
  displayName: z.string().trim().max(160).optional(),
  sku: websiteSku.optional(),
  colour: z.string().trim().max(60).optional(),
  brand: z.string().trim().max(60).optional(),
  description: z.string().trim().max(4000).optional(),
  fabric: z.string().trim().max(80).optional(),
  fit: z.string().trim().max(60).optional(),
  badge: z.string().trim().max(30).optional(),
  details: z.array(z.object({ label: z.string().trim().min(1).max(40), value: z.string().trim().min(1).max(200) })).max(20).optional(),
  price: z.number().min(0).max(10_000_000).nullable().optional(),
  mrp: z.number().min(0).max(10_000_000).nullable().optional(),
  priceConfirmed: z.boolean().optional(),
  websiteSizes: z.array(z.object({ size: z.string().trim().min(1).max(12), stock: z.number().int().min(0).max(1_000_000).nullable().optional() })).max(30).optional(),
  colours: z.array(z.object({
    name: z.string().trim().min(1, "Name every colour.").max(40),
    hex,
    rack: z.string().trim().max(80).regex(/^[\w-]*$/, "Rail photo keys use letters, numbers and dashes.").default(""),
    images: z.array(z.object({ src: websitePath.refine((v) => v !== "", "Every photo needs a file."), label: z.string().trim().max(80).default(""), fit: z.boolean().default(false) })).max(12).default([]),
  })).min(1, "Add at least one colour.").max(20).optional(),
  images: z.object({ card: websitePath.default(""), gallery: z.array(websitePath).max(12).default([]), railCutout: websitePath.default(""), detail: websitePath.default("") }).optional(),
  model3d: z.object({ glbUrl: websitePath, kind: z.enum(["tryon", "display"]), validated: z.boolean().default(false) }).nullable().optional(),
  websiteVisible: z.boolean().optional(),
  featuredOnRail: z.boolean().optional(),
  railOrder: z.number().int().min(0).max(10000).optional(),
};

function refineWebsiteFields(body, ctx) {
  if (body.websiteSizes) {
    const sizes = body.websiteSizes.map((s) => s.size.toLowerCase());
    if (new Set(sizes).size !== sizes.length) ctx.addIssue({ code: "custom", path: ["websiteSizes"], message: "Sizes must be unique." });
  }
  if (body.colours) {
    const names = body.colours.map((c) => c.name.toLowerCase());
    if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", path: ["colours"], message: "Colour names must be unique." });
  }
  const price = body.price;
  const mrp = body.mrp;
  if (price != null && mrp != null && mrp > 0 && price > 0 && mrp < price) {
    ctx.addIssue({ code: "custom", path: ["mrp"], message: "MRP must be at least the selling price." });
  }
}

const websiteBody = z.object(websiteFields).strict().superRefine(refineWebsiteFields);
const websiteCreateBody = z.object({
  ...websiteFields,
  sku: websiteSku,
  displayName: z.string().trim().min(2, "Enter a website product name.").max(160),
  websiteCategory: z.enum(WEBSITE_CATEGORIES),
  websiteVisible: z.boolean().default(false),
}).strict().superRefine((body, ctx) => {
  refineWebsiteFields(body, ctx);
  if (body.priceConfirmed === true && !(body.price > 0)) {
    ctx.addIssue({ code: "custom", path: ["price"], message: "Enter a price above 0 before confirming it." });
  }
});

const WEBSITE_SCALARS = ["websiteCategory", "displayName", "sku", "colour", "brand", "description", "fabric", "fit", "badge", "details", "websiteSizes", "images", "model3d", "websiteVisible", "featuredOnRail", "railOrder"];

function sigmaWebsiteIds(sigmaId) {
  const digest = createHash("sha256").update(`ad-style-website:${sigmaId}`).digest("hex");
  return {
    mongoId: new mongoose.Types.ObjectId(digest.slice(0, 24)),
    productId: `web-${digest.slice(24, 48)}`,
  };
}

export async function createWebsiteProductFromSigma({ sigmaId, body, linkedBy }) {
  const { mongoId, productId } = sigmaWebsiteIds(sigmaId);
  const productName = String(body.displayName || "").trim();
  if (!productName) throw badRequest("Enter a website product name.");

  const candidate = new Product({
    _id: mongoId,
    id: productId,
    name: productName,
    sku: body.sku.toUpperCase(),
    category: body.websiteCategory,
    description: body.description || "",
    price: body.price ?? 0,
    compareAtPrice: body.mrp ?? 0,
    brand: body.brand || "",
    fabric: body.fabric || "",
    fit: body.fit || "",
    badge: body.badge || "",
    sizes: (body.websiteSizes || []).map((size) => size.size),
    unavailableSizes: [],
    colors: (body.colours || []).map((colour) => ({
      name: colour.name,
      hex: colour.hex,
      images: colour.images,
      rackImage: colour.rack || "",
    })),
    websiteCategory: body.websiteCategory,
    displayName: productName,
    colour: body.colour || "",
    details: body.details || [],
    priceConfirmed: body.priceConfirmed === true,
    websiteSizes: (body.websiteSizes || []).map(({ size }) => ({ size })),
    images: body.images || {},
    model3d: body.model3d || undefined,
    websiteVisible: body.websiteVisible === true,
    featuredOnRail: body.featuredOnRail === true,
    railOrder: body.railOrder || 0,
    status: "draft",
  });
  await candidate.validate();

  const skuConflict = await Product.findOne({ _id: { $ne: mongoId }, sku: candidate.sku }, { _id: 1 }).lean();
  if (skuConflict) throw conflict(`SKU ${candidate.sku} is already used by another product.`);
  const existing = await SigmaProductLink.findOne({ sigmaId }).lean();
  if (existing && String(existing.websiteProduct) !== String(mongoId)) {
    throw conflict(`Sigma product "${sigmaId}" is already linked to a different website product.`);
  }

  let link;
  try {
    link = await SigmaProductLink.findOneAndUpdate(
      { sigmaId },
      { $setOnInsert: { websiteProduct: mongoId, linkedBy } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    ).lean();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    link = await SigmaProductLink.findOne({ sigmaId }).lean();
    if (!link) throw conflict(`Sigma product "${sigmaId}" is already linked to another website product.`);
  }
  if (String(link.websiteProduct) !== String(mongoId)) {
    throw conflict(`Sigma product "${sigmaId}" is already linked to a different website product.`);
  }

  const current = await Product.findById(mongoId).lean();
  if (current) throw conflict(`Sigma product "${sigmaId}" is already linked to website product "${current.name}".`);
  let product;
  try {
    product = await candidate.save();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const saved = await Product.findById(mongoId).lean();
    if (saved) throw conflict(`Sigma product "${sigmaId}" is already linked to website product "${saved.name}".`);
    const duplicateSku = await Product.findOne({ sku: candidate.sku }, { _id: 1 }).lean();
    if (duplicateSku) throw conflict(`SKU ${candidate.sku} is already used by another product.`);
    throw error;
  }
  return { product: product.toObject(), link, created: true };
}

router.post("/from-sigma/:sigmaId/website", can("catalog:write"), validate(websiteCreateBody), asyncHandler(async (req, res) => {
  const sigmaId = req.params.sigmaId;
  if (!sigmaId || sigmaId.length > 16) throw notFound("Sigma product");
  let rows;
  try {
    rows = await sigma.stockByIds([sigmaId]);
  } catch (error) {
    if (sigma.isSigmaUnavailable(error)) {
      return res.status(503).json({ error: "Sigma database unavailable. Try again shortly." });
    }
    throw error;
  }
  if (!rows.some((row) => row.id === sigmaId)) throw notFound("Sigma product");
  const result = await createWebsiteProductFromSigma({
    sigmaId,
    body: req.body,
    linkedBy: req.user.name,
  });
  res.status(result.created ? 201 : 200).json({ product: result.product, link: result.link });
}));

router.patch("/:id/website", can("catalog:write"), validate(websiteBody), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Product");
  const product = await Product.findById(req.params.id).lean();
  if (!product) throw notFound("Product");
  const body = req.body;
  const set = {};
  const unset = {};
  for (const key of WEBSITE_SCALARS) {
    if (!(key in body)) continue;
    if (body[key] === null) unset[key] = "";
    else set[key] = body[key];
  }
  if (body.sku !== undefined) {
    const sku = body.sku.toUpperCase();
    const used = await Product.findOne({ _id: { $ne: product._id }, sku }, { _id: 1 }).lean();
    if (used) throw conflict(`SKU ${sku} is already used by another product.`);
    set.sku = sku;
  }
  // Prices: price = selling price, MRP is stored in compareAtPrice. Changing either un-confirms the
  // price unless this same request confirms it again.
  const price = "price" in body ? body.price : product.price;
  const mrp = "mrp" in body ? body.mrp : (product.compareAtPrice || null);
  const priceChanged = ("price" in body && body.price !== product.price) || ("mrp" in body && (body.mrp || 0) !== (product.compareAtPrice || 0));
  if ("price" in body) {
    set.price = body.price ?? 0;
  }
  if ("mrp" in body) set.compareAtPrice = body.mrp || 0;
  if (mrp && price && mrp < price) throw badRequest("The MRP cannot be lower than the selling price.", { mrp: "MRP must be at least the price." });
  if ("priceConfirmed" in body) set.priceConfirmed = body.priceConfirmed;
  else if (priceChanged) set.priceConfirmed = false;
  if (set.priceConfirmed === true && !(price > 0)) throw badRequest("Enter a price above 0 before confirming it.", { price: "Enter a price." });
  if (body.colours) {
    const old = new Map((product.colors || []).map((c) => [c.name, c]));
    set.colors = body.colours.map((c) => ({ name: c.name, hex: c.hex, images: c.images, rackImage: c.rack, garmentModelUrl: old.get(c.name)?.garmentModelUrl || "" }));
  }
  const category = "websiteCategory" in body ? body.websiteCategory : product.websiteCategory;
  const visible = "websiteVisible" in body ? body.websiteVisible : product.websiteVisible;
  if (visible && !category) throw badRequest("Choose a website category before showing this product on the website.", { websiteCategory: "Choose a category." });
  // Publishing needs the original Sigma product (its live stock is what the website shows).
  if (visible && !product.websiteVisible && !(await SigmaProductLink.exists({ websiteProduct: product._id }))) {
    throw badRequest("Link this product to its Sigma product ID before showing it on the website.", { websiteVisible: "Link a Sigma product first." });
  }
  if (!Object.keys(set).length && !Object.keys(unset).length) throw badRequest("Nothing to update.");
  const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
  const updated = await Product.findByIdAndUpdate(product._id, update, { returnDocument: "after", runValidators: true }).lean();
  res.json({ product: updated });
}));

router.patch("/:id/status", can("catalog:write"), validate(z.object({ status: z.enum(["published", "draft"]) })), asyncHandler(async (req, res) => {
  const product = await Product.findByIdAndUpdate(req.params.id, { $set: { status: req.body.status } }, { returnDocument: "after" }).lean();
  if (!product) throw notFound("Product");
  res.json({ product: summary(product) });
}));

router.patch("/:id/flags", can("catalog:write"), validate(z.object({ featured: z.boolean().optional(), newArrival: z.boolean().optional() })), asyncHandler(async (req, res) => {
  const product = await Product.findByIdAndUpdate(req.params.id, { $set: req.body }, { returnDocument: "after" }).lean();
  if (!product) throw notFound("Product");
  res.json({ product: summary(product) });
}));

router.delete("/:id", can("catalog:delete"), asyncHandler(async (req, res) => {
  const product = await Product.findByIdAndDelete(req.params.id);
  if (!product) throw notFound("Product");
  await Review.deleteMany({ product: product._id });
  res.json({ ok: true });
}));

export default router;
