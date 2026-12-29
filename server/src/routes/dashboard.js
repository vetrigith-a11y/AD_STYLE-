import { Router } from "express";
import { z } from "zod";
import { requireCommerceSqlOrOfflineCloud } from "../middleware/requireCommerceSql.js";
import { validate } from "../middleware/validate.js";
import { isCommerceSqlUnavailable, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import {
  fetchUnsyncedCloudOrders,
  mergeCloudIntoDashboardSummary,
  mergeCloudIntoPaymentBreakdown,
  mergeCloudIntoSalesRanges,
  mergeOnlineOrders,
} from "../services/onlineOrdersAggregator.js";
import { stockSummary as sigmaStockSummary } from "../services/sigma.js";
import {
  OFFLINE_REVENUE_FIELD,
  OFFLINE_UNVERIFIED_NOTES,
  isSigmaUnavailable,
  isValidYmd,
  offlineDateBounds,
  offlineMonthlyBreakdown,
  offlineOverviewRanges,
  offlineRecentBills,
  offlineSeries,
} from "../services/sigmaOfflineSales.js";
import { HttpError, asyncHandler } from "../utils/http.js";

const router = Router();
router.use(requireCommerceSqlOrOfflineCloud);

/** Short-lived RAM cache with in-flight deduplication and SWR for heavy dashboard SQL endpoints. */
const dashCache = new Map();
const dashInFlight = new Map();
export function clearDashboardCache() {
  dashCache.clear();
  dashInFlight.clear();
}
function cachedDashboard(key, freshMs, staleMs, loader) {
  const hit = dashCache.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < freshMs) return Promise.resolve(hit.data);
  const refresh = () => {
    if (dashInFlight.has(key)) return dashInFlight.get(key);
    const p = Promise.resolve().then(loader).then((data) => {
      dashCache.set(key, { data, at: Date.now() });
      return data;
    }).finally(() => {
      dashInFlight.delete(key);
    });
    dashInFlight.set(key, p);
    return p;
  };
  if (hit && age < staleMs) {
    refresh().catch(() => {});
    return Promise.resolve(hit.data);
  }
  return refresh();
}

export const TIMEZONE = process.env.STORE_TIMEZONE || "Asia/Kolkata";
const DAY = 86400000;

function monthLabel(date) {
  return date.toLocaleString("en-IN", { month: "long", timeZone: "UTC" });
}

function pctChange(current, previous) {
  if (!previous) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

router.get("/summary", asyncHandler(async (_req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const payload = await cachedDashboard("summary", 15_000, 60_000, async () => {
    const now = new Date();
    const currentFrom = new Date(now.getTime() - 30 * DAY);
    const previousFrom = new Date(now.getTime() - 60 * DAY);
    let sqlSummary = null;
    if (commerceSqlEnabled()) {
      try {
        sqlSummary = await customerCommerceSql.dashboardSummary({ currentFrom, previousFrom, now });
      } catch (error) {
        if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
      }
    }
    const summary = offlineCloudCheckoutEnabled()
      ? mergeCloudIntoDashboardSummary({
        sqlSummary,
        unsyncedCloudOrders: await fetchUnsyncedCloudOrders({ from: previousFrom, to: now, includeCancelled: false }),
        currentFrom,
        previousFrom,
        now,
      })
      : sqlSummary;
    return {
      periodDays: 30,
      ...summary,
      changes: {
        revenue: pctChange(summary.orders.currentRevenue, summary.orders.previousRevenue),
        orders: pctChange(summary.orders.currentOrders, summary.orders.previousOrders),
      },
    };
  });
  res.json(payload);
}));

const RANGES = {
  daily: 14,
  weekly: 12,
  monthly: 12,
  yearly: 5,
};

export function localToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

const iso = (date) => date.toISOString().slice(0, 10);
const monthShort = (date) => date.toLocaleString("en-IN", { month: "short", timeZone: "UTC" });

export function zonedMidnight(key) {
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

export function nextBucketKey(range, key) {
  if (range === "yearly") return String(Number(key) + 1);
  if (range === "monthly") {
    const [year, month] = key.split("-").map(Number);
    return iso(new Date(Date.UTC(year, month, 1))).slice(0, 7);
  }
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + (range === "weekly" ? 7 : 1));
  return iso(date);
}

export function buckets(range, now = new Date()) {
  const today = localToday(now);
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
      result.push({ key: iso(date).slice(0, 7), label: `${monthShort(date)} ${date.getUTCFullYear()}` });
    } else {
      date = new Date(Date.UTC(today.getUTCFullYear() - index, 0, 1));
      result.push({ key: String(date.getUTCFullYear()), label: String(date.getUTCFullYear()) });
    }
  }
  return result;
}

