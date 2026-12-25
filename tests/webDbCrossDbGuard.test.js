import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensureCheckoutLocks,
  ensureDefaultProductColour,
  ensureProductSizeWhenEmpty,
  ensureProductVariantInventory,
  isWebDbSameAsCommerceDb,
} from "../server/src/services/webDb.js";
import { createCustomerCommerceSqlService } from "../server/src/services/customerCommerceSql.js";
import {
  offlineCatalogMirrorEnabled,
  offlineCloudCheckoutEnabled,
  offlineSyncSchedulerEnabled,
} from "../server/src/config/customerCommerce.js";

function makeFakePool() {
  const queries = [];
  const pool = {
    queries,
    request() {
      return {
        input() { return this; },
        async query(statement) {
          queries.push(statement);
          if (/SELECT TOP \(2\) ColourId/i.test(statement)) return { recordset: [] };
          if (/INSERT dbo\.ProductColours/i.test(statement)) return { recordset: [{ ColourId: 11, Name: "" }] };
          if (/SELECT TOP \(1\) Size/i.test(statement)) return { recordset: [] };
          if (/SELECT COUNT_BIG\(\*\)/i.test(statement)) return { recordset: [{ Cnt: 0 }] };
          if (/INSERT dbo\.ProductSizes/i.test(statement)) return { recordset: [] };
          if (/SELECT TOP \(1\) VariantId/i.test(statement)) return { recordset: [] };
          if (/COL_LENGTH/i.test(statement)) return { recordset: [{ Len: 120 }] };
          if (/INSERT dbo\.ProductVariantInventory/i.test(statement)) return { recordset: [{ VariantId: 22, IsActive: true }] };
          if (/INSERT dbo\.CheckoutLocks/i.test(statement)) return { recordset: [] };
          return { recordset: [] };
        },
      };
    },
  };
  return pool;
}

