import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { maskPhone, normalizeIndianPhone } from "../server/src/utils/phone.js";
import {
  buildCustomer360,
  buildCustomerPhoneOwnershipMap,
  combineCustomerListRow,
  filterUniquelyOwnedPhones,
  matchOfflineBillToCustomer,
  mergeCustomerOnlineOrders,
} from "../server/src/services/customer360Service.js";
import { createCommerceRepositories } from "../server/src/services/commerceRepositories.js";

describe("Indian phone normalization & masking", () => {
  it("normalizes valid Indian mobile formats and rejects invalid or dummy values", () => {
    assert.equal(normalizeIndianPhone("+91 98765 43210"), "");
    assert.equal(normalizeIndianPhone("+91 98401 23456"), "9840123456");
    assert.equal(normalizeIndianPhone("098401-23456"), "9840123456");
    assert.equal(normalizeIndianPhone("919840123456"), "9840123456");
    assert.equal(normalizeIndianPhone("9840123456"), "9840123456");
    assert.equal(normalizeIndianPhone("0000000000"), "");
    assert.equal(normalizeIndianPhone("1234567890"), "");
    assert.equal(normalizeIndianPhone("9999999999"), "");
    assert.equal(normalizeIndianPhone("5551234567"), "");
    assert.equal(normalizeIndianPhone("9840"), "");
    assert.equal(normalizeIndianPhone(""), "");
    assert.equal(maskPhone("+91 98401 23456"), "98XXXXXX56");
    assert.equal(maskPhone(""), "");
  });
});

describe("Conservative offline bill -> customer matching", () => {
  const customers = [
    { _id: "677000000000000000000101", phone: "+91 98401 11111", orderPhones: [] },
    { _id: "677000000000000000000102", phone: "", orderPhones: ["98401 22222"] },
    { _id: "677000000000000000000103", phone: "9840133333", orderPhones: [] },
    { _id: "677000000000000000000104", phone: "098401-33333", orderPhones: [] },
  ];

  it("auto-links ONLY when normalized phone uniquely matches one customer", () => {
    const r1 = matchOfflineBillToCustomer({ billPhone: "09840111111", customers });
    assert.equal(r1.matchType, "auto_phone");
    assert.equal(r1.customerId, "677000000000000000000101");

    // Matches via order checkout phone when account phone is blank (e.g. Google sign-up).
    const r2 = matchOfflineBillToCustomer({ billPhone: "+91-9840122222", customers });
    assert.equal(r2.matchType, "auto_phone");
    assert.equal(r2.customerId, "677000000000000000000102");
  });

  it("flags shared family phone numbers as ambiguous rather than guessing", () => {
    const r = matchOfflineBillToCustomer({ billPhone: "9840133333", customers });
    assert.equal(r.matchType, "ambiguous");
    assert.equal(r.customerId, null);
    assert.deepEqual(r.candidateIds.sort(), [
      "677000000000000000000103",
      "677000000000000000000104",
    ]);
  });

  it("keeps bills without a valid phone or match unlinked (Unknown / Walk-in)", () => {
    assert.equal(matchOfflineBillToCustomer({ billPhone: "", customers }).matchType, "unlinked");
    assert.equal(matchOfflineBillToCustomer({ billPhone: "9840199999", customers }).matchType, "unlinked");
    assert.equal(matchOfflineBillToCustomer({ billPhone: "1234567890", customers }).matchType, "unlinked");
  });
});