const RANGE_UNITS = { daily: "day", weekly: "week", monthly: "month", yearly: "year" };
const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** Owner-confirmed business reporting opening date (May 22–25, 2026 bills confirmed genuine sales). */
export const DEFAULT_STORE_OPENING_DATE = "2026-05-22";

export function resolveOpeningDate(envValue = process.env.STORE_OPENING_DATE) {
  const raw = String(envValue ?? "").trim();
  if (raw && isValidYmd(raw)) {
    return { openingDate: raw, openingDateSource: "STORE_OPENING_DATE" };
  }
  return { openingDate: DEFAULT_STORE_OPENING_DATE, openingDateSource: "configured-default" };
}

export function monthlyBusinessPeriods({ openingDate, latestDate, todayKey }) {
  const today = iso(localToday());
  const effectiveToday = isValidYmd(todayKey) ? todayKey : today;
  const endLimit = isValidYmd(latestDate) ? latestDate : effectiveToday;
  const startYmd = isValidYmd(openingDate) ? openingDate : DEFAULT_STORE_OPENING_DATE;
  if (startYmd > endLimit) return [];
  const lastMonthKey = endLimit.slice(0, 7);
  const fmtRangeDay = (ymd) => {
    const d = new Date(`${ymd}T00:00:00.000Z`);
    return `${d.getUTCDate()} ${monthShort(d)} ${d.getUTCFullYear()}`;
  };
  const periods = [];
  let cursorStart = startYmd;
  let monthKey = cursorStart.slice(0, 7);
  while (monthKey <= lastMonthKey) {
    const nextMonthKey = nextBucketKey("monthly", monthKey);
    const nextStart = `${nextMonthKey}-01`;
    const isFinal = monthKey === lastMonthKey;
    const isPartialFirst = cursorStart !== `${monthKey}-01`;
    const displayEnd = isFinal
      ? endLimit
      : iso(new Date(new Date(`${nextStart}T00:00:00.000Z`).getTime() - DAY));
    const d = new Date(`${monthKey}-01T00:00:00.000Z`);
    const baseLabel = `${monthShort(d)} ${d.getUTCFullYear()}`;
    const rangeLabel = `${fmtRangeDay(cursorStart)} → ${isFinal ? fmtRangeDay(displayEnd) : fmtRangeDay(nextStart)}`;
    periods.push({
      key: monthKey,
      label: baseLabel,
      from: cursorStart,
      to: displayEnd,
      nextStart,
      partial: isPartialFirst || isFinal,
      partialReason: isPartialFirst ? "opening" : isFinal ? "current" : null,
      rangeLabel,
      start: zonedMidnight(cursorStart),
      end: zonedMidnight(nextStart),
    });
    cursorStart = nextStart;
    monthKey = nextMonthKey;
  }
  return periods;
}

