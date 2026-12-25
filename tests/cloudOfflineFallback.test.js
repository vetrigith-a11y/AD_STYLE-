import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import CloudCatalogItem from "../server/src/models/CloudCatalogItem.js";
import CloudCatalogSettings from "../server/src/models/CloudCatalogSettings.js";
import CloudCounter from "../server/src/models/CloudCounter.js";
import CloudVariantInventory from "../server/src/models/CloudVariantInventory.js";
import CustomerCart from "../server/src/models/CustomerCart.js";
import Order from "../server/src/models/Order.js";
import PaymentWebhookEvent from "../server/src/models/PaymentWebhookEvent.js";
import {
  isCommerceSqlUnavailable,
  offlineCloudCheckoutEnabled,
  offlineSnapshotMaxAgeHours,
  offlineStockBufferQty,
  offlineSyncSchedulerEnabled,
} from "../server/src/config/customerCommerce.js";
import {
  computeEffectiveAvailable,
  isSnapshotFresh,
  makeVariantKey,
  mirrorCheckoutSettingsToCloud,
  mirrorLiveCatalogToCloud,
  readCloudCheckoutSettings,
} from "../server/src/services/cloudCatalogMirror.js";
import {
  SYNC_STATUS_LABELS,
  createCloudCheckoutService,
  readSanitizedCloudCatalog,
  toCloudOrderDto,
} from "../server/src/services/cloudCheckoutService.js";
import {
  mergeCloudIntoDashboardSummary,
  mergeCloudIntoPaymentBreakdown,
  mergeCloudIntoSalesDaily,
  mergeCloudIntoSalesRanges,
  mergeOnlineOrders,
} from "../server/src/services/onlineOrdersAggregator.js";
import {
  cloudSaleIdempotencyKey,
  createOfflineOrderSyncService,
} from "../server/src/services/offlineOrderSyncService.js";
import { createOfflineOrderSyncScheduler } from "../server/src/services/offlineOrderSyncScheduler.js";
import { verifyRazorpayCheckoutSignature, verifyRazorpayWebhookSignature } from "../server/src/services/razorpay.js";

const TEST_MONGO_URI = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/adstyle_cloud_fallback_test";
const CUSTOMER_A = new mongoose.Types.ObjectId();
const CUSTOMER_B = new mongoose.Types.ObjectId();
const SAMPLE_ADDRESS = {
  fullName: "Sanjay Kumar",
  phone: "+919876543210",
  line1: "12 Tennur High Rd",
  line2: "Near Bus Stand",
  city: "Trichy",
  state: "Tamil Nadu",
  postalCode: "620017",
  country: "India",
};

const SHIRT_ID = "web-shirt1";
const PANT_ID = "web-pant2";
const SHIRT_M_KEY = makeVariantKey(SHIRT_ID, "Black", "M");
const SHIRT_L_KEY = makeVariantKey(SHIRT_ID, "Black", "L");
const PANT_32_KEY = makeVariantKey(PANT_ID, "Olive", "32");

const sampleProducts = () => [
  {
    id: SHIRT_ID,
    sigmaId: "BA-1001",
    websiteVisible: true,
    displayName: "Classic Linen Shirt",
    websiteCategory: "shirts",
    price: 1299,
    compareAtPrice: 1599,
    priceConfirmed: true,
    websiteSizes: [{ size: "M" }, { size: "L" }],
    colors: [{ name: "Black", hex: "#111111", images: [{ label: "Front", src: "/assets/products/BA-1001/front.webp" }] }],
    images: { card: "/assets/products/BA-1001/front.webp", gallery: [] },
  },
  {
    id: PANT_ID,
    sigmaId: "BA-2002",
    websiteVisible: true,
    displayName: "Cargo Trouser",
    websiteCategory: "pants",
    price: 1499,
    compareAtPrice: 1899,
    priceConfirmed: true,
    websiteSizes: [{ size: "32" }],
    colors: [{ name: "Olive", hex: "#556b2f", images: [] }],
    images: { card: "", gallery: [] },
  },
];

