import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { StockMovement } from "../models/misc.js";
import Product from "../models/Product.js";
import { adjustStock } from "../services/inventory.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { asyncHandler, escapeRegex, notFound, pagination, pageResult } from "../utils/http.js";
import { requireCommerceSql } from "../middleware/requireCommerceSql.js";

const router = Router();
router.use(requireCommerceSql);

export const variantRows = (match) => [
  { $match: { inventoryTracked: true, ...match } },
  { $unwind: "$variants" },
  {
    $project: {
      _id: "$variants._id",
      productId: "$_id",
      productName: "$name",
      productSku: "$sku",
      category: 1,
      status: { $ifNull: ["$status", "published"] },
      image: {
        $let: {
          vars: { color: { $first: { $filter: { input: "$colors", cond: { $eq: ["$$this.name", "$variants.colorName"] } } } } },
          in: { $ifNull: [{ $first: "$$color.images.src" }, { $first: { $first: "$colors.images.src" } }] },
        },
      },
      colorName: "$variants.colorName",
      size: "$variants.size",
      sku: "$variants.sku",
      stock: "$variants.stock",
      threshold: { $ifNull: ["$lowStockThreshold", 5] },
    },
  },
  {
    $addFields: {
      state: { $switch: { branches: [{ case: { $eq: ["$stock", 0] }, then: "out" }, { case: { $lte: ["$stock", "$threshold"] }, then: "low" }], default: "in" } },
    },
  },
];

router.get("/summary", asyncHandler(async (_req, res) => {
  if (commerceSqlEnabled()) return res.json(await customerCommerceSql.listInventorySummary());
  const [rows] = await Product.aggregate([
    { $facet: {
      variants: [...variantRows({}), { $group: { _id: "$state", n: { $sum: 1 }, units: { $sum: "$stock" } } }],
      products: [{ $group: { _id: { $ifNull: ["$inventoryTracked", false] }, n: { $sum: 1 } } }],
    } },
  ]);
  const byState = Object.fromEntries(rows.variants.map((entry) => [entry._id, entry]));
  const byTracked = Object.fromEntries(rows.products.map((entry) => [String(entry._id), entry.n]));
  res.json({
    trackedProducts: byTracked.true || 0,
    untrackedProducts: byTracked.false || 0,
    totalUnits: rows.variants.reduce((sum, entry) => sum + entry.units, 0),
    inStockVariants: byState.in?.n || 0,
    lowStockVariants: byState.low?.n || 0,
    outOfStockVariants: byState.out?.n || 0,
  });
}));

const listQuery = z.object({
  search: z.string().trim().max(80).optional(),
  category: z.string().trim().max(80).optional(),
  stock: z.enum(["in", "low", "out", "attention"]).optional(),
  sort: z.enum(["stock-asc", "stock-desc", "name"]).default("stock-asc"),
}).passthrough();

router.get("/", validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const { search, category, stock, sort } = req.q;
  const page = pagination(req.query, 25);
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.listInventory({
      search,
      category,
      stock,
      sort,
      page: page.page,
      limit: page.limit,
    });
    return res.json(result);
  }
  const match = {};
  if (category) match.category = category;
  const pipeline = variantRows(match);
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    pipeline.push({ $match: { $or: [{ productName: regex }, { sku: regex }, { productSku: regex }, { colorName: regex }] } });
  }
  if (stock === "attention") pipeline.push({ $match: { state: { $in: ["low", "out"] } } });
  else if (stock) pipeline.push({ $match: { state: stock } });
  const sorts = { "stock-asc": { stock: 1, productName: 1 }, "stock-desc": { stock: -1 }, name: { productName: 1, colorName: 1, size: 1 } };
  pipeline.push({ $sort: sorts[sort] }, { $facet: { items: [{ $skip: page.skip }, { $limit: page.limit }], total: [{ $count: "n" }] } });
  const [result] = await Product.aggregate(pipeline);
  res.json(pageResult(result.items, result.total[0]?.n || 0, page));
}));

router.post("/adjust", can("inventory:write"), validate(z.object({
  productId: z.string().refine((value) => mongoose.isValidObjectId(value) || (commerceSqlEnabled() && /^\d+$/.test(value) && Number(value) > 0), "Invalid product."),
  variantId: z.string().refine((value) => mongoose.isValidObjectId(value) || (commerceSqlEnabled() && /^\d+$/.test(value) && Number(value) > 0), "Invalid variant."),
  mode: z.enum(["add", "remove", "set"]),
  quantity: z.number().int("Use a whole number.").min(0).max(1_000_000),
  reason: z.string().trim().min(3, "Give a reason for this adjustment (e.g. restock, damaged, recount).").max(300),
}).refine((body) => body.mode === "set" || body.quantity > 0, { path: ["quantity"], message: "Enter a quantity above 0." })), asyncHandler(async (req, res) => {
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.adjustInventory({
      ...req.body,
      by: req.user.name,
      idempotencyKey: req.get("Idempotency-Key") || undefined,
    });
    return res.json({ variantId: result.variant._id, before: result.before, after: result.after });
  }
  const result = await adjustStock({ ...req.body, by: req.user.name });
  res.json({ variantId: result.variant._id, before: result.before, after: result.after });
}));

const historyQuery = z.object({
  product: z.string().optional(),
  type: z.enum(["initial", "adjustment", "sale", "cancellation", "variant-removed"]).optional(),
  search: z.string().trim().max(80).optional(),
}).passthrough();

router.get("/history", validate(historyQuery, "query"), asyncHandler(async (req, res) => {
  const { product, type, search } = req.q;
  const page = pagination(req.query, 25);
  if (commerceSqlEnabled()) {
    if (product && !mongoose.isValidObjectId(product) && !(/^\d+$/.test(product) && Number(product) > 0)) throw notFound("Product");
    const result = await customerCommerceSql.listInventoryHistory({
      product,
      type,
      search,
      page: page.page,
      limit: page.limit,
    });
    return res.json(result);
  }
  const filter = {};
  if (product) {
    if (!mongoose.isValidObjectId(product)) throw notFound("Product");
    filter.product = product;
  }
  if (type) filter.type = type;
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ productName: regex }, { variantSku: regex }, { orderNumber: regex }, { reason: regex }];
  }
  const [items, total] = await Promise.all([
    StockMovement.find(filter).sort({ createdAt: -1 }).skip(page.skip).limit(page.limit).lean(),
    StockMovement.countDocuments(filter),
  ]);
  res.json(pageResult(items, total, page));
}));

export default router;
