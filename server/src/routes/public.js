import { Router } from "express";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import Category from "../models/Category.js";
import { Banner, getSettings, Notification, Review } from "../models/misc.js";
import Product from "../models/Product.js";
import { evaluateCoupon } from "../services/coupons.js";
import { placeOrder } from "../services/orders.js";
import { asyncHandler, notFound } from "../utils/http.js";
import { orderInput } from "./orders.js";
import publicCatalogRouter from "./publicCatalog.js";
import publicWebsiteRouter from "./publicWebsite.js";
import customerStorefrontRouter from "./customerStorefront.js";
import { requireCustomer } from "../middleware/customerAuth.js";

/*
 * Read-mostly endpoints for the customer-facing storefront (CORS-enabled for CLIENT_ORIGIN).
 * Nothing here needs an admin session, so every write is validated and rate limited.
 */
const router = Router();
const phaseOneWriteUnavailable = (req, res, next) => {
  if (req.app.locals.phaseOneCommerceDisabled === false) return next();
  return res.status(503).json({ error: "Customer commerce and submissions are disabled during Phase 1." });
};
const phaseOneBusinessDataUnavailable = (req, res, next) => {
  if (req.app.locals.phaseOneMongoBusinessDataDisabled === false) return next();
  return res.status(503).json({ error: "MongoDB business data is unavailable during Phase 1." });
};

// Live Sigma catalogue (published products only, read-only).
router.use("/catalog", phaseOneBusinessDataUnavailable, publicCatalogRouter);
// ad-styles-website products (websiteVisible only, live Sigma stock, read-only).
router.use("/website", publicWebsiteRouter);
router.use("/customer", customerStorefrontRouter);

const writeLimiter = (limit, windowMinutes) => rateLimit({
  windowMs: windowMinutes * 60 * 1000,
  limit,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again later." },
});

router.get("/store", phaseOneBusinessDataUnavailable);
router.get("/store", asyncHandler(async (_req, res) => {
  const settings = await getSettings();
  const { storeName, tagline, logo, email, phone, whatsapp, address, shippingFee, freeShippingThreshold } = settings;
  res.json({ store: { storeName, tagline, logo, email, phone, whatsapp, address, shippingFee, freeShippingThreshold } });
}));

router.get("/banners", phaseOneBusinessDataUnavailable);
router.get("/banners", asyncHandler(async (_req, res) => {
  const banners = await Banner.find({ active: true }, { title: 1, description: 1, image: 1, buttonText: 1, link: 1, sortOrder: 1 }).sort({ sortOrder: 1 }).lean();
  res.json({ banners });
}));

router.get("/categories", phaseOneBusinessDataUnavailable);
router.get("/categories", asyncHandler(async (_req, res) => {
  const categories = await Category.find({ active: true }, { name: 1, slug: 1, description: 1, image: 1, sortOrder: 1 }).sort({ sortOrder: 1, name: 1 }).lean();
  res.json({ categories });
}));

/** Live per-variant availability for a product page (no exact counts are exposed). */
router.get("/products/:id/availability", phaseOneBusinessDataUnavailable);
router.get("/products/:id/availability", asyncHandler(async (req, res) => {
  const product = await Product.findOne({ id: req.params.id, status: { $ne: "draft" } }, { inventoryTracked: 1, variants: 1, lowStockThreshold: 1 }).lean();
  if (!product) throw notFound("Product");
  res.json({
    tracked: Boolean(product.inventoryTracked),
    variants: (product.variants || []).map((variant) => ({
      variantId: variant._id,
      colorName: variant.colorName,
      size: variant.size,
      available: variant.stock > 0,
      lowStock: variant.stock > 0 && variant.stock <= (product.lowStockThreshold ?? 5),
    })),
  });
}));

router.get("/products/:id/reviews", phaseOneBusinessDataUnavailable);
router.get("/products/:id/reviews", asyncHandler(async (req, res) => {
  const product = await Product.findOne({ id: req.params.id }, { _id: 1 }).lean();
  if (!product) throw notFound("Product");
  const reviews = await Review.find({ product: product._id, status: "approved" }, { customerName: 1, rating: 1, title: 1, body: 1, reply: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({ reviews });
}));

router.post("/products/:id/reviews", phaseOneWriteUnavailable);
router.post("/products/:id/reviews", writeLimiter(5, 60), validate(z.object({
  customerName: z.string().trim().min(2, "Enter your name.").max(80),
  email: z.string().trim().email("Enter a valid email address.").max(160),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(120).default(""),
  body: z.string().trim().min(10, "Write at least 10 characters.").max(2000),
})), asyncHandler(async (req, res) => {
  const product = await Product.findOne({ id: req.params.id, status: { $ne: "draft" } }, { _id: 1, name: 1 }).lean();
  if (!product) throw notFound("Product");
  await Review.create({ ...req.body, product: product._id, status: "pending" });
  await Notification.create({ type: "review", title: "New review", message: `${req.body.customerName} rated ${product.name} ${req.body.rating}/5.`, link: "/reviews?status=pending" });
  res.status(201).json({ ok: true, message: "Thanks! Your review will appear once approved." });
}));

router.post("/coupons/validate", phaseOneBusinessDataUnavailable);
router.post("/coupons/validate", writeLimiter(30, 15), validate(z.object({
  code: z.string().trim().min(1).max(32),
  subtotal: z.number().min(0).max(10_000_000),
})), asyncHandler(async (req, res) => {
  const { coupon, discount } = await evaluateCoupon(req.body.code, req.body.subtotal);
  res.json({ code: coupon.code, type: coupon.type, value: coupon.value, discount });
}));

router.post("/orders", phaseOneWriteUnavailable);
/**
 * Storefront checkout. Only cash on delivery is accepted here: online payment methods need a
 * payment gateway (none is configured), and an unpaid "paid" claim from a browser cannot be trusted.
 */
router.post("/orders", writeLimiter(10, 60), requireCustomer, validate(orderInput.omit({ customer: true }).extend({
  payment: z.object({ method: z.literal("cod", { error: "Only cash on delivery is available." }) }),
})), asyncHandler(async (req, res) => {
  for (const item of req.body.items) {
    if (!mongoose.isValidObjectId(item.variantId)) throw notFound("Product variant");
  }
  const order = await placeOrder({
    ...req.body,
    customer: { name: req.customer.name, email: req.customer.email, phone: req.customer.phone || "" },
    payment: { method: "cod", status: "pending" },
  }, { source: "storefront", by: req.customer.name });
  res.status(201).json({ order: { orderNumber: order.orderNumber, total: order.total, status: order.status } });
}));

export default router;