const sampleStockMap = (stockQty = 5) => new Map([
  ["BA-1001", { id: "BA-1001", stock: stockQty }],
  ["BA-2002", { id: "BA-2002", stock: stockQty }],
]);

function hmacSha256Hex(secret, message) {
  return crypto.createHmac("sha256", secret).update(message).digest("hex");
}

/** In-memory transactional SQL double simulating AD_STYLE_COMMERCE + Sigma read-only stock. */
function createMockSqlWorld({ initialOnHand = 5, initialSigma = 5 } = {}) {
  const world = {
    orders: new Map(),
    paymentTransactions: new Map(),
    stockMovements: new Map(), // keyed by IdempotencyKey
    notifications: [],
    onHandByKey: new Map([
      [SHIRT_M_KEY, initialOnHand],
      [SHIRT_L_KEY, initialOnHand],
      [PANT_32_KEY, initialOnHand],
    ]),
    sigmaByProduct: new Map([
      ["BA-1001", initialSigma],
      ["BA-2002", initialSigma],
    ]),
    failMidwayOnce: false,
    sqlOnline: true,
    syncCalls: 0,
    async syncOrderToSql(order, { now = new Date() } = {}) {
      world.syncCalls += 1;
      if (!world.sqlOnline) {
        const err = new Error("ETIMEOUT");
        err.code = "ETIMEOUT";
        throw err;
      }
      const orderId = String(order._id);
      const poId = order.payment?.providerOrderId || "";
      if (world.orders.has(orderId) || (poId && [...world.paymentTransactions.values()].some((p) => p.providerOrderId === poId))) {
        const existing = world.orders.get(orderId);
        return {
          outcome: "already_synced",
          sqlOrderId: existing?.orderId || orderId,
          sqlOrderNumber: existing?.orderNumber || order.orderNumber,
        };
      }

      // Take snapshot for full rollback simulation if failMidwayOnce triggers.
      const onHandSnap = new Map(world.onHandByKey);
      const moveSnap = new Map(world.stockMovements);
      const orderSnap = new Map(world.orders);
      const ptSnap = new Map(world.paymentTransactions);
      const notifSnap = [...world.notifications];

      try {
        let conflictCode = "";
        for (const item of order.items || []) {
          const k = makeVariantKey(item.productId, item.colorName, item.size);
          const onHand = world.onHandByKey.get(k);
          const sigmaStock = item.sigmaProductId ? world.sigmaByProduct.get(item.sigmaProductId) : null;
          if (onHand === undefined) {
            conflictCode = `variant_not_found:${k}`;
            break;
          }
          if (onHand < item.quantity) {
            conflictCode = `insufficient_commerce_stock:${k}`;
            break;
          }
          if (sigmaStock !== null && sigmaStock !== undefined && sigmaStock < item.quantity) {
            conflictCode = `insufficient_sigma_stock:${item.sigmaProductId}`;
            break;
          }
        }

        if (world.failMidwayOnce) {
          world.failMidwayOnce = false;
          throw new Error("Simulated SQL failure midway through transaction");
        }

        const isConflict = Boolean(conflictCode);
        world.orders.set(orderId, {
          orderId,
          orderNumber: order.orderNumber,
          orderType: "ONLINE",
          salesChannel: "WEBSITE",
          status: isConflict ? "pending" : "confirmed",
          paymentStatus: "paid",
          total: order.total,
          source: "storefront",
          notes: isConflict ? `[OFFLINE-CLOUD-CONFLICT:${conflictCode}]` : "[CLOUD-FALLBACK]",
        });
        world.paymentTransactions.set(orderId, {
          orderId,
          provider: "razorpay",
          providerOrderId: poId,
          providerPaymentId: order.payment?.providerPaymentId || "",
          status: "paid",
        });

        if (!isConflict) {
          for (let i = 0; i < (order.items || []).length; i += 1) {
            const item = order.items[i];
            const moveKey = cloudSaleIdempotencyKey(orderId, i);
            if (world.stockMovements.has(moveKey)) continue;
            const k = makeVariantKey(item.productId, item.colorName, item.size);
            const before = world.onHandByKey.get(k);
            world.onHandByKey.set(k, before - item.quantity);
            world.stockMovements.set(moveKey, { moveKey, variantKey: k, delta: -item.quantity, before, after: before - item.quantity });
          }
        }

        world.notifications.push({
          type: isConflict ? "out-of-stock" : "order",
          severity: isConflict ? "high" : "normal",
          title: isConflict ? `PAID STOCK CONFLICT: ${order.orderNumber}` : `Cloud order synced: ${order.orderNumber}`,
          orderId,
          at: now,
        });

        return {
          outcome: isConflict ? "stock_conflict" : "synced",
          sqlOrderId: orderId,
          sqlOrderNumber: order.orderNumber,
          conflictCode,
        };
      } catch (err) {
        world.onHandByKey = onHandSnap;
        world.stockMovements = moveSnap;
        world.orders = orderSnap;
        world.paymentTransactions = ptSnap;
        world.notifications = notifSnap;
        throw err;
      }
    },
  };
  return world;
}

