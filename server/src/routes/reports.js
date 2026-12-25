import { Router } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import { StockMovement } from "../models/misc.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import { asyncHandler, HttpError, parseDate } from "../utils/http.js";
import { variantRows } from "./inventory.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { isCommerceSqlUnavailable, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import {
  fetchCloudFallbackOrderDocs,
  fetchUnsyncedCloudOrders,
  mergeCloudIntoSalesDaily,
  mergeOnlineOrders,
} from "../services/onlineOrdersAggregator.js";
import { requireCommerceSqlOrOfflineCloud } from "../middleware/requireCommerceSql.js";

const router = Router();
router.use(requireCommerceSqlOrOfflineCloud);

/** RFC 4180 CSV with formula-injection protection for spreadsheet apps. */
function toCsv(headers, rows) {
  const cell = (value) => {
    let text = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
    if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers.map((header) => cell(header.label)), ...rows.map((row) => headers.map((header) => cell(header.value(row))))].map((line) => line.join(",")).join("\r\n");
}

const REPORTS = {
  sales: {
    title: "Sales by day",
    async rows(range) {
      return Order.aggregate([
        { $match: { status: { $ne: "cancelled" }, ...range } },
        { $group: {
          _id: { $dateToString: { date: "$createdAt", format: "%Y-%m-%d", timezone: process.env.STORE_TIMEZONE || "Asia/Kolkata" } },
          orders: { $sum: 1 },
          units: { $sum: { $sum: "$items.quantity" } },
          gross: { $sum: "$subtotal" },
          discounts: { $sum: "$discount" },
          shipping: { $sum: "$shippingFee" },
          net: { $sum: "$total" },
        } },
        { $sort: { _id: 1 } },
      ]);
    },
    headers: [
      { label: "Date", value: (row) => row._id },
      { label: "Orders", value: (row) => row.orders },
      { label: "Units", value: (row) => row.units },
      { label: "Gross (INR)", value: (row) => row.gross },
      { label: "Discounts (INR)", value: (row) => row.discounts },
      { label: "Shipping (INR)", value: (row) => row.shipping },
      { label: "Net (INR)", value: (row) => row.net },
    ],
  },
  orders: {
    title: "Orders",
    rows: (range) => Order.find(range).sort({ createdAt: -1 }).lean(),
    headers: [
      { label: "Order", value: (order) => order.orderNumber },
      { label: "Channel", value: (order) => order.orderType || "ONLINE" },
      { label: "Source", value: (order) => order.source || "SQL_LIVE" },
      { label: "Sync status", value: (order) => order.syncStatusLabel || "Synced to SQL" },
      { label: "Date", value: (order) => order.createdAt },
      { label: "Customer", value: (order) => order.customerSnapshot.name },
      { label: "Email", value: (order) => order.customerSnapshot.email },
      { label: "Items", value: (order) => order.items.map((item) => `${item.name} (${item.colorName}/${item.size}) x${item.quantity}`).join("; ") },
      { label: "Subtotal", value: (order) => order.subtotal },
      { label: "Discount", value: (order) => order.discount },
      { label: "Coupon", value: (order) => order.couponCode },
      { label: "Shipping", value: (order) => order.shippingFee },
      { label: "Total", value: (order) => order.total },
      { label: "Payment method", value: (order) => order.payment.method },
      { label: "Payment status", value: (order) => order.payment.status },
      { label: "Status", value: (order) => order.status },
      { label: "City", value: (order) => order.shippingAddress?.city },
      { label: "Tracking", value: (order) => order.shipping?.trackingNumber },
    ],
  },
  products: {
    title: "Product performance",
    async rows(range) {
      const [products, sold] = await Promise.all([
        Product.find({}, { name: 1, sku: 1, category: 1, price: 1, status: 1, inventoryTracked: 1, variants: 1 }).sort({ name: 1 }).lean(),
        Order.aggregate([{ $match: { status: { $ne: "cancelled" }, ...range } }, { $unwind: "$items" }, { $group: { _id: "$items.product", units: { $sum: "$items.quantity" }, revenue: { $sum: "$items.lineTotal" } } }]),
      ]);
      const byId = Object.fromEntries(sold.map((row) => [String(row._id), row]));
      return products.map((product) => ({ ...product, units: byId[String(product._id)]?.units || 0, revenue: byId[String(product._id)]?.revenue || 0 }));
    },
    headers: [
      { label: "Product", value: (row) => row.name },
      { label: "SKU", value: (row) => row.sku },
      { label: "Category", value: (row) => row.category },
      { label: "Status", value: (row) => row.status || "published" },
      { label: "Price (INR)", value: (row) => row.price },
      { label: "Units sold", value: (row) => row.units },
      { label: "Revenue (INR)", value: (row) => row.revenue },
      { label: "Stock", value: (row) => (row.inventoryTracked ? row.variants.reduce((sum, variant) => sum + variant.stock, 0) : "not tracked") },
    ],
  },
  inventory: {
    title: "Inventory by variant",
    rows: () => Product.aggregate([...variantRows({}), { $sort: { productName: 1, colorName: 1, size: 1 } }]),
    headers: [
      { label: "Product", value: (row) => row.productName },
      { label: "Variant SKU", value: (row) => row.sku },
      { label: "Colour", value: (row) => row.colorName },
      { label: "Size", value: (row) => row.size },
      { label: "Stock", value: (row) => row.stock },
      { label: "Low-stock threshold", value: (row) => row.threshold },
      { label: "State", value: (row) => row.state },
    ],
  },
  "stock-movements": {
    title: "Stock movements",
    rows: (range) => StockMovement.find(range).sort({ createdAt: -1 }).lean(),
    headers: [
      { label: "Date", value: (row) => row.createdAt },
      { label: "Product", value: (row) => row.productName },
      { label: "Variant SKU", value: (row) => row.variantSku },
      { label: "Type", value: (row) => row.type },
      { label: "Change", value: (row) => row.delta },
      { label: "Before", value: (row) => row.before },
      { label: "After", value: (row) => row.after },
      { label: "Order", value: (row) => row.orderNumber },
      { label: "Reason", value: (row) => row.reason },
      { label: "By", value: (row) => row.by },
    ],
  },
  customers: {
    title: "Customers",
    rows: (range) => Customer.find(range).sort({ createdAt: -1 }).lean(),
    headers: [
      { label: "Name", value: (row) => row.name },
      { label: "Email", value: (row) => row.email },
      { label: "Phone", value: (row) => row.phone },
      { label: "Registered", value: (row) => row.createdAt },
      { label: "Orders", value: (row) => row.ordersCount },
      { label: "Total spent (INR)", value: (row) => row.totalSpent },
      { label: "Last order", value: (row) => row.lastOrderAt },
      { label: "Status", value: (row) => row.status },
    ],
  },
};