router.get("/sales", validate(z.object({
  range: z.enum(["daily", "weekly", "monthly", "yearly"]).default("monthly"),
}).passthrough(), "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const { range } = req.q;
  const todayKey = iso(localToday());
  const { openingDate, openingDateSource } = resolveOpeningDate();
  const cacheKey = `sales:${range}:${todayKey}:${openingDate}`;
  const payload = await cachedDashboard(cacheKey, 20_000, 90_000, async () => {

  if (range === "monthly") {
    const bounds = await offlineDateBounds().catch((error) => {
      if (!isSigmaUnavailable(error)) throw error;
      return null;
    });
    // Use Sigma bounds strictly to cap the final partial month's display date — never for the opening date.
    const latestDate = bounds?.latest && bounds.latest >= openingDate && bounds.latest <= todayKey
      ? bounds.latest
      : todayKey;
    const periods = monthlyBusinessPeriods({ openingDate, latestDate, todayKey });
    if (!periods.length) {
      const offlineAvailable = bounds !== null;
      return {
        range,
        timeZone: TIMEZONE,
        offlineAvailable,
        periodMeta: {
          openingDate,
          openingDateSource,
          earliestTransactionDate: bounds?.earliest || null,
          latestTransactionDate: bounds?.latest || null,
        },
        series: [],
        totals: {
          revenue: 0,
          orders: 0,
          cancelled: 0,
          offlineRevenue: offlineAvailable ? 0 : null,
          offlineOrders: offlineAvailable ? 0 : null,
          totalRevenue: 0,
          totalOrders: 0,
        },
      };
    }
    const since = periods[0].from;
    const until = periods[periods.length - 1].nextStart;
    const rangeDefs = periods.map(({ key, start, end }) => ({ key, start, end }));
    const [sqlRows, offlineByBucket, unsyncedCloud] = await Promise.all([
      commerceSqlEnabled()
        ? customerCommerceSql.salesByRanges(rangeDefs).catch((error) => {
          if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
          return [];
        })
        : Promise.resolve([]),
      offlineSeries("month", since, { until }).catch((error) => {
        if (!isSigmaUnavailable(error)) throw error;
        return null;
      }),
      offlineCloudCheckoutEnabled()
        ? fetchUnsyncedCloudOrders({ from: rangeDefs[0].start, to: rangeDefs[rangeDefs.length - 1].end, includeCancelled: true })
        : Promise.resolve([]),
    ]);
    const rows = offlineCloudCheckoutEnabled()
      ? mergeCloudIntoSalesRanges({ sqlRows, ranges: rangeDefs, unsyncedCloudOrders: unsyncedCloud })
      : sqlRows;
    const offlineAvailable = offlineByBucket !== null;
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const series = periods.map(({ key, label, from, to, nextStart, partial, partialReason, rangeLabel }) => {
      const onlineRevenue = Number(byKey.get(key)?.revenue || 0);
      const onlineOrders = Number(byKey.get(key)?.orders || 0);
      const offlineBucket = offlineAvailable ? (offlineByBucket[key] || { revenue: 0, gross: 0, orders: 0 }) : null;
      const offlineRevenue = offlineBucket ? Number(offlineBucket.revenue || 0) : null;
      const offlineGross = offlineBucket ? Number(offlineBucket.gross ?? offlineBucket.revenue ?? 0) : null;
      const offlineOrders = offlineBucket ? Number(offlineBucket.orders || 0) : null;
      return {
        key,
        label,
        from,
        to,
        nextStart,
        partial,
        partialReason,
        rangeLabel,
        revenue: onlineRevenue,
        orders: onlineOrders,
        cancelled: Number(byKey.get(key)?.cancelled || 0),
        offlineRevenue,
        offlineGross,
        offlineOrders,
        totalRevenue: offlineAvailable ? round2(onlineRevenue + offlineRevenue) : onlineRevenue,
        totalGross: offlineAvailable ? round2(onlineRevenue + offlineGross) : onlineRevenue,
        totalOrders: offlineAvailable ? onlineOrders + offlineOrders : onlineOrders,
      };
    });
    const sum = (field) => series.reduce((total, point) => total + Number(point[field] || 0), 0);
    const onlineRevenueTotal = round2(sum("revenue"));
    const onlineOrdersTotal = sum("orders");
    const offlineRevenueTotal = offlineAvailable ? round2(sum("offlineRevenue")) : null;
    const offlineGrossTotal = offlineAvailable ? round2(sum("offlineGross")) : null;
    const offlineOrdersTotal = offlineAvailable ? sum("offlineOrders") : null;
    return {
      range,
      timeZone: TIMEZONE,
      offlineAvailable,
      periodMeta: {
        openingDate,
        openingDateSource,
        earliestTransactionDate: bounds?.earliest || null,
        latestTransactionDate: bounds?.latest || null,
      },
      series,
      totals: {
        revenue: onlineRevenueTotal,
        orders: onlineOrdersTotal,
        cancelled: sum("cancelled"),
        offlineRevenue: offlineRevenueTotal,
        offlineGross: offlineGrossTotal,
        offlineOrders: offlineOrdersTotal,
        totalRevenue: offlineAvailable ? round2(onlineRevenueTotal + offlineRevenueTotal) : onlineRevenueTotal,
        totalGross: offlineAvailable ? round2(onlineRevenueTotal + offlineGrossTotal) : onlineRevenueTotal,
        totalOrders: offlineAvailable ? onlineOrdersTotal + offlineOrdersTotal : onlineOrdersTotal,
      },
    };
  }

  const list = buckets(range);
  const since = range === "monthly" ? `${list[0].key}-01` : range === "yearly" ? `${list[0].key}-01-01` : list[0].key;
  const endKey = nextBucketKey(range, list[list.length - 1].key);
  const until = range === "monthly" ? `${endKey}-01` : range === "yearly" ? `${endKey}-01-01` : endKey;
  const rangeDefs = list.map(({ key }) => ({
    key,
    start: zonedMidnight(key),
    end: zonedMidnight(nextBucketKey(range, key)),
  }));
  const [sqlRows, offlineByBucket, unsyncedCloud] = await Promise.all([
    commerceSqlEnabled()
      ? customerCommerceSql.salesByRanges(rangeDefs).catch((error) => {
        if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
        return [];
      })
      : Promise.resolve([]),
    offlineSeries(RANGE_UNITS[range], since, { until }).catch((error) => {
      if (!isSigmaUnavailable(error)) throw error;
      return null;
    }),
    offlineCloudCheckoutEnabled()
      ? fetchUnsyncedCloudOrders({ from: rangeDefs[0].start, to: rangeDefs[rangeDefs.length - 1].end, includeCancelled: true })
      : Promise.resolve([]),
  ]);
  const rows = offlineCloudCheckoutEnabled()
    ? mergeCloudIntoSalesRanges({ sqlRows, ranges: rangeDefs, unsyncedCloudOrders: unsyncedCloud })
    : sqlRows;
  const offlineAvailable = offlineByBucket !== null;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const series = list.map(({ key, label }) => {
    const onlineRevenue = Number(byKey.get(key)?.revenue || 0);
    const onlineOrders = Number(byKey.get(key)?.orders || 0);
    const offlineBucket = offlineAvailable ? (offlineByBucket[key] || { revenue: 0, orders: 0 }) : null;
    const offlineRevenue = offlineBucket ? Number(offlineBucket.revenue || 0) : null;
    const offlineOrders = offlineBucket ? Number(offlineBucket.orders || 0) : null;
    return {
      key,
      label,
      revenue: onlineRevenue,
      orders: onlineOrders,
      cancelled: Number(byKey.get(key)?.cancelled || 0),
      offlineRevenue,
      offlineOrders,
      totalRevenue: offlineAvailable ? round2(onlineRevenue + offlineRevenue) : onlineRevenue,
      totalOrders: offlineAvailable ? onlineOrders + offlineOrders : onlineOrders,
    };
  });
  const sum = (field) => series.reduce((total, point) => total + Number(point[field] || 0), 0);
  const onlineRevenueTotal = round2(sum("revenue"));
  const onlineOrdersTotal = sum("orders");
  const offlineRevenueTotal = offlineAvailable ? round2(sum("offlineRevenue")) : null;
  const offlineOrdersTotal = offlineAvailable ? sum("offlineOrders") : null;
  return {
    range,
    timeZone: TIMEZONE,
    offlineAvailable,
    series,
    totals: {
      revenue: onlineRevenueTotal,
      orders: onlineOrdersTotal,
      cancelled: sum("cancelled"),
      offlineRevenue: offlineRevenueTotal,
      offlineOrders: offlineOrdersTotal,
      totalRevenue: offlineAvailable ? round2(onlineRevenueTotal + offlineRevenueTotal) : onlineRevenueTotal,
      totalOrders: offlineAvailable ? onlineOrdersTotal + offlineOrdersTotal : onlineOrdersTotal,
    },
  };
  });
  res.json(payload);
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
  const payload = await cachedDashboard(`top-products:${req.q.period}:${req.q.limit}`, 30_000, 120_000, async () => {
    const result = await customerCommerceSql.topProducts({ from: periodStart(req.q.period), limit: req.q.limit });
    return { products: result.map((row) => ({
      _id: row.id,
      name: row.name,
      image: row.image,
      category: row.category,
      price: row.price,
      unitsSold: row.unitsSold,
      revenue: row.revenue,
      stock: row.stock,
      deleted: row.deleted,
    })) };
  });
  res.json(payload);
}));

