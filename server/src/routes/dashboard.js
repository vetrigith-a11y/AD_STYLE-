import { Router } from "express";
import { z } from "zod";
import { requireCommerceSql } from "../middleware/requireCommerceSql.js";
import { validate } from "../middleware/validate.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { HttpError, asyncHandler } from "../utils/http.js";

const router = Router();
router.use(requireCommerceSql);

export const TIMEZONE = process.env.STORE_TIMEZONE || "Asia/Kolkata";
const DAY = 86400000;

router.get("/summary", (_req, res) => res.status(503).json({
  error: "Customer dashboard aggregates are unavailable until their SQL repository is complete.",
}));

const RANGES = {
  daily: 14,
  weekly: 12,
  monthly: 12,
  yearly: 5,
};

function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

const iso = (date) => date.toISOString().slice(0, 10);
const monthShort = (date) => date.toLocaleString("en-IN", { month: "short", timeZone: "UTC" });

function zonedMidnight(key) {
  const [year, month = 1, day = 1] = key.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let instant = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, Number(value)]));
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const adjustment = target - represented;
    instant += adjustment;
    if (adjustment === 0) break;
  }
  return new Date(instant);
}

function nextBucketKey(range, key) {
  if (range === "yearly") return String(Number(key) + 1);
  if (range === "monthly") {
    const [year, month] = key.split("-").map(Number);
    return iso(new Date(Date.UTC(year, month, 1))).slice(0, 7);
  }
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + (range === "weekly" ? 7 : 1));
  return iso(date);
}

function buckets(range) {
  const today = localToday();
  const result = [];
  for (let index = RANGES[range] - 1; index >= 0; index -= 1) {
    let date;
    if (range === "daily") {
      date = new Date(today - index * DAY);
      result.push({ key: iso(date), label: `${date.getUTCDate()} ${monthShort(date)}` });
    } else if (range === "weekly") {
      const monday = new Date(today - ((today.getUTCDay() + 6) % 7) * DAY);
      date = new Date(monday - index * 7 * DAY);
      result.push({ key: iso(date), label: `${date.getUTCDate()} ${monthShort(date)}` });
    } else if (range === "monthly") {
      date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - index, 1));
      result.push({ key: iso(date).slice(0, 7), label: `${monthShort(date)} ${String(date.getUTCFullYear()).slice(2)}` });
    } else {
      date = new Date(Date.UTC(today.getUTCFullYear() - index, 0, 1));
      result.push({ key: String(date.getUTCFullYear()), label: String(date.getUTCFullYear()) });
    }
  }
  return result;
}

router.get("/sales", validate(z.object({
  range: z.enum(["daily", "weekly", "monthly", "yearly"]).default("monthly"),
}).passthrough(), "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const { range } = req.q;
  const list = buckets(range);
  const rows = await customerCommerceSql.salesByRanges(list.map(({ key }) => ({
    key,
    start: zonedMidnight(key),
    end: zonedMidnight(nextBucketKey(range, key)),
  })));
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const series = list.map(({ key, label }) => ({
    key,
    label,
    revenue: Number(byKey.get(key)?.revenue || 0),
    orders: Number(byKey.get(key)?.orders || 0),
    cancelled: Number(byKey.get(key)?.cancelled || 0),
    offlineRevenue: null,
    offlineOrders: null,
    totalRevenue: null,
    totalOrders: null,
  }));
  const sum = (field) => series.reduce((total, point) => total + point[field], 0);
  res.json({
    range,
    offlineAvailable: false,
    series,
    totals: {
      revenue: sum("revenue"),
      orders: sum("orders"),
      cancelled: sum("cancelled"),
      offlineRevenue: null,
      offlineOrders: null,
      totalRevenue: null,
      totalOrders: null,
    },
  });
}));

const periodQuery = z.object({
  period: z.enum(["30d", "90d", "12m", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(50).default(5),
}).passthrough();
const periodStart = (period) => {
  const days = { "30d": 30, "90d": 90, "12m": 365 }[period];
  return days ? new Date(Date.now() - days * DAY) : undefined;
};

router.get("/top-products", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const result = await customerCommerceSql.topProducts({ from: periodStart(req.q.period), limit: req.q.limit });
  res.json({ products: result.map((row) => ({
    _id: row.id,
    name: row.name,
    image: row.image,
    category: row.category,
    price: row.price,
    unitsSold: row.unitsSold,
    revenue: row.revenue,
    stock: row.stock,
    deleted: row.deleted,
  })) });
}));

router.get("/categories", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  res.json({ categories: await customerCommerceSql.categoryPerformance({ from: periodStart(req.q.period) }) });
}));

router.get("/breakdown", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const summary = await customerCommerceSql.paymentBreakdown({ from: periodStart(req.q.period) });
  const totals = summary.totals;
  const orders = Number(totals.Orders || 0);
  res.json({
    totals: {
      gross: Number(totals.Gross || 0),
      discounts: Number(totals.Discounts || 0),
      shipping: Number(totals.Shipping || 0),
      net: Number(totals.Net || 0),
      paid: Number(totals.Paid || 0),
      outstanding: Number(totals.Outstanding || 0),
      orders,
      refunded: summary.refunded,
      averageOrderValue: orders ? Number(totals.Net || 0) / orders : 0,
    },
    paymentMethods: summary.methods.map((row) => ({
      method: row.Method,
      revenue: Number(row.Revenue || 0),
      orders: Number(row.Orders || 0),
    })),
    statuses: Object.fromEntries(summary.statuses.map((row) => [row.Status, {
      count: Number(row.Count || 0),
      value: Number(row.Value || 0),
    }])),
  });
}));

router.get("/low-stock", asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const limit = Math.min(Number(req.query.limit) || 6, 30);
  const result = await customerCommerceSql.listInventory({ stock: "attention", sort: "stock-asc", page: 1, limit });
  res.json({ items: result.items });
}));

router.get("/overview", (_req, res) => res.status(503).json({
  error: "The combined overview is unavailable until SQL-only customer metrics are implemented.",
}));

export default router;
