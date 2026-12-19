/* Legacy MongoDB product schema migration is disabled; use an approved SQL-only migration. */
import { pathToFileURL } from "node:url";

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
  void apply;
  throw new Error("The MongoDB product migration is disabled. Product migration requires an approved SQL-only migration.");
}

async function main() {
  await migrateWebsiteFields();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