router.get("/categories", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const payload = await cachedDashboard(`categories:${req.q.period}`, 30_000, 120_000, async () => ({
    categories: await customerCommerceSql.categoryPerformance({ from: periodStart(req.q.period) }),
  }));
  res.json(payload);
}));

router.get("/breakdown", validate(periodQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const payload = await cachedDashboard(`breakdown:${req.q.period}`, 30_000, 120_000, async () => {
    const from = periodStart(req.q.period);
    let sqlSummary = null;
    if (commerceSqlEnabled()) {
      try {
        sqlSummary = await customerCommerceSql.paymentBreakdown({ from });
      } catch (error) {
        if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
      }
    }
    const summary = offlineCloudCheckoutEnabled()
      ? await mergeCloudIntoPaymentBreakdown({
        sqlSummary,
        unsyncedCloudOrders: await fetchUnsyncedCloudOrders({ from, includeCancelled: true }),
      })
      : sqlSummary;
    const totals = summary.totals;
    const orders = Number(totals.Orders || 0);
    return {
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
    };
  });
  res.json(payload);
}));

export function emptyOfflineBreakdownMonth() {
  return {
    bills: 0,
    gross: 0,
    discounts: 0,
    otherCharges: 0,
    returnBills: 0,
    returns: 0,
    netInvoiced: 0,
    invoiceAmount: 0,
    roundedOff: 0,
    roundingDelta: 0,
    payments: { cash: 0, card: 0, gpay: 0, paytm: 0, phonepay: 0, cheque: 0, swipe: 0, loan: 0 },
    paymentsTotal: 0,
    unitsSold: 0,
    unitsReturned: 0,
    netUnits: 0,
  };
}

