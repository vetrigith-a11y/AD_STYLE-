import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commerceSqlConnectionConfig } from "../server/src/services/commerceSql.js";
import { createCommerceRepositories } from "../server/src/services/commerceRepositories.js";

const type = (name) => (...args) => ({ name, args });

class MockRequest {
  constructor(runner) {
    this.runner = runner;
    this.inputs = {};
  }

  input(name, sqlType, value) {
    this.inputs[name] = { sqlType, value };
    return this;
  }

  query(statement) {
    return this.runner.query(statement, this.inputs);
  }
}

class MockTransaction {
  constructor(pool) {
    this.pool = pool;
    this.begun = false;
    this.committed = false;
    this.rolledBack = false;
  }

  async begin(isolationLevel) {
    this.isolationLevel = isolationLevel;
    this.begun = true;
  }

  async commit() {
    this.committed = true;
  }

  async rollback() {
    this.rolledBack = true;
  }

  query(statement, inputs) {
    return this.pool.query(statement, inputs, this);
  }
}

class MockPool {
  constructor() {
    this.calls = [];
    this.transactions = [];
    this.cartRows = [];
    this.orderRows = [];
    this.orderItemRows = [];
    this.apiCartRows = [];
    this.variantRows = new Map();
    this.failOrderItemInsert = false;
    this.checkoutRows = [];
    this.availabilityRows = [{ VariantId: 9, OnHandQty: 5 }];
    this.checkoutSettings = [{ ShippingFee: 4, FreeShippingThreshold: 100 }];
    this.nextOrderSequence = 1;
    this.paymentTransactionId = 101;
    this.notificationId = 501;
    this.missingCheckoutLock = false;
    this.failReservationInsert = false;
    this.expiredReservationRows = [];
    this.releasedReservationRows = [];
    this.couponQuoteRows = [];
    this.webhookRows = [];
  }