let service;
let isReplicaSet = false;

before(async () => {
  await mongoose.connect(TEST_MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  isReplicaSet = Boolean(hello.setName);
  assert.equal(isReplicaSet, true, "Tests MUST run against a MongoDB replica set (rs0) to verify real multi-item transactions.");
  await Promise.all([
    CloudCatalogItem.syncIndexes(),
    CloudVariantInventory.syncIndexes(),
    CloudCatalogSettings.syncIndexes(),
    CloudCounter.syncIndexes(),
    Order.syncIndexes(),
    PaymentWebhookEvent.syncIndexes(),
  ]);
  service = createCloudCheckoutService({
    reservationMinutes: 15,
    maxAgeHours: () => 48,
  });
});

beforeEach(async () => {
  await Promise.all([
    CloudCatalogItem.deleteMany({}),
    CloudVariantInventory.deleteMany({}),
    CloudCatalogSettings.deleteMany({}),
    CloudCounter.deleteMany({}),
    CustomerCart.deleteMany({}),
    Order.deleteMany({}),
    PaymentWebhookEvent.deleteMany({}),
  ]);
});

after(async () => {
  await mongoose.disconnect();
});

async function seedMirror({ stockQty = 5, bufferQty = 1, stockAsOf = new Date() } = {}) {
  await mirrorLiveCatalogToCloud({
    products: sampleProducts(),
    stockRowsBySigmaId: sampleStockMap(stockQty),
    stockAsOf,
    bufferQty,
  });
  await mirrorCheckoutSettingsToCloud({ shippingFee: 99, freeShippingThreshold: 2000 });
}

test("1 & 27. Default safety flags keep cloud checkout and sync scheduler OFF, buffer default 1", () => {
  assert.equal(offlineCloudCheckoutEnabled({}), false);
  assert.equal(offlineSyncSchedulerEnabled({}), false);
  assert.equal(offlineSnapshotMaxAgeHours({}), 48);
  assert.equal(offlineStockBufferQty({}), 1);
  assert.equal(offlineStockBufferQty({ OFFLINE_STOCK_BUFFER_QTY: "" }), 1);
  assert.equal(offlineStockBufferQty({ OFFLINE_STOCK_BUFFER_QTY: "2" }), 2);
});

test("1. Shop PC ON regression: business errors (400/409) never trigger cloud fallback", () => {
  assert.equal(isCommerceSqlUnavailable({ code: "ETIMEOUT" }), true);
  assert.equal(isCommerceSqlUnavailable({ code: "ECONNREFUSED" }), true);
  assert.equal(isCommerceSqlUnavailable({ name: "ConnectionError" }), true);
  assert.equal(isCommerceSqlUnavailable({ status: 400, message: "Bad input" }), false);
  assert.equal(isCommerceSqlUnavailable({ status: 409, message: "Insufficient stock" }), false);
  assert.equal(isCommerceSqlUnavailable({ status: 401, message: "Unauthorized" }), false);
});

test("2 & 5. Shop PC OFF browsing from eligible snapshot hides Sigma IDs & caps stock privacy", async () => {
  await seedMirror({ stockQty: 10, bufferQty: 1 });
  const catalog = await readSanitizedCloudCatalog({ maxAgeHours: 48 });
  assert.equal(catalog.stockLive, false);
  assert.equal(catalog.stockMode, "cloud_fallback");
  assert.equal(catalog.products.length, 2);
  const shirt = catalog.products.find((p) => p.id === SHIRT_ID);
  assert.equal("sigmaProductId" in shirt, false, "Public catalog must NEVER expose sigmaProductId");
  assert.equal(shirt.availability.quantity, null, "Exact stock above threshold must stay hidden");
  assert.equal(shirt.stockSource, "snapshot-cached");
  assert.equal(shirt.purchasable, true);
  assert.equal(computeEffectiveAvailable({ snapshotQty: 10, bufferQty: 1, reservedQty: 2, committedOfflineQty: 3 }), 4);
});

test("3 & 4. MongoDB cart persistence, merge, and graceful removal of unavailable/stale items", async () => {
  await seedMirror({ stockQty: 3, bufferQty: 1 });
  const initial = await service.replaceCart(CUSTOMER_A, [
    { productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 },
    { productId: "deleted-prod", color: "Red", size: "XL", quantity: 1 },
  ]);
  assert.equal(initial.items.length, 1);
  assert.equal(initial.removedUnavailable.length, 1);

  const merged = await service.mergeCart(CUSTOMER_A, [
    { productId: SHIRT_ID, color: "Black", size: "M", quantity: 5 }, // capped to effectiveAvailable = 3-1 = 2
    { productId: PANT_ID, color: "Olive", size: "32", quantity: 1 },
  ]);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[0].quantity, 2);
  const reloaded = await service.getCart(CUSTOMER_A);
  assert.equal(reloaded.items.length, 2);
});

