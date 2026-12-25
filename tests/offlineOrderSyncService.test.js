import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import {
  offlineCatalogMirrorEnabled,
  offlineCloudCheckoutEnabled,
  offlineSyncSchedulerEnabled,
} from "../server/src/config/customerCommerce.js";
import {
  OFFLINE_CONFLICT_NOTE_PREFIX,
  buildSafePaymentDetailsJson,
  createOfflineOrderSyncService,
  escapeSqlLikeLiteral,
  executeCloudOrderSqlSync,
  extractConflictCodeFromNote,
  isConflictOrderNote,
  normalizeSqlPaymentMethod,
  resolveStockMovementColourName,
} from "../server/src/services/offlineOrderSyncService.js";

/**
 * Lightweight fake MSSQL driver + pool recording call ordering, SQL parameters,
 * transaction lifecycle, CHECK constraints, and unique indexes (zero real SQL!).
 */
function createFakeSqlHarness({
  hasPaymentDetailsColumn = true,
  existingOrders = [],
  variants = [],
  failAtInsert = "",
  throwUniqueRaceOnPayment = false,
  onVariantLock = null,
} = {}) {
  const events = [];
  const state = {
    orders: new Map(existingOrders.map((o) => [o.OrderId, { ...o }])),
    orderItems: [],
    paymentTransactions: existingOrders
      .filter((o) => o.ProviderOrderId || o.ProviderPaymentId)
      .map((o, idx) => ({
        PaymentTransactionId: idx + 1,
        OrderId: o.OrderId,
        Provider: "razorpay",
        ProviderOrderId: o.ProviderOrderId || null,
        ProviderPaymentId: o.ProviderPaymentId || null,
        Status: "paid",
      })),
    stockMovements: [],
    notifications: [],
    variants: variants.map((v) => ({ ...v })),
    txBegun: false,
    committed: false,
    rolledBack: false,
    lastOrderInsert: null,
    lastPaymentInsert: null,
  };

  let snapshot = null;

  class FakeTransaction {
    async begin() {
      events.push("tx.begin");
      state.txBegun = true;
      snapshot = structuredClone({
        orders: [...state.orders.entries()],
        orderItems: state.orderItems,
        paymentTransactions: state.paymentTransactions,
        stockMovements: state.stockMovements,
        notifications: state.notifications,
        variants: state.variants,
      });
    }
    async commit() {
      events.push("tx.commit");
      state.committed = true;
    }
    async rollback() {
      events.push("tx.rollback");
      state.rolledBack = true;
      if (snapshot) {
        state.orders = new Map(snapshot.orders);
        state.orderItems = snapshot.orderItems;
        state.paymentTransactions = snapshot.paymentTransactions;
        state.stockMovements = snapshot.stockMovements;
        state.notifications = snapshot.notifications;
        state.variants = snapshot.variants;
      }
    }
  }

  class FakeRequest {
    constructor() {
      this.params = {};
    }
    input(name, _type, value) {
      this.params[name] = value;
      return this;
    }
    async query(sqlText) {
      const q = String(sqlText);
      // Unlocked SigmaProductId lookup
      if (/SELECT TOP 1 SigmaProductId FROM dbo\.Products/i.test(q)) {
        const hit = state.variants.find((v) => v.WebsiteId === this.params.websiteId);
        return { recordset: hit ? [{ SigmaProductId: hit.SigmaProductId }] : [] };
      }
      // 1. Existing / duplicate check
      if (/FROM dbo\.Orders o/i.test(q) && /LEFT JOIN dbo\.PaymentTransactions/i.test(q)) {
        for (const order of state.orders.values()) {
          const pts = state.paymentTransactions.filter((p) => p.OrderId === order.OrderId);
          const pt = pts[0] || {};
          if (order.OrderId === this.params.orderId) {
            return { recordset: [{ ...order, ProviderOrderId: pt.ProviderOrderId || null, ProviderPaymentId: pt.ProviderPaymentId || null }] };
          }
          if (this.params.providerOrderId && pts.some((p) => p.ProviderOrderId === this.params.providerOrderId)) {
            return { recordset: [{ ...order, ProviderOrderId: pt.ProviderOrderId || null, ProviderPaymentId: pt.ProviderPaymentId || null }] };
          }
          if (this.params.providerPaymentId && pts.some((p) => p.ProviderPaymentId === this.params.providerPaymentId)) {
            return { recordset: [{ ...order, ProviderOrderId: pt.ProviderOrderId || null, ProviderPaymentId: pt.ProviderPaymentId || null }] };
          }
        }
        return { recordset: [] };
      }
      // 2. Column check for migration 005 PaymentDetailsJson
      if (/COL_LENGTH\(N'dbo\.PaymentTransactions', N'PaymentDetailsJson'\)/i.test(q)) {
        return { recordset: [{ HasDetails: hasPaymentDetailsColumn ? 1 : 0 }] };
      }
      // 3. Variant lock & revalidate
      if (/FROM dbo\.ProductVariantInventory v WITH \(UPDLOCK, HOLDLOCK\)/i.test(q)) {
        events.push("variant.lock");
        if (onVariantLock) onVariantLock(state.variants);
        const hit = state.variants.find((v) =>
          v.WebsiteId === this.params.websiteId
          && v.ColourName.trim().toLowerCase() === String(this.params.colourName || "").trim().toLowerCase()
          && v.Size.trim().toLowerCase() === String(this.params.size || "").trim().toLowerCase()
          && v.IsActive !== false);
        return { recordset: hit ? [{ ...hit }] : [] };
      }
      // 4. INSERT dbo.Orders
      if (/INSERT dbo\.Orders/i.test(q)) {
        if (failAtInsert === "Orders") throw new Error("Simulated Orders insert failure");
        const allowedMethods = new Set(["cod", "upi", "card", "netbanking", "wallet", "razorpay"]);
        if (!allowedMethods.has(this.params.paymentMethod)) {
          const err = new Error(`CHECK constraint CK_CustomerOrders_PaymentMethod failed for ${this.params.paymentMethod}`);
          err.number = 547;
          throw err;
        }
        state.lastOrderInsert = { ...this.params };
        state.orders.set(this.params.orderId, {
          OrderId: this.params.orderId,
          OrderNumber: this.params.orderNumber,
          Status: this.params.status,
          Notes: this.params.notes,
        });
        return { recordset: [] };
      }
      // 5. INSERT dbo.OrderItems
      if (/INSERT dbo\.OrderItems/i.test(q)) {
        if (failAtInsert === "OrderItems") throw new Error("Simulated OrderItems insert failure");
        state.orderItems.push({ ...this.params });
        return { recordset: [] };
      }
      // 6. INSERT dbo.PaymentTransactions
      if (/INSERT dbo\.PaymentTransactions/i.test(q)) {
        if (throwUniqueRaceOnPayment) {
          const err = new Error("Cannot insert duplicate key row in object 'dbo.PaymentTransactions' with unique index 'UX_PaymentTransactions_ProviderPayment'");
          err.number = 2601;
          throw err;
        }
        if (failAtInsert === "PaymentTransactions") throw new Error("Simulated PaymentTransactions insert failure");
        const ptId = state.paymentTransactions.length + 1;
        state.lastPaymentInsert = { ...this.params, PaymentTransactionId: ptId };
        state.paymentTransactions.push({
          PaymentTransactionId: ptId,
          OrderId: this.params.orderId,
          Provider: "razorpay",
          ProviderOrderId: this.params.providerOrderId,
          ProviderPaymentId: this.params.providerPaymentId,
          PaymentDetailsJson: this.params.paymentDetailsJson ?? null,
          Status: "paid",
        });
        return { recordset: [{ PaymentTransactionId: ptId }] };
      }
      // 7. UPDATE dbo.Orders CurrentPaymentTransactionId
      if (/UPDATE dbo\.Orders SET CurrentPaymentTransactionId/i.test(q)) {
        return { recordset: [] };
      }
      // 8. Check StockMovements idempotency
      if (/SELECT 1 AS ExistsRow FROM dbo\.StockMovements/i.test(q)) {
        const exists = state.stockMovements.some((m) => m.IdempotencyKey === this.params.moveKey);
        return { recordset: exists ? [{ ExistsRow: 1 }] : [] };
      }
      // 9. Decrement OnHandQty
      if (/UPDATE dbo\.ProductVariantInventory/i.test(q)) {
        const v = state.variants.find((x) => x.VariantId === this.params.variantId && x.OnHandQty >= this.params.qty);
        if (!v) return { recordset: [] };
        const before = v.OnHandQty;
        v.OnHandQty -= this.params.qty;
        return { recordset: [{ BeforeQty: before, AfterQty: v.OnHandQty }] };
      }
      // 10. INSERT dbo.StockMovements
      if (/INSERT dbo\.StockMovements/i.test(q)) {
        if (failAtInsert === "StockMovements") throw new Error("Simulated StockMovements insert failure");
        if (!String(this.params.colourName || "").trim()) {
          const err = new Error("CHECK constraint CK_StockMovements_Snapshot failed: ColourName empty");
          err.number = 547;
          throw err;
        }
        state.stockMovements.push({ ...this.params });
        return { recordset: [] };
      }
      // 11. INSERT dbo.AdminNotifications
      if (/INSERT dbo\.AdminNotifications/i.test(q)) {
        if (failAtInsert === "AdminNotifications") throw new Error("Simulated AdminNotifications insert failure");
        state.notifications.push({ ...this.params });
        return { recordset: [] };
      }
      return { recordset: [] };
    }
  }

  const sqlLib = {
    Transaction: FakeTransaction,
    Request: FakeRequest,
    ISOLATION_LEVEL: { READ_COMMITTED: 2 },
    Char: (n) => `Char(${n})`,
    NVarChar: (n) => `NVarChar(${n})`,
    Int: "Int",
    BigInt: "BigInt",
    Bit: "Bit",
    Decimal: (p, s) => `Decimal(${p},${s})`,
    DateTime2: (p) => `DateTime2(${p})`,
    MAX: "MAX",
  };

  return { pool: { request: () => new FakeRequest() }, sqlLib, state, events };
}