describe("Customer 360 aggregation & deduplication", () => {
  it("deduplicates synced CLOUD_FALLBACK orders and preserves unsynced cloud orders", () => {
    const sqlOrders = [
      {
        _id: "677000000000000000001001",
        orderNumber: "ADS-1001",
        source: "SQL_LIVE",
        subtotal: 1000,
        discount: 0,
        total: 1000,
        status: "confirmed",
        payment: { status: "paid", method: "upi", providerOrderId: "order_1", providerPaymentId: "pay_1" },
        items: [{ name: "Shoe", quantity: 1 }],
        createdAt: "2026-12-20T10:00:00.000Z",
      },
    ];
    const cloudOrders = [
      // Same order already synced to SQL — MUST NOT double-count.
      {
        _id: "677000000000000000009001",
        orderNumber: "ADS-1001",
        source: "CLOUD_FALLBACK",
        subtotal: 1000,
        discount: 0,
        total: 1000,
        status: "confirmed",
        payment: { status: "paid", method: "upi", providerOrderId: "order_1", providerPaymentId: "pay_1" },
        offlineSync: { status: "synced_to_sql", sqlOrderId: "677000000000000000001001" },
        items: [{ name: "Shoe", quantity: 1 }],
        createdAt: "2026-12-20T10:00:00.000Z",
      },
      // Unsynced paid cloud order — MUST appear once.
      {
        _id: "677000000000000000001002",
        orderNumber: "ADS-1002",
        source: "CLOUD_FALLBACK",
        subtotal: 2200,
        discount: 200,
        couponCode: "SAVE200",
        total: 2000,
        status: "pending",
        payment: { status: "paid", method: "card", providerOrderId: "order_2", providerPaymentId: "pay_2" },
        offlineSync: { status: "paid_sql_sync_pending" },
        items: [{ name: "Shirt", quantity: 2 }],
        createdAt: "2026-12-28T10:00:00.000Z",
      },
    ];

    const merged = mergeCustomerOnlineOrders(sqlOrders, cloudOrders);
    assert.equal(merged.length, 2);
    assert.deepEqual(merged.map((o) => o.orderNumber), ["ADS-1001", "ADS-1002"]);
  });

  it("builds chronological Customer 360 history, visits, fallback phone, and deduplicated addresses", () => {
    const customer = {
      _id: "677000000000000000000101",
      name: "Sample Customer",
      email: "sample@example.test",
      phone: "", // blank (e.g. Google OAuth)
      addresses: [],
      status: "active",
      authProvider: "google",
      createdAt: "2026-05-22T03:45:00.000Z",
    };

    const sqlOrders = [
      {
        _id: "677000000000000000001042",
        orderNumber: "ADS-1042",
        source: "SQL_LIVE",
        customerSnapshot: { name: "Sample Customer", email: "sample@example.test", phone: "+91 98401 11111" },
        shippingAddress: { fullName: "Sample Customer", phone: "+91 98401 11111", line1: "12 Main Rd", city: "Trichy", state: "TN", postalCode: "620001" },
        subtotal: 3198,
        discount: 200,
        couponCode: "WELCOME200",
        shippingFee: 0,
        total: 2998,
        status: "confirmed",
        payment: { status: "paid", method: "upi" },
        items: [{ name: "Shoe", quantity: 1 }, { name: "Shirt", quantity: 1 }],
        createdAt: "2026-12-30T13:15:00.000Z", // 2026-12-30 IST
      },
      {
        _id: "677000000000000000001043",
        orderNumber: "ADS-1043",
        source: "SQL_LIVE",
        customerSnapshot: { name: "Sample Customer", email: "sample@example.test", phone: "+91 98401 11111" },
        shippingAddress: { fullName: "Sample Customer", phone: "+91 98401 11111", line1: "12 Main Rd", city: "Trichy", state: "TN", postalCode: "620001" },
        subtotal: 1000,
        discount: 0,
        total: 1000,
        status: "cancelled", // excluded from spent/count
        payment: { status: "refunded", method: "upi" },
        items: [{ name: "Cap", quantity: 1 }],
        createdAt: "2026-12-25T10:00:00.000Z",
      },
    ];

    const linkedOfflineBills = [
      {
        id: "sigma-SIB-965",
        billNo: "SIB-965",
        channel: "offline",
        matchType: "auto_phone",
        date: "2026-12-30T16:51:00.000Z", // Same IST day as ADS-1042 -> 1 distinct visit!
        itemsCount: 3,
        subtotal: 4417,
        discounts: { total: 200 },
        netInvoiced: 4217,
        payments: { methods: [{ key: "cash", label: "Cash", amount: 2217 }, { key: "gpay", label: "GPay", amount: 2000 }] },
      },
    ];

    const c360 = buildCustomer360({ customer, sqlOrders, cloudOrders: [], linkedOfflineBills });
    assert.equal(c360.summary.ordersCount, 2); // ADS-1042 + SIB-965 (cancelled ADS-1043 excluded)
    assert.equal(c360.summary.onlineOrdersCount, 1);
    assert.equal(c360.summary.offlineBillsCount, 1);
    assert.equal(c360.summary.onlineSpent, 2998);
    assert.equal(c360.summary.offlineSpent, 4217);
    assert.equal(c360.summary.totalSpent, 7215);
    assert.equal(c360.summary.totalDiscounts, 400);
    assert.equal(c360.summary.averageOrderValue, 3607.5);
    assert.equal(c360.summary.visitsCount, 1); // Both purchases occurred on 2026-12-30 IST
    assert.equal(c360.summary.isRepeatCustomer, true);
    assert.equal(c360.customer.phone, "+91 98401 11111");
    assert.equal(c360.customer.phoneSource, "order:ADS-1042");
    assert.equal(c360.customer.addresses.length, 1); // deduplicated
    assert.deepEqual(c360.history.map((h) => h.ref), ["SIB-965", "ADS-1042", "ADS-1043"]);
    assert.equal(c360.timeline[c360.timeline.length - 1].type, "joined");
  });
});