test("6. Concurrent checkout for last available unit: EXACTLY ONE succeeds (real replica-set tx)", async () => {
  // snapshotQty=2, bufferQty=1 => effectiveAvailable=1 unit!
  await seedMirror({ stockQty: 2, bufferQty: 1 });
  const results = await Promise.allSettled([
    service.createCloudOrder({
      customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
      items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
      shippingAddress: SAMPLE_ADDRESS,
    }),
    service.createCloudOrder({
      customer: { id: CUSTOMER_B, name: "Buyer B", email: "b@example.com", phone: "9000000002" },
      items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
      shippingAddress: SAMPLE_ADDRESS,
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, "Exactly one concurrent checkout must succeed");
  assert.equal(rejected.length, 1, "Second concurrent checkout must fail cleanly");
  const v = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(v.reservedQty, 1);
  assert.equal(computeEffectiveAvailable(v), 0);
});

test("7. Multi-item reservation rollback leaves ZERO partial reservations on failure", async () => {
  await seedMirror({ stockQty: 3, bufferQty: 1 }); // 2 available each
  // Exhaust pant only
  await CloudVariantInventory.updateOne({ variantKey: PANT_32_KEY }, { $set: { snapshotQty: 1 } });
  await assert.rejects(() => service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
    items: [
      { productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 },
      { productId: PANT_ID, color: "Olive", size: "32", quantity: 1 }, // fails!
    ],
    shippingAddress: SAMPLE_ADDRESS,
  }));
  const shirt = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(shirt.reservedQty, 0, "Shirt reservation MUST have rolled back");
  assert.equal(await Order.countDocuments({}), 0);
});

test("8. Tampered browser price/total/shipping is ignored; invalid quantity is rejected", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1, unitPrice: 1, total: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  assert.equal(order.subtotal, 1299);
  assert.equal(order.shippingFee, 99);
  assert.equal(order.total, 1398);
  assert.equal(order.orderType, "ONLINE");
  assert.equal(order.salesChannel, "WEBSITE");
  assert.match(order.orderNumber, /^ADS-C-\d{6}$/);

  await assert.rejects(() => service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: -2 }],
    shippingAddress: SAMPLE_ADDRESS,
  }));
});

