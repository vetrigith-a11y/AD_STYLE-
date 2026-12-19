import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertCommerceFlagsConsistent, customerCommerceSqlEnabled } from "../server/src/config/customerCommerce.js";
import { createCustomerCommerceSqlService } from "../server/src/services/customerCommerceSql.js";

describe("customer commerce SQL feature flag", () => {
  it("is disabled unless explicitly set to YES", () => {
    assert.equal(customerCommerceSqlEnabled({}), false);
    assert.equal(customerCommerceSqlEnabled({
      CUSTOMER_COMMERCE_SQL_ENABLED: "YES",
    }), false);
    assert.equal(customerCommerceSqlEnabled({
      CUSTOMER_COMMERCE_SQL_ENABLED: "true",
      COMMERCE_SQL_ENABLED: "YES",
    }), false);
    assert.equal(customerCommerceSqlEnabled({
      CUSTOMER_COMMERCE_SQL_ENABLED: "YES",
      COMMERCE_SQL_ENABLED: "YES",
    }), true);
  });

  it("rejects partial commerce cutovers", () => {
    assert.throws(() => assertCommerceFlagsConsistent({
      COMMERCE_SQL_ENABLED: "YES",
      CUSTOMER_COMMERCE_SQL_ENABLED: "NO",
    }), /must be enabled together/i);
    assert.throws(() => assertCommerceFlagsConsistent({
      COMMERCE_SQL_ENABLED: "NO",
      CUSTOMER_COMMERCE_SQL_ENABLED: "YES",
    }), /must be enabled together/i);
    assert.doesNotThrow(() => assertCommerceFlagsConsistent({
      COMMERCE_SQL_ENABLED: "NO",
      CUSTOMER_COMMERCE_SQL_ENABLED: "NO",
    }));
  });
});

describe("customer commerce SQL cart adapter", () => {
  it("preserves the cart API response shape while delegating persistence to SQL repositories", async () => {
    const calls = [];
    const service = createCustomerCommerceSqlService({
      repositories: {
        cart: {
          listApiItems: async (customerId) => {
            calls.push(["get", customerId]);
            return [{ productId: "web-1", color: "Blue", size: "M", quantity: 2 }];
          },
          replaceApiItems: async (customerId, items) => {
            calls.push(["replace", customerId, items]);
            return items;
          },
          mergeApiItems: async (customerId, items) => {
            calls.push(["merge", customerId, items]);
            return items;
          },
        },
      },
      normalizeItems: async (items) => items.map((item) => ({ ...item, color: item.color.trim() })),
    });

    assert.deepEqual(await service.getCart("aaaaaaaaaaaaaaaaaaaaaaaa"), {
      items: [{ productId: "web-1", color: "Blue", size: "M", quantity: 2 }],
    });
    assert.deepEqual(await service.replaceCart("aaaaaaaaaaaaaaaaaaaaaaaa", [{
      productId: "web-1", color: " Blue ", size: "M", quantity: 2,
    }]), [{ productId: "web-1", color: "Blue", size: "M", quantity: 2 }]);
    assert.deepEqual(await service.mergeCart("aaaaaaaaaaaaaaaaaaaaaaaa", [{
      productId: "web-1", color: " Blue ", size: "M", quantity: 2,
    }]), [{ productId: "web-1", color: "Blue", size: "M", quantity: 2 }]);
    assert.deepEqual(calls.map(([operation]) => operation), ["get", "replace", "merge"]);
  });

  it("converts stale SQL product-option mappings into a client-safe 400 error", async () => {
    const service = createCustomerCommerceSqlService({
      repositories: {
        cart: {
          listApiItems: async () => [],
          replaceApiItems: async () => {
            const error = new Error("variant is absent");
            error.code = "COMMERCE_VARIANT_UNAVAILABLE";
            throw error;
          },
          mergeApiItems: async () => [],
        },
      },
      normalizeItems: async (items) => items,
    });

    await assert.rejects(
      service.replaceCart("aaaaaaaaaaaaaaaaaaaaaaaa", []),
      (error) => error.status === 400 && /no longer available/i.test(error.message),
    );
  });
});