describe("cross-database auto-seed safety guard (webDb.js + customerCommerceSql.js)", () => {
  const STAGING_ENV = {
    WEB_SQL_DATABASE: "AD_STYLE_WEBSITE",
    COMMERCE_SQL_DATABASE: "AD_STYLE_COMMERCE_STAGING",
  };
  const PROD_ENV = {
    WEB_SQL_DATABASE: "AD_STYLE_WEBSITE",
    COMMERCE_SQL_DATABASE: "AD_STYLE_WEBSITE",
  };

  it("returns true ONLY when WEB_SQL_DATABASE and COMMERCE_SQL_DATABASE match explicitly", () => {
    assert.equal(isWebDbSameAsCommerceDb(PROD_ENV), true);
    assert.equal(isWebDbSameAsCommerceDb({ WEB_SQL_DATABASE: "ad_style_website", COMMERCE_SQL_DATABASE: "AD_STYLE_WEBSITE" }), true);
    assert.equal(isWebDbSameAsCommerceDb(STAGING_ENV), false);
    assert.equal(isWebDbSameAsCommerceDb({ WEB_SQL_DATABASE: "AD_STYLE_WEBSITE", COMMERCE_SQL_DATABASE: "" }), false);
    assert.equal(isWebDbSameAsCommerceDb({}), false);
  });

  it("refuses ALL four ensure* writes when WEB_SQL_DATABASE !== COMMERCE_SQL_DATABASE (zero getWebPool / SQL calls)", async () => {
    let poolCalled = false;
    const failPool = async () => {
      poolCalled = true;
      throw new Error("getWebPool MUST NOT be called when databases differ!");
    };
    const opts = { envSource: STAGING_ENV, getPool: failPool };

    assert.equal(await ensureDefaultProductColour(101, opts), null);
    assert.equal(await ensureProductSizeWhenEmpty({ productId: 101, size: "M" }, opts), null);
    assert.equal(await ensureProductVariantInventory({ productId: 101, colourId: 1, size: "M", onHandQty: 3, variantSku: "SKU-M" }, opts), null);
    assert.equal(await ensureCheckoutLocks([{ resourceType: "variant", resourceKey: "1" }], opts), undefined);
    assert.equal(poolCalled, false, "No connection or SQL query may touch AD_STYLE_WEBSITE on Staging");
  });

  it("preserves exact intended Production auto-seed behavior when both database names match", async () => {
    const fakePool = makeFakePool();
    const queryFn = async (pool, statement) => (await pool.request().query(statement)).recordset || [];
    const opts = { envSource: PROD_ENV, getPool: async () => fakePool, queryFn };

    const col = await ensureDefaultProductColour(101, opts);
    assert.deepEqual(col, { ColourId: 11, Name: "" });

    const size = await ensureProductSizeWhenEmpty({ productId: 101, size: "M" }, opts);
    assert.equal(size, "M");

    const variant = await ensureProductVariantInventory({ productId: 101, colourId: 11, size: "M", onHandQty: 3, variantSku: "SKU-M" }, opts);
    assert.deepEqual(variant, { VariantId: 22, IsActive: true });

    await ensureCheckoutLocks([{ resourceType: "variant", resourceKey: "22" }], opts);
    assert.ok(fakePool.queries.some((q) => /INSERT dbo\.ProductColours/i.test(q)));
    assert.ok(fakePool.queries.some((q) => /INSERT dbo\.ProductSizes/i.test(q)));
    assert.ok(fakePool.queries.some((q) => /INSERT dbo\.ProductVariantInventory/i.test(q)));
    assert.ok(fakePool.queries.some((q) => /INSERT dbo\.CheckoutLocks/i.test(q)));
  });

  it("blocks webDb callbacks inside createCustomerCommerceSqlService.createCustomerOrder on Staging while keeping Sigma read-only", async () => {
    let webSeedCalls = 0;
    let sigmaReads = 0;
    const svc = createCustomerCommerceSqlService({
      envSource: STAGING_ENV,
      readSigmaStock: async () => {
        sigmaReads += 1;
        return [{ id: "BA-1", stock: 5 }];
      },
      ensureDefaultColour: async () => { webSeedCalls += 1; return { ColourId: 1, Name: "" }; },
      ensureSizeWhenEmpty: async () => { webSeedCalls += 1; return "M"; },
      ensureVariantInventory: async () => { webSeedCalls += 1; return { VariantId: 1, IsActive: true }; },
      ensureLocks: async () => { webSeedCalls += 1; },
      repositories: {
        settings: { getStore: async () => ({ shippingFee: 99, freeShippingThreshold: 1999 }) },
        checkout: {
          createCustomerOrder: async (args) => {
            await args.readLiveStock(["BA-1"]);
            const c = await args.ensureDefaultColour(1);
            const s = await args.ensureSizeWhenEmpty({ productId: 1, size: "M" });
            const v = await args.ensureVariantInventory({ productId: 1, colourId: 1, size: "M", onHandQty: 5 });
            await args.ensureLocks([{ resourceType: "variant", resourceKey: "1" }]);
            return { c, s, v };
          },
        },
      },
    });
    const out = await svc.createCustomerOrder({
      customer: { id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Test", email: "t@example.com", phone: "9000000000" },
      items: [{ productId: "web-1", color: "Black", size: "M", quantity: 1 }],
      shippingAddress: { city: "Trichy" },
    });
    assert.equal(webSeedCalls, 0, "Zero webDb auto-seed callbacks may run when DBs differ");
    assert.equal(sigmaReads, 1, "Read-only Sigma stock lookup must remain intact");
    assert.deepEqual(out, { c: null, s: null, v: null });
  });

  it("keeps all three fallback feature flags default NO", () => {
    assert.equal(offlineCatalogMirrorEnabled({}), false);
    assert.equal(offlineCloudCheckoutEnabled({}), false);
    assert.equal(offlineSyncSchedulerEnabled({}), false);
  });
});