test("9. Razorpay order creation failure releases unpaid cloud reservation", async () => {
  await seedMirror({ stockQty: 4, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 2 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  const released = await service.releaseUnpaidOrder(order._id, "provider_order_create_failed");
  assert.equal(released, 1);
  const v = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(v.reservedQty, 0);
});

test("10, 11 & 30. Valid Razorpay HMAC accepted, invalid HMAC rejected", () => {
  const orderId = "order_test_001";
  const paymentId = "pay_test_001";
  const validSig = hmacSha256Hex("test_secret_123", `${orderId}|${paymentId}`);
  assert.equal(verifyRazorpayCheckoutSignature({ orderId, paymentId, signature: validSig, secret: "test_secret_123" }), true);
  assert.equal(verifyRazorpayCheckoutSignature({ orderId, paymentId, signature: "0".repeat(64), secret: "test_secret_123" }), false);

  const rawBody = Buffer.from(JSON.stringify({ event: "payment.captured" }));
  const validWhSig = hmacSha256Hex("wh_secret_456", rawBody);
  assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: validWhSig, secret: "wh_secret_456" }), true);
  assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: "bad", secret: "wh_secret_456" }), false);
});

test("12 & 13. Duplicate webhook idempotency & simultaneous verify/webhook race commit ONCE", async () => {
  await seedMirror({ stockQty: 4, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Buyer A", email: "a@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  await service.attachProviderOrder({ orderId: order._id, providerOrderId: "order_rzp_race" });

  const wh1 = await service.acceptWebhook({ eventId: "evt_1", eventType: "payment.captured", payloadSha256: "a".repeat(64) });
  const wh2 = await service.acceptWebhook({ eventId: "evt_1", eventType: "payment.captured", payloadSha256: "a".repeat(64) });
  assert.equal(wh1.duplicate, false);
  assert.equal(wh2.duplicate, true);

  // Race verify + webhook concurrently
  const [r1, r2] = await Promise.all([
    service.applyPaymentResult({
      orderId: order._id,
      providerOrderId: "order_rzp_race",
      providerPaymentId: "pay_rzp_same",
      status: "paid",
      amount: order.total,
    }),
    service.applyPaymentResult({
      orderId: order._id,
      providerOrderId: "order_rzp_race",
      providerPaymentId: "pay_rzp_same",
      status: "paid",
      amount: order.total,
    }),
  ]);
  const duplicates = [r1, r2].filter((r) => r.duplicate);
  assert.equal(duplicates.length, 1, "Second concurrent applyPaymentResult must be flagged duplicate");
  const v = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(v.reservedQty, 0);
  assert.equal(v.committedOfflineQty, 1);
});

test("14 & 15. Paid and authorized orders survive server restart & expiry scheduler", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const past = new Date(Date.now() - 60_000);
  const { order: paidOrder } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Paid Buyer", email: "p@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
    now: new Date(Date.now() - 3600_000),
  });
  await service.applyPaymentResult({
    orderId: paidOrder._id,
    providerOrderId: "",
    providerPaymentId: "pay_paid_survive",
    status: "paid",
    amount: paidOrder.total,
  });

  const { order: authOrder } = await service.createCloudOrder({
    customer: { id: CUSTOMER_B, name: "Auth Buyer", email: "auth@example.com", phone: "9000000002" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "L", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
    now: new Date(Date.now() - 3600_000),
  });
  await service.applyPaymentResult({
    orderId: authOrder._id,
    providerOrderId: "",
    providerPaymentId: "pay_auth_hold",
    status: "authorized",
    amount: authOrder.total,
  });

  // Run expiry at future timestamp — NEITHER paid nor authorized may be released!
  const expired = await service.expireDueReservations(new Date(Date.now() + 86_400_000));
  assert.equal(expired, 0);
  const reloadedPaid = await Order.findById(paidOrder._id).lean();
  const reloadedAuth = await Order.findById(authOrder._id).lean();
  assert.equal(reloadedPaid.payment.status, "paid");
  assert.equal(reloadedPaid.offlineSync.status, "paid_sql_sync_pending");
  assert.equal(reloadedAuth.payment.status, "authorized");
  assert.equal(reloadedAuth.inventoryCommitted, true);
  assert.ok(past);
});

