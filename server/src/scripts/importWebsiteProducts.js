/* Legacy data-conversion helpers only; database imports are disabled during SQL commerce migration. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { env } from "../config/env.js";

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
  void apply;
  void from;
  throw new Error("The MongoDB product importer is disabled. Product migration requires an approved SQL-only migration.");
}

async function main() {
  await importWebsiteProducts();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
