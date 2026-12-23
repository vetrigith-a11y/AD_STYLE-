import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const source = async (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

describe("MongoDB and Sigma data boundaries", () => {
  it("keeps the Customer schema limited to identity, auth and addresses", async () => {
    const customer = await source("server/src/models/Customer.js");
    assert.match(customer, /passwordHash/);
    assert.match(customer, /addresses/);
    assert.doesNotMatch(customer, /ordersCount|totalSpent|lastOrderAt|cart|payment|inventory/i);
  });

  it("blocks legacy MongoDB business routes at the router boundary", async () => {
    const products = await source("server/src/routes/products.js");
    const categories = await source("server/src/routes/categories.js");
    assert.match(products, /MongoDB product API is disabled/);
    assert.match(categories, /MongoDB category APIs are disabled/);

    for (const path of [
      "server/src/routes/orders.js",
      "server/src/routes/inventory.js",
      "server/src/routes/marketing.js",
      "server/src/routes/dashboard.js",
      "server/src/routes/reports.js",
    ]) {
      const route = await source(path);
      assert.match(route, /requireCommerceSql/);
    }
  });

  it("preserves customer auth/address code without MongoDB business models", async () => {
    const storefront = await source("server/src/routes/customerStorefront.js");
    assert.match(storefront, /Customer\.(create|updateOne)|customer\.save/);
    assert.doesNotMatch(storefront, /\b(Order|Product|Coupon|StockMovement|PaymentWebhookEvent)\.(create|find|findById|update|delete)/);
  });

  it("restricts the application Sigma service to read-only inventory queries and excludes purchase cost", async () => {
    const sigma = await source("server/src/services/sigma.js");
    const sigmaCode = sigma
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/[^\n]*/g, " ");
    // Purchase cost (OtherInfo4), customer PII, and billing headers (Trans_Inventory_Finance) must NEVER be read here.
    assert.doesNotMatch(sigmaCode, /Trans_Inventory_Finance|offlineSales|\bOtherInfo4\b|\bCostRate\b|\bProfit\b|\bRemarks\d*|\bAccount\b|\bPhone\b|\bMobile\b/i);
    // Strictly read-only: no SQL write or DDL statements in sigma.js.
    assert.doesNotMatch(sigmaCode, /\b(INSERT|UPDATE|DELETE|MERGE|ALTER|DROP|TRUNCATE|CREATE)\b/i);
    // Tentative price mappings must remain explicitly unconfirmed.
    assert.match(sigmaCode, /confirmed:\s*false/);
    assert.match(sigmaCode, /tentative/i);
  });

  it("routes Sigma offline sales strictly through the read-only sales service and keeps mapping blocked", async () => {
    const routes = await source("server/src/routes/sigma.js");
    const offline = await source("server/src/services/sigmaOfflineSales.js");
    const offlineCode = offline
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/[^\n]*/g, " ");
    assert.match(routes, /from "\.\.\/services\/sigmaOfflineSales\.js"/);
    assert.match(routes, /router\.get\("\/sales\/channels", validate\(salesRangeQuery, "query"\), sigmaRoute/);
    assert.match(routes, /router\.get\("\/sales\/daily", validate\(salesRangeQuery, "query"\), sigmaRoute/);
    assert.match(routes, /router\.get\("\/sales\/top-products"/);
    assert.match(routes, /router\.get\("\/mapping", businessDataUnavailable\)/);
    assert.doesNotMatch(routes, /Order\.|Product\.|SigmaListing|SigmaProductLink/);
    assert.match(offlineCode, /from "\.\/sqlServer\.js"/);
    assert.doesNotMatch(offlineCode, /\bRemarks\d*|\bOtherInfo[345]|\bCostRate|\bProfit\b|\bAccount\b|\bPhone\b|\bMobile\b/i);
    assert.doesNotMatch(offlineCode, /WHERE[\s\S]*Authendication/i);
  });

  it("keeps Sigma batch and size helpers free of write statements and colour-merging", async () => {
    const sigma = await source("server/src/services/sigma.js");
    assert.match(sigma, /x\.colour === colour && x\.size === size/);
    assert.match(sigma, /Comments6/);
    assert.match(sigma, /Comments5/);
    assert.match(sigma, /withoutColour/);
    assert.match(sigma, /withoutSize/);
  });
});
