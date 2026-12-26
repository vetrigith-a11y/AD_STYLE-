import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sql from "mssql";
import { commerceTestSqlConnectionConfig } from "../server/src/config/commerceTestSql.js";
import {
  OFFLINE_CONFLICT_NOTE_PREFIX,
  cloudSaleIdempotencyKey,
  executeCloudOrderSqlSync,
} from "../server/src/services/offlineOrderSyncService.js";

const REQUIRED_DB = "AD_STYLE_COMMERCE_TEST";
const REQUIRED_HOST = "127.0.0.1";
const REQUIRED_USER = "adstyle_commerce_test_operator";

/** Reserved synthetic identifiers — never overlap with production records. */
const SYNTHETIC_CUSTOMER_ID = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SYNTHETIC_WEBSITE_ID = "web-sqltest1";
const SYNTHETIC_SIGMA_ID = "TEST-9001";
const ORDER_1_ID = "bbbbbbbbbbbbbbbbbbbbbbbb"; // Normal sync + paylater normalization
const ORDER_2_ID = "cccccccccccccccccccccccc"; // Stock conflict (Sigma=1 < qty=2)
const ORDER_3_ID = "dddddddddddddddddddddddd"; // Duplicate ProviderPaymentId
const ORDER_4_ID = "eeeeeeeeeeeeeeeeeeeeeeee"; // Blank ColourName -> safe variant_not_found manual review
const ORDER_5_ID = "ffffffffffffffffffffffff"; // Real mid-transaction SQL rollback (OrderItems CHECK)
const ALL_SYNTHETIC_ORDER_IDS = [ORDER_1_ID, ORDER_2_ID, ORDER_3_ID, ORDER_4_ID, ORDER_5_ID];
const BASELINE_VARIANT_QTY = 5;

/**
 * Strict fail-closed target guard. Refuses every database except AD_STYLE_COMMERCE_TEST,
 * refuses non-loopback hosts, refuses wrong login, and refuses missing disposable flag.
 */
export function assertSafeCommerceTestTarget(source = process.env) {
  if (source.COMMERCE_TEST_SQL_DISPOSABLE !== "YES") {
    throw new Error("Refusing SQL test execution: COMMERCE_TEST_SQL_DISPOSABLE must be exactly YES.");
  }
  if (source.COMMERCE_TEST_SQL_SERVER !== REQUIRED_HOST) {
    throw new Error(`Refusing SQL test execution: host must be loopback ${REQUIRED_HOST} only.`);
  }
  if (source.COMMERCE_TEST_SQL_DATABASE !== REQUIRED_DB) {
    throw new Error(`Refusing SQL test execution: database must be exactly ${REQUIRED_DB}.`);
  }
  if (source.COMMERCE_TEST_SQL_USER !== REQUIRED_USER) {
    throw new Error(`Refusing SQL test execution: user must be exactly ${REQUIRED_USER}.`);
  }
  return commerceTestSqlConnectionConfig(source);
}

function syntheticOrder(overrides = {}) {
  return {
    _id: ORDER_1_ID,
    orderNumber: "ADS-C-990001",
    customer: SYNTHETIC_CUSTOMER_ID,
    customerSnapshot: {
      name: "SQL Test Buyer",
      email: "sqltest@example.invalid",
      phone: "+910000000001",
    },
    items: [{
      productId: SYNTHETIC_WEBSITE_ID,
      sigmaProductId: SYNTHETIC_SIGMA_ID,
      variantKey: `${SYNTHETIC_WEBSITE_ID}|black|m`,
      name: "Synthetic Test Shirt",
      sku: "TEST-SHIRT-BLK-M",
      image: "",
      colorName: "Black",
      size: "M",
      quantity: 2,
      unitPrice: 1000,
      lineTotal: 2000,
      category: "shirts",
    }],
    subtotal: 2000,
    discount: 0,
    couponCode: "",
    shippingFee: 0,
    total: 2000,
    currency: "INR",
    payment: {
      method: "paylater",
      provider: "razorpay",
      providerOrderId: "order_test_sync_001",
      providerPaymentId: "pay_test_sync_001",
      status: "paid",
      paidAt: new Date("2026-12-25T10:00:00.000Z"),
      details: { vpa: "sqltest@invalid", fee: 0, tax: 0 },
    },
    shippingAddress: {
      fullName: "SQL Test Buyer",
      phone: "+910000000001",
      line1: "Synthetic Test Lane",
      line2: "",
      city: "Trichy",
      state: "Tamil Nadu",
      postalCode: "620001",
      country: "India",
    },
    shipping: {},
    status: "confirmed",
    statusHistory: [],
    notes: "[SYNTHETIC-INTEGRATION-TEST]",
    createdAt: new Date("2026-12-25T10:00:00.000Z"),
    ...overrides,
  };
}

