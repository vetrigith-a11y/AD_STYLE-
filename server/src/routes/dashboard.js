import { Router } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import Category from "../models/Category.js";
import Customer from "../models/Customer.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import { asyncHandler } from "../utils/http.js";
import { variantRows } from "./inventory.js";
import { Setting } from "../models/misc.js";
import * as sigma from "../services/sigma.js";

const router = Router();

export const TIMEZONE = process.env.STORE_TIMEZONE || "Asia/Kolkata";
const DAY = 86400000;
const live = { status: { $ne: "cancelled" } };

/** Percentage change, or null when there is no previous-period data to compare with. */
const change = (current, previous) => (previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null);

async function revenueBetween(from, to) {
  const [row] = await Order.aggregate([
    { $match: { ...live, createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: null, revenue: { $sum: "$total" }, orders: { $sum: 1 } } },
  ]);
  return row || { revenue: 0, orders: 0 };
}

router.get("/summary", asyncHandler(async (_req, res) => {
  const now = new Date();
  const d30 = new Date(now - 30 * DAY);
  const d60 = new Date(now - 60 * DAY);
  const [allTime, current, previous, ordersTotal, ordersCurrent, ordersPrevious, products, productsBefore, published, customers, customersBefore, pending, stockStates, hasOlderOrders] = await Promise.all([
    Order.aggregate([{ $match: live }, { $group: { _id: null, revenue: { $sum: "$total" } } }]),
    revenueBetween(d30, now),
    revenueBetween(d60, d30),
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: d30 } }),
    Order.countDocuments({ createdAt: { $gte: d60, $lt: d30 } }),
    Product.countDocuments(),
    Product.countDocuments({ createdAt: { $lt: d30 } }),
    Product.countDocuments({ status: { $ne: "draft" } }),
    Customer.countDocuments(),
    Customer.countDocuments({ createdAt: { $lt: d30 } }),
    Order.countDocuments({ status: "pending" }),
    Product.aggregate([...variantRows({}), { $group: { _id: "$state", n: { $sum: 1 } } }]),
    Order.exists({ createdAt: { $lt: d30 } }),
  ]);
  const states = Object.fromEntries(stockStates.map((entry) => [entry._id, entry.n]));
  res.json({
    period: "Last 30 days vs the 30 days before",
    revenue: { value: allTime[0]?.revenue || 0, last30: current.revenue, change: hasOlderOrders ? change(current.revenue, previous.revenue) : null },
    orders: { value: ordersTotal, last30: ordersCurrent, change: hasOlderOrders ? change(ordersCurrent, ordersPrevious) : null },
    products: { value: products, published, drafts: products - published, change: change(products, productsBefore) },
    customers: { value: customers, last30: customers - customersBefore, change: change(customers, customersBefore) },
    pendingOrders: { value: pending },
    lowStock: { value: (states.low || 0) + (states.out || 0), low: states.low || 0, out: states.out || 0 },
  });
}));

/* ----- Time series ----- */

const RANGES = {
  daily: { unit: "day", count: 14, format: "%Y-%m-%d" },
  weekly: { unit: "week", count: 12, format: "%Y-%m-%d" },
  monthly: { unit: "month", count: 12, format: "%Y-%m" },
  yearly: { unit: "year", count: 5, format: "%Y" },
};

/** Calendar parts of "now" in the store's timezone. */
function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

const iso = (date) => date.toISOString().slice(0, 10);
const monthShort = (date) => date.toLocaleString("en-IN", { month: "short", timeZone: "UTC" });

/** Bucket keys (matching $dateToString output) and display labels, oldest first. */
function buckets(range) {
  const today = localToday();
  const list = [];
  for (let i = RANGES[range].count - 1; i >= 0; i -= 1) {
    let date;
    if (range === "daily") {
      date = new Date(today - i * DAY);
      list.push({ key: iso(date), label: `${date.getUTCDate()} ${monthShort(date)}`, start: date });
    } else if (range === "weekly") {
      const monday = new Date(today - ((today.getUTCDay() + 6) % 7) * DAY);
      date = new Date(monday - i * 7 * DAY);
      list.push({ key: iso(date), label: `${date.getUTCDate()} ${monthShort(date)}`, start: date });
    } else if (range === "monthly") {
      date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
      list.push({ key: iso(date).slice(0, 7), label: `${monthShort(date)} ${String(date.getUTCFullYear()).slice(2)}`, start: date });
    } else {
      date = new Date(Date.UTC(today.getUTCFullYear() - i, 0, 1));
      list.push({ key: String(date.getUTCFullYear()), label: String(date.getUTCFullYear()), start: date });
    }
  }
  return list;
}

