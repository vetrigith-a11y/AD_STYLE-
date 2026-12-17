/*
 * Validates that every Sigma product ID the dashboard API returns is EXACTLY the ID stored in
 * Master_Inventory_Product.ID (same characters, case, hyphens, length; nothing added or missing).
 *
 *   npm run sigma:validate-ids                         (service layer, same code the API uses)
 *   SIGMA_API_URL=http://localhost:5000 SIGMA_API_COOKIE=... npm run sigma:validate-ids   (also over HTTP)
 *
 * Read-only. Exit code 0 only if every ID matches.
 */
import { allProductIds, listProducts } from "../services/sigma.js";
import { closePool } from "../services/sqlServer.js";

async function idsFromApiLayer() {
  const ids = [];
  for (let page = 1; ; page += 1) {
    const result = await listProducts({ page, limit: 100, sort: "id" });
    // JSON round-trip: exactly what the browser receives.
    ids.push(...JSON.parse(JSON.stringify(result)).items.map((p) => p.id));
    if (page >= result.pages) break;
  }
  return ids;
}

async function idsOverHttp(base, cookie) {
  const ids = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${base}/api/admin/sigma/products?sort=id&limit=100&page=${page}`, { headers: { Cookie: cookie } });
    if (!response.ok) throw new Error(`HTTP ${response.status} from the API`);
    const body = await response.json();
    ids.push(...body.items.map((p) => p.id));
    if (page >= body.pages) break;
  }
  return ids;
}

function compare(label, sqlIds, apiIds) {
  const sqlSet = new Set(sqlIds);
  const apiSet = new Set(apiIds);
  const missing = sqlIds.filter((id) => !apiSet.has(id));
  const unexpected = apiIds.filter((id) => !sqlSet.has(id));
  const duplicates = apiIds.filter((id, i) => apiIds.indexOf(id) !== i);
  const ok = missing.length === 0 && unexpected.length === 0 && duplicates.length === 0 && sqlIds.length === apiIds.length;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: SQL ${sqlIds.length} IDs, API ${apiIds.length} IDs, missing ${missing.length}, not in SQL ${unexpected.length}, duplicates ${duplicates.length}`);
  if (missing.length) console.log("   missing from API (first 10):", missing.slice(0, 10).map((s) => JSON.stringify(s)).join(", "));
  if (unexpected.length) console.log("   UNMATCHED, returned by API but not an exact SQL ID (first 10):", unexpected.slice(0, 10).map((s) => JSON.stringify(s)).join(", "));
  return ok;
}

async function main() {
  const sqlIds = await allProductIds();
  let ok = compare("service layer (JSON as sent to the browser)", sqlIds, await idsFromApiLayer());
  if (process.env.SIGMA_API_URL && process.env.SIGMA_API_COOKIE) {
    ok = compare(`HTTP ${process.env.SIGMA_API_URL}`, sqlIds, await idsOverHttp(process.env.SIGMA_API_URL, process.env.SIGMA_API_COOKIE)) && ok;
  }
  console.log(ok ? "RESULT: every displayed Sigma ID matches Master_Inventory_Product.ID exactly." : "RESULT: FAIL, see above.");
  process.exitCode = ok ? 0 : 1;
}

main()
  .catch((error) => {
    console.error(`Validation could not run: ${error.code || ""} ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => closePool());
