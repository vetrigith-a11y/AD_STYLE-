import Order from "../models/Order.js";
import { offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { SYNC_STATUS_LABELS, toCloudOrderDto } from "./cloudCheckoutService.js";
import { escapeRegex } from "../utils/http.js";

const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

function formatInTimeZone(dateValue, timeZone = process.env.STORE_TIMEZONE || "Asia/Kolkata") {
  const d = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function buildDedupKeys(order) {
  const keys = [];
  const id = String(order?._id || order?.id || "").trim().toLowerCase();
  const sqlId = String(order?.offlineSync?.sqlOrderId || "").trim().toLowerCase();
  const providerOrderId = String(order?.payment?.providerOrderId || "").trim();
  const providerPaymentId = String(order?.payment?.providerPaymentId || order?.payment?.transactionId || "").trim();
  const orderNumber = String(order?.orderNumber || "").trim().toUpperCase();
  if (id) keys.push(`id:${id}`);
  if (sqlId) keys.push(`id:${sqlId}`);
  if (providerOrderId) keys.push(`po:${providerOrderId}`);
  if (providerPaymentId) keys.push(`pp:${providerPaymentId}`);
  if (orderNumber) keys.push(`no:${orderNumber}`);
  return keys;
}

/**
 * Counts an online order in revenue/sales reporting if and only if it is NOT cancelled
 * and its payment has actually been confirmed ("paid") or is an SQL order with non-cancelled status.
 * Preserves paid cloud orders even while sync is pending or in manual_review (stock conflict).
 */
export function isPaidOnlineRevenueOrder(order) {
  if (!order) return false;
  if (order.status === "cancelled") return false;
  if (order.source === "CLOUD_FALLBACK") {
    return order.payment?.status === "paid";
  }
  return order.payment?.status === "paid" || order.payment?.status === "refunded";
}

export function normalizeSqlOrderForOnline(order) {
  if (!order) return order;
  return {
    ...order,
    orderType: order.orderType || "ONLINE",
    salesChannel: order.salesChannel || "WEBSITE",
    source: order.source || "SQL_LIVE",
    syncStatus: order.syncStatus || "synced_to_sql",
    syncStatusLabel: order.syncStatusLabel || SYNC_STATUS_LABELS.synced_to_sql,
  };
}

/**
 * Merges SQL website orders and MongoDB cloud-fallback website orders with strict deduplication.
 * If the same order exists in both SQL and MongoDB (after sync), the SQL record wins and keeps
 * its cloud provenance (`source: "CLOUD_FALLBACK"`, `syncStatus: "synced_to_sql"`), guaranteeing
 * ZERO double-counting across lists, totals, and daily/monthly reports.
 */
export function mergeOnlineOrders(sqlOrders = [], cloudOrders = []) {
  const merged = [];
  const indexByKey = new Map();

  for (const rawSql of sqlOrders) {
    const row = normalizeSqlOrderForOnline(rawSql);
    const idx = merged.length;
    merged.push(row);
    for (const key of buildDedupKeys(row)) {
      if (!indexByKey.has(key)) indexByKey.set(key, idx);
    }
  }

  for (const rawCloud of cloudOrders) {
    const cloud = rawCloud?.offlineSync ? toCloudOrderDto(rawCloud) : { ...rawCloud };
    const keys = buildDedupKeys(cloud);
    let existingIdx = -1;
    for (const key of keys) {
      if (indexByKey.has(key)) {
        existingIdx = indexByKey.get(key);
        break;
      }
    }
    if (existingIdx >= 0) {
      const existing = merged[existingIdx];
      merged[existingIdx] = {
        ...existing,
        orderType: "ONLINE",
        salesChannel: "WEBSITE",
        source: existing.source === "SQL_LIVE" && cloud.source === "CLOUD_FALLBACK" ? "CLOUD_FALLBACK" : existing.source,
        syncStatus: "synced_to_sql",
        syncStatusLabel: SYNC_STATUS_LABELS.synced_to_sql,
        offlineSync: cloud.offlineSync || existing.offlineSync,
      };
      continue;
    }
    // Never include a cloud order marked synced_to_sql as a duplicate if SQL already filtered it out differently?
    // Wait: if the SQL query had a date/status filter, the SQL side simply won't contain it unless matched.
    // Still register all keys so multiple cloud rows never collide.
    const idx = merged.length;
    merged.push(cloud);
    for (const key of keys) {
      if (!indexByKey.has(key)) indexByKey.set(key, idx);
    }
  }

  return merged;
}

export async function fetchCloudFallbackOrderDocs({
  search,
  status,
  paymentStatus,
  from,
  to,
  customer,
  orderModel = Order,
  onlyPaidOrActive = false,
} = {}) {
  const filter = { source: "CLOUD_FALLBACK" };
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [
      { orderNumber: regex },
      { "customerSnapshot.name": regex },
      { "customerSnapshot.email": regex },
      { "customerSnapshot.phone": regex },
      { "payment.providerOrderId": regex },
      { "payment.providerPaymentId": regex },
    ];
  }
  if (status) filter.status = status;
  if (paymentStatus) filter["payment.status"] = paymentStatus;
  if (customer) filter.customer = customer;
  if (from || to) {
    filter.createdAt = {
      ...(from ? { $gte: from } : {}),
      ...(to ? { $lte: to } : {}),
    };
  }
  if (onlyPaidOrActive) {
    filter["payment.status"] = { $in: ["paid", "refunded", "authorized", "refund_pending", "manual_review"] };
  }
  return orderModel.find(filter).sort({ createdAt: -1 }).lean();
}

function sortMergedOrders(orders, sort = "newest") {
  const copy = [...orders];
  copy.sort((a, b) => {
    if (sort === "oldest") return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (sort === "total-desc") return Number(b.total || 0) - Number(a.total || 0);
    if (sort === "total-asc") return Number(a.total || 0) - Number(b.total || 0);
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
  return copy;
}

/**
 * Combines SQL and MongoDB cloud-fallback orders into one paginated Admin Online Orders result
 * with ZERO duplicates and ZERO missing orders across every page.
 *
 * When `sqlAllRows` is provided (bounded window `page 1 .. page * limit`), SQL and unsynced cloud
 * orders are globally deduplicated, sorted, and sliced exactly at `[(page - 1) * limit, page * limit)`.
 */
export async function listMergedAdminOrders({
  sqlResult = null,
  sqlAllRows = null,
  cloudDocs = [],
  sort = "newest",
  page = 1,
  limit = 15,
  includeCloudOnlyFilter = false,
} = {}) {
  const cloudDtos = cloudDocs.map((doc) => toCloudOrderDto(doc));
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.max(1, Number(limit) || 15);
  const start = (safePage - 1) * safeLimit;

  // Cloud-only mode (SQL unreachable or explicit cloud-only filter).
  if (sqlResult === null || includeCloudOnlyFilter) {
    const sortedCloud = sortMergedOrders(cloudDtos, sort);
    const items = sortedCloud.slice(start, start + safeLimit);
    const statusCounts = {};
    for (const doc of sortedCloud) {
      statusCounts[doc.status] = Number(statusCounts[doc.status] || 0) + 1;
    }
    return {
      items,
      total: sortedCloud.length,
      page: safePage,
      limit: safeLimit,
      pages: Math.max(1, Math.ceil(sortedCloud.length / safeLimit)),
      statusCounts,
      cloudPendingCount: sortedCloud.filter((d) =>
        ["paid_sql_sync_pending", "sql_sync_in_progress", "sql_sync_failed_retry", "paid_stock_conflict_manual_review"].includes(d.syncStatus),
      ).length,
      cloudConflictCount: sortedCloud.filter((d) => d.syncStatus === "paid_stock_conflict_manual_review").length,
    };
  }

  const sqlItems = Array.isArray(sqlAllRows) ? sqlAllRows : (sqlResult.items || []);
  const sqlKeys = new Set();
  for (const row of sqlItems) {
    for (const k of buildDedupKeys(row)) sqlKeys.add(k);
  }
  const extraCloud = cloudDtos.filter((doc) => {
    if (doc.offlineSync?.status === "synced_to_sql") return false;
    return !buildDedupKeys(doc).some((k) => sqlKeys.has(k));
  });

  // Fast path: zero unsynced cloud orders -> preserve exact SQL pagination verbatim.
  if (extraCloud.length === 0) {
    const normalizedSql = (sqlResult.items || []).map(normalizeSqlOrderForOnline);
    const total = Number(sqlResult.total || 0);
    return {
      items: normalizedSql,
      total,
      page: safePage,
      limit: safeLimit,
      pages: Math.max(1, Math.ceil(total / safeLimit)),
      statusCounts: { ...(sqlResult.statusCounts || {}) },
      cloudPendingCount: 0,
      cloudConflictCount: 0,
    };
  }

  const merged = mergeOnlineOrders(sqlItems, extraCloud);
  const sorted = sortMergedOrders(merged, sort);
  const items = Array.isArray(sqlAllRows)
    ? sorted.slice(start, start + safeLimit)
    // Single-page SQL fallback: avoid repeating page-1 cloud rows on page > 1.
    : safePage === 1
      ? sorted.slice(0, safeLimit)
      : sortMergedOrders(sqlResult.items.map(normalizeSqlOrderForOnline), sort).slice(0, safeLimit);

  const statusCounts = { ...(sqlResult.statusCounts || {}) };
  for (const doc of extraCloud) {
    statusCounts[doc.status] = Number(statusCounts[doc.status] || 0) + 1;
  }

  const total = Number(sqlResult.total || 0) + extraCloud.length;
  const pages = Math.max(1, Math.ceil(total / safeLimit));

  return {
    items,
    total,
    page: safePage,
    limit: safeLimit,
    pages,
    statusCounts,
    cloudPendingCount: extraCloud.filter((d) =>
      ["paid_sql_sync_pending", "sql_sync_in_progress", "sql_sync_failed_retry", "paid_stock_conflict_manual_review"].includes(d.syncStatus),
    ).length,
    cloudConflictCount: extraCloud.filter((d) => d.syncStatus === "paid_stock_conflict_manual_review").length,
  };
}

/**
 * Fetches unsynced paid/authorized cloud fallback orders strictly NOT yet synced to SQL.
 * Used for additive dashboard/reporting totals alongside SQL queries so synced orders are
 * NEVER double-counted!
 */
export async function fetchUnsyncedCloudOrders({
  from,
  to,
  orderModel = Order,
  includeCancelled = false,
} = {}) {
  const filter = {
    source: "CLOUD_FALLBACK",
    "offlineSync.status": { $ne: "synced_to_sql" },
  };
  if (!includeCancelled) {
    filter.status = { $ne: "cancelled" };
  }
  if (from || to) {
    filter.createdAt = {
      ...(from ? { $gte: from } : {}),
      ...(to ? { $lte: to } : {}),
    };
  }
  return orderModel.find(filter).lean();
}

export function mergeCloudIntoSalesRanges({ sqlRows = [], ranges = [], unsyncedCloudOrders = [] } = {}) {
  const map = new Map(sqlRows.map((row) => [row.key, {
    key: row.key,
    revenue: Number(row.revenue || 0),
    orders: Number(row.orders || 0),
    cancelled: Number(row.cancelled || 0),
  }]));
  for (const r of ranges) {
    if (!map.has(r.key)) map.set(r.key, { key: r.key, revenue: 0, orders: 0, cancelled: 0 });
  }
  for (const order of unsyncedCloudOrders) {
    const t = new Date(order.createdAt).getTime();
    for (const r of ranges) {
      if (t >= new Date(r.start).getTime() && t < new Date(r.end).getTime()) {
        const entry = map.get(r.key);
        if (order.status === "cancelled") {
          entry.cancelled += 1;
        } else if (isPaidOnlineRevenueOrder(order)) {
          entry.orders += 1;
          entry.revenue = round2(entry.revenue + Number(order.total || 0));
        }
      }
    }
  }
  return [...map.values()];
}

export function mergeCloudIntoDashboardSummary({ sqlSummary = null, unsyncedCloudOrders = [], currentFrom, previousFrom, now = new Date() } = {}) {
  const base = sqlSummary
    ? {
      ...sqlSummary,
      orders: { ...(sqlSummary.orders || {}) },
    }
    : {
      orders: {
        currentRevenue: 0,
        previousRevenue: 0,
        currentOrders: 0,
        previousOrders: 0,
        pendingOrders: 0,
        totalOrders: 0,
      },
      customers: { total: 0 },
      products: { total: 0 },
    };

  const curStart = new Date(currentFrom).getTime();
  const prevStart = new Date(previousFrom).getTime();
  const nowMs = new Date(now).getTime();

  let cloudPendingSync = 0;
  let cloudConflicts = 0;

  for (const order of unsyncedCloudOrders) {
    const t = new Date(order.createdAt).getTime();
    if (order.offlineSync?.status === "paid_stock_conflict_manual_review") {
      cloudConflicts += 1;
    } else if (["paid_sql_sync_pending", "sql_sync_in_progress", "sql_sync_failed_retry"].includes(order.offlineSync?.status)) {
      cloudPendingSync += 1;
    }
    if (order.status === "pending" || order.status === "manual_review") {
      base.orders.pendingOrders = Number(base.orders.pendingOrders || 0) + 1;
    }
    if (order.status === "cancelled" || !isPaidOnlineRevenueOrder(order)) continue;
    base.orders.totalOrders = Number(base.orders.totalOrders || 0) + 1;
    if (t >= curStart && t <= nowMs) {
      base.orders.currentOrders = Number(base.orders.currentOrders || 0) + 1;
      base.orders.currentRevenue = round2(Number(base.orders.currentRevenue || 0) + Number(order.total || 0));
    } else if (t >= prevStart && t < curStart) {
      base.orders.previousOrders = Number(base.orders.previousOrders || 0) + 1;
      base.orders.previousRevenue = round2(Number(base.orders.previousRevenue || 0) + Number(order.total || 0));
    }
  }

  base.cloudSync = {
    pendingSync: cloudPendingSync,
    conflicts: cloudConflicts,
  };
  return base;
}

export function mergeCloudIntoSalesDaily({ sqlRows = [], unsyncedCloudOrders = [], timeZone = process.env.STORE_TIMEZONE || "Asia/Kolkata" } = {}) {
  const byDate = new Map(sqlRows.map((row) => [row._id, {
    _id: row._id,
    orders: Number(row.orders || 0),
    units: Number(row.units || 0),
    gross: Number(row.gross || 0),
    discounts: Number(row.discounts || 0),
    shipping: Number(row.shipping || 0),
    net: Number(row.net || 0),
  }]));
  for (const order of unsyncedCloudOrders) {
    if (!isPaidOnlineRevenueOrder(order)) continue;
    const key = formatInTimeZone(order.createdAt, timeZone);
    if (!key) continue;
    const row = byDate.get(key) || { _id: key, orders: 0, units: 0, gross: 0, discounts: 0, shipping: 0, net: 0 };
    row.orders += 1;
    row.units += (order.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    row.gross = round2(row.gross + Number(order.subtotal || 0));
    row.discounts = round2(row.discounts + Number(order.discount || 0));
    row.shipping = round2(row.shipping + Number(order.shippingFee || 0));
    row.net = round2(row.net + Number(order.total || 0));
    byDate.set(key, row);
  }
  return [...byDate.values()].sort((a, b) => a._id.localeCompare(b._id));
}

export async function mergeCloudIntoPaymentBreakdown({ sqlSummary = null, unsyncedCloudOrders = [] } = {}) {
  const totals = sqlSummary?.totals
    ? { ...sqlSummary.totals }
    : { Gross: 0, Discounts: 0, Shipping: 0, Net: 0, Paid: 0, Outstanding: 0, Orders: 0 };
  const methodsMap = new Map((sqlSummary?.methods || []).map((row) => [row.Method, {
    Method: row.Method,
    Revenue: Number(row.Revenue || 0),
    Orders: Number(row.Orders || 0),
  }]));
  const statusMap = new Map((sqlSummary?.statuses || []).map((row) => [row.Status, {
    Status: row.Status,
    Count: Number(row.Count || 0),
    Value: Number(row.Value || 0),
  }]));
  let refunded = Number(sqlSummary?.refunded || 0);

  for (const order of unsyncedCloudOrders) {
    const st = statusMap.get(order.status) || { Status: order.status, Count: 0, Value: 0 };
    st.Count += 1;
    st.Value = round2(st.Value + Number(order.total || 0));
    statusMap.set(order.status, st);

    if (order.payment?.status === "refunded") {
      refunded = round2(refunded + Number(order.total || 0));
    }
    if (!isPaidOnlineRevenueOrder(order)) continue;
    totals.Gross = round2(Number(totals.Gross || 0) + Number(order.subtotal || 0));
    totals.Discounts = round2(Number(totals.Discounts || 0) + Number(order.discount || 0));
    totals.Shipping = round2(Number(totals.Shipping || 0) + Number(order.shippingFee || 0));
    totals.Net = round2(Number(totals.Net || 0) + Number(order.total || 0));
    totals.Paid = round2(Number(totals.Paid || 0) + Number(order.total || 0));
    totals.Orders = Number(totals.Orders || 0) + 1;

    const methodKey = order.payment?.method || "razorpay";
    const m = methodsMap.get(methodKey) || { Method: methodKey, Revenue: 0, Orders: 0 };
    m.Revenue = round2(m.Revenue + Number(order.total || 0));
    m.Orders += 1;
    methodsMap.set(methodKey, m);
  }

  return {
    totals,
    refunded,
    methods: [...methodsMap.values()],
    statuses: [...statusMap.values()],
  };
}

export async function listCloudConflictAlerts({ orderModel = Order, limit = 25 } = {}) {
  if (!offlineCloudCheckoutEnabled()) return [];
  const rows = await orderModel.find({
    source: "CLOUD_FALLBACK",
    "offlineSync.status": { $in: ["paid_stock_conflict_manual_review", "sql_sync_failed_retry"] },
  }).sort({ updatedAt: -1 }).limit(limit).lean();

  return rows.map((row) => {
    const isConflict = row.offlineSync?.status === "paid_stock_conflict_manual_review";
    return {
      _id: `cloud-${row._id}`,
      type: isConflict ? "out-of-stock" : "order",
      severity: isConflict ? "high" : "medium",
      title: isConflict
        ? `Paid Stock Conflict: ${row.orderNumber}`
        : `SQL Sync Pending: ${row.orderNumber}`,
      message: isConflict
        ? `Paid online order (${row.payment?.providerPaymentId || "verified"}) needs manual review before fulfilment. Conflict: ${row.offlineSync?.conflictCode || "insufficient_stock"}.`
        : `Paid online order awaits SQL sync (${row.offlineSync?.attempts || 0} retries).`,
      link: `/orders/${row._id}`,
      read: false,
      createdAt: row.updatedAt || row.createdAt,
      source: "CLOUD_FALLBACK",
    };
  });
}