router.get("/sales", validate(z.object({ range: z.enum(["daily", "weekly", "monthly", "yearly"]).default("monthly") }).passthrough(), "query"), asyncHandler(async (req, res) => {
  const { range } = req.q;
  const config = RANGES[range];
  const list = buckets(range);
  // Start a day early to cover the store-timezone offset; bucketing below is exact.
  const since = new Date(list[0].start - DAY);
  const bucketDate = range === "weekly"
    ? { $dateTrunc: { date: "$createdAt", unit: "week", startOfWeek: "monday", timezone: TIMEZONE } }
    : "$createdAt";
  const rows = await Order.aggregate([
    { $match: { createdAt: { $gte: since } } },
    { $group: {
      _id: { $dateToString: { date: bucketDate, format: config.format, timezone: TIMEZONE } },
      revenue: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, "$total", 0] } },
      orders: { $sum: { $cond: [{ $ne: ["$status", "cancelled"] }, 1, 0] } },
      cancelled: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
    } },
  ]);
  const byKey = Object.fromEntries(rows.map((row) => [row._id, row]));
  // Offline (in-store Sigma bills), read-only. If SQL Server is down the online figures still show.
  let offline = {};
  let offlineAvailable = true;
  try {
    offline = await sigma.offlineSeries(config.unit, iso(list[0].start));
  } catch (error) {
    if (!sigma.isSigmaUnavailable(error)) throw error;
    offlineAvailable = false;
  }
  // revenue/orders/cancelled stay online-only (website orders); offline* and total* are added alongside.
  const series = list.map(({ key, label }) => {
    const point = {
      key,
      label,
      revenue: byKey[key]?.revenue || 0,
      orders: byKey[key]?.orders || 0,
      cancelled: byKey[key]?.cancelled || 0,
      offlineRevenue: offline[key]?.revenue || 0,
      offlineOrders: offline[key]?.orders || 0,
    };
    point.totalRevenue = point.revenue + point.offlineRevenue;
    point.totalOrders = point.orders + point.offlineOrders;
    return point;
  });
  const sum = (field) => series.reduce((total, point) => total + point[field], 0);
  res.json({
    range,
    offlineAvailable,
    series,
    totals: {
      revenue: sum("revenue"), orders: sum("orders"), cancelled: sum("cancelled"),
      offlineRevenue: sum("offlineRevenue"), offlineOrders: sum("offlineOrders"),
      totalRevenue: sum("totalRevenue"), totalOrders: sum("totalOrders"),
    },
  });
}));

/* ----- Product / category performance ----- */

const periodQuery = z.object({ period: z.enum(["30d", "90d", "12m", "all"]).default("all"), limit: z.coerce.number().int().min(1).max(50).default(5) }).passthrough();
const periodMatch = (period) => {
  const days = { "30d": 30, "90d": 90, "12m": 365 }[period];
  return days ? { createdAt: { $gte: new Date(Date.now() - days * DAY) } } : {};
};

router.get("/top-products", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  const rows = await Order.aggregate([
    { $match: { ...live, ...periodMatch(req.q.period) } },
    { $unwind: "$items" },
    { $group: { _id: "$items.product", name: { $first: "$items.name" }, image: { $first: "$items.image" }, category: { $first: "$items.category" }, unitsSold: { $sum: "$items.quantity" }, revenue: { $sum: "$items.lineTotal" } } },
    { $sort: { unitsSold: -1, revenue: -1 } },
    { $limit: req.q.limit },
    { $lookup: { from: "products", localField: "_id", foreignField: "_id", as: "product" } },
    { $set: { product: { $first: "$product" } } },
  ]);
  const categories = await Category.find({}, { slug: 1, name: 1 }).lean();
  const names = Object.fromEntries(categories.map((category) => [category.slug, category.name]));
  res.json({
    products: rows.map((row) => ({
      _id: row._id,
      name: row.product?.name || row.name,
      image: row.product?.colors?.[0]?.images?.[0]?.src || row.image,
      category: names[row.product?.category || row.category] || row.product?.category || row.category,
      price: row.product?.price ?? null,
      unitsSold: row.unitsSold,
      revenue: row.revenue,
      stock: row.product?.inventoryTracked ? row.product.variants.reduce((sum, variant) => sum + variant.stock, 0) : null,
      deleted: !row.product,
    })),
  });
}));

