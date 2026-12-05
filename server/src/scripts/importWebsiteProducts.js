/*
 * One-time import of the products built into ad-styles-website/index.html (the `STORE` list)
 * into MongoDB `products`, so the website can read everything from the database.
 *
 *   npm run import:website-products             DRY RUN: lists what would be created, writes nothing
 *   npm run import:website-products -- --apply  creates the products
 *   ... -- --from <path to an index.html>        read another copy (index.html no longer holds the list:
 *                                                 the site loads products from the API since the import)
 *
 * Every imported product is HIDDEN and UNCONFIRMED:
 *   websiteVisible: false, priceConfirmed: false, status: "draft" (the AD-STYLE-2 storefront hides drafts)
 * because its prices, discounts and stock flags in index.html are sample data. Sample "out of stock"
 * sizes are NOT imported as stock. Products are not linked to Sigma here: link each one to its exact
 * Sigma ID in the admin. A product whose id or SKU already exists is skipped, never overwritten.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import Product from "../models/Product.js";

const SITE = resolve(env.serverRoot, "../ad-styles-website");
const CAT = { shirts: "shirts", tshirts: "tshirts", pants: "trousers", jeans: "jeans", shoes: "shoes" };

/** Runs only the STORE DATA block of index.html in an empty sandbox and returns STORE. */
export function readSiteStore(html = readFileSync(resolve(SITE, "index.html"), "utf8")) {
  const start = html.indexOf("var IMGDIR=");
  const end = html.indexOf("var ITEMS={};");
  if (start < 0 || end < 0 || end < start || !html.slice(start, end).includes("var STORE={")) {
    throw new Error("This index.html has no built-in product list (the site now loads products from the API). Use --from <older index.html>.");
  }
  const sandbox = {};
  vm.runInNewContext(`${html.slice(start, end)}; this.STORE = STORE; this.SZ = SZ; this.SZW = SZW; this.SZS = SZS;`, sandbox, { timeout: 1000 });
  return sandbox;
}

function readManifest() {
  try {
    return JSON.parse(readFileSync(resolve(SITE, "models/manifest.json"), "utf8"));
  } catch {
    return { garments: {} };
  }
}

/** Website STORE item -> Product document (same photos, text and sizes; nothing invented). */
export function toProduct(item, index, { SZ, SZW, SZS }, manifest) {
  const sizes = item.cat === "shoes" ? SZS : (item.cat === "pants" || item.cat === "jeans") ? SZW : SZ;
  const first = item.cols[0];
  const railCutout = !first.rack ? "" : item.cat === "tshirts" ? `img/rack-${first.rack}.webp` : `img/${first.rack}.webp`;
  const glb = manifest.garments?.[item.id];
  return {
    id: item.id,
    sku: item.code,
    category: CAT[item.cat],
    kind: item.kind || "",
    type: item.type || "",
    subcategory: item.sub || "",
    name: item.name,
    description: item.desc || "",
    price: item.price,               // sample price: priceConfirmed stays false
    compareAtPrice: item.mrp || 0,   // MRP (sample)
    fabric: item.fabric || "",
    fit: item.fit || "",
    badge: item.badge || "",
    sizes: [...sizes],
    unavailableSizes: [],            // sample stock flags are not imported
    colors: item.cols.map((col) => ({
      name: col.n,
      hex: col.c,
      images: col.v.map((v) => ({ label: v.l, src: v.f, fit: v.m === "fit" })),
      rackImage: col.rack || "",
    })),
    brand: "AD STYLE",
    status: "draft",
    websiteCategory: CAT[item.cat],
    displayName: item.name,
    colour: first.n,
    details: (item.det || []).map(([label, value]) => ({ label, value })),
    priceConfirmed: false,
    websiteSizes: sizes.map((size) => ({ size })), // stock per size is entered in the admin
    images: {
      card: first.v[0]?.f || "",
      gallery: first.v.slice(1).map((v) => v.f),
      railCutout,
      detail: first.v[1]?.f || "",
    },
    ...(glb ? { model3d: { glbUrl: glb, kind: "tryon", validated: false } } : {}),
    websiteVisible: false,
    featuredOnRail: Boolean(first.rack) && (item.cat === "shirts" || item.cat === "tshirts"),
    railOrder: index,
  };
}

export async function importWebsiteProducts({ apply = false, from } = {}) {
  const site = readSiteStore(from ? readFileSync(resolve(from), "utf8") : undefined);
  const manifest = readManifest();
  const items = Object.keys(CAT).flatMap((key) => (site.STORE[key] || []).map((item, i) => toProduct(item, i, site, manifest)));
  const existing = await Product.find({ $or: [{ id: { $in: items.map((p) => p.id) } }, { sku: { $in: items.map((p) => p.sku) } }] }, { id: 1, sku: 1 }).lean();
  const taken = new Set(existing.flatMap((p) => [`id:${p.id}`, `sku:${p.sku}`]));
  const toCreate = items.filter((p) => !taken.has(`id:${p.id}`) && !taken.has(`sku:${p.sku}`));
  const skipped = items.filter((p) => !toCreate.includes(p)).map((p) => p.id);
  if (apply && toCreate.length) await Product.insertMany(toCreate, { ordered: true });
  return { found: items.length, created: apply ? toCreate.length : 0, wouldCreate: toCreate, skipped };
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (!env.mongoUri) throw new Error("Set MONGODB_URI in server/.env first.");
  await mongoose.connect(env.mongoUri);
  const fromIndex = process.argv.indexOf("--from");
  const result = await importWebsiteProducts({ apply, from: fromIndex > 0 ? process.argv[fromIndex + 1] : undefined });
  console.log(`${apply ? "APPLIED" : "DRY RUN (nothing written; add --apply to write)"}: ${result.found} products in index.html`);
  for (const p of result.wouldCreate) {
    console.log(`  ${apply ? "created" : "would create"}  ${p.sku.padEnd(6)} ${p.id.padEnd(20)} ${p.websiteCategory.padEnd(9)} ${p.name}  (${p.colors.length} colour${p.colors.length === 1 ? "" : "s"}, hidden, price unconfirmed${p.model3d ? ", 3D" : ""})`);
  }
  if (result.skipped.length) console.log(`  skipped (already in the database): ${result.skipped.join(", ")}`);
  await mongoose.disconnect();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (error) => {
    console.error(error.message);
    await mongoose.disconnect();
    process.exit(1);
  });
}
