/*
 * Creates the AD STYLE category list in the database (idempotent: existing keys are left untouched),
 * plus a category for any category key already used by products (e.g. the storefront's "shoes").
 * After this, categories are managed from the admin dashboard.
 */
import mongoose from "mongoose";
import { env } from "../config/env.js";
import Category from "../models/Category.js";
import Product from "../models/Product.js";

// Keys shirts / tshirts / jeans / pants / shoes match the storefront's existing product categories.
const STORE_CATEGORIES = [
  { slug: "shirts", name: "Men's Shirts" },
  { slug: "tshirts", name: "T-Shirts" },
  { slug: "jeans", name: "Jeans" },
  { slug: "pants", name: "Trousers" },
  { slug: "casual-wear", name: "Casual Wear" },
  { slug: "formal-wear", name: "Formal Wear" },
  { slug: "sneakers", name: "Sneakers" },
  { slug: "sports-shoes", name: "Sports Shoes" },
  { slug: "sandals", name: "Sandals" },
  { slug: "accessories", name: "Accessories" },
];

const LABELS = { shoes: "Footwear" };

async function main() {
  if (!env.mongoUri) throw new Error("Set MONGODB_URI in server/.env first.");
  await mongoose.connect(env.mongoUri);
  const used = await Product.distinct("category");
  const list = [...STORE_CATEGORIES];
  for (const slug of used) {
    if (!list.some((category) => category.slug === slug)) list.push({ slug, name: LABELS[slug] || slug.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) });
  }
  let created = 0;
  for (const [index, category] of list.entries()) {
    const result = await Category.updateOne({ slug: category.slug }, { $setOnInsert: { ...category, sortOrder: index, active: true } }, { upsert: true });
    created += result.upsertedCount;
  }
  console.info(`Categories ready: ${created} created, ${list.length - created} already existed.`);
}

main()
  .catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