router.get("/categories", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  const rows = await Order.aggregate([
    { $match: { ...live, ...periodMatch(req.q.period) } },
    { $unwind: "$items" },
    { $group: { _id: "$items.category", revenue: { $sum: "$items.lineTotal" }, units: { $sum: "$items.quantity" } } },
    { $sort: { revenue: -1 } },
  ]);
  const categories = await Category.find({}, { slug: 1, name: 1 }).lean();
  const names = Object.fromEntries(categories.map((category) => [category.slug, category.name]));
  res.json({ categories: rows.map((row) => ({ slug: row._id, name: names[row._id] || row._id || "Uncategorised", revenue: row.revenue, units: row.units })) });
}));

router.get("/breakdown", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  const match = periodMatch(req.q.period);
  const [[totals], methods, statuses] = await Promise.all([
    Order.aggregate([
      { $match: { ...live, ...match } },
      { $group: {
        _id: null,
        gross: { $sum: "$subtotal" },
        discounts: { $sum: "$discount" },
        shipping: { $sum: "$shippingFee" },
        net: { $sum: "$total" },
        paid: { $sum: { $cond: [{ $eq: ["$payment.status", "paid"] }, "$total", 0] } },
        outstanding: { $sum: { $cond: [{ $eq: ["$payment.status", "pending"] }, "$total", 0] } },
        orders: { $sum: 1 },
      } },
    ]),
    Order.aggregate([{ $match: { ...live, ...match } }, { $group: { _id: "$payment.method", revenue: { $sum: "$total" }, orders: { $sum: 1 } } }, { $sort: { revenue: -1 } }]),
    Order.aggregate([{ $match: match }, { $group: { _id: "$status", n: { $sum: 1 }, value: { $sum: "$total" } } }]),
  ]);
  const [refunded] = await Order.aggregate([{ $match: { ...match, "payment.status": "refunded" } }, { $group: { _id: null, value: { $sum: "$total" } } }]);
  res.json({
    totals: { gross: 0, discounts: 0, shipping: 0, net: 0, paid: 0, outstanding: 0, orders: 0, ...(totals || {}), refunded: refunded?.value || 0, averageOrderValue: totals?.orders ? totals.net / totals.orders : 0 },
    paymentMethods: methods.map((row) => ({ method: row._id, revenue: row.revenue, orders: row.orders })),
    statuses: Object.fromEntries(statuses.map((row) => [row._id, { count: row.n, value: row.value }])),
  });
}));

router.get("/low-stock", asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 6, 30);
  const items = await Product.aggregate([...variantRows({}), { $match: { state: { $in: ["low", "out"] } } }, { $sort: { stock: 1, productName: 1 } }, { $limit: limit }]);
  res.json({ items });
}));

/* ----- One combined overview: online (website) + offline (in-store Sigma, read-only) ----- */

