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

  it("restricts the application Sigma service to physical inventory queries", async () => {
    const sigma = await source("server/src/services/sigma.js");
    assert.doesNotMatch(sigma, /Trans_Inventory_Finance|OtherInfo3|OtherInfo5|InclusivePrice|lastSale|offlineSales|s\.FormName\s*=\s*N'Sales'/);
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

  it("removes historical movement fields from Sigma batch and product responses", async () => {
    const sigma = await source("server/src/services/sigma.js");
    assert.doesNotMatch(sigma, /firstDate|lastDate|soldQty|ledgerSize|ledgerColour/m);
  });
});