const query = z.object({ from: z.string().optional(), to: z.string().optional(), format: z.enum(["csv", "json"]).default("csv") }).passthrough();

async function sqlCustomerReportRows(range) {
  const projection = { name: 1, email: 1, phone: 1, status: 1, createdAt: 1 };
  const cursor = Customer.find(range, projection).sort({ createdAt: -1 }).lean().cursor({ batchSize: 100 });
  const rows = [];
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    const summaries = await customerCommerceSql.customerBusinessSummaries(batch.map((customer) => String(customer._id)));
    const summaryById = new Map(summaries.map((summary) => [summary.customerId, summary]));
    for (const customer of batch) {
      const summary = summaryById.get(String(customer._id).toLowerCase());
      rows.push({
        ...customer,
        ordersCount: summary?.ordersCount || 0,
        totalSpent: summary?.totalSpent || 0,
        lastOrderAt: summary?.lastOrderAt || null,
      });
    }
    batch = [];
  };
  try {
    for await (const customer of cursor) {
      batch.push(customer);
      if (batch.length === 100) await flush();
    }
    await flush();
  } finally {
    await cursor.close();
  }
  return rows;
}

async function sqlReportRows(type, reportRange, from, to) {
  const tz = process.env.STORE_TIMEZONE || "Asia/Kolkata";
  if (type === "sales") {
    let sqlRows = [];
    try {
      sqlRows = await customerCommerceSql.salesDailyReport({ from, to, timeZone: tz });
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
    }
    if (!offlineCloudCheckoutEnabled()) return sqlRows;
    const unsynced = await fetchUnsyncedCloudOrders({ from, to });
    return mergeCloudIntoSalesDaily({ sqlRows, unsyncedCloudOrders: unsynced, timeZone: tz });
  }
  if (type === "products") return customerCommerceSql.productPerformance({ from, to });
  if (type === "customers") return sqlCustomerReportRows(reportRange);
  if (type === "orders") {
    const sqlRows = [];
    try {
      for (let page = 1; ; page += 1) {
        const result = await customerCommerceSql.listAdminOrders({ from, to, page, limit: 100 });
        sqlRows.push(...result.items);
        if (page >= result.pages) break;
      }
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
    }
    if (!offlineCloudCheckoutEnabled()) return sqlRows;
    const cloudDocs = await fetchCloudFallbackOrderDocs({ from, to });
    return mergeOnlineOrders(sqlRows, cloudDocs);
  }
  if (type === "inventory") {
    const rows = [];
    for (let page = 1; ; page += 1) {
      const result = await customerCommerceSql.listInventory({ sort: "name", page, limit: 100 });
      rows.push(...result.items);
      if (page >= result.pages) break;
    }
    return rows;
  }
  if (type === "stock-movements") {
    const rows = [];
    for (let page = 1; ; page += 1) {
      const result = await customerCommerceSql.listInventoryHistory({ from, to, page, limit: 100 });
      rows.push(...result.items);
      if (page >= result.pages) break;
    }
    return rows;
  }
  throw new HttpError(503, `The ${type} SQL report is not implemented.`);
}

router.get("/", (_req, res) => {
  res.json({ reports: Object.entries(REPORTS).map(([key, report]) => ({ key, title: report.title })) });
});

router.get("/:type", validate(query, "query"), asyncHandler(async (req, res) => {
  const report = REPORTS[req.params.type];
  if (!report) return res.status(404).json({ error: "Unknown report." });
  const from = parseDate(req.q.from);
  const to = parseDate(req.q.to, true);
  const range = from || to ? { createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {};
  const rows = commerceSqlEnabled()
    ? await sqlReportRows(req.params.type, range, from, to)
    : offlineCloudCheckoutEnabled() && req.params.type === "sales"
      ? mergeCloudIntoSalesDaily({ sqlRows: [], unsyncedCloudOrders: await fetchUnsyncedCloudOrders({ from, to }), timeZone: process.env.STORE_TIMEZONE || "Asia/Kolkata" })
      : offlineCloudCheckoutEnabled() && req.params.type === "orders"
        ? mergeOnlineOrders([], await fetchCloudFallbackOrderDocs({ from, to }))
        : await report.rows(range);
  if (req.q.format === "json") {
    return res.json({ title: report.title, columns: report.headers.map((header) => header.label), rows: rows.slice(0, 500).map((row) => report.headers.map((header) => header.value(row))), total: rows.length });
  }
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="ad-style-${req.params.type}-${stamp}.csv"`);
  return res.send(`﻿${toCsv(report.headers, rows)}`);
}));

export default router;
