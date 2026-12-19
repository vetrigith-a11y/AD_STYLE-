import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { Banner, Coupon, Review } from "../models/misc.js";
import Order from "../models/Order.js";
import { couponState } from "../services/coupons.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { asyncHandler, badRequest, conflict, escapeRegex, HttpError, notFound, pagination, pageResult } from "../utils/http.js";
import { requireCommerceSql } from "../middleware/requireCommerceSql.js";

/* ================= Coupons ================= */
export const coupons = Router();
coupons.use(requireCommerceSql);

const couponBody = z.object({
  code: z.string().trim().min(3, "Use at least 3 characters.").max(32).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, dashes or underscores."),
  description: z.string().trim().max(300).default(""),
  type: z.enum(["percentage", "fixed"]),
  value: z.number({ invalid_type_error: "Enter the discount value." }).positive("The discount must be above 0."),
  minOrderAmount: z.number().min(0).default(0),
  maxDiscount: z.number().min(0).default(0),
  startsAt: z.coerce.date({ invalid_type_error: "Choose a start date." }),
  expiresAt: z.coerce.date({ invalid_type_error: "Choose an expiry date." }),
  usageLimit: z.number().int().min(0).default(0),
  active: z.boolean().default(true),
}).superRefine((body, ctx) => {
  if (body.type === "percentage" && body.value > 100) ctx.addIssue({ code: "custom", path: ["value"], message: "A percentage discount cannot exceed 100%." });
  if (body.expiresAt <= body.startsAt) ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "The expiry must be after the start date." });
  if (body.type === "fixed" && body.minOrderAmount > 0 && body.value > body.minOrderAmount) {
    ctx.addIssue({ code: "custom", path: ["value"], message: "A fixed discount should not exceed the minimum order amount." });
  }
});

const withState = (coupon) => ({ ...coupon, state: couponState(coupon) });

coupons.get("/", asyncHandler(async (req, res) => {
  const page = pagination(req.query);
  if (commerceSqlEnabled()) {
    return res.json(await customerCommerceSql.listCoupons({
      search: typeof req.query.search === "string" ? req.query.search.trim() : "",
      state: typeof req.query.state === "string" ? req.query.state : "",
      page: page.page,
      limit: page.limit,
    }));
  }
  const filter = {};
  if (typeof req.query.search === "string" && req.query.search.trim()) filter.code = new RegExp(escapeRegex(req.query.search.trim()), "i");
  const now = new Date();
  const states = {
    live: { active: true, startsAt: { $lte: now }, expiresAt: { $gte: now }, $or: [{ usageLimit: 0 }, { $expr: { $lt: ["$usedCount", "$usageLimit"] } }] },
    scheduled: { active: true, startsAt: { $gt: now } },
    expired: { expiresAt: { $lt: now } },
    inactive: { active: false },
  };
  if (states[req.query.state]) Object.assign(filter, states[req.query.state]);
  const [items, total] = await Promise.all([
    Coupon.find(filter).sort({ createdAt: -1 }).skip(page.skip).limit(page.limit).lean(),
    Coupon.countDocuments(filter),
  ]);
  res.json(pageResult(items.map(withState), total, page));
}));

coupons.post("/", can("marketing:write"), validate(couponBody), asyncHandler(async (req, res) => {
  const code = req.body.code.toUpperCase();
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.createCoupon({ ...req.body, code });
    return res.status(201).json(result);
  }
  if (await Coupon.exists({ code })) throw conflict(`Coupon ${code} already exists.`);
  const coupon = await Coupon.create({ ...req.body, code });
  res.status(201).json({ coupon: withState(coupon.toObject()) });
}));

coupons.put("/:id", can("marketing:write"), validate(couponBody), asyncHandler(async (req, res) => {
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.updateCoupon(req.params.id, { ...req.body, code: req.body.code.toUpperCase() });
    if (!result) throw notFound("Coupon");
    return res.json(result);
  }
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) throw notFound("Coupon");
  const code = req.body.code.toUpperCase();
  if (code !== coupon.code) {
    if (coupon.usedCount > 0) throw badRequest("This coupon has been used, so its code cannot be changed.");
    if (await Coupon.exists({ code })) throw conflict(`Coupon ${code} already exists.`);
  }
  if (req.body.usageLimit > 0 && req.body.usageLimit < coupon.usedCount) throw badRequest(`The usage limit cannot be below the ${coupon.usedCount} uses already made.`);
  Object.assign(coupon, { ...req.body, code });
  await coupon.save();
  res.json({ coupon: withState(coupon.toObject()) });
}));

coupons.patch("/:id/active", can("marketing:write"), validate(z.object({ active: z.boolean() })), asyncHandler(async (req, res) => {
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.setCouponActive(req.params.id, req.body.active);
    if (!result) throw notFound("Coupon");
    return res.json(result);
  }
  const coupon = await Coupon.findByIdAndUpdate(req.params.id, { $set: { active: req.body.active } }, { returnDocument: "after" }).lean();
  if (!coupon) throw notFound("Coupon");
  res.json({ coupon: withState(coupon) });
}));