router.get("/overview", asyncHandler(async (_req, res) => {
  const today = localToday();
  const tomorrow = new Date(today.getTime() + DAY);
  // Store-local midnight as a real instant (Mongo timestamps are UTC).
  const offsetMs = (date) => {
    const local = new Date(date.toLocaleString("en-US", { timeZone: TIMEZONE }));
    const utc = new Date(date.toLocaleString("en-US", { timeZone: "UTC" }));
    return local - utc;
  };
  const startOf = (day) => new Date(day.getTime() - offsetMs(day));
  const todayStart = startOf(today);
  const d30 = startOf(new Date(today.getTime() - 29 * DAY));
  const d60 = startOf(new Date(today.getTime() - 59 * DAY));
  const end = startOf(tomorrow);
  const monthStartDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const lastMonthStartDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const monthStart = startOf(monthStartDay);
  const lastMonthStart = startOf(lastMonthStartDay);
  // The month before last, to compare two complete calendar months.
  const prevMonthStartDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, 1));
  const prevMonthStart = startOf(prevMonthStartDay);
  // Owner's rule: "last month" runs from the 1st of last month up to AND including the 1st of this month.
  const plusDay = (day) => new Date(day.getTime() + DAY);
  const lastMonthEnd = startOf(plusDay(monthStartDay));
  const prevMonthEnd = startOf(plusDay(lastMonthStartDay));
  const monthName = (day) => day.toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  const [onToday, on30, onPrev, onMonth, onLastMonth, onPrevMonth, pending, onlinePayments, recentOnline, settings] = await Promise.all([
    revenueBetween(todayStart, end),
    revenueBetween(d30, end),
    revenueBetween(d60, d30),
    revenueBetween(monthStart, end),
    revenueBetween(lastMonthStart, lastMonthEnd),
    revenueBetween(prevMonthStart, prevMonthEnd),
    Order.countDocuments({ status: "pending" }),
    Order.aggregate([{ $match: { ...live, createdAt: { $gte: d30, $lt: end } } }, { $group: { _id: "$payment.method", amount: { $sum: "$total" } } }]),
    Order.find().sort({ createdAt: -1 }).limit(8).select("orderNumber customerSnapshot.name items.name total status payment.status createdAt").lean(),
    Setting.findOne().lean(),
  ]);
  const threshold = settings?.sigmaLowStockThreshold ?? 5;

  let offline = null;
  let stock = null;
  let recentOffline = [];
  let offMonth = null;
  let offLastMonth = null;
  let offPrevMonth = null;
  try {
    const [periods, summary, bills, month, lastMonth, prevMonth] = await Promise.all([
      sigma.offlinePeriods(iso(today)), sigma.stockSummary(threshold), sigma.offlineRecentBills(8),
      sigma.offlineBetween(iso(monthStartDay), iso(tomorrow)), sigma.offlineBetween(iso(lastMonthStartDay), iso(plusDay(monthStartDay))),
      sigma.offlineBetween(iso(prevMonthStartDay), iso(plusDay(lastMonthStartDay))),
    ]);
    offMonth = month;
    offLastMonth = lastMonth;
    offPrevMonth = prevMonth;
    offline = periods;
    stock = summary;
    recentOffline = bills;
  } catch (error) {
    if (!sigma.isSigmaUnavailable(error)) throw error;
  }

  const pick = (row) => ({ revenue: row?.revenue || 0, orders: row?.orders || 0 });
  const period = (onlineRow, offlineRow) => {
    const online = pick(onlineRow);
    const off = offline ? pick(offlineRow) : null;
    return { online, offline: off, total: { revenue: online.revenue + (off?.revenue || 0), orders: online.orders + (off?.orders || 0) } };
  };
  const todayP = period(onToday, offline?.today);
  const last30 = period(on30, offline?.last30);
  const prev30 = period(onPrev, offline?.prev30);
  const hasPrev = prev30.total.orders > 0;

  const recent = [
    ...recentOnline.map((order) => ({
      channel: "online", id: String(order._id), ref: order.orderNumber, date: order.createdAt, amount: order.total,
      customer: order.customerSnapshot?.name || "", product: order.items?.[0]?.name || "", more: Math.max(0, (order.items?.length || 0) - 1),
      status: order.status, paymentStatus: order.payment?.status,
    })),
    ...recentOffline.map((bill) => ({ channel: "offline", id: `bill-${bill.billNo}`, ref: String(bill.billNo), date: bill.date && new Date(bill.date.getTime() - offsetMs(bill.date)), amount: bill.amount, items: bill.items, status: "billed" })),
  ].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 10);

  const onlinePay = Object.fromEntries(onlinePayments.map((row) => [row._id || "other", row.amount]));
  res.json({
    timezone: TIMEZONE,
    today: iso(today),
    offlineAvailable: Boolean(offline),
    todayRevenue: todayP,
    thisMonth: { label: monthName(monthStartDay), from: iso(monthStartDay), to: iso(today), ...period(onMonth, offMonth) },
    lastMonth: (() => {
      const last = period(onLastMonth, offLastMonth);
      const before = period(onPrevMonth, offPrevMonth);
      const has = before.total.orders > 0;
      return {
        label: monthName(lastMonthStartDay), from: iso(lastMonthStartDay), to: iso(monthStartDay), ...last,
        compareTo: monthName(prevMonthStartDay),
        change: { revenue: has ? change(last.total.revenue, before.total.revenue) : null, orders: has ? change(last.total.orders, before.total.orders) : null },
      };
    })(),
    last30: { ...last30, change: { revenue: hasPrev ? change(last30.total.revenue, prev30.total.revenue) : null, orders: hasPrev ? change(last30.total.orders, prev30.total.orders) : null } },
    pendingOnline: pending,
    stock,
    payments30: { online: onlinePay, offline: offline?.payments30 || null },
    recent,
  });
}));

export default router;
