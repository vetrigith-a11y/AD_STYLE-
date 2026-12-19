import { Router } from "express";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Category from "../models/Category.js";
import Product from "../models/Product.js";
import { asyncHandler, conflict, HttpError, notFound, slugify } from "../utils/http.js";

const router = Router();

router.use((_req, _res, next) => next(new HttpError(503, "MongoDB category APIs are disabled; the SQL category repository is not available.")));

const body = z.object({
  name: z.string().trim().min(2, "Enter the category name.").max(80),
  slug: z.string().trim().max(80).optional(),
  description: z.string().trim().max(500).default(""),
  image: z.string().trim().max(500).default(""),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(0),
});

async function withCounts(categories) {
  const counts = await Product.aggregate([{ $group: { _id: "$category", n: { $sum: 1 } } }]);
  const byKey = Object.fromEntries(counts.map((entry) => [entry._id, entry.n]));
  return categories.map((category) => ({ ...category, productCount: byKey[category.slug] || 0 }));
}

router.get("/", asyncHandler(async (_req, res) => {
  const categories = await Category.find().sort({ sortOrder: 1, name: 1 }).lean();
  res.json({ categories: await withCounts(categories) });
}));

router.post("/", can("catalog:write"), validate(body), asyncHandler(async (req, res) => {
  const slug = slugify(req.body.slug || req.body.name);
  if (!slug) throw conflict("Choose a name with letters or numbers.");
  if (await Category.exists({ slug })) throw conflict(`A category with the key "${slug}" already exists.`);
  const category = await Category.create({ ...req.body, slug });
  res.status(201).json({ category: { ...category.toObject(), productCount: 0 } });
}));

router.put("/:id", can("catalog:write"), validate(body), asyncHandler(async (req, res) => {
  const category = await Category.findById(req.params.id);
  if (!category) throw notFound("Category");
  const slug = slugify(req.body.slug || category.slug);
  let moved = 0;
  if (slug !== category.slug) {
    if (await Category.exists({ slug })) throw conflict(`A category with the key "${slug}" already exists.`);
    // Products reference categories by key, so move them to the new key.
    moved = (await Product.updateMany({ category: category.slug }, { $set: { category: slug } })).modifiedCount;
  }
  Object.assign(category, { ...req.body, slug });
  await category.save();
  const [withCount] = await withCounts([category.toObject()]);
  res.json({ category: withCount, movedProducts: moved });
}));

router.delete("/:id", can("catalog:delete"), asyncHandler(async (req, res) => {
  const category = await Category.findById(req.params.id);
  if (!category) throw notFound("Category");
  const inUse = await Product.countDocuments({ category: category.slug });
  if (inUse) throw conflict(`${inUse} product${inUse === 1 ? " is" : "s are"} in this category. Move ${inUse === 1 ? "it" : "them"} to another category first.`);
  await category.deleteOne();
  res.json({ ok: true });
}));

export default router;