export function buildMonthlyBreakdownPayload({
  periods,
  onlineRows,
  offlineByMonth,
  openingDate,
  openingDateSource,
  bounds,
}) {
  const offlineAvailable = offlineByMonth !== null;
  const byKey = new Map((onlineRows || []).map((row) => [row.key, row]));
  const months = periods.map(({ key, label, from, to, nextStart, partial, partialReason, rangeLabel }) => {
    const onRow = byKey.get(key);
    const online = {
      orders: Number(onRow?.orders || 0),
      cancelled: Number(onRow?.cancelled || 0),
      revenue: round2(onRow?.revenue || 0),
      gross: null,
      discounts: null,
      returnBills: null,
      returns: null,
      unitsSold: null,
      unitsReturned: null,
      payments: null,
    };
    const offline = offlineAvailable ? (offlineByMonth[key] || emptyOfflineBreakdownMonth()) : null;
    const totalRevenue = offlineAvailable ? round2(online.revenue + offline.netInvoiced) : null;
    const totalOrders = offlineAvailable ? online.orders + offline.bills : null;
    return {
      key,
      label,
      from,
      to,
      nextStart,
      partial,
      partialReason,
      rangeLabel,
      online,
      offline,
      combined: {
        available: offlineAvailable,
        totalSales: totalRevenue,
        totalRevenue,
        netRevenue: totalRevenue,
        totalOrders,
      },
    };
  });
  return {
    timeZone: TIMEZONE,
    revenueField: OFFLINE_REVENUE_FIELD,
    offlineAvailable,
    periodMeta: {
      openingDate,
      openingDateSource,
      earliestTransactionDate: bounds?.earliest || null,
      latestTransactionDate: bounds?.latest || null,
    },
    months,
    notes: [...OFFLINE_UNVERIFIED_NOTES],
  };
}

router.get("/monthly-breakdown", asyncHandler(async (_req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const todayKey = iso(localToday());
  const { openingDate, openingDateSource } = resolveOpeningDate();
  const payload = await cachedDashboard(`monthly-breakdown:${todayKey}:${openingDate}`, 30_000, 120_000, async () => {
    const bounds = await offlineDateBounds().catch((error) => {
      if (!isSigmaUnavailable(error)) throw error;
      return null;
    });
    const latestDate = bounds?.latest && bounds.latest >= openingDate && bounds.latest <= todayKey
      ? bounds.latest
      : todayKey;
    const periods = monthlyBusinessPeriods({ openingDate, latestDate, todayKey });
    if (!periods.length) {
      return buildMonthlyBreakdownPayload({
        periods: [],
        onlineRows: [],
        offlineByMonth: bounds !== null ? {} : null,
        openingDate,
        openingDateSource,
        bounds,
      });
    }
    const since = periods[0].from;
    const until = periods[periods.length - 1].nextStart;
    const rangeDefs = periods.map(({ key, start, end }) => ({ key, start, end }));
    const [sqlOnlineRows, offlineByMonth, unsyncedCloud] = await Promise.all([
      commerceSqlEnabled()
        ? customerCommerceSql.salesByRanges(rangeDefs).catch((error) => {
          if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
          return [];
        })
        : Promise.resolve([]),
      offlineMonthlyBreakdown(since, until).catch((error) => {
        if (!isSigmaUnavailable(error)) throw error;
        return null;
      }),
      offlineCloudCheckoutEnabled()
        ? fetchUnsyncedCloudOrders({ from: rangeDefs[0].start, to: rangeDefs[rangeDefs.length - 1].end, includeCancelled: true })
        : Promise.resolve([]),
    ]);
    const onlineRows = offlineCloudCheckoutEnabled()
      ? mergeCloudIntoSalesRanges({ sqlRows: sqlOnlineRows, ranges: rangeDefs, unsyncedCloudOrders: unsyncedCloud })
      : sqlOnlineRows;
    return buildMonthlyBreakdownPayload({
      periods,
      onlineRows,
      offlineByMonth,
      openingDate,
      openingDateSource,
      bounds,
    });
  });
  return res.json(payload);
}));