async function captureBaseline(pool) {
  const dbCheck = await pool.request().query(`SELECT DB_NAME() AS CurrentDb;`);
  const currentDb = String(dbCheck.recordset?.[0]?.CurrentDb || "");
  if (currentDb !== REQUIRED_DB) {
    throw new Error(`ABORT: connected to ${currentDb}, expected strictly ${REQUIRED_DB}.`);
  }
  const counts = await pool.request().query(`
    SELECT 'Orders' AS T, COUNT(*) AS C FROM dbo.Orders
    UNION ALL SELECT 'OrderItems', COUNT(*) FROM dbo.OrderItems
    UNION ALL SELECT 'PaymentTransactions', COUNT(*) FROM dbo.PaymentTransactions
    UNION ALL SELECT 'StockMovements', COUNT(*) FROM dbo.StockMovements
    UNION ALL SELECT 'AdminNotifications', COUNT(*) FROM dbo.AdminNotifications;
  `);
  const stock = await pool.request()
    .input("websiteId", sql.NVarChar(80), SYNTHETIC_WEBSITE_ID)
    .query(`
      SELECT v.VariantId, v.OnHandQty
      FROM dbo.ProductVariantInventory v
      INNER JOIN dbo.Products p ON p.ProductId = v.ProductId
      WHERE p.WebsiteId = @websiteId
      ORDER BY v.VariantId;
    `);
  return {
    counts: Object.fromEntries(counts.recordset.map((r) => [r.T, Number(r.C)])),
    stock: stock.recordset.map((r) => ({ VariantId: String(r.VariantId), OnHandQty: Number(r.OnHandQty) })),
  };
}

