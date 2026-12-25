import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listMergedAdminOrders } from "../server/src/services/onlineOrdersAggregator.js";

function sqlOrder(n, minutesAgo) {
  return {
    _id: String(n).padStart(24, "0"),
    orderNumber: `ADS-${String(n).padStart(6, "0")}`,
    total: 1000 + n,
    status: "confirmed",
    payment: { status: "paid", providerOrderId: `order_sql_${n}`, providerPaymentId: `pay_sql_${n}` },
    createdAt: new Date(Date.UTC(2026, 11, 25, 12, 0, 0) - minutesAgo * 60_000).toISOString(),
  };
}

function cloudOrder(n, minutesAgo, { syncStatus = "paid_sql_sync_pending", sqlOrderId = "", providerOrderId = `order_cloud_${n}` } = {}) {
  return {
    _id: `f${String(n).padStart(23, "0")}`,
    orderNumber: `ADS-C-${String(n).padStart(6, "0")}`,
    source: "CLOUD_FALLBACK",
    total: 2000 + n,
    status: "confirmed",
    payment: { status: "paid", providerOrderId, providerPaymentId: `pay_cloud_${n}` },
    offlineSync: { status: syncStatus, sqlOrderId },
    createdAt: new Date(Date.UTC(2026, 11, 25, 12, 0, 0) - minutesAgo * 60_000).toISOString(),
  };
}

describe("onlineOrdersAggregator pagination (zero duplicates, zero missing orders)", () => {
  it("merges SQL + unsynced cloud across pages 1, 2, 3 with exact order and zero duplicates", async () => {
    const allSql = [sqlOrder(1, 5), sqlOrder(2, 15), sqlOrder(3, 25), sqlOrder(4, 35)];
    const allCloud = [
      cloudOrder(10, 10), // between sql1 and sql2
      cloudOrder(11, 20), // between sql2 and sql3
      cloudOrder(12, 15, { syncStatus: "synced_to_sql", sqlOrderId: allSql[1]._id, providerOrderId: allSql[1].payment.providerOrderId }), // already synced!
    ];
    const limit = 2;

    const p1 = await listMergedAdminOrders({
      sqlResult: { items: allSql.slice(0, 2), total: 4, page: 1, limit, statusCounts: { confirmed: 4 } },
      sqlAllRows: allSql.slice(0, 2),
      cloudDocs: allCloud,
      sort: "newest",
      page: 1,
      limit,
    });
    const p2 = await listMergedAdminOrders({
      sqlResult: { items: allSql.slice(2, 4), total: 4, page: 2, limit, statusCounts: { confirmed: 4 } },
      sqlAllRows: allSql.slice(0, 4),
      cloudDocs: allCloud,
      sort: "newest",
      page: 2,
      limit,
    });
    const p3 = await listMergedAdminOrders({
      sqlResult: { items: [], total: 4, page: 3, limit, statusCounts: { confirmed: 4 } },
      sqlAllRows: allSql,
      cloudDocs: allCloud,
      sort: "newest",
      page: 3,
      limit,
    });

    const combinedNumbers = [...p1.items, ...p2.items, ...p3.items].map((o) => o.orderNumber);
    assert.equal(p1.total, 6);
    assert.equal(p2.total, 6);
    assert.equal(p3.total, 6);
    assert.equal(p1.pages, 3);
    assert.deepEqual(combinedNumbers, [
      "ADS-000001",
      "ADS-C-000010",
      "ADS-000002",
      "ADS-C-000011",
      "ADS-000003",
      "ADS-000004",
    ]);
    assert.equal(new Set(combinedNumbers).size, 6, "Zero duplicate orders across all pages");
    assert.equal(p1.cloudPendingCount, 2);
  });

  it("fast-paths cleanly when zero unsynced cloud orders exist", async () => {
    const allSql = [sqlOrder(1, 5), sqlOrder(2, 15)];
    const res = await listMergedAdminOrders({
      sqlResult: { items: allSql, total: 2, page: 1, limit: 15, statusCounts: { confirmed: 2 } },
      cloudDocs: [cloudOrder(99, 5, { syncStatus: "synced_to_sql", providerOrderId: allSql[0].payment.providerOrderId })],
      sort: "newest",
      page: 1,
      limit: 15,
    });
    assert.equal(res.total, 2);
    assert.equal(res.items.length, 2);
    assert.equal(res.cloudPendingCount, 0);
  });

  it("does not repeat page-1 cloud orders on page 2 even if caller omits sqlAllRows", async () => {
    const res = await listMergedAdminOrders({
      sqlResult: { items: [sqlOrder(3, 25), sqlOrder(4, 35)], total: 4, page: 2, limit: 2, statusCounts: { confirmed: 4 } },
      cloudDocs: [cloudOrder(10, 10)],
      sort: "newest",
      page: 2,
      limit: 2,
    });
    assert.deepEqual(res.items.map((o) => o.orderNumber), ["ADS-000003", "ADS-000004"]);
  });

  it("paginates cloud-only mode cleanly when SQL is offline", async () => {
    const docs = [cloudOrder(1, 1), cloudOrder(2, 2), cloudOrder(3, 3)];
    const p1 = await listMergedAdminOrders({ sqlResult: null, cloudDocs: docs, sort: "newest", page: 1, limit: 2 });
    const p2 = await listMergedAdminOrders({ sqlResult: null, cloudDocs: docs, sort: "newest", page: 2, limit: 2 });
    assert.deepEqual([...p1.items, ...p2.items].map((o) => o.orderNumber), ["ADS-C-000001", "ADS-C-000002", "ADS-C-000003"]);
    assert.equal(p1.total, 3);
    assert.equal(p1.pages, 2);
  });
});