describe("customer commerce SQL checkout and order adapter", () => {
  const sqlOrder = {
    orderId: "cccccccccccccccccccccccc",
    orderNumber: "ADS-000123",
    customerId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    customerSnapshot: { name: "Test Customer", email: "customer@example.test", phone: "" },
    items: [{
      lineNo: 0,
      websiteId: "web-1",
      sigmaProductId: "SIGMA-1",
      variantId: "9",
      name: "Test shirt",
      sku: "TEST-SKU",
      image: "",
      colourName: "Blue",
      size: "M",
      quantity: 1,
      unitPrice: 20,
      lineTotal: 20,
      category: "shirts",
    }],
    subtotal: 20,
    discount: 0,
    couponCode: "",
    shippingFee: 4,
    total: 24,
    currency: "INR",
    paymentMethod: "razorpay",
    paymentStatus: "pending",
    currentPaymentTransactionId: 101,
    paymentProvider: "unassigned",
    providerOrderId: "",
    providerPaymentId: "",
    paidAt: null,
    shippingAddress: { line1: "Test road" },
    status: "pending",
    statusHistory: [{ status: "pending" }],
    shipping: {},
    cancelReason: "",
    inventoryCommitted: false,
    reservationExpiresAt: new Date("2026-01-01T00:15:00Z"),
    testMode: false,
    source: "storefront",
    notes: "",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };

  it("maps SQL order list and owned detail to the customer API fields", async () => {
    const service = createCustomerCommerceSqlService({
      repositories: {
        orders: {
          listForCustomer: async () => [sqlOrder],
          getByIdForCustomer: async (id, customerId) => (
            id === sqlOrder.orderId && customerId === "aaaaaaaaaaaaaaaaaaaaaaaa" ? sqlOrder : null
          ),
        },
      },
    });

    const [listed] = await service.listCustomerOrders("aaaaaaaaaaaaaaaaaaaaaaaa");
    const detail = await service.getOwnedOrder("aaaaaaaaaaaaaaaaaaaaaaaa", sqlOrder.orderId);

    assert.equal(listed._id, sqlOrder.orderId);
    assert.equal(listed.items[0].productId, "web-1");
    assert.equal(listed.payment.provider, "unassigned");
    assert.equal(Object.hasOwn(listed, "customer"), false);
    assert.equal(detail.customer, sqlOrder.customerId);
    assert.deepEqual(detail.shippingAddress, sqlOrder.shippingAddress);
    assert.equal(await service.getOwnedOrder("aaaaaaaaaaaaaaaaaaaaaaaa", "not-an-object-id").catch((error) => error.status), 404);
  });

  it("passes the read-only Sigma stock reader into the transaction-backed checkout repository", async () => {
    const calls = [];
    const service = createCustomerCommerceSqlService({
      repositories: {
        checkout: {
          createCustomerOrder: async (input) => {
            calls.push(input);
            calls.push(await input.readLiveStock(["SIGMA-1"]));
            return { order: sqlOrder, reservationExpiresAt: input.reservationExpiresAt };
          },
        },
      },
      readSigmaStock: async (ids) => {
        calls.push(ids);
        return [{ id: "SIGMA-1", stock: 5 }];
      },
      reservationMinutes: 15,
    });

    await service.createCustomerOrder({
      customer: { id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Test Customer", email: "customer@example.test" },
      items: [{ productId: "web-1", color: "Blue", size: "M", quantity: 1 }],
      shippingAddress: { line1: "Test road" },
    });

    assert.equal(typeof calls[0].readLiveStock, "function");
    assert.deepEqual(calls[1], ["SIGMA-1"]);
    assert.deepEqual(calls[2], [{ id: "SIGMA-1", stock: 5 }]);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].reservationExpiresAt instanceof Date, true);
  });
});