describe("Phase 2C gap protections (cross-account phone guard, list summary & lazy detail)", () => {
  it("blocks auto-linking when two MongoDB Customer accounts share a normalized phone (Gap 4)", () => {
    const map = buildCustomerPhoneOwnershipMap([
      { _id: "677000000000000000000201", phone: "+91 98401 11111", orderPhones: [] },
      { _id: "677000000000000000000202", phone: "098401-11111", orderPhones: ["9840122222"] },
      // Third customer signed up via Google (blank profile phone) but used 9840122222 at cloud checkout
      { _id: "677000000000000000000203", phone: "", orderPhones: ["+91-9840122222", "1234567890"] },
      // Fourth customer owns a unique phone
      { _id: "677000000000000000000204", phone: "9840144444", orderPhones: [] },
    ]);

    // Shared across 201 and 202 (different formatting) -> blocked for BOTH
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000201", ["+91 98401 11111"], map), {
      uniquePhones: [],
      sharedPhones: ["9840111111"],
    });
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000202", ["9840111111", "9840122222"], map), {
      uniquePhones: [],
      sharedPhones: ["9840111111", "9840122222"],
    });
    // Shared across 202 (order phone) and 203 (Google signup checkout phone) -> blocked for 203 too
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000203", ["9840122222"], map), {
      uniquePhones: [],
      sharedPhones: ["9840122222"],
    });
    // Unique owner with uppercase ID -> allowed
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000204".toUpperCase(), ["098401 44444"], map), {
      uniquePhones: ["9840144444"],
      sharedPhones: [],
    });
  });

  it("combines SQL online, unsynced cloud fallback, and Sigma offline summaries accurately without double-counting (Gap 3)", () => {
    const baseCustomer = { _id: "c1", name: "Sample", email: "s@example.test", status: "active" };
    const sqlSummary = {
      ordersCount: 1,
      totalSpent: 1500,
      firstOrderAt: "2026-12-10T10:00:00.000Z",
      lastOrderAt: "2026-12-10T10:00:00.000Z",
      notes: "VIP",
    };
    const cloudDocs = [
      // Synced -> MUST NOT double-count
      { total: 1500, status: "confirmed", payment: { status: "paid" }, offlineSync: { status: "synced_to_sql" }, createdAt: "2026-12-10T10:00:00.000Z" },
      // Cancelled -> MUST NOT count
      { total: 999, status: "cancelled", payment: { status: "refunded" }, offlineSync: { status: "paid_sql_sync_pending" }, createdAt: "2026-12-15T10:00:00.000Z" },
      // Unsynced paid -> count once
      { total: 500, status: "pending", payment: { status: "paid" }, offlineSync: { status: "paid_sql_sync_pending" }, createdAt: "2026-12-20T10:00:00.000Z" },
    ];
    const sigmaSummary = {
      billsCount: 2,
      spent: 2500.5,
      firstBillAt: "2026-12-01T10:00:00.000Z",
      lastBillAt: "2026-12-30T10:00:00.000Z",
    };

    const combined = combineCustomerListRow({ customer: baseCustomer, sqlSummary, cloudDocs, sigmaSummary });
    assert.equal(combined.onlineOrdersCount, 2);
    assert.equal(combined.onlineSpent, 2000);
    assert.equal(combined.offlineBillsCount, 2);
    assert.equal(combined.offlineSpent, 2500.5);
    assert.equal(combined.ordersCount, 4);
    assert.equal(combined.totalSpent, 4500.5);
    assert.equal(combined.averageOrderValue, 1125.13);
    assert.equal(combined.firstOrderAt, "2026-12-01T10:00:00.000Z");
    assert.equal(combined.lastOrderAt.toISOString(), "2026-12-30T10:00:00.000Z");
    assert.equal(combined.isRepeatCustomer, true);

    // Graceful Sigma-down fallback (sigmaSummary = null) preserves online counts
    const fallback = combineCustomerListRow({ customer: baseCustomer, sqlSummary, cloudDocs, sigmaSummary: null });
    assert.equal(fallback.offlineBillsCount, 0);
    assert.equal(fallback.offlineSpent, 0);
    assert.equal(fallback.ordersCount, 2);
    assert.equal(fallback.totalSpent, 2000);

    // Offline-only repeat customer
    const offlineOnly = combineCustomerListRow({ customer: baseCustomer, sqlSummary: null, cloudDocs: [], sigmaSummary });
    assert.equal(offlineOnly.ordersCount, 2);
    assert.equal(offlineOnly.isRepeatCustomer, true);
  });

  it("verifies CustomerDetail.jsx lazy-fetches itemized offline bills only when items is empty (Gap 2)", () => {
    const filePath = path.resolve(
      process.cwd(),
      "..",
      "storefront-audit-fix",
      "client",
      "src",
      "pages",
      "CustomerDetail.jsx",
    );
    const source = fs.readFileSync(filePath, "utf8");
    assert.match(source, /selectedEntry\.channel === "offline"/);
    assert.match(source, /!Array\.isArray\(selectedEntry\.raw\?\.items\) \|\| selectedEntry\.raw\.items\.length === 0/);
    assert.match(source, /\/sigma\/bills\/\$\{encodeURIComponent\(selectedEntry\.ref\)\}/);
    assert.match(source, /offlineDetailResponse\?\.bill\?\.billNo === selectedEntry\?\.ref/);
    assert.match(source, /<BillDetailPanel[\s\S]*?loading=\{panelLoading\}[\s\S]*?error=\{panelError\}[\s\S]*?onRetry=\{panelRetry\}/);
    assert.match(source, /<BillDetailContent[\s\S]*?loading=\{panelLoading\}[\s\S]*?error=\{panelError\}[\s\S]*?onRetry=\{panelRetry\}/);
  });

  it("blocks auto-linking for blank-profile Google users sharing a phone solely inside Commerce SQL orders", async () => {
    const calls = [];
    const fakeDriver = {
      Char: (n) => `Char(${n})`,
      Request: class {
        constructor() { this.inputs = {}; }
        input(name, type, value) { this.inputs[name] = { type, value }; return this; }
        async query(statement) {
          calls.push({ statement, inputs: this.inputs });
          return {
            recordset: [
              { CustomerId: "677000000000000000000301", CustomerPhone: "+91 98401 77777", ShippingPhone: null },
              { CustomerId: "677000000000000000000302", CustomerPhone: "", ShippingPhone: "098401-77777" },
            ],
          };
        }
      },
    };
    const repos = createCommerceRepositories({ getPool: async () => ({}), driver: fakeDriver });
    const rows = await repos.orders.findCustomerPhonesByNormalizedPhones(["+91 98401 77777", "1234567890", ""]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].inputs.p0.value, "9840177777");
    assert.equal(calls[0].inputs.p1, undefined); // dummy phone rejected before SQL
    assert.match(calls[0].statement, /FROM dbo\.Orders/);
    assert.doesNotMatch(calls[0].statement, /Trans_Inventory_Finance|AD_STYLES2026/);

    const ownership = buildCustomerPhoneOwnershipMap(rows.map((r) => ({
      _id: r.customerId,
      phone: "",
      orderPhones: [r.customerPhone, r.shippingPhone].filter(Boolean),
    })));
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000301", ["9840177777"], ownership), {
      uniquePhones: [],
      sharedPhones: ["9840177777"],
    });
    assert.deepEqual(filterUniquelyOwnedPhones("677000000000000000000302", ["9840177777"], ownership), {
      uniquePhones: [],
      sharedPhones: ["9840177777"],
    });

    // Fail-closed guard in routes/customers.js
    const routeSrc = fs.readFileSync(path.resolve(process.cwd(), "server", "src", "routes", "customers.js"), "utf8");
    assert.match(routeSrc, /findOrderCustomerPhonesByNormalizedPhones/);
    assert.match(routeSrc, /return null;/);
    assert.match(routeSrc, /if \(phoneOwnership\)/);
  });
});