  query(statement, inputs, transaction = null) {
    this.calls.push({ statement, inputs, transaction });
    if (/UPDATE dbo\.CheckoutLocks/.test(statement)) {
      return { recordset: this.missingCheckoutLock ? [] : [{ ResourceType: inputs.resourceType.value }] };
    }
    if (/FROM dbo\.Products AS p/.test(statement) && /PriceConfirmed/.test(statement)) {
      return { recordset: [...this.checkoutRows] };
    }
    if (/SELECT VariantId, OnHandQty/.test(statement)) return { recordset: [...this.availabilityRows] };
    if (/SELECT VariantId, SUM\(Quantity\)/.test(statement) || /SELECT SigmaProductId, SUM\(Quantity\)/.test(statement)) {
      return { recordset: [] };
    }
    if (/UPDATE dbo\.OrderNumberSequence/.test(statement)) {
      return { recordset: this.nextOrderSequence == null ? [] : [{ LastValue: this.nextOrderSequence }] };
    }
    if (/INSERT dbo\.PaymentTransactions/.test(statement)) {
      return { recordset: [{ PaymentTransactionId: this.paymentTransactionId }] };
    }
    if (/SELECT OrderId, Status, PaymentStatus, Total, Currency\s+FROM dbo\.Orders WITH/.test(statement)) {
      return { recordset: this.orderRows.slice(0, 1).map((row) => ({
        OrderId: row.OrderId,
        Status: row.Status || "pending",
        PaymentStatus: row.PaymentStatus || "pending",
        Total: row.Total ?? 20.25,
        Currency: row.Currency || "INR",
      })) };
    }
    if (/SELECT Status, PaymentStatus\s+FROM dbo\.Orders WITH/.test(statement)) {
      return { recordset: this.orderRows.slice(0, 1).map((row) => ({ Status: row.Status, PaymentStatus: row.PaymentStatus })) };
    }
    if (/SELECT TOP \(1\) 1 AS HasDue\s+FROM dbo\.OrderReservations/.test(statement)) {
      return { recordset: this.expiredReservationRows.length ? [{ HasDue: 1 }] : [] };
    }
    if (/UPDATE r\s+SET ReservationState = N'expired'/.test(statement)) {
      return { recordset: [...this.expiredReservationRows] };
    }
    if (/UPDATE dbo\.OrderReservations\s+SET ReservationState = N'released'/.test(statement)) {
      return { recordset: [...this.releasedReservationRows] };
    }
    if (/FROM dbo\.CommerceSettings/.test(statement)) return { recordset: [...this.checkoutSettings] };
    if (/WHERE c\.Code = @code/.test(statement)) return { recordset: [...this.couponQuoteRows] };
    if (/FROM dbo\.PaymentWebhookEvents WITH/.test(statement)) return { recordset: this.webhookRows.filter((row) => row.Provider === inputs.provider.value && row.EventId === inputs.eventId.value) };
    if (/INSERT dbo\.PaymentWebhookEvents/.test(statement)) {
      this.webhookRows.push({
        Provider: inputs.provider.value,
        EventId: inputs.eventId.value,
        EventType: inputs.eventType.value,
        PayloadSha256: inputs.payloadSha256.value,
        PayloadHashState: "verified",
        ProcessingState: "received",
        AttemptCount: 0,
      });
      return { recordset: [] };
    }
    if (/UPDATE dbo\.PaymentWebhookEvents/.test(statement)) {
      const row = this.webhookRows.find((entry) => entry.Provider === inputs.provider.value && entry.EventId === inputs.eventId.value);
      if (row) {
        row.ProcessingState = inputs.state.value;
        row.AttemptCount += 1;
      }
      return { recordset: [] };
    }
    if (/SELECT Status, COUNT_BIG\(\*\) AS Total FROM dbo\.Orders/.test(statement)) return { recordset: [{ Status: "pending", Total: 1 }] };
    if (/SELECT COUNT_BIG\(\*\) AS Total FROM dbo\.Orders AS o/.test(statement)) return { recordset: [{ Total: this.orderRows.length }] };
    if (/INSERT dbo\.Orders/.test(statement)) {
      this.orderRows = [{
        OrderId: inputs.orderId.value,
        OrderNumber: inputs.orderNumber.value,
        CustomerId: inputs.customerId.value,
        CustomerName: inputs.customerName.value,
        CustomerEmail: inputs.customerEmail.value,
        CustomerPhone: inputs.customerPhone.value,
        Subtotal: inputs.subtotal.value,
        Discount: inputs.discount.value,
        CouponId: inputs.couponId.value,
        CouponCode: inputs.couponCode.value,
        ShippingFee: inputs.shippingFee.value,
        Total: inputs.total.value,
        Currency: inputs.currency.value,
        PaymentMethod: inputs.paymentMethod.value,
        PaymentStatus: inputs.paymentStatus.value,
        CurrentPaymentTransactionId: null,
        PaymentProvider: "unassigned",
        ProviderOrderId: null,
        ProviderPaymentId: null,
        PaidAt: inputs.paidAt.value,
        ShippingAddressJson: inputs.shippingAddressJson.value,
        Status: inputs.status.value,
        StatusHistoryJson: inputs.statusHistoryJson.value,
        ShippingJson: inputs.shippingJson.value,
        CancelReason: inputs.cancelReason.value,
        TestMode: inputs.testMode.value,
        Source: inputs.source.value,
        Notes: inputs.notes.value,
        CreatedAt: new Date("2026-01-01T00:00:00Z"),
        UpdatedAt: new Date("2026-01-01T00:00:00Z"),
      }];
      return { recordset: [{ OrderId: inputs.orderId.value }] };
    }
    if (/INSERT dbo\.OrderItems/.test(statement) && this.failOrderItemInsert) throw new Error("mock item insert failure");
    if (/INSERT dbo\.OrderItems/.test(statement)) {
      this.orderItemRows.push({
        LineNo: inputs.lineNo.value,
        ProductId: inputs.productId.value,
        WebsiteId: inputs.websiteId.value,
        VariantId: inputs.variantId.value,
        SigmaProductId: inputs.sigmaProductId.value,
        Name: inputs.name.value,
        Sku: inputs.sku.value,
        Image: inputs.image.value,
        ColourName: inputs.colourName.value,
        Size: inputs.size.value,
        Quantity: inputs.quantity.value,
        UnitPrice: inputs.unitPrice.value,
        LineTotal: inputs.lineTotal.value,
        Category: inputs.category.value,
      });
      return { recordset: [] };
    }
    if (/INSERT dbo\.OrderReservations/.test(statement) && this.failReservationInsert) {
      throw new Error("mock reservation insert failure");
    }
    if (/INSERT dbo\.OrderReservations/.test(statement)) return { recordset: [] };
    if (/INSERT dbo\.AdminNotifications/.test(statement)) {
      return { recordset: [{ NotificationId: this.notificationId, CreatedAt: new Date("2026-01-01T00:00:00Z") }] };
    }
    if (/UPDATE dbo\.Orders SET CurrentPaymentTransactionId/.test(statement)) {
      if (this.orderRows[0]) this.orderRows[0].CurrentPaymentTransactionId = inputs.paymentTransactionId.value;
      return { recordset: [] };
    }
    if (/FROM dbo\.Orders AS o/.test(statement)) return { recordset: [...this.orderRows] };
    if (/FROM dbo\.Orders WHERE OrderId = @orderId/.test(statement)) return { recordset: [...this.orderRows] };
    if (/FROM dbo\.OrderItems AS i/.test(statement) && /WHERE i\.OrderId (?:= @orderId|IN \()/.test(statement)) return { recordset: [...this.orderItemRows] };
    if (/FROM dbo\.Products AS p/.test(statement)) {
      const key = `${inputs.websiteId.value}|${inputs.colour.value}|${inputs.size.value}`;
      return { recordset: [...(this.variantRows.get(key) || [])] };
    }
    if (/FROM dbo\.CartItems AS i/.test(statement)) return { recordset: [...this.apiCartRows] };
    if (/DELETE dbo\.CartItems/.test(statement)) {
      this.cartRows = [];
      this.apiCartRows = [];
      return { recordset: [] };
    }
    if (/INSERT dbo\.CartItems/.test(statement)) {
      this.cartRows.push({
        LineNo: inputs.lineNo.value,
        VariantId: inputs.variantId.value,
        Quantity: inputs.quantity.value,
      });
      const variant = [...this.variantRows.values()].flat().find((row) => row.VariantId === inputs.variantId.value);
      if (variant) this.apiCartRows.push({
        ProductId: variant.ProductId,
        Colour: variant.Colour,
        Size: variant.Size,
        Quantity: inputs.quantity.value,
      });
      return { recordset: [] };
    }
    if (/SELECT \[LineNo\], VariantId, Quantity\s+FROM dbo\.CartItems/.test(statement)) {
      return { recordset: [...this.cartRows] };
    }
    if (/SELECT CustomerId, UpdatedAt\s+FROM dbo\.CustomerCarts/.test(statement)) {
      return { recordset: [{ CustomerId: inputs.customerId.value, UpdatedAt: new Date("2026-01-01T00:00:00Z") }] };
    }
    if (/SELECT \[LineNo\], ProductId, WebsiteId, VariantId/.test(statement)) return { recordset: [] };
    return { recordset: [] };
  }
}

const mockDriver = {
  Request: MockRequest,
  Transaction: class extends MockTransaction {
    constructor(pool) {
      super(pool);
      pool.transactions.push(this);
    }
  },
  ISOLATION_LEVEL: { SERIALIZABLE: "serializable" },
  MAX: "max",
  Char: type("Char"),
  VarChar: type("VarChar"),
  NVarChar: type("NVarChar"),
  Int: type("Int"),
  BigInt: type("BigInt"),
  SmallInt: type("SmallInt"),
  Decimal: type("Decimal"),
  DateTime2: type("DateTime2"),
  Bit: type("Bit"),
};

function setup() {
  const pool = new MockPool();
  const repositories = createCommerceRepositories({
    getPool: async () => pool,
    driver: mockDriver,
  });
  return { pool, repositories };
}

const order = {
  orderId: "aaaaaaaaaaaaaaaaaaaaaaaa",
  orderNumber: "ADS-000001",
  customerId: "bbbbbbbbbbbbbbbbbbbbbbbb",
  customerSnapshot: { name: "Test Customer", email: "customer@example.test", phone: "" },
  subtotal: 20.25,
  discount: 0,
  couponCode: "",
  shippingFee: 0,
  total: 20.25,
  currency: "INR",
  paymentMethod: "cod",
  paymentStatus: "pending",
  shippingAddress: { fullName: "Test Customer", line1: "Test road" },
  status: "pending",
  statusHistory: [{ status: "pending", note: "Created" }],
  shipping: {},
  source: "admin",
  notes: "",
};

const orderItems = [{
  productId: 7,
  websiteId: "web-catalog-1",
  variantId: 9,
  sigmaProductId: "SIGMA-1",
  name: "Test shirt",
  sku: "TEST-SKU",
  image: "",
  colourName: "Blue",
  size: "M",
  quantity: 1,
  unitPrice: 20.25,
  lineTotal: 20.25,
  category: "shirts",
}];

describe("commerce SQL connection guard", () => {
  it("fails closed by default and does not inherit Sigma or website credentials", () => {
    assert.throws(() => commerceSqlConnectionConfig({
      SQL_SERVER: "sigma.example",
      SQL_USER: "sigma-user",
      SQL_PASSWORD: "not-a-secret",
      WEB_SQL_SERVER: "website.example",
      WEB_SQL_USER: "website-user",
      WEB_SQL_PASSWORD: "not-a-secret",
    }), /disabled/i);
  });

  it("rejects the prohibited commerce test database without connecting", () => {
    assert.throws(() => commerceSqlConnectionConfig({
      COMMERCE_SQL_ENABLED: "YES",
      COMMERCE_SQL_SERVER: "127.0.0.1",
      COMMERCE_SQL_PORT: "14331",
      COMMERCE_SQL_DATABASE: "AD_STYLE_COMMERCE_TEST",
      COMMERCE_SQL_USER: "test-user",
      COMMERCE_SQL_PASSWORD: "synthetic-password",
    }), /refuses the protected database/i);
  });
});

describe("commerce repositories", () => {
  it("replaces a cart atomically with parameterized SQL", async () => {
    const { pool, repositories } = setup();
    const items = await repositories.cartItems.replaceForCustomer(
      "BBBBBBBBBBBBBBBBBBBBBBBB",
      [{ variantId: 11, quantity: 2 }],
    );

    assert.deepEqual(items, [{ lineNo: 0, variantId: "11", quantity: 2 }]);
    assert.equal(pool.transactions.length, 1);
    assert.equal(pool.transactions[0].isolationLevel, mockDriver.ISOLATION_LEVEL.SERIALIZABLE);
    assert.equal(pool.transactions[0].committed, true);
    assert.equal(pool.transactions[0].rolledBack, false);
    assert.equal(pool.calls.find((call) => /INSERT dbo\.CartItems/.test(call.statement)).inputs.customerId.value, "bbbbbbbbbbbbbbbbbbbbbbbb");
    assert.match(pool.calls.find((call) => /INSERT dbo\.CartItems/.test(call.statement)).statement, /@variantId/);
  });

  it("reads a cart and its persisted SQL variant lines", async () => {
    const { pool, repositories } = setup();
    pool.cartRows = [{ LineNo: 0, VariantId: 11, Quantity: 2 }];

    const cart = await repositories.cart.getByCustomerId("bbbbbbbbbbbbbbbbbbbbbbbb");

    assert.equal(cart.customerId, "bbbbbbbbbbbbbbbbbbbbbbbb");
    assert.deepEqual(cart.items, [{ lineNo: 0, variantId: "11", quantity: 2 }]);
  });

  it("maps storefront product options to SQL variants and preserves the cart response shape", async () => {
    const { pool, repositories } = setup();
    pool.variantRows.set("web-catalog-1|Blue|M", [{
      VariantId: 9,
      ProductId: "web-catalog-1",
      Colour: "Blue",
      Size: "M",
    }]);

    const items = await repositories.cart.replaceApiItems("bbbbbbbbbbbbbbbbbbbbbbbb", [{
      productId: "web-catalog-1",
      color: "Blue",
      size: "M",
      quantity: 2,
    }]);

    assert.deepEqual(items, [{ productId: "web-catalog-1", color: "Blue", size: "M", quantity: 2 }]);
    assert.equal(pool.transactions[0].committed, true);
    assert.match(pool.calls.find((call) => /FROM dbo\.Products AS p/.test(call.statement)).statement, /@websiteId/);
  });

  it("fails closed when a storefront option does not resolve to exactly one active variant", async () => {
    const { pool, repositories } = setup();

    await assert.rejects(
      repositories.cart.replaceApiItems("bbbbbbbbbbbbbbbbbbbbbbbb", [{
        productId: "web-missing",
        color: "Blue",
        size: "M",
        quantity: 1,
      }]),
      (error) => error.code === "COMMERCE_VARIANT_UNAVAILABLE",
    );
    assert.equal(pool.transactions[0].committed, false);
    assert.equal(pool.transactions[0].rolledBack, true);
  });

  it("merges storefront options by SQL variant using the max-quantity rule", async () => {
    const { pool, repositories } = setup();
    pool.cartRows = [{ LineNo: 0, VariantId: 9, Quantity: 3 }];
    pool.apiCartRows = [{ ProductId: "web-catalog-1", Colour: "Blue", Size: "M", Quantity: 3 }];
    pool.variantRows.set("web-catalog-1|Blue|M", [{
      VariantId: 9, ProductId: "web-catalog-1", Colour: "Blue", Size: "M",
    }]);
    pool.variantRows.set("web-catalog-1|Blue|L", [{
      VariantId: 10, ProductId: "web-catalog-1", Colour: "Blue", Size: "L",
    }]);

    const items = await repositories.cart.mergeApiItems("bbbbbbbbbbbbbbbbbbbbbbbb", [
      { productId: "web-catalog-1", color: "Blue", size: "M", quantity: 2 },
      { productId: "web-catalog-1", color: "Blue", size: "L", quantity: 4 },
    ]);

    assert.deepEqual(items, [
      { productId: "web-catalog-1", color: "Blue", size: "M", quantity: 3 },
      { productId: "web-catalog-1", color: "Blue", size: "L", quantity: 4 },
    ]);
    assert.equal(pool.transactions[0].committed, true);
  });

  it("merges saved and incoming cart quantities using the existing max-quantity rule", async () => {
    const { pool, repositories } = setup();
    pool.cartRows = [{ LineNo: 0, VariantId: 11, Quantity: 3 }];

    const items = await repositories.cart.mergeItems(
      "bbbbbbbbbbbbbbbbbbbbbbbb",
      [{ variantId: 11, quantity: 2 }, { variantId: 12, quantity: 4 }],
    );

    assert.deepEqual(items, [
      { lineNo: 0, variantId: "11", quantity: 3 },
      { lineNo: 1, variantId: "12", quantity: 4 },
    ]);
    assert.equal(pool.transactions[0].committed, true);
  });

  it("rejects malformed or duplicate cart variants before acquiring a SQL connection", async () => {
    let poolRequests = 0;
    const repositories = createCommerceRepositories({
      getPool: async () => {
        poolRequests += 1;
        return new MockPool();
      },
      driver: mockDriver,
    });

    await assert.rejects(
      repositories.cartItems.replaceForCustomer("not-an-object-id", []),
      /24-character hexadecimal ID/i,
    );
    await assert.rejects(
      repositories.cartItems.replaceForCustomer("aaaaaaaaaaaaaaaaaaaaaaaa", [
        { variantId: 2, quantity: 1 },
        { variantId: 2, quantity: 2 },
      ]),
      /duplicate variant IDs/i,
    );
    await assert.rejects(
      repositories.cart.replaceApiItems("aaaaaaaaaaaaaaaaaaaaaaaa", [
        { productId: "", color: "Blue", size: "M", quantity: 1 },
      ]),
      /Cart product ID/i,
    );
    assert.equal(poolRequests, 0);
  });

  it("inserts an order and all item snapshots in one transaction", async () => {
    const { pool, repositories } = setup();
    const created = await repositories.orders.createWithItems(order, orderItems);

    assert.equal(created.orderId, order.orderId);
    assert.equal(created.items.length, 1);
    assert.equal(pool.transactions.length, 1);
    assert.equal(pool.transactions[0].committed, true);
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.Orders/.test(call.statement)).length, 1);
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.OrderItems/.test(call.statement)).length, 1);
    const orderCall = pool.calls.find((call) => /INSERT dbo\.Orders/.test(call.statement));
    assert.equal(orderCall.inputs.orderId.value, order.orderId);
    assert.equal(orderCall.inputs.statusHistoryJson.value, JSON.stringify(order.statusHistory));
  });

  it("preserves the full supported variant SKU length in SQL order snapshots", async () => {
    const { pool, repositories } = setup();
    const sku = "S".repeat(60);

    await repositories.orders.createWithItems(order, [{ ...orderItems[0], sku }]);

    const itemCall = pool.calls.find((call) => /INSERT dbo\.OrderItems/.test(call.statement));
    assert.equal(itemCall.inputs.sku.value, sku);
    assert.deepEqual(itemCall.inputs.sku.sqlType, { name: "NVarChar", args: [60] });
  });

  it("aggregates dashboard metrics and current products from SQL with bounded dates", async () => {
    const { pool, repositories } = setup();
    const calls = [];
    pool.query = async (statement, inputs) => {
      calls.push({ statement, inputs });
      if (/AS AllTimeRevenue/.test(statement)) {
        return { recordset: [{
          AllTimeRevenue: 120,
          CurrentRevenue: 40,
          PreviousRevenue: 30,
          AllOrders: 8,
          CurrentOrders: 3,
          PreviousOrders: 2,
          HasOlderOrders: 1,
          PendingOrders: 2,
        }] };
      }
      return { recordset: [{ TotalProducts: 5, PublishedProducts: 4, ProductsBefore: 3 }] };
    };

    const summary = await repositories.analytics.dashboardSummary({
      previousFrom: new Date("2026-10-01T00:00:00Z"),
      currentFrom: new Date("2026-11-01T00:00:00Z"),
      now: new Date("2026-12-01T00:00:00Z"),
    });

    assert.equal(summary.orders.allTimeRevenue, 120);
    assert.equal(summary.orders.currentOrders, 3);
    assert.equal(summary.orders.hasOlderOrders, true);
    assert.deepEqual(summary.products, { total: 5, published: 4, before: 3 });
    assert.equal(calls.length, 2);
    await assert.rejects(repositories.analytics.dashboardSummary({
      previousFrom: new Date("2026-11-01T00:00:00Z"),
      currentFrom: new Date("2026-10-01T00:00:00Z"),
      now: new Date("2026-12-01T00:00:00Z"),
    }), /periods must be increasing/i);
    assert.equal(calls.length, 2);
    assert.equal(pool.calls.length, 0);
  });

  it("queries sales ranges with parameterized bucket boundaries and rejects duplicate keys", async () => {
    const { pool, repositories } = setup();
    let captured;
    pool.query = async (statement, inputs) => {
      captured = { statement, inputs };
      return { recordset: [{ BucketKey: "2026-12-01", Orders: 2, Revenue: 25.5, Cancelled: 1 }] };
    };
    const start = new Date("2026-12-01T00:00:00Z");
    const end = new Date("2026-12-02T00:00:00Z");
    const result = await repositories.analytics.salesByRanges([{ key: "2026-12-01", start, end }]);

    assert.deepEqual(result, [{ key: "2026-12-01", orders: 2, revenue: 25.5, cancelled: 1 }]);
    assert.equal(captured.inputs.start0.value.toISOString(), start.toISOString());
    assert.equal(captured.inputs.end0.value.toISOString(), end.toISOString());
    assert.match(captured.statement, /LEFT JOIN dbo\.Orders/);
    await assert.rejects(repositories.analytics.salesByRanges([
      { key: "same", start, end },
      { key: "same", start, end },
    ]), /keys must be unique/i);
  });

  it("uses a vetted store timezone for SQL daily sales reports", async () => {
    const { pool, repositories } = setup();
    let captured;
    pool.query = async (statement, inputs) => {
      captured = { statement, inputs };
      return { recordset: [{
        SaleDate: "2026-12-01",
        Orders: 3,
        Units: 4,
        Gross: 100,
        Discounts: 5,
        Shipping: 10,
        Net: 105,
      }] };
    };

    const rows = await repositories.analytics.salesDailyReport({
      from: new Date("2026-11-30T00:00:00Z"),
      to: new Date("2026-12-02T00:00:00Z"),
      timeZone: "Asia/Kolkata",
    });

    assert.deepEqual(rows[0], {
      _id: "2026-12-01",
      orders: 3,
      units: 4,
      gross: 100,
      discounts: 5,
      shipping: 10,
      net: 105,
    });
    assert.match(captured.statement, /India Standard Time/);
    assert.equal(captured.inputs.fromDate.value.toISOString(), "2026-11-30T00:00:00.000Z");
    await assert.rejects(repositories.analytics.salesDailyReport({ timeZone: "unknown" }), /does not support/i);
  });

  it("derives customer business aggregates and notes from SQL for supplied auth IDs", async () => {
    const { pool, repositories } = setup();
    let captured;
    pool.query = async (statement, inputs) => {
      captured = { statement, inputs };
      return { recordset: [{
        CustomerId: "bbbbbbbbbbbbbbbbbbbbbbbb",
        Notes: "Follow up",
        OrdersCount: 2,
        TotalSpent: 51.5,
        LastOrderAt: new Date("2026-11-18T00:00:00Z"),
        AverageOrderValue: 25.75,
        FirstOrderAt: new Date("2026-10-10T00:00:00Z"),
      }] };
    };

    const summaries = await repositories.customers.summaries([
      "bbbbbbbbbbbbbbbbbbbbbbbb",
      "bbbbbbbbbbbbbbbbbbbbbbbb",
    ]);

    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].ordersCount, 2);
    assert.equal(summaries[0].notes, "Follow up");
    assert.equal(captured.inputs.customer0.value, "bbbbbbbbbbbbbbbbbbbbbbbb");
    assert.match(captured.statement, /dbo\.CustomerBusinessProfiles/);
    assert.match(captured.statement, /o\.Status <> N'cancelled'/);
    await assert.rejects(repositories.customers.summaries(["bad-id"]), /24-character hexadecimal ID/i);
  });

  it("reads an order with its immutable item snapshots", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{
      OrderId: order.orderId,
      OrderNumber: order.orderNumber,
      CustomerId: order.customerId,
      CustomerName: order.customerSnapshot.name,
      CustomerEmail: order.customerSnapshot.email,
      CustomerPhone: "",
      Subtotal: 20.25,
      Discount: 0,
      CouponId: null,
      CouponCode: "",
      ShippingFee: 0,
      Total: 20.25,
      Currency: "INR",
      PaymentMethod: "cod",
      PaymentStatus: "pending",
      CurrentPaymentTransactionId: null,
      PaidAt: null,
      ShippingAddressJson: JSON.stringify(order.shippingAddress),
      Status: "pending",
      StatusHistoryJson: JSON.stringify(order.statusHistory),
      ShippingJson: "{}",
      CancelReason: "",
      TestMode: false,
      Source: "admin",
      Notes: "",
      CreatedAt: new Date("2026-01-01T00:00:00Z"),
      UpdatedAt: new Date("2026-01-01T00:00:00Z"),
    }];
    pool.orderItemRows = [{
      LineNo: 0,
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      VariantId: 9,
      SigmaProductId: "SIGMA-1",
      Name: "Test shirt",
      Sku: "TEST-SKU",
      Image: "",
      ColourName: "Blue",
      Size: "M",
      Quantity: 1,
      UnitPrice: 20.25,
      LineTotal: 20.25,
      Category: "shirts",
    }];

    const found = await repositories.orders.getById(order.orderId);

    assert.equal(found.orderId, order.orderId);
    assert.deepEqual(found.shippingAddress, order.shippingAddress);
    assert.equal(found.items[0].variantId, "9");
    assert.equal(found.items[0].lineTotal, 20.25);
  });

  it("loads customer order lists with bounded, owner-filtered item snapshots", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{
      OrderId: order.orderId,
      OrderNumber: order.orderNumber,
      CustomerId: order.customerId,
      CustomerName: order.customerSnapshot.name,
      CustomerEmail: order.customerSnapshot.email,
      CustomerPhone: "",
      Subtotal: 20.25,
      Discount: 0,
      CouponId: null,
      CouponCode: "",
      ShippingFee: 0,
      Total: 20.25,
      Currency: "INR",
      PaymentMethod: "cod",
      PaymentStatus: "pending",
      CurrentPaymentTransactionId: null,
      ShippingAddressJson: JSON.stringify(order.shippingAddress),
      Status: "pending",
      StatusHistoryJson: JSON.stringify(order.statusHistory),
      ShippingJson: "{}",
      CancelReason: "",
      TestMode: false,
      Source: "storefront",
      Notes: "",
      CreatedAt: new Date("2026-01-01T00:00:00Z"),
      UpdatedAt: new Date("2026-01-01T00:00:00Z"),
    }];
    pool.orderItemRows = [{
      OrderId: order.orderId,
      LineNo: 0,
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      VariantId: 9,
      SigmaProductId: "SIGMA-1",
      Name: "Test shirt",
      Sku: "TEST-SKU",
      Image: "",
      ColourName: "Blue",
      Size: "M",
      Quantity: 1,
      UnitPrice: 20.25,
      LineTotal: 20.25,
      Category: "shirts",
    }];

    const results = await repositories.orders.listForCustomer(order.customerId, { limit: 10 });

    assert.equal(results.length, 1);
    assert.equal(results[0].items[0].websiteId, "web-catalog-1");
    const queryCall = pool.calls.find((call) => /FROM dbo\.Orders AS o/.test(call.statement));
    assert.match(queryCall.statement, /WHERE o\.CustomerId = @customerId/);
    assert.equal(queryCall.inputs.customerId.value, order.customerId);
    assert.equal(queryCall.inputs.limit.value, 10);
    const itemCall = pool.calls.find((call) => /FROM dbo\.OrderItems AS i/.test(call.statement) && /WHERE i\.OrderId IN/.test(call.statement));
    assert.match(itemCall.statement, /@order0/);
    assert.equal(itemCall.inputs.order0.value, order.orderId);
  });

  it("rolls back the order if an order-item insert fails", async () => {
    const { pool, repositories } = setup();
    pool.failOrderItemInsert = true;

    await assert.rejects(
      repositories.orders.createWithItems(order, orderItems),
      /mock item insert failure/,
    );
    assert.equal(pool.transactions[0].committed, false);
    assert.equal(pool.transactions[0].rolledBack, true);
  });

  it("rejects inconsistent order totals before opening a SQL transaction", async () => {
    let poolRequests = 0;
    const repositories = createCommerceRepositories({
      getPool: async () => {
        poolRequests += 1;
        return new MockPool();
      },
      driver: mockDriver,
    });

    await assert.rejects(
      repositories.orders.createWithItems({ ...order, total: 21 }, orderItems),
      /Order total must equal subtotal/i,
    );
    assert.equal(poolRequests, 0);
  });

  it("creates an order, payment attempt, and reservations transactionally after taking SQL locks", async () => {
    const { pool, repositories } = setup();
    pool.checkoutRows = [{
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      SigmaProductId: "SIGMA-1",
      WebsiteCategory: "shirts",
      Name: "Test shirt",
      DisplayName: "Test shirt",
      Sku: "TEST-SKU",
      Price: 20.25,
      PriceConfirmed: true,
      VariantId: 9,
      ColourName: "Blue",
      Size: "M",
      Image: "",
    }];
    let stockReadCalled = false;
    const result = await repositories.checkout.createCustomerOrder({
      customer: {
        id: "bbbbbbbbbbbbbbbbbbbbbbbb",
        name: "Test Customer",
        email: "customer@example.test",
      },
      items: [{ productId: "web-catalog-1", color: "Blue", size: "M", quantity: 1 }],
      shippingAddress: { fullName: "Test Customer", line1: "Test road", phone: "" },
      readLiveStock: async (ids) => {
        stockReadCalled = true;
        assert.deepEqual(ids, ["SIGMA-1"]);
        assert.equal(pool.calls.filter((call) => /UPDATE dbo\.CheckoutLocks/.test(call.statement)).length, 2);
        return [{ id: "SIGMA-1", stock: 5 }];
      },
      reservationExpiresAt: new Date(Date.now() + 15 * 60_000),
    });

    assert.equal(stockReadCalled, true);
    assert.equal(result.order.orderNumber, "ADS-000001");
    assert.equal(result.order.total, 24.25);
    assert.equal(result.order.items[0].lineNo, 0);
    assert.equal(result.order.currentPaymentTransactionId, 101);
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.PaymentTransactions/.test(call.statement)).length, 1);
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.OrderReservations/.test(call.statement)).length, 1);
    assert.equal(pool.calls.find((call) => /INSERT dbo\.OrderReservations/.test(call.statement)).inputs.lineNo.value, 0);
    // Unpaid checkout start must NOT create a premature Admin notification until payment is confirmed.
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.AdminNotifications/.test(call.statement)).length, 0);
    assert.equal(pool.transactions[0].committed, true);
    assert.equal(pool.transactions[0].rolledBack, false);
  });

  it("rolls back checkout when a required lock is missing", async () => {
    const { pool, repositories } = setup();
    pool.checkoutRows = [{
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      SigmaProductId: "SIGMA-1",
      WebsiteCategory: "shirts",
      Name: "Test shirt",
      DisplayName: "Test shirt",
      Sku: "TEST-SKU",
      Price: 20.25,
      PriceConfirmed: true,
      VariantId: 9,
      ColourName: "Blue",
      Size: "M",
      Image: "",
    }];
    pool.missingCheckoutLock = true;
    let stockReadCalled = false;

    await assert.rejects(repositories.checkout.createCustomerOrder({
      customer: { id: "bbbbbbbbbbbbbbbbbbbbbbbb", name: "Test Customer", email: "customer@example.test" },
      items: [{ productId: "web-catalog-1", color: "Blue", size: "M", quantity: 1 }],
      shippingAddress: { fullName: "Test Customer", line1: "Test road" },
      readLiveStock: async () => { stockReadCalled = true; return []; },
      reservationExpiresAt: new Date(Date.now() + 15 * 60_000),
    }), (error) => error.code === "COMMERCE_CHECKOUT_LOCK_MISSING");

    assert.equal(stockReadCalled, false);
    assert.equal(pool.transactions[0].committed, false);
    assert.equal(pool.transactions[0].rolledBack, true);
    assert.equal(pool.calls.some((call) => /INSERT dbo\.Orders/.test(call.statement)), false);
  });

  it("rolls back checkout if live Sigma stock is insufficient", async () => {
    const { pool, repositories } = setup();
    pool.checkoutRows = [{
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      SigmaProductId: "SIGMA-1",
      WebsiteCategory: "shirts",
      Name: "Test shirt",
      DisplayName: "Test shirt",
      Sku: "TEST-SKU",
      Price: 20.25,
      PriceConfirmed: true,
      VariantId: 9,
      ColourName: "Blue",
      Size: "M",
      Image: "",
    }];

    await assert.rejects(repositories.checkout.createCustomerOrder({
      customer: { id: "bbbbbbbbbbbbbbbbbbbbbbbb", name: "Test Customer", email: "customer@example.test" },
      items: [{ productId: "web-catalog-1", color: "Blue", size: "M", quantity: 1 }],
      shippingAddress: { fullName: "Test Customer", line1: "Test road" },
      readLiveStock: async () => [{ id: "SIGMA-1", stock: 0 }],
      reservationExpiresAt: new Date(Date.now() + 15 * 60_000),
    }), (error) => error.code === "COMMERCE_SIGMA_STOCK_INSUFFICIENT");

    assert.equal(pool.transactions[0].committed, false);
    assert.equal(pool.transactions[0].rolledBack, true);
    assert.equal(pool.calls.some((call) => /INSERT dbo\.Orders/.test(call.statement)), false);
  });

  it("rolls back the complete checkout if reservation persistence fails", async () => {
    const { pool, repositories } = setup();
    pool.checkoutRows = [{
      ProductId: 7,
      WebsiteId: "web-catalog-1",
      SigmaProductId: "SIGMA-1",
      WebsiteCategory: "shirts",
      Name: "Test shirt",
      DisplayName: "Test shirt",
      Sku: "TEST-SKU",
      Price: 20.25,
      PriceConfirmed: true,
      VariantId: 9,
      ColourName: "Blue",
      Size: "M",
      Image: "",
    }];
    pool.failReservationInsert = true;

    await assert.rejects(repositories.checkout.createCustomerOrder({
      customer: { id: "bbbbbbbbbbbbbbbbbbbbbbbb", name: "Test Customer", email: "customer@example.test" },
      items: [{ productId: "web-catalog-1", color: "Blue", size: "M", quantity: 1 }],
      shippingAddress: { fullName: "Test Customer", line1: "Test road" },
      readLiveStock: async () => [{ id: "SIGMA-1", stock: 5 }],
      reservationExpiresAt: new Date(Date.now() + 15 * 60_000),
    }), /mock reservation insert failure/);

    assert.equal(pool.transactions[0].committed, false);
    assert.equal(pool.transactions[0].rolledBack, true);
  });

  it("skips opening a SERIALIZABLE expiry transaction when no reservations are due", async () => {
    const { pool, repositories } = setup();
    pool.expiredReservationRows = [];

    const count = await repositories.reservations.expireDue(new Date("2026-01-02T00:00:00Z"));

    assert.equal(count, 0);
    assert.equal(pool.transactions.length, 0);
    assert.equal(pool.calls.some((call) => /UPDATE r\s+SET ReservationState = N'expired'/.test(call.statement)), false);
  });

  it("allocates unpaid checkout expiry only for pending orders and fails their payment attempts", async () => {
    const { pool, repositories } = setup();
    pool.expiredReservationRows = [{ OrderId: order.orderId }, { OrderId: order.orderId }];

    const count = await repositories.reservations.expireDue(new Date("2026-01-02T00:00:00Z"));

    assert.equal(count, 1);
    const expireCall = pool.calls.find((call) => /UPDATE r\s+SET ReservationState = N'expired'/.test(call.statement));
    assert.match(expireCall.statement, /INNER JOIN dbo\.Orders/);
    assert.match(expireCall.statement, /o\.PaymentStatus = N'pending'/);
    assert.equal(pool.calls.some((call) => /UPDATE dbo\.Orders/.test(call.statement)), true);
    assert.equal(pool.calls.some((call) => /UPDATE dbo\.PaymentTransactions/.test(call.statement)), true);
    assert.equal(pool.transactions[0].committed, true);
  });

  it("releases unpaid reservations and marks the order and payment attempt failed atomically", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{ OrderId: order.orderId, Status: "pending", PaymentStatus: "pending" }];
    pool.releasedReservationRows = [{ OrderId: order.orderId }];

    const released = await repositories.reservations.releaseForUnpaidOrder(order.orderId, "provider_cancelled");

    assert.equal(released, 1);
    assert.equal(pool.calls.some((call) => /SET ReservationState = N'released'/.test(call.statement)), true);
    assert.equal(pool.calls.some((call) => /UPDATE dbo\.Orders/.test(call.statement)), true);
    assert.equal(pool.calls.some((call) => /UPDATE dbo\.PaymentTransactions/.test(call.statement)), true);
    assert.equal(pool.transactions[0].committed, true);
  });

  it("rejects releasing a reservation after payment has already completed", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{ OrderId: order.orderId, Status: "confirmed", PaymentStatus: "paid" }];

    await assert.rejects(
      repositories.reservations.releaseForUnpaidOrder(order.orderId, "provider_cancelled"),
      (error) => error.code === "COMMERCE_RESERVATION_NOT_RELEASABLE",
    );
    assert.equal(pool.calls.some((call) => /SET ReservationState = N'released'/.test(call.statement)), false);
    assert.equal(pool.transactions[0].rolledBack, true);
  });

  it("creates provider-independent payment attempts under an order lock", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{ OrderId: order.orderId }];

    const paymentTransactionId = await repositories.payments.createAttempt(order.orderId, {
      provider: "unassigned",
      idempotencyKey: `checkout:${order.orderId}`,
      amount: 20.25,
      currency: "INR",
    });

    assert.equal(paymentTransactionId, 101);
    assert.equal(pool.transactions[0].committed, true);
    assert.match(pool.calls.find((call) => /SELECT OrderId, Status, PaymentStatus, Total, Currency\s+FROM dbo\.Orders WITH/.test(call.statement)).statement, /UPDLOCK, HOLDLOCK/);
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.PaymentTransactions/.test(call.statement)).length, 1);
  });

  it("validates SQL coupons with server-side discount rules", async () => {
    const { pool, repositories } = setup();
    const now = new Date();
    pool.couponQuoteRows = [{
      CouponId: 4,
      LegacyCouponId: "cccccccccccccccccccccccc",
      Code: "SAVE10",
      Description: "",
      DiscountType: "percentage",
      Value: 10,
      MinOrderAmount: 50,
      MaxDiscount: 20,
      StartsAt: new Date(now.getTime() - 60_000),
      ExpiresAt: new Date(now.getTime() + 60_000),
      UsageLimit: 0,
      IsActive: true,
      UsedCount: 0,
      CreatedAt: now,
      UpdatedAt: now,
    }];

    const quote = await repositories.coupons.quote("save10", 100);

    assert.deepEqual(quote, { couponId: 4, code: "SAVE10", type: "percentage", value: 10, discount: 10 });
    const call = pool.calls.find((entry) => /WHERE c\.Code = @code/.test(entry.statement));
    assert.equal(call.inputs.code.value, "SAVE10");
    assert.doesNotMatch(call.statement, /SAVE10/);
  });

  it("requires coupon reservation to share the order transaction", async () => {
    const { pool, repositories } = setup();

    await assert.rejects(repositories.coupons.reserve(1, order.orderId), /part of the order creation transaction/i);
    assert.equal(pool.calls.length, 0);
  });

  it("rejects an invalid SQL order status transition without changing the order", async () => {
    const { pool, repositories } = setup();
    pool.orderRows = [{
      OrderId: order.orderId,
      OrderNumber: order.orderNumber,
      CustomerId: order.customerId,
      CustomerName: order.customerSnapshot.name,
      CustomerEmail: order.customerSnapshot.email,
      CustomerPhone: "",
      Subtotal: 20.25,
      Discount: 0,
      CouponId: null,
      CouponCode: "",
      ShippingFee: 0,
      Total: 20.25,
      Currency: "INR",
      PaymentMethod: "cod",
      PaymentStatus: "pending",
      CurrentPaymentTransactionId: null,
      PaidAt: null,
      ShippingAddressJson: JSON.stringify(order.shippingAddress),
      Status: "pending",
      StatusHistoryJson: JSON.stringify(order.statusHistory),
      ShippingJson: "{}",
      CancelReason: "",
      TestMode: false,
      Source: "admin",
      Notes: "",
      CreatedAt: new Date("2026-01-01T00:00:00Z"),
      UpdatedAt: new Date("2026-01-01T00:00:00Z"),
      InventoryCommitted: false,
    }];

    await assert.rejects(
      repositories.orders.updateStatus(order.orderId, { status: "delivered" }, { by: "Admin" }),
      (error) => error.code === "COMMERCE_ORDER_INVALID_TRANSITION",
    );
    assert.equal(pool.calls.some((call) => /UPDATE dbo\.Orders/.test(call.statement)), false);
    assert.equal(pool.transactions[0].rolledBack, true);
  });

  it("rejects unsupported inventory identities before acquiring SQL", async () => {
    const { pool, repositories } = setup();

    await assert.rejects(repositories.inventory.adjust({
      productId: "bad-id",
      variantId: "9",
      mode: "add",
      quantity: 1,
      reason: "restock",
      by: "Admin",
    }), /legacy ObjectId or a positive SQL ID/i);
    assert.equal(pool.calls.length, 0);
  });

  it("deduplicates SQL webhook events by provider, event ID, and verified hash", async () => {
    const { pool, repositories } = setup();
    const webhook = {
      provider: "future-provider",
      eventId: "evt-123",
      eventType: "payment.succeeded",
      payloadSha256: "a".repeat(64),
      orderId: order.orderId,
      paymentTransactionId: 101,
    };

    assert.deepEqual(await repositories.webhooks.accept(webhook), { duplicate: false, state: "received" });
    assert.deepEqual(await repositories.webhooks.accept(webhook), { duplicate: true, state: "received" });
    await assert.rejects(
      repositories.webhooks.accept({ ...webhook, payloadSha256: "b".repeat(64) }),
      (error) => error.code === "COMMERCE_WEBHOOK_HASH_MISMATCH",
    );
    assert.equal(pool.webhookRows.length, 1);
    assert.equal(pool.webhookRows[0].PayloadSha256, "a".repeat(64));
  });

  it("persists verified webhook processing transitions and retry counts", async () => {
    const { pool, repositories } = setup();
    pool.webhookRows = [{
      Provider: "future-provider",
      EventId: "evt-456",
      PayloadSha256: "c".repeat(64),
      PayloadHashState: "verified",
      ProcessingState: "received",
      AttemptCount: 0,
    }];

    assert.equal(await repositories.webhooks.finish({
      provider: "future-provider",
      eventId: "evt-456",
      payloadSha256: "c".repeat(64),
      state: "retryable",
      failureCode: "transient",
      retryAt: new Date(Date.now() + 60_000),
    }), true);
    assert.equal(pool.webhookRows[0].ProcessingState, "retryable");
    assert.equal(pool.webhookRows[0].AttemptCount, 1);
  });

  it("requires a verified webhook hash and successful payment ID before SQL access", async () => {
    const { pool, repositories } = setup();

    await assert.rejects(repositories.webhooks.accept({
      provider: "future-provider",
      eventId: "evt-789",
      eventType: "payment.succeeded",
      payloadSha256: "not-a-hash",
    }), /verified webhook payload SHA-256/i);
    await assert.rejects(repositories.payments.applyProviderResult({
      orderId: order.orderId,
      paymentTransactionId: 101,
      provider: "future-provider",
      status: "paid",
      amount: 20.25,
      currency: "INR",
    }), /requires its payment ID/i);
    assert.equal(pool.calls.length, 0);
  });

  it("fails closed when SQL checkout settings are missing", async () => {
    const { pool, repositories } = setup();
    pool.checkoutSettings = [];

    await assert.rejects(
      repositories.settings.getCheckout(),
      (error) => error.code === "COMMERCE_SETTINGS_MISSING",
    );
  });

  it("requires SQL to return the persisted notification identifier", async () => {
    const { pool, repositories } = setup();

    const created = await repositories.notifications.create({
      type: "order",
      title: "New order",
      message: "ADS-000001 from Test Customer",
      link: "/orders/aaaaaaaaaaaaaaaaaaaaaaaa",
    });

    assert.equal(created._id, "501");
    assert.equal(created.type, "order");
    assert.equal(pool.calls.filter((call) => /INSERT dbo\.AdminNotifications/.test(call.statement)).length, 1);
  });
});
