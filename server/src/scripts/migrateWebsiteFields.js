/*
 * Migration: give every existing product the default website fields.
 *
 *   npm run migrate:website-fields            DRY RUN: reports what would change, writes nothing
 *   npm run migrate:website-fields -- --apply  writes the defaults
 *
 * Only fields that are MISSING are set ($exists: false), so running it twice is safe and nothing an
 * admin has entered is overwritten. It never touches stock (variants, unavailableSizes), status,
 * prices, Sigma links or Sigma itself. websiteCategory and model3d stay unset (optional).
 */
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import Product from "../models/Product.js";

export const WEBSITE_DEFAULTS = {
  displayName: "",
  colour: "",
  details: [],
  priceConfirmed: false,
  websiteSizes: [],
  images: { card: "", gallery: [], railCutout: "", detail: "" },
  websiteVisible: false,
  featuredOnRail: false,
  railOrder: 0,
};

/** Sets each missing default; returns { field: matchedCount } (what is or would be changed). */
export async function migrateWebsiteFields({ apply = false } = {}) {
  const collection = Product.collection; // raw driver: no schema defaults are applied while counting
  const report = {};
  for (const [field, value] of Object.entries(WEBSITE_DEFAULTS)) {
    const filter = { [field]: { $exists: false } };
    if (apply) {
      const result = await collection.updateMany(filter, { $set: { [field]: value } });
      report[field] = result.modifiedCount;
    } else {
      report[field] = await collection.countDocuments(filter);
    }
  }
  return report;
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (!env.mongoUri) throw new Error("Set MONGODB_URI in server/.env first.");
  await mongoose.connect(env.mongoUri);
  const total = await Product.collection.countDocuments();
  const report = await migrateWebsiteFields({ apply });
  console.log(`${apply ? "APPLIED" : "DRY RUN (nothing written; add --apply to write)"}: ${total} product(s) in "products".`);
  for (const [field, n] of Object.entries(report)) console.log(`  ${field.padEnd(15)} ${apply ? "set on" : "missing on"} ${n}`);
  await mongoose.disconnect();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (error) => {
    console.error(error.message);
    await mongoose.disconnect();
    process.exit(1);
  });
}