test("16, 17, 18 & 29. Admin Dashboard visibility, online reporting & zero double-count after SQL sync", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Online Buyer", email: "o@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  await service.attachProviderOrder({ orderId: order._id, providerOrderId: "order_dash_1" });
  await service.applyPaymentResult({
    orderId: order._id,
    providerOrderId: "order_dash_1",
    providerPaymentId: "pay_dash_1",
    status: "paid",
    amount: order.total,
  });
  const paidDoc = await Order.findById(order._id).lean();
  const dto = toCloudOrderDto(paidDoc);
  assert.equal(dto.orderType, "ONLINE");
  assert.equal(dto.salesChannel, "WEBSITE");
  assert.equal(dto.syncStatusLabel, SYNC_STATUS_LABELS.paid_sql_sync_pending);

  // Before SQL sync: included in summary & daily/monthly reports.
  const now = new Date();
  const summaryBefore = mergeCloudIntoDashboardSummary({
    sqlSummary: { orders: { currentRevenue: 1000, previousRevenue: 0, currentOrders: 1, previousOrders: 0, pendingOrders: 0, totalOrders: 1 } },
    unsyncedCloudOrders: [paidDoc],
    currentFrom: new Date(now.getTime() - 86_400_000),
    previousFrom: new Date(now.getTime() - 172_800_000),
    now: new Date(now.getTime() + 60_000),
  });
  assert.equal(summaryBefore.orders.currentRevenue, 2398);
  assert.equal(summaryBefore.orders.currentOrders, 2);
  assert.equal(summaryBefore.cloudSync.pendingSync, 1);

  const daily = mergeCloudIntoSalesDaily({ sqlRows: [], unsyncedCloudOrders: [paidDoc] });
  assert.equal(daily.length, 1);
  assert.equal(daily[0].net, 1398);

  const ranges = mergeCloudIntoSalesRanges({
    sqlRows: [{ key: "this", revenue: 1000, orders: 1, cancelled: 0 }],
    ranges: [{ key: "this", start: new Date(now.getTime() - 86_400_000), end: new Date(now.getTime() + 86_400_000) }],
    unsyncedCloudOrders: [paidDoc],
  });
  assert.equal(ranges[0].revenue, 2398);
  assert.equal(ranges[0].orders, 2);

  const breakdown = await mergeCloudIntoPaymentBreakdown({ sqlSummary: null, unsyncedCloudOrders: [paidDoc] });
  assert.equal(breakdown.totals.Paid, 1398);

  // After SQL sync: same providerOrderId appearing in SQL AND cloud deduplicates to 1 row!
  const sqlRow = {
    _id: String(paidDoc._id),
    orderNumber: paidDoc.orderNumber,
    total: paidDoc.total,
    status: "confirmed",
    payment: { status: "paid", providerOrderId: "order_dash_1", providerPaymentId: "pay_dash_1" },
    createdAt: paidDoc.createdAt,
  };
  const merged = mergeOnlineOrders([sqlRow], [paidDoc]);
  assert.equal(merged.length, 1, "Synced cloud order must NEVER be double-counted!");
  assert.equal(merged[0].orderType, "ONLINE");
  assert.equal(merged[0].salesChannel, "WEBSITE");
  assert.equal(merged[0].syncStatus, "synced_to_sql");
});

