import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCommerceMigrationDryRun } from "../server/src/services/commerceMigrationDryRun.js";

const customerId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const orderId = "bbbbbbbbbbbbbbbbbbbbbbbb";
const couponId = "cccccccccccccccccccccccc";
const variantId = "dddddddddddddddddddddddd";
const movementId = "eeeeeeeeeeeeeeeeeeeeeeee";

function matchingSnapshots() {
  return [
    {
      orderSequence: 7,
      customers: [{
        id: customerId,
        ordersCount: 1,
        totalSpent: 25,
        lastOrderAt: "2026-12-01T10:00:00.000Z",
      }],
      carts: [{ id: "cart", items: [{ variantId, quantity: 1 }] }],
      orders: [{
        id: orderId,
        orderNumber: "ADS-7",
        status: "delivered",
        payment: { status: "paid" },
        total: 25,
        currency: "INR",
        items: [{ sku: "SKU-1", quantity: 1 }],
      }],
      coupons: [{ id: couponId, usedCount: 1 }],
      couponRedemptions: [],
      stockMovements: [{ id: movementId }],
      webhookEvents: [{ provider: "razorpay", eventId: "evt_1" }],
      inventory: [{ variantId, stock: 4 }],
    },
    {
      orderSequence: 7,
      customerProfiles: [{ CustomerId: customerId }],
      carts: [{ CustomerId: customerId }],
      cartItems: [{ CartId: "cart", VariantId: variantId, Quantity: 1 }],
      orders: [{
        OrderId: orderId,
        OrderNumber: "ADS-7",
        Status: "delivered",
        PaymentStatus: "paid",
        Total: 25,
        Currency: "INR",
        CustomerId: customerId,
        CreatedAt: "2026-12-01T10:00:00.000Z",
      }],
      orderItems: [{ OrderId: orderId, ProductId: 1, VariantId: 1 }],
      coupons: [{ LegacyCouponId: couponId }],
      couponRedemptions: [{ RedemptionState: "redeemed" }],
      stockMovements: [{ LegacyMovementId: movementId }],
      webhookEvents: [{ Provider: "razorpay", EventId: "evt_1" }],
      inventory: [{ LegacyVariantId: variantId, OnHandQty: 4 }],
    },
  ];
}

describe("offline commerce migration reconciliation", () => {
  it("reports a clean synthetic pair with no database/write operations", () => {
    const [source, target] = matchingSnapshots();
    const report = buildCommerceMigrationDryRun(source, target);

    assert.equal(report.mode, "offline-dry-run");
    assert.equal(report.noDatabaseAccess, true);
    assert.equal(report.noWrites, true);
    assert.equal(report.reviewRequired, false);
    assert.deepEqual(report.blockers, []);
  });

  it("blocks order identity, totals, item, coupon, inventory and webhook mismatches", () => {
    const [source, target] = matchingSnapshots();
    target.orders[0].Total = 26;
    target.orders[0].Status = "cancelled";
    target.orderItems = [];
    target.couponRedemptions = [];
    target.webhookEvents = [];
    target.inventory[0].OnHandQty = 3;

    const report = buildCommerceMigrationDryRun(source, target);

    assert.ok(report.blockers.includes("order_identity") === false);
    assert.ok(report.blockers.includes("order_items"));
    assert.ok(report.blockers.includes("order_totals"));
    assert.ok(report.blockers.includes("customer_aggregates"));
    assert.ok(report.blockers.includes("coupon_usage"));
    assert.ok(report.blockers.includes("inventory_balances"));
    assert.ok(report.blockers.includes("webhook_events"));
  });

  it("detects duplicate order numbers and sequence drift", () => {
    const [source, target] = matchingSnapshots();
    source.orders.push({ ...source.orders[0] });
    target.orders.push({ ...target.orders[0] });
    source.orderSequence = 6;
    target.orderSequence = 5;

    const report = buildCommerceMigrationDryRun(source, target);

    assert.ok(report.orders.duplicateSourceOrderNumbers.length > 0);
    assert.ok(report.orders.duplicateTargetOrderNumbers.length > 0);
    assert.ok(report.blockers.includes("order_identity"));
    assert.ok(report.blockers.includes("order_number_sequence"));
  });

  it("rejects missing snapshot arrays and invalid quantities", () => {
    const [source, target] = matchingSnapshots();
    delete source.carts;
    assert.throws(() => buildCommerceMigrationDryRun(source, target), /carts must be an array/i);

    const [validSource, validTarget] = matchingSnapshots();
    validSource.inventory[0].stock = -1;
    assert.throws(() => buildCommerceMigrationDryRun(validSource, validTarget), /non-negative safe integers/i);
  });

  it("does not expose or require addresses, credentials or webhook payloads", () => {
    const [source, target] = matchingSnapshots();
    source.customers[0].address = { line1: "sensitive address" };
    source.webhookEvents[0].payload = "sensitive payload";
    const report = buildCommerceMigrationDryRun(source, target);
    const serialized = JSON.stringify(report);

    assert.doesNotMatch(serialized, /sensitive address/i);
    assert.doesNotMatch(serialized, /sensitive payload/i);
  });
});