async function cleanupSyntheticOrders(pool, restoreQty = BASELINE_VARIANT_QTY) {
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const guard = await new sql.Request(tx).query(`SELECT DB_NAME() AS CurrentDb;`);
    if (guard.recordset?.[0]?.CurrentDb !== REQUIRED_DB) {
      throw new Error(`Refusing cleanup outside ${REQUIRED_DB}.`);
    }
    const idList = ALL_SYNTHETIC_ORDER_IDS.map((id) => `'${id}'`).join(", ");
    const linkList = ALL_SYNTHETIC_ORDER_IDS.map((id) => `N'/orders/${id}'`).join(", ");
    await new sql.Request(tx).query(`DELETE FROM dbo.StockMovements WHERE OrderId IN (${idList});`);
    await new sql.Request(tx).query(`DELETE FROM dbo.AdminNotifications WHERE Link IN (${linkList});`);
    await new sql.Request(tx).query(`UPDATE dbo.Orders SET CurrentPaymentTransactionId = NULL WHERE OrderId IN (${idList});`);
    await new sql.Request(tx).query(`DELETE FROM dbo.PaymentTransactions WHERE OrderId IN (${idList});`);
    await new sql.Request(tx).query(`DELETE FROM dbo.OrderItems WHERE OrderId IN (${idList});`);
    await new sql.Request(tx).query(`DELETE FROM dbo.Orders WHERE OrderId IN (${idList});`);
    await new sql.Request(tx)
      .input("websiteId", sql.NVarChar(80), SYNTHETIC_WEBSITE_ID)
      .input("restoreQty", sql.Int, restoreQty)
      .query(`
        UPDATE v SET v.OnHandQty = @restoreQty
        FROM dbo.ProductVariantInventory v
        INNER JOIN dbo.Products p ON p.ProductId = v.ProductId
        WHERE p.WebsiteId = @websiteId;
      `);
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

describe("offlineOrderSyncSqlIntegration target safety guards (mocked / zero SQL)", () => {
  const validEnv = {
    COMMERCE_TEST_SQL_SERVER: "127.0.0.1",
    COMMERCE_TEST_SQL_PORT: "14331",
    COMMERCE_TEST_SQL_DATABASE: "AD_STYLE_COMMERCE_TEST",
    COMMERCE_TEST_SQL_USER: "adstyle_commerce_test_operator",
    COMMERCE_TEST_SQL_PASSWORD: "placeholder-not-a-secret",
    COMMERCE_TEST_SQL_DISPOSABLE: "YES",
  };

  it("refuses every database except AD_STYLE_COMMERCE_TEST", () => {
    for (const db of ["AD_STYLE_COMMERCE", "AD_STYLE_WEBSITE", "AD_STYLES2026", "AD_SS", "AD_STYLE_ADMIN_AUTH", "master"]) {
      assert.throws(() => assertSafeCommerceTestTarget({ ...validEnv, COMMERCE_TEST_SQL_DATABASE: db }), /AD_STYLE_COMMERCE_TEST/);
    }
  });

  it("refuses non-loopback hosts", () => {
    for (const host of ["100.99.201.49", "localhost", "0.0.0.0", "prod.example.com"]) {
      assert.throws(() => assertSafeCommerceTestTarget({ ...validEnv, COMMERCE_TEST_SQL_SERVER: host }), /127\.0\.0\.1/);
    }
  });

  it("refuses non-least-privilege login and missing disposable flag", () => {
    assert.throws(() => assertSafeCommerceTestTarget({ ...validEnv, COMMERCE_TEST_SQL_USER: "sa" }), /adstyle_commerce_test_operator/);
    assert.throws(() => assertSafeCommerceTestTarget({ ...validEnv, COMMERCE_TEST_SQL_DISPOSABLE: "NO" }), /DISPOSABLE/);
  });

  it("accepts strictly valid isolated AD_STYLE_COMMERCE_TEST config without connecting", () => {
    const cfg = assertSafeCommerceTestTarget(validEnv);
    assert.equal(cfg.database, REQUIRED_DB);
    assert.equal(cfg.server, REQUIRED_HOST);
    assert.equal(cfg.user, REQUIRED_USER);
    assert.equal(cfg.pool.max, 1);
  });
});

const runLive = process.env.COMMERCE_TEST_SQL_INTEGRATION === "1";

describe("executeCloudOrderSqlSync live AD_STYLE_COMMERCE_TEST integration", { skip: !runLive ? "Set COMMERCE_TEST_SQL_INTEGRATION=1 only after separate approval and loopback AD_STYLE_COMMERCE_TEST setup." : false }, () => {
  it("verifies baseline, sync, 10x idempotency, dup payment, rollback, conflict, and exact cleanup restoration", async () => {
    const config = assertSafeCommerceTestTarget(process.env);
    const pool = await new sql.ConnectionPool(config).connect();
    let baseline = null;
    try {
      baseline = await captureBaseline(pool);
      assert.ok(baseline.stock.length >= 1, `Seed synthetic product ${SYNTHETIC_WEBSITE_ID} in AD_STYLE_COMMERCE_TEST before running.`);
      const originalQty = baseline.stock[0].OnHandQty;

      // 1. Normal paid cloud order sync (paylater normalized to razorpay)
      const normal = await executeCloudOrderSqlSync(syntheticOrder(), {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => BASELINE_VARIANT_QTY,
      });
      assert.equal(normal.outcome, "synced");
      assert.equal(normal.sqlMethod, "razorpay");
      assert.equal(normal.originalMethod, "paylater");

      // 2. Exactly-once inventory deduction across 10x retries
      for (let i = 0; i < 10; i += 1) {
        const retry = await executeCloudOrderSqlSync(syntheticOrder(), {
          pool,
          sqlLib: sql,
          readSigmaStock: async () => BASELINE_VARIANT_QTY,
        });
        assert.equal(retry.outcome, "already_synced");
      }

      // 3. Stock conflict preserves PAID order as pending/manual review with alert
      const conflictOrder = syntheticOrder({
        _id: ORDER_2_ID,
        orderNumber: "ADS-C-990002",
        payment: {
          method: "upi",
          provider: "razorpay",
          providerOrderId: "order_test_conf_002",
          providerPaymentId: "pay_test_conf_002",
          status: "paid",
          paidAt: new Date("2026-12-25T10:05:00.000Z"),
        },
      });
      const conflict = await executeCloudOrderSqlSync(conflictOrder, {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => 1, // < qty 2
      });
      assert.equal(conflict.outcome, "stock_conflict");

      // Crash-after-commit retry MUST stay conflict, never already_synced!
      const conflictRetry = await executeCloudOrderSqlSync(conflictOrder, {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => 1,
      });
      assert.equal(conflictRetry.outcome, "already_synced_conflict");

      // 4. Duplicate ProviderPaymentId classified as permanent manual review
      const dupOrder = syntheticOrder({
        _id: ORDER_3_ID,
        orderNumber: "ADS-C-990003",
        payment: {
          method: "upi",
          provider: "razorpay",
          providerOrderId: "order_test_dup_003",
          providerPaymentId: "pay_test_sync_001", // matches ORDER_1_ID
          status: "paid",
          paidAt: new Date("2026-12-25T10:06:00.000Z"),
        },
      });
      const dup = await executeCloudOrderSqlSync(dupOrder, {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => BASELINE_VARIANT_QTY,
      });
      assert.equal(dup.outcome, "duplicate_payment_conflict");

      // 5a. Blank ColourName on live SQL -> variant_not_found -> preserved as safe manual-review conflict
      const blankColourOrder = syntheticOrder({
        _id: ORDER_4_ID,
        orderNumber: "ADS-C-990004",
        items: [{ ...syntheticOrder().items[0], colorName: "" }],
        payment: {
          method: "upi",
          provider: "razorpay",
          providerOrderId: "order_test_bad_004",
          providerPaymentId: "pay_test_bad_004",
          status: "paid",
          paidAt: new Date("2026-12-25T10:07:00.000Z"),
        },
      });
      const blankColourRes = await executeCloudOrderSqlSync(blankColourOrder, {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => BASELINE_VARIANT_QTY,
        lookupCatalogueColour: async () => "",
      });
      assert.equal(blankColourRes.outcome, "stock_conflict");
      assert.ok(String(blankColourRes.conflictCode).startsWith("variant_not_found:"));

      // 5b. Genuine mid-transaction SQL rollback (Orders INSERT succeeds, OrderItems fails CK_OrderItems_Amounts)
      const rollbackOrder = syntheticOrder({
        _id: ORDER_5_ID,
        orderNumber: "ADS-C-990005",
        items: [{ ...syntheticOrder().items[0], unitPrice: 1000, quantity: 2, lineTotal: 1999 }],
        subtotal: 2000,
        total: 2000,
        payment: {
          method: "upi",
          provider: "razorpay",
          providerOrderId: "order_test_rb_005",
          providerPaymentId: "pay_test_rb_005",
          status: "paid",
          paidAt: new Date("2026-12-25T10:08:00.000Z"),
        },
      });
      await assert.rejects(() => executeCloudOrderSqlSync(rollbackOrder, {
        pool,
        sqlLib: sql,
        readSigmaStock: async () => BASELINE_VARIANT_QTY,
      }));
      const rbCheck = await pool.request()
        .input("rbId", sql.Char(24), ORDER_5_ID)
        .query(`SELECT COUNT(*) AS C FROM dbo.Orders WHERE OrderId = @rbId;`);
      assert.equal(Number(rbCheck.recordset[0].C), 0);

      // 6. Verify post-test deltas against baseline (ORDER_1 synced, ORDER_2 conflict, ORDER_4 blank-colour conflict)
      const after = await captureBaseline(pool);
      assert.equal(after.counts.Orders - baseline.counts.Orders, 3);
      assert.equal(after.counts.OrderItems - baseline.counts.OrderItems, 3);
      assert.equal(after.counts.PaymentTransactions - baseline.counts.PaymentTransactions, 3);
      assert.equal(after.counts.StockMovements - baseline.counts.StockMovements, 1);
      assert.equal(after.counts.AdminNotifications - baseline.counts.AdminNotifications, 3);
      assert.equal(after.stock[0].OnHandQty, originalQty - 2);

      const moveRow = await pool.request()
        .input("moveKey", sql.NVarChar(160), cloudSaleIdempotencyKey(ORDER_1_ID, 0))
        .query(`SELECT QuantityDelta, BeforeQty, AfterQty FROM dbo.StockMovements WHERE IdempotencyKey = @moveKey;`);
      assert.equal(Number(moveRow.recordset[0].QuantityDelta), -2);

      const conflictRow = await pool.request()
        .input("orderId", sql.Char(24), ORDER_2_ID)
        .query(`SELECT Status, PaymentStatus, Notes FROM dbo.Orders WHERE OrderId = @orderId;`);
      assert.equal(conflictRow.recordset[0].Status, "pending");
      assert.equal(conflictRow.recordset[0].PaymentStatus, "paid");
      assert.ok(String(conflictRow.recordset[0].Notes).startsWith(OFFLINE_CONFLICT_NOTE_PREFIX));

      // 7. Transactional cleanup & exact baseline restoration verification
      await cleanupSyntheticOrders(pool, originalQty);
      const restored = await captureBaseline(pool);
      assert.deepEqual(restored.counts, baseline.counts, "Row counts must restore exactly to baseline");
      assert.deepEqual(restored.stock, baseline.stock, "Variant stock must restore exactly to baseline");
    } finally {
      if (baseline?.stock?.length) {
        await cleanupSyntheticOrders(pool, baseline.stock[0].OnHandQty).catch(() => {});
      }
      await pool.close().catch(() => {});
    }
  });
});