test("19, 20, 21 & 22. SQL reconnect sync creates ONLINE order, deducts stock ONCE across 10 runs, rolls back on midway failure", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Sync Buyer", email: "sync@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 2 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  await service.attachProviderOrder({ orderId: order._id, providerOrderId: "order_sync_1" });
  await service.applyPaymentResult({
    orderId: order._id,
    providerOrderId: "order_sync_1",
    providerPaymentId: "pay_sync_1",
    status: "paid",
    amount: order.total,
  });

  const sqlWorld = createMockSqlWorld({ initialOnHand: 5, initialSigma: 5 });
  const syncService = createOfflineOrderSyncService({
    pingSql: async () => sqlWorld.sqlOnline,
    syncOrderToSql: (o, opts) => sqlWorld.syncOrderToSql(o, opts),
  });

  // 22. Midway failure rolls back SQL and marks retryable, keeping MongoDB committedOfflineQty intact.
  sqlWorld.failMidwayOnce = true;
  const failStats = await syncService.syncPendingBatch();
  assert.equal(failStats.failed, 1);
  assert.equal(sqlWorld.onHandByKey.get(SHIRT_M_KEY), 5, "SQL stock unchanged after rollback");
  assert.equal(sqlWorld.orders.size, 0);
  const retryDoc = await Order.findById(order._id).lean();
  assert.equal(retryDoc.offlineSync.status, "sql_sync_failed_retry");

  // 19 & 20. Retry once due -> syncs cleanly and decrements stock by 2 (5 -> 3).
  await Order.updateOne({ _id: order._id }, { $set: { "offlineSync.nextRetryAt": new Date(Date.now() - 1000) } });
  const okStats = await syncService.syncPendingBatch();
  assert.equal(okStats.synced, 1);
  assert.equal(sqlWorld.onHandByKey.get(SHIRT_M_KEY), 3);
  assert.equal(sqlWorld.orders.get(String(order._id)).orderType, "ONLINE");
  assert.equal(sqlWorld.orders.get(String(order._id)).salesChannel, "WEBSITE");
  const syncedDoc = await Order.findById(order._id).lean();
  assert.equal(syncedDoc.offlineSync.status, "synced_to_sql");
  const variantAfter = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(variantAfter.committedOfflineQty, 0);

  // 21. Run same SQL sync 10 more times — ZERO duplicate orders or stock decrements!
  for (let i = 0; i < 10; i += 1) {
    const again = await syncService.syncPendingBatch();
    assert.equal(again.synced, 0);
    await sqlWorld.syncOrderToSql(syncedDoc);
  }
  assert.equal(sqlWorld.orders.size, 1);
  assert.equal(sqlWorld.stockMovements.size, 1);
  assert.equal(sqlWorld.onHandByKey.get(SHIRT_M_KEY), 3);
});

test("23 & 24. Sigma stock conflict preserves PAID order as manual_review with high-priority alert", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Conflict Buyer", email: "c@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 2 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  await service.attachProviderOrder({ orderId: order._id, providerOrderId: "order_conflict_1" });
  await service.applyPaymentResult({
    orderId: order._id,
    providerOrderId: "order_conflict_1",
    providerPaymentId: "pay_conflict_1",
    status: "paid",
    amount: order.total,
  });

  // Physical shop sold 4 units while Shop PC was offline -> only 1 left in live Sigma!
  const sqlWorld = createMockSqlWorld({ initialOnHand: 5, initialSigma: 1 });
  const syncService = createOfflineOrderSyncService({
    pingSql: async () => true,
    syncOrderToSql: (o, opts) => sqlWorld.syncOrderToSql(o, opts),
  });
  const stats = await syncService.syncPendingBatch();
  assert.equal(stats.conflicts, 1);
  assert.equal(sqlWorld.onHandByKey.get(SHIRT_M_KEY), 5, "Conflict order MUST NOT force negative/wrong stock");
  assert.equal(sqlWorld.orders.get(String(order._id)).status, "pending", "Conflict SQL order MUST NOT be falsely confirmed");
  assert.equal(sqlWorld.notifications[0].severity, "high");
  assert.match(sqlWorld.notifications[0].title, /PAID STOCK CONFLICT/);
  const conflictDoc = await Order.findById(order._id).lean();
  assert.equal(conflictDoc.status, "manual_review");
  assert.equal(conflictDoc.payment.status, "paid");
  assert.equal(conflictDoc.offlineSync.status, "paid_stock_conflict_manual_review");
});