function makeOrder(overrides = {}) {
  const id = overrides._id || new mongoose.Types.ObjectId();
  return {
    _id: id,
    orderNumber: "ADS-C-000101",
    customer: new mongoose.Types.ObjectId(),
    customerSnapshot: { name: "Sanjay", email: "s@example.com", phone: "+919876543210" },
    items: [{
      productId: "web-shirt1",
      sigmaProductId: "BA-1001",
      variantKey: "web-shirt1|black|m",
      name: "Classic Shirt",
      sku: "SHIRT-M",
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
      method: "upi",
      provider: "razorpay",
      providerOrderId: "order_rzp_101",
      providerPaymentId: "pay_rzp_101",
      status: "paid",
      paidAt: new Date(),
      details: { vpa: "sanjay@okaxis", fee: 40, tax: 7.2 },
    },
    shippingAddress: { city: "Trichy" },
    shipping: {},
    status: "confirmed",
    statusHistory: [],
    notes: "",
    createdAt: new Date(),
    ...overrides,
  };
}

test("1. Passive mirror flag OFFLINE_CATALOG_MIRROR_ENABLED defaults to NO independently", () => {
  assert.equal(offlineCatalogMirrorEnabled({}), false);
  assert.equal(offlineCloudCheckoutEnabled({}), false);
  assert.equal(offlineSyncSchedulerEnabled({}), false);
  assert.equal(offlineCatalogMirrorEnabled({ OFFLINE_CATALOG_MIRROR_ENABLED: "YES" }), true);
  // Mirror ON must NOT turn on checkout or scheduler.
  assert.equal(offlineCloudCheckoutEnabled({ OFFLINE_CATALOG_MIRROR_ENABLED: "YES" }), false);
  assert.equal(offlineSyncSchedulerEnabled({ OFFLINE_CATALOG_MIRROR_ENABLED: "YES" }), false);
});

test("2 & 8. Literal SQL LIKE escaping & conflict marker detection without wildcard bugs", () => {
  assert.equal(escapeSqlLikeLiteral("[OFFLINE-CLOUD-CONFLICT"), "\\[OFFLINE-CLOUD-CONFLICT");
  assert.equal(escapeSqlLikeLiteral("100%_test[a]"), "100\\%\\_test\\[a\\]");
  assert.equal(isConflictOrderNote("[OFFLINE-CLOUD-CONFLICT:insufficient_sigma_stock] note"), true);
  assert.equal(isConflictOrderNote("[CLOUD-FALLBACK] note"), false);
  assert.equal(extractConflictCodeFromNote("[OFFLINE-CLOUD-CONFLICT:insufficient_sigma_stock:web-1:M] x"), "insufficient_sigma_stock:web-1:M");
});

test("2. Crash-after-commit retry on conflict order returns already_synced_conflict & keeps manual_review", async () => {
  const oid = String(new mongoose.Types.ObjectId());
  const harness = createFakeSqlHarness({
    existingOrders: [{
      OrderId: oid,
      OrderNumber: "ADS-C-000101",
      Status: "pending",
      Notes: `${OFFLINE_CONFLICT_NOTE_PREFIX}:insufficient_sigma_stock:web-shirt1:M] `,
      ProviderOrderId: "order_rzp_101",
      ProviderPaymentId: "pay_rzp_101",
    }],
  });
  const result = await executeCloudOrderSqlSync(makeOrder({ _id: oid }), {
    pool: harness.pool,
    sqlLib: harness.sqlLib,
    readSigmaStock: async () => 5,
  });
  assert.equal(result.outcome, "already_synced_conflict");
  assert.equal(result.conflictCode, "insufficient_sigma_stock:web-shirt1:M");
});

test("3. Duplicate ProviderPaymentId is classified as permanent manual review (both pre-check and race)", async () => {
  const otherId = String(new mongoose.Types.ObjectId());
  const newOrder = makeOrder({
    payment: {
      method: "upi",
      provider: "razorpay",
      providerOrderId: "order_rzp_new",
      providerPaymentId: "pay_rzp_SHARED",
      status: "paid",
    },
  });
  const harness = createFakeSqlHarness({
    existingOrders: [{
      OrderId: otherId,
      OrderNumber: "ADS-C-000099",
      Status: "confirmed",
      Notes: "[CLOUD-FALLBACK]",
      ProviderOrderId: "order_rzp_old",
      ProviderPaymentId: "pay_rzp_SHARED",
    }],
  });
  const result = await executeCloudOrderSqlSync(newOrder, {
    pool: harness.pool,
    sqlLib: harness.sqlLib,
    readSigmaStock: async () => 10,
  });
  assert.equal(result.outcome, "duplicate_payment_conflict");
  assert.match(result.conflictCode, /duplicate_provider_payment_id:ADS-C-000099/);

  // Also test simultaneous unique-key 2601 race error conversion.
  const raceHarness = createFakeSqlHarness({
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "Black", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
    throwUniqueRaceOnPayment: true,
  });
  const raceResult = await executeCloudOrderSqlSync(makeOrder(), {
    pool: raceHarness.pool,
    sqlLib: raceHarness.sqlLib,
    readSigmaStock: async () => 5,
  });
  assert.equal(raceResult.outcome, "duplicate_payment_conflict");
  assert.equal(raceHarness.state.rolledBack, true);
});

test("4 & 7. Unsupported Razorpay payment method normalized safely & PaymentDetailsJson persisted", async () => {
  assert.deepEqual(normalizeSqlPaymentMethod("paylater"), { sqlMethod: "razorpay", originalMethod: "paylater", normalized: true });
  assert.deepEqual(normalizeSqlPaymentMethod("UPI"), { sqlMethod: "upi", originalMethod: "upi", normalized: false });

  const order = makeOrder({
    payment: {
      method: "paylater",
      provider: "razorpay",
      providerOrderId: "order_rzp_pl",
      providerPaymentId: "pay_rzp_pl",
      status: "paid",
      paidAt: new Date(),
      details: { vpa: "buyer@ybl", cardLast4: "4242" },
    },
  });
  const harness = createFakeSqlHarness({
    hasPaymentDetailsColumn: true,
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "Black", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
  });
  const res = await executeCloudOrderSqlSync(order, {
    pool: harness.pool,
    sqlLib: harness.sqlLib,
    readSigmaStock: async () => 5,
  });
  assert.equal(res.outcome, "synced");
  assert.equal(res.sqlMethod, "razorpay");
  assert.equal(res.originalMethod, "paylater");
  assert.equal(res.paymentDetailsPersisted, true);
  assert.equal(harness.state.lastOrderInsert.paymentMethod, "razorpay");
  const savedDetails = JSON.parse(harness.state.lastPaymentInsert.paymentDetailsJson);
  assert.equal(savedDetails.originalMethod, "paylater");
  assert.equal(savedDetails.methodNormalized, true);
  assert.equal(savedDetails.vpa, "buyer@ybl");

  // Also verify graceful pre-migration-005 behavior when PaymentDetailsJson column is absent.
  const pre005Harness = createFakeSqlHarness({
    hasPaymentDetailsColumn: false,
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "Black", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
  });
  const pre005Res = await executeCloudOrderSqlSync(makeOrder(), {
    pool: pre005Harness.pool,
    sqlLib: pre005Harness.sqlLib,
    readSigmaStock: async () => 5,
  });
  assert.equal(pre005Res.outcome, "synced");
  assert.equal(pre005Res.paymentDetailsPersisted, false);
  const history = JSON.parse(pre005Harness.state.lastOrderInsert.statusHistoryJson);
  assert.ok(history.at(-1).paymentDetails);
  assert.ok(buildSafePaymentDetailsJson(order, { sqlMethod: "razorpay", originalMethod: "paylater", normalized: true, providerOrderId: "o", providerPaymentId: "p" }));
});

test("5. Blank ColourName uses verified fallback and fails safely BEFORE committing when absent", async () => {
  assert.equal(resolveStockMovementColourName({ ColourName: "" }, { colorName: "" }, "Charcoal"), "Charcoal");
  assert.equal(resolveStockMovementColourName({ ColourName: "Navy" }, { colorName: "" }, "Other"), "Navy");
  assert.equal(resolveStockMovementColourName({ ColourName: "" }, { colorName: "" }, ""), "");

  // Fallback resolves blank colour -> commits cleanly!
  const okHarness = createFakeSqlHarness({
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
  });
  const okOrder = makeOrder();
  okOrder.items[0].colorName = "";
  const okRes = await executeCloudOrderSqlSync(okOrder, {
    pool: okHarness.pool,
    sqlLib: okHarness.sqlLib,
    readSigmaStock: async () => 5,
    lookupCatalogueColour: async () => "Stone Grey",
  });
  assert.equal(okRes.outcome, "synced");
  assert.equal(okHarness.state.stockMovements[0].colourName, "Stone Grey");

  // No valid ColourName anywhere -> fails safely & rolls back BEFORE committing!
  const badHarness = createFakeSqlHarness({
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
  });
  const badOrder = makeOrder();
  badOrder.items[0].colorName = "";
  await assert.rejects(() => executeCloudOrderSqlSync(badOrder, {
    pool: badHarness.pool,
    sqlLib: badHarness.sqlLib,
    readSigmaStock: async () => 5,
    lookupCatalogueColour: async () => "",
  }), /ColourName/i);
  assert.equal(badHarness.state.committed, false);
  assert.equal(badHarness.state.rolledBack, true);
  assert.equal(badHarness.state.stockMovements.length, 0);
});

test("6. External Sigma read executes strictly OUTSIDE Commerce SQL transaction & revalidates under lock", async () => {
  const orderOfOps = [];
  const harness = createFakeSqlHarness({
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "Black", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
    onVariantLock: (vars) => {
      // Simulate concurrent physical-shop/online sale reducing Commerce OnHandQty just before lock!
      vars[0].OnHandQty = 1;
      orderOfOps.push("variant.lock");
    },
  });
  const result = await executeCloudOrderSqlSync(makeOrder(), {
    pool: harness.pool,
    sqlLib: harness.sqlLib,
    readSigmaStock: async () => {
      orderOfOps.push("sigma.read");
      assert.equal(harness.state.txBegun, false, "Sigma read MUST run before tx.begin()");
      return 5;
    },
  });
  assert.equal(orderOfOps[0], "sigma.read");
  assert.ok(harness.events.indexOf("tx.begin") >= 0);
  assert.equal(result.outcome, "stock_conflict", "Revalidated OnHandQty=1 < qty=2 must flag conflict");
  assert.match(result.conflictCode, /insufficient_commerce_stock/);
  assert.equal(harness.state.variants[0].OnHandQty, 1, "Must NOT force negative stock");
  assert.equal(harness.state.stockMovements.length, 0);
  assert.equal(harness.state.notifications[0].type, "out-of-stock");
});

test("9. Atomic rollback on midway failure leaves all SQL tables unchanged", async () => {
  const harness = createFakeSqlHarness({
    variants: [{ VariantId: 1, ProductId: 1, WebsiteId: "web-shirt1", SigmaProductId: "BA-1001", ProductName: "Classic Shirt", ColourName: "Black", Size: "M", VariantSku: "SHIRT-M", OnHandQty: 5, IsActive: true }],
    failAtInsert: "AdminNotifications",
  });
  await assert.rejects(() => executeCloudOrderSqlSync(makeOrder(), {
    pool: harness.pool,
    sqlLib: harness.sqlLib,
    readSigmaStock: async () => 5,
  }), /AdminNotifications/);
  assert.equal(harness.state.rolledBack, true);
  assert.equal(harness.state.orders.size, 0);
  assert.equal(harness.state.orderItems.length, 0);
  assert.equal(harness.state.paymentTransactions.length, 0);
  assert.equal(harness.state.stockMovements.length, 0);
  assert.equal(harness.state.variants[0].OnHandQty, 5);
});

test("syncPendingBatch never calls finalizeSyncedOrder for already_synced_conflict or duplicate_payment_conflict", async () => {
  const updates = [];
  const fakeOrder = makeOrder({ offlineSync: { status: "sql_sync_in_progress", attempts: 1 } });
  const fakeOrderModel = {
    findOneAndUpdate: () => ({ lean: async () => fakeOrder }),
    updateOne: async (filter, update) => { updates.push({ filter, update }); },
  };
  let finalizedSynced = false;
  const fakeMongoose = {
    async startSession() {
      return {
        async withTransaction() { finalizedSynced = true; },
        async endSession() {},
      };
    },
  };
  for (const outcome of ["already_synced_conflict", "duplicate_payment_conflict"]) {
    updates.length = 0;
    finalizedSynced = false;
    const svc = createOfflineOrderSyncService({
      orderModel: fakeOrderModel,
      mongooseRef: fakeMongoose,
      pingSql: async () => true,
      syncOrderToSql: async () => ({ outcome, sqlOrderId: "sql-1", sqlOrderNumber: "ADS-C-1", conflictCode: "test_conflict" }),
    });
    const stats = await svc.syncPendingBatch({ maxOrders: 1 });
    assert.equal(stats.conflicts, 1);
    assert.equal(stats.synced, 0);
    assert.equal(finalizedSynced, false, `${outcome} must NEVER clear committedOfflineQty or mark synced_to_sql`);
    assert.equal(updates[0].update.$set["offlineSync.status"], "paid_stock_conflict_manual_review");
    assert.equal(updates[0].update.$set.status, "manual_review");
  }
});
