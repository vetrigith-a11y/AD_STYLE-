import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError } from "../utils/http.js";
import publicWebsiteRouter from "./publicWebsite.js";
import customerStorefrontRouter from "./customerStorefront.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { isWebDbUnavailable, listBanners } from "../services/webDb.js";
import { requireCustomerCommerceSql } from "../middleware/requireCommerceSql.js";

/*
 * Read-mostly endpoints for the customer-facing storefront (CORS-enabled for CLIENT_ORIGIN).
 * Nothing here needs an admin session, so every write is validated and rate limited.
 */
const router = Router();

router.use("/catalog", (_req, _res, next) => next(new HttpError(503, "The legacy Sigma/Mongo catalogue is disabled; use the SQL website catalogue.")));
// ad-styles-website products (websiteVisible only, live Sigma stock, read-only).
router.use("/website", publicWebsiteRouter);
router.use("/customer", customerStorefrontRouter);
router.use("/store", requireCustomerCommerceSql);
router.use("/banners", requireCustomerCommerceSql);
router.use("/categories", requireCustomerCommerceSql);
router.use("/products", requireCustomerCommerceSql);
router.use("/coupons", requireCustomerCommerceSql);
router.use("/orders", requireCustomerCommerceSql);

const writeLimiter = (limit, windowMinutes) => rateLimit({
  windowMs: windowMinutes * 60 * 1000,
  limit,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again later." },
});

router.get("/store", asyncHandler(async (_req, res) => {
  const settings = await customerCommerceSql.getStoreSettings();
  const { storeName, tagline, logo, email, phone, whatsapp, address, shippingFee, freeShippingThreshold } = settings;
  res.json({ store: { storeName, tagline, logo, email, phone, whatsapp, address, shippingFee, freeShippingThreshold } });
}));

router.get("/banners", asyncHandler(async (_req, res) => {
  try {
    res.json({ banners: await listBanners({ activeOnly: true }) });
  } catch (error) {
    if (isWebDbUnavailable(error)) throw new HttpError(503, "Banners are temporarily unavailable.");
    throw error;
  }
}));

router.get("/categories", asyncHandler(async (_req, res) => {
  throw new HttpError(503, "SQL category reads are not implemented yet.");
}));

/** Live per-variant availability for a product page (no exact counts are exposed). */
router.get("/products/:id/availability", asyncHandler(async (req, res) => {
  throw new HttpError(503, "SQL product availability is not implemented yet.");
}));

router.get("/products/:id/reviews", asyncHandler(async (req, res) => {
  throw new HttpError(503, "SQL review reads are not implemented yet.");
}));

router.post("/products/:id/reviews", writeLimiter(5, 60), validate(z.object({
  customerName: z.string().trim().min(2, "Enter your name.").max(80),
  email: z.string().trim().email("Enter a valid email address.").max(160),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(120).default(""),
  body: z.string().trim().min(10, "Write at least 10 characters.").max(2000),
})), asyncHandler(async (req, res) => {
  throw new HttpError(503, "SQL review submission is not implemented yet.");
}));

router.post("/coupons/validate", writeLimiter(30, 15), validate(z.object({
  code: z.string().trim().min(1).max(32),
  subtotal: z.number().min(0).max(10_000_000),
})), asyncHandler(async (req, res) => {
  const coupon = await customerCommerceSql.validateCoupon(req.body.code, req.body.subtotal);
  res.json(coupon);
}));

/**
 * Storefront checkout. Only cash on delivery is accepted here: online payment methods need a
 * payment gateway (none is configured), and an unpaid "paid" claim from a browser cannot be trusted.
 */
router.post("/orders", writeLimiter(10, 60), (_req, res) => {
  return res.status(503).json({ error: "SQL cash-on-delivery order creation is not implemented yet." });
});

export default router;