test("25. Stale snapshot refuses checkout & marks browse stale", async () => {
  const old = new Date(Date.now() - 72 * 3600_000); // 72h > 48h max age
  await seedMirror({ stockQty: 5, bufferQty: 1, stockAsOf: old });
  assert.equal(isSnapshotFresh(old, 48), false);
  const catalog = await readSanitizedCloudCatalog({ maxAgeHours: 48 });
  assert.equal(catalog.stockStale, true);
  assert.equal(catalog.products[0].purchasable, false);
  await assert.rejects(() => service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Late Buyer", email: "late@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  }), /stale/i);
});

test("26 & 28. Shop PC OFF->ON transition & disabled scheduler preserve pending paid orders", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Transition Buyer", email: "t@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  await service.attachProviderOrder({ orderId: order._id, providerOrderId: "order_trans_1" });
  await service.applyPaymentResult({
    orderId: order._id,
    providerOrderId: "order_trans_1",
    providerPaymentId: "pay_trans_1",
    status: "paid",
    amount: order.total,
  });

  const sqlWorld = createMockSqlWorld({ initialOnHand: 5, initialSigma: 5 });
  sqlWorld.sqlOnline = false;
  const syncService = createOfflineOrderSyncService({
    pingSql: async () => sqlWorld.sqlOnline,
    syncOrderToSql: (o, opts) => sqlWorld.syncOrderToSql(o, opts),
  });

  // Scheduler disabled -> does nothing, preserves paid order.
  const disabledScheduler = createOfflineOrderSyncScheduler({
    syncBatch: () => syncService.syncPendingBatch(),
    isEnabled: () => false,
  });
  await disabledScheduler.runOnce();
  assert.equal(sqlWorld.orders.size, 0);
  assert.equal((await Order.findById(order._id).lean()).offlineSync.status, "paid_sql_sync_pending");

  // While Shop PC OFF -> returns sqlHealthy: false without hammering SQL writes.
  const offlineStats = await syncService.syncPendingBatch();
  assert.equal(offlineStats.sqlHealthy, false);
  assert.equal((await Order.findById(order._id).lean()).offlineSync.status, "paid_sql_sync_pending");

  // Shop PC comes ON -> syncs cleanly!
  sqlWorld.sqlOnline = true;
  const onlineStats = await syncService.syncPendingBatch();
  assert.equal(onlineStats.sqlHealthy, true);
  assert.equal(onlineStats.synced, 1);

  // Mirror checkout settings sanity check.
  const settings = await readCloudCheckoutSettings();
  assert.equal(settings.shippingFee, 99);
});

test("Mirror refresh preserves in-flight reservedQty & committedOfflineQty", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const { order } = await service.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Keep Buyer", email: "k@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 2 }],
    shippingAddress: SAMPLE_ADDRESS,
  });
  assert.ok(order);
  await mirrorLiveCatalogToCloud({ products: sampleProducts(), stockRowsBySigmaId: sampleStockMap(8), stockAsOf: new Date(), bufferQty: 1 });
  const v = await CloudVariantInventory.findOne({ variantKey: SHIRT_M_KEY }).lean();
  assert.equal(v.snapshotQty, 8);
  assert.equal(v.reservedQty, 2, "Catalog mirror refresh must NEVER wipe in-flight reservedQty");
});

test("Fail-closed: cloud checkout rejects non-transactional sessions with 503", async () => {
  await seedMirror({ stockQty: 5, bufferQty: 1 });
  const brokenService = createCloudCheckoutService({
    mongooseRef: {
      isValidObjectId: mongoose.isValidObjectId,
      async startSession() {
        return {
          async withTransaction() {
            const err = new Error("Transaction numbers are only allowed on a replica set member or mongos");
            err.code = 20;
            throw err;
          },
          async endSession() {},
        };
      },
    },
  });
  await assert.rejects(() => brokenService.createCloudOrder({
    customer: { id: CUSTOMER_A, name: "Fail Closed", email: "fc@example.com", phone: "9000000001" },
    items: [{ productId: SHIRT_ID, color: "Black", size: "M", quantity: 1 }],
    shippingAddress: SAMPLE_ADDRESS,
  }), (err) => err.status === 503);
});