router.get("/low-stock", asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const limit = Math.min(Number(req.query.limit) || 6, 30);
  const payload = await cachedDashboard(`low-stock:${limit}`, 15_000, 60_000, async () => {
    const result = await customerCommerceSql.listInventory({ stock: "attention", sort: "stock-asc", page: 1, limit });
    return { items: result.items };
  });
  res.json(payload);
}));

router.get("/overview", asyncHandler(async (_req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) throw new HttpError(503, "SQL commerce is disabled.");
  const today = localToday();
  const todayKey = iso(today);
  const payload = await cachedDashboard(`overview:${todayKey}`, 15_000, 60_000, async () => {
    const thisMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const lastMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const prevMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, 1));
    const nextDayKey = nextBucketKey("daily", todayKey);
    const thisKey = iso(thisMonthStart).slice(0, 7);
    const lastKey = iso(lastMonthStart).slice(0, 7);
    const prevKey = iso(prevMonthStart).slice(0, 7);
    const thisEndKey = nextBucketKey("monthly", thisKey);
    const lastMonthEndDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    const prevMonthEndDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 0));

    const thisStartKey = iso(thisMonthStart);
    const lastStartKey = iso(lastMonthStart);
    const prevStartKey = iso(prevMonthStart);
    const thisEndDateKey = `${thisEndKey}-01`;

    const overviewRanges = [
      { key: "today", start: zonedMidnight(todayKey), end: zonedMidnight(nextDayKey) },
      { key: "this", start: zonedMidnight(thisKey), end: zonedMidnight(thisEndKey) },
      { key: "last", start: zonedMidnight(lastKey), end: zonedMidnight(thisKey) },
      { key: "prev", start: zonedMidnight(prevKey), end: zonedMidnight(lastKey) },
    ];
    const [sqlRangeRows, sqlSummary, recentPage, stock, offlineData, unsyncedCloud] = await Promise.all([
      commerceSqlEnabled()
        ? customerCommerceSql.salesByRanges(overviewRanges).catch((error) => {
          if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
          return [];
        })
        : Promise.resolve([]),
      commerceSqlEnabled()
        ? customerCommerceSql.dashboardSummary({
          currentFrom: zonedMidnight(lastKey),
          previousFrom: zonedMidnight(prevKey),
          now: new Date(),
        }).catch((error) => {
          if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
          return null;
        })
        : Promise.resolve(null),
      commerceSqlEnabled()
        ? customerCommerceSql.listAdminOrders({ sort: "newest", page: 1, limit: 8 }).catch((error) => {
          if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
          return { items: [] };
        })
        : Promise.resolve({ items: [] }),
      sigmaStockSummary(5).catch(() => null),
      Promise.all([
        offlineOverviewRanges([
          { key: "today", from: todayKey, to: nextDayKey },
          { key: "this", from: thisStartKey, to: thisEndDateKey },
          { key: "last", from: lastStartKey, to: thisStartKey },
          { key: "prev", from: prevStartKey, to: lastStartKey },
        ]),
        offlineRecentBills(8),
      ]).catch((error) => {
        if (!isSigmaUnavailable(error)) throw error;
        return null;
      }),
      offlineCloudCheckoutEnabled()
        ? fetchUnsyncedCloudOrders({ from: zonedMidnight(prevKey), includeCancelled: true })
        : Promise.resolve([]),
    ]);
    const rangeRows = offlineCloudCheckoutEnabled()
      ? mergeCloudIntoSalesRanges({ sqlRows: sqlRangeRows, ranges: overviewRanges, unsyncedCloudOrders: unsyncedCloud })
      : sqlRangeRows;
    const summary = offlineCloudCheckoutEnabled()
      ? mergeCloudIntoDashboardSummary({
        sqlSummary,
        unsyncedCloudOrders: unsyncedCloud,
        currentFrom: zonedMidnight(lastKey),
        previousFrom: zonedMidnight(prevKey),
        now: new Date(),
      })
      : sqlSummary;

    const offlineAvailable = offlineData !== null;
    const offlineRanges = offlineData?.[0] || null;
    const offlineBills = offlineData?.[1] || [];
    const byKey = new Map(rangeRows.map((row) => [row.key, row]));
    const onlineStats = (key) => ({
      revenue: Number(byKey.get(key)?.revenue || 0),
      orders: Number(byKey.get(key)?.orders || 0),
    });
    const offlineStats = (key) => (offlineAvailable ? (offlineRanges[key] || { revenue: 0, gross: 0, orders: 0 }) : null);
    const combine = (online, offline) => (offlineAvailable ? {
      revenue: round2(online.revenue + offline.revenue),
      gross: round2(online.revenue + Number(offline.gross ?? offline.revenue)),
      orders: online.orders + offline.orders,
    } : { ...online, gross: online.revenue });

    const todayOnline = onlineStats("today");
    const thisOnline = onlineStats("this");
    const lastOnline = onlineStats("last");
    const prevOnline = onlineStats("prev");
    const todayOffline = offlineStats("today");
    const thisOffline = offlineStats("this");
    const lastOffline = offlineStats("last");
    const prevOffline = offlineStats("prev");
    const lastTotal = combine(lastOnline, lastOffline);
    const prevTotal = combine(prevOnline, prevOffline);

    const mergedOnlineRecent = offlineCloudCheckoutEnabled()
      ? mergeOnlineOrders(recentPage?.items || [], unsyncedCloud)
      : (recentPage?.items || []);
    const onlineRecent = mergedOnlineRecent.map((order) => ({
      id: order._id,
      channel: "online",
      orderType: "ONLINE",
      salesChannel: "WEBSITE",
      source: order.source || "SQL_LIVE",
      syncStatus: order.syncStatus || "synced_to_sql",
      syncStatusLabel: order.syncStatusLabel || "",
      ref: order.orderNumber,
      customer: order.customerSnapshot?.name || "Customer",
      product: order.items?.[0]?.name || "",
      more: Math.max((order.items?.length || 0) - 1, 0),
      date: order.createdAt,
      amount: Number(order.total || 0),
      status: order.status,
    }));
    const offlineRecent = offlineBills.map((bill) => ({
      id: `sigma-${bill.billNo}`,
      channel: "offline",
      ref: bill.billNo,
      items: bill.items,
      date: bill.date,
      amount: bill.amount,
    }));
    const recent = [...onlineRecent, ...offlineRecent]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 8);

    return {
      timeZone: TIMEZONE,
      today: todayKey,
      offlineAvailable,
      todayRevenue: { online: todayOnline, offline: todayOffline, total: combine(todayOnline, todayOffline) },
      thisMonth: {
        label: monthLabel(thisMonthStart),
        from: thisStartKey,
        to: todayKey,
        online: thisOnline,
        offline: thisOffline,
        total: combine(thisOnline, thisOffline),
      },
      lastMonth: {
        label: monthLabel(lastMonthStart),
        from: lastStartKey,
        to: iso(lastMonthEndDate),
        compareTo: monthLabel(prevMonthStart),
        compareToRange: { from: prevStartKey, to: iso(prevMonthEndDate) },
        change: {
          revenue: pctChange(lastTotal.revenue, prevTotal.revenue),
          gross: pctChange(lastTotal.gross, prevTotal.gross),
          orders: pctChange(lastTotal.orders, prevTotal.orders),
        },
        online: lastOnline,
        offline: lastOffline,
        total: lastTotal,
      },
      pendingOnline: Number(summary?.orders?.pendingOrders || 0),
      cloudSync: summary?.cloudSync || { pendingSync: 0, conflicts: 0 },
      stock,
      recent,
    };
  });
  res.json(payload);
}));

export default router;