coupons.delete("/:id", can("marketing:write"), asyncHandler(async (req, res) => {
  if (commerceSqlEnabled()) {
    if (!(await customerCommerceSql.deleteCoupon(req.params.id))) throw notFound("Coupon");
    return res.json({ ok: true });
  }
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) throw notFound("Coupon");
  if (await Order.exists({ couponCode: coupon.code })) throw conflict("Orders have used this coupon, so it is kept for their records. Deactivate it instead.");
  await coupon.deleteOne();
  res.json({ ok: true });
}));

/* ================= Banners ================= */
export const banners = Router();
banners.use((_req, _res, next) => next(new HttpError(503, "MongoDB banner storage is disabled; the SQL banner repository is not available.")));

const bannerBody = z.object({
  title: z.string().trim().min(2, "Enter a banner title.").max(120),
  description: z.string().trim().max(400).default(""),
  image: z.string().trim().min(1, "Upload a banner image.").max(500),
  buttonText: z.string().trim().max(40).default(""),
  link: z.string().trim().max(500).default("").refine((value) => !value || /^(https?:\/\/|\/)/.test(value), "Use a path like /collections/shirts or a full https:// link."),
  active: z.boolean().default(false),
}).refine((body) => !body.buttonText || body.link, { path: ["link"], message: "A button needs a destination link." });

banners.get("/", asyncHandler(async (_req, res) => {
  res.json({ banners: await Banner.find().sort({ sortOrder: 1, createdAt: 1 }).lean() });
}));

banners.post("/", can("marketing:write"), validate(bannerBody), asyncHandler(async (req, res) => {
  const last = await Banner.findOne().sort({ sortOrder: -1 }).lean();
  const banner = await Banner.create({ ...req.body, sortOrder: (last?.sortOrder ?? -1) + 1 });
  res.status(201).json({ banner });
}));

banners.put("/order", can("marketing:write"), validate(z.object({ ids: z.array(z.string().refine(mongoose.isValidObjectId)).min(1) })), asyncHandler(async (req, res) => {
  const count = await Banner.countDocuments();
  if (count !== req.body.ids.length || new Set(req.body.ids).size !== count) throw badRequest("Send every banner exactly once.");
  await Banner.bulkWrite(req.body.ids.map((id, index) => ({ updateOne: { filter: { _id: id }, update: { $set: { sortOrder: index } } } })));
  res.json({ banners: await Banner.find().sort({ sortOrder: 1 }).lean() });
}));

banners.put("/:id", can("marketing:write"), validate(bannerBody), asyncHandler(async (req, res) => {
  const banner = await Banner.findByIdAndUpdate(req.params.id, { $set: req.body }, { returnDocument: "after", runValidators: true }).lean();
  if (!banner) throw notFound("Banner");
  res.json({ banner });
}));

banners.patch("/:id/active", can("marketing:write"), validate(z.object({ active: z.boolean() })), asyncHandler(async (req, res) => {
  const banner = await Banner.findByIdAndUpdate(req.params.id, { $set: { active: req.body.active } }, { returnDocument: "after" }).lean();
  if (!banner) throw notFound("Banner");
  res.json({ banner });
}));

banners.delete("/:id", can("marketing:write"), asyncHandler(async (req, res) => {
  const banner = await Banner.findByIdAndDelete(req.params.id);
  if (!banner) throw notFound("Banner");
  res.json({ ok: true });
}));

/* ================= Reviews ================= */
export const reviews = Router();
reviews.use((_req, _res, next) => next(new HttpError(503, "MongoDB review storage is disabled; the SQL review repository is not available.")));

reviews.get("/", validate(z.object({
  status: z.enum(["pending", "approved", "hidden"]).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  product: z.string().optional(),
  search: z.string().trim().max(80).optional(),
}).passthrough(), "query"), asyncHandler(async (req, res) => {
  const page = pagination(req.query);
  const { status, rating, product, search } = req.q;
  const filter = {};
  if (status) filter.status = status;
  if (rating) filter.rating = rating;
  if (product && mongoose.isValidObjectId(product)) filter.product = product;
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ customerName: regex }, { title: regex }, { body: regex }];
  }
  const [items, total, counts, avg] = await Promise.all([
    Review.find(filter).sort({ createdAt: -1 }).skip(page.skip).limit(page.limit).populate("product", "name colors.images.src").lean(),
    Review.countDocuments(filter),
    Review.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
    Review.aggregate([{ $match: { status: "approved" } }, { $group: { _id: null, avg: { $avg: "$rating" } } }]),
  ]);
  res.json({
    ...pageResult(items.map((review) => ({
      ...review,
      product: review.product ? { _id: review.product._id, name: review.product.name, image: review.product.colors?.[0]?.images?.[0]?.src || "" } : null,
    })), total, page),
    counts: Object.fromEntries(counts.map((entry) => [entry._id, entry.n])),
    averageRating: avg[0]?.avg || null,
  });
}));

reviews.patch("/:id", can("reviews:write"), validate(z.object({
  status: z.enum(["pending", "approved", "hidden"]).optional(),
  reply: z.string().trim().max(1000).optional(),
})), asyncHandler(async (req, res) => {
  const review = await Review.findByIdAndUpdate(req.params.id, { $set: req.body }, { returnDocument: "after" }).lean();
  if (!review) throw notFound("Review");
  res.json({ review });
}));

reviews.delete("/:id", can("reviews:write"), asyncHandler(async (req, res) => {
  const review = await Review.findByIdAndDelete(req.params.id);
  if (!review) throw notFound("Review");
  res.json({ ok: true });
}));
