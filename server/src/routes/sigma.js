/*
 * Admin-only, read-only Sigma API: /api/admin/sigma/*
 * Mounted behind requireAuth. SQL Server is reached only from here (never from the browser), as the
 * read-only login adstyle_web_ro. If SQL Server is unavailable, these routes answer 503 and nothing
 * else in the dashboard is affected.
 */
import { Router } from "express";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { sigmaCustomer360Enabled } from "../config/sigmaCustomerSql.js";
import { discountPercentFor, loadSigmaCustomerIndex } from "../services/sigmaCustomerDirectory.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import * as sigma from "../services/sigma.js";
import * as offlineSales from "../services/sigmaOfflineSales.js";
import * as profitAnalytics from "../services/sigmaProfitAnalytics.js";
import {
  addCode, codesForSigmaIds, deleteCode, isMissingCodesTable, isWebDbUnavailable, productsBySigmaIds, sigmaIdsForCode,
} from "../services/webDb.js";

/** Other codes live in AD_STYLE_WEBSITE: if it is not set up yet, search still works without them. */
const codesProblem = (error) => (isMissingCodesTable(error)
  ? "Other codes are not set up yet: run sql/add-other-codes.sql in SSMS."
  : "The website database (AD_STYLE_WEBSITE) is not connected yet, so other codes can't be used.");
async function safeCodes(fn, fallback) {
  try {
    return await fn();
  } catch (error) {
    if (isWebDbUnavailable(error) || isMissingCodesTable(error)) return fallback;
    throw error;
  }
}
import { badRequest, conflict, notFound } from "../utils/http.js";

const router = Router();

/** Wraps a handler: SQL connectivity problems become 503; other SQL errors a generic 500 (logged server-side). */
const sigmaRoute = (handler) => async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (error) {
    if (sigma.isSigmaUnavailable(error)) {
      console.warn(`Sigma SQL unavailable (${error.code || error.name}): ${req.method} ${req.originalUrl}`);
      return res.status(503).json({ error: "Sigma database unavailable. The rest of the dashboard keeps working; try again shortly.", sigma: "unavailable" });
    }
    if (error?.name === "RequestError" || error?.name === "TransactionError") {
      console.error(`Sigma query failed: ${req.method} ${req.originalUrl}: ${error.message}`);
      return res.status(500).json({ error: "The Sigma query failed." });
    }
    return next(error);
  }
};

const threshold = async () => 5;
const businessDataUnavailable = (_req, res) => res.status(503).json({
  error: "This business-data operation is unavailable until its SQL repository is implemented.",
});

/* ---------- health ---------- */
router.get("/health", sigmaRoute(async (_req, res) => {
  res.json(await sigma.health());
}));

/* ---------- products ---------- */
router.get("/categories", sigmaRoute(async (_req, res) => {
  res.json({ categories: await sigma.listCategories() });
}));

const productsQuery = z.object({
  search: z.string().max(100).optional().default(""),
  category: z.string().max(64).optional().default(""),
  stock: z.enum(["all", "in", "low", "out", "negative"]).default("all"),
  sort: z.enum(["id", "id-desc", "name", "stock-asc", "stock-desc"]).default("id"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).passthrough();

router.get("/products", validate(productsQuery.extend({
  website: z.enum(["all", "published", "hidden", "published-no-images"]).default("all"),
}), "query"), sigmaRoute(async (req, res) => {
  const { website, ...rest } = req.q;
  if (website !== "all") return businessDataUnavailable(req, res);
  const thr = await threshold();
  // Saved other codes (e.g. the executive's 7994 -> BA-3598) are searched too, exact match only.
  const codeMatches = rest.search.trim() ? await safeCodes(() => sigmaIdsForCode(rest.search), []) : [];
  // Printed tag numbers (sticker / batch code), if Sigma lets us read them; exact match only.
  const batchMatches = rest.search.trim() ? await sigma.batchesForPrintedCode(rest.search) : [];
  const q = { ...rest, codeMatches, batchMatches };
  const result = await sigma.listProducts({ ...q, threshold: thr });
  if (result.total === 0 && rest.search.trim()) {
    result.suggestions = await sigma.suggestBatches(rest.search);
    result.printedCodesReadable = await sigma.canReadBatchTable();
  }
  // Fetch otherCodes, sizes, matched batches, and SQL website links in parallel (saves 3+ Tailscale round-trips!)
  const productIds = result.items.map((p) => p.id);
  const matchedBatchNos = result.items.map((p) => p.matchedBatch).filter(Boolean);
  let webDbDown = false;
  const [otherCodes, sizes, matched, webProducts] = await Promise.all([
    safeCodes(() => codesForSigmaIds(productIds), new Map()),
    sigma.sizesInStockByIds(productIds),
    sigma.batchesByNos(matchedBatchNos),
    productsBySigmaIds(productIds).catch((error) => {
      if (!isWebDbUnavailable(error)) throw error;
      webDbDown = true;
      return new Map();
    }),
  ]);
  result.items = result.items.map((p) => {
    const b = p.matchedBatch ? matched.get(p.matchedBatch) : null;
    const wp = webProducts.get(p.id);
    return {
      ...p,
      otherCodes: otherCodes.get(p.id) || [],
      sizesInStock: sizes.get(p.id) || [],
      matchedBatchInfo: b && b.productId === p.id ? { batchNo: b.batchNo, size: b.size, colour: b.colour, stock: b.stock } : null,
      reactWebsite: wp ? {
        linked: true,
        websiteProductId: wp.productId,
        status: wp.visible ? "published" : "draft",
        name: wp.name,
        sku: wp.sku,
        category: wp.category,
      } : { linked: false, status: webDbDown ? "unknown" : "not_added" },
    };
  });
  res.json(result);
}));

/* ---------- Sigma listing workflows remain disabled until migrated to SQL ---------- */
router.get("/listings/:id", businessDataUnavailable);
router.put("/listings/:id", can("catalog:write"), businessDataUnavailable);
router.post("/listings/bulk", can("catalog:write"), businessDataUnavailable);

// The id is taken verbatim from the URL path (Express decodes %XX); no trimming or case change.
router.get("/products/:id", sigmaRoute(async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 16) throw notFound("Sigma product");
  // Run Sigma detail, batches, SQL other codes, SQL website link, and threshold in parallel!
  let otherCodesError = null;
  let websiteLinkStatus = "not_added";
  const [detail, batches, otherCodes, webMap, thr] = await Promise.all([
    sigma.getProduct(id),
    sigma.getBatches(id),
    codesForSigmaIds([id]).catch((error) => {
      if (!isWebDbUnavailable(error) && !isMissingCodesTable(error)) throw error;
      otherCodesError = codesProblem(error);
      return new Map();
    }),
    productsBySigmaIds([id]).catch((error) => {
      if (!isWebDbUnavailable(error)) throw error;
      websiteLinkStatus = "unknown";
      return new Map();
    }),
    threshold(),
  ]);
  if (!detail) throw notFound("Sigma product");
  const wp = webMap.get(id);
  let websiteLink = null;
  if (wp) {
    websiteLink = {
      websiteProductId: wp.productId,
      name: wp.name,
      sku: wp.sku,
      websiteVisible: Boolean(wp.visible),
      status: wp.visible ? "published" : "draft",
      websiteCategory: wp.category || "",
    };
    websiteLinkStatus = websiteLink.status;
  }
  res.json({
    ...detail,
    batches,
    otherCodes: otherCodes.get(id) || [],
    otherCodesError,
    websiteLink,
    websiteLinkStatus,
    threshold: thr,
  });
}));

/* ---------- other codes (saved in AD_STYLE_WEBSITE; Sigma is never changed) ---------- */
router.post("/codes", can("catalog:write"), validate(z.object({
  sigmaId: z.string().min(1).max(16),
  code: z.string().trim().min(1, "Enter the other code.").max(40, "Use at most 40 characters."),
  label: z.string().trim().max(60).default(""),
})), sigmaRoute(async (req, res) => {
  const { sigmaId, code, label } = req.body;
  if (sigmaId !== sigmaId.trim()) throw notFound("Sigma product");
  const rows = await sigma.stockByIds([sigmaId]);
  if (!rows.some((r) => r.id === sigmaId)) throw notFound("Sigma product");
  const same = await sigma.listProducts({ search: code, limit: 5 });
  const clash = same.items.find((p) => p.id !== sigmaId && (p.exactIdMatch || p.matchedBatch));
  if (clash) throw conflict(`“${code}” is already the Sigma ID or batch number of ${clash.id}. Use a different code.`);
  try {
    res.status(201).json({ code: await addCode({ sigmaId, code, label, by: req.user?.name }) });
  } catch (error) {
    if (isWebDbUnavailable(error) || isMissingCodesTable(error)) return res.status(503).json({ error: codesProblem(error) });
    throw error;
  }
}));

router.delete("/codes/:codeId", can("catalog:write"), sigmaRoute(async (req, res) => {
  try {
    res.json({ ok: true, ...(await deleteCode({ id: req.params.codeId })) });
  } catch (error) {
    if (isWebDbUnavailable(error) || isMissingCodesTable(error)) return res.status(503).json({ error: codesProblem(error) });
    throw error;
  }
}));

router.get("/products/:id/batches", sigmaRoute(async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 16) throw notFound("Sigma product");
  const result = await sigma.getBatches(id);
  if (!result.batches.length && !(await sigma.stockByIds([id])).some((r) => r.id === id)) throw notFound("Sigma product");
  res.json(result);
}));

router.get("/stock/summary", sigmaRoute(async (_req, res) => {
  res.json(await sigma.stockSummary(await threshold()));
}));

/* ---------- read-only Sigma offline historical sales (separate from online Commerce SQL) ---------- */
const ymd = z.string().refine(offlineSales.isValidYmd, "Use a valid date like 2026-12-01.");
const defaultSalesRange = () => {
  const to = offlineSales.localTodayKey();
  return { from: offlineSales.addDays(to, -29), to };
};
const salesRangeQuery = z.object({ from: ymd.optional(), to: ymd.optional() }).passthrough();
function resolveSalesRange(q) {
  const defaults = defaultSalesRange();
  const from = q.from || defaults.from;
  const to = q.to || defaults.to;
  if (from > to) throw badRequest("The start date must be on or before the end date.");
  return { from, to };
}

async function readOnlineSalesChannel(from, to) {
  if (!commerceSqlEnabled()) {
    return {
      available: false,
      source: "Website orders (Commerce SQL disabled)",
      orders: 0,
      cancelled: 0,
      revenue: 0,
      units: 0,
    };
  }
  const start = offlineSales.zonedMidnight(from);
  const end = offlineSales.zonedMidnight(offlineSales.addDays(to, 1));
  try {
    const [ranges, daily] = await Promise.all([
      customerCommerceSql.salesByRanges([{ key: "range", start, end }]),
      customerCommerceSql.salesDailyReport({ from: start, toExclusive: end, timeZone: offlineSales.STORE_TIMEZONE }),
    ]);
    const bucket = ranges[0] || { orders: 0, cancelled: 0, revenue: 0 };
    const cancelled = Number(bucket.cancelled || 0);
    const nonCancelledOrders = Math.max(0, Number(bucket.orders || 0) - cancelled);
    const units = daily.reduce((sum, row) => sum + Number(row.units || 0), 0);
    return {
      available: true,
      source: "Website orders (SQL Server), cancelled orders excluded",
      orders: nonCancelledOrders,
      cancelled,
      revenue: Math.round((Number(bucket.revenue || 0) + Number.EPSILON) * 100) / 100,
      units,
    };
  } catch (error) {
    console.warn(`Commerce SQL unavailable for sales/channels (${error?.code || error?.name}): ${error?.message || "error"}`);
    return {
      available: false,
      source: "Website orders (Commerce SQL unavailable)",
      orders: 0,
      cancelled: 0,
      revenue: 0,
      units: 0,
    };
  }
}

router.get("/sales/channels", validate(salesRangeQuery, "query"), sigmaRoute(async (req, res) => {
  const { from, to } = resolveSalesRange(req.q);
  const [online, offline] = await Promise.all([
    readOnlineSalesChannel(from, to),
    offlineSales.offlineSalesSummary(from, to)
      .then((summary) => ({ available: true, ...summary }))
      .catch((error) => {
        if (!offlineSales.isSigmaUnavailable(error)) throw error;
        return { available: false, error: "Sigma database unavailable" };
      }),
  ]);
  if (!offline.available) {
    return res.status(503).json({
      error: "Sigma database unavailable. The rest of the dashboard keeps working; try again shortly.",
      sigma: "unavailable",
      from,
      to,
      timeZone: offlineSales.STORE_TIMEZONE,
      online,
      offline,
      combined: { available: false, reason: "Offline (Sigma) is unavailable right now" },
    });
  }
  res.json({
    from,
    to,
    timeZone: offlineSales.STORE_TIMEZONE,
    online,
    offline,
    // Website orders never enter Sigma, so online + offline does not double-count.
    combined: {
      available: true,
      revenue: Math.round(((online.revenue + offline.netInvoiced) + Number.EPSILON) * 100) / 100,
      orders: online.orders + offline.bills,
    },
  });
}));

router.get("/sales/daily", validate(salesRangeQuery, "query"), sigmaRoute(async (req, res) => {
  const { from, to } = resolveSalesRange(req.q);
  res.json({
    from,
    to,
    timeZone: offlineSales.STORE_TIMEZONE,
    revenueField: offlineSales.OFFLINE_REVENUE_FIELD,
    days: await offlineSales.offlineSalesDaily(from, to),
  });
}));

router.get("/sales/top-products", validate(salesRangeQuery.extend({
  limit: z.coerce.number().int().min(1).max(50).default(10),
}), "query"), sigmaRoute(async (req, res) => {
  const { from, to } = resolveSalesRange(req.q);
  res.json({
    from,
    to,
    timeZone: offlineSales.STORE_TIMEZONE,
    products: await offlineSales.offlineTopProducts(from, to, req.q.limit),
  });
}));

/* ---------- read-only Sigma offline shop bills list & itemized detail ---------- */
const MAX_SIGMA_CACHE = 200;
function createSwrCache({ freshMs, staleMs }) {
  const store = new Map();
  const inflight = new Map();
  const set = (key, data) => {
    if (store.size >= MAX_SIGMA_CACHE) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }
    store.set(key, { data, at: Date.now() });
  };
  return (key, loader) => {
    const hit = store.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && age < freshMs) return Promise.resolve(hit.data);
    const run = () => {
      if (inflight.has(key)) return inflight.get(key);
      const p = Promise.resolve().then(loader).then((data) => {
        if (data !== null && data !== undefined) set(key, data);
        return data;
      }).finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, p);
      return p;
    };
    if (hit && age < staleMs) {
      run().catch(() => {});
      return Promise.resolve(hit.data);
    }
    return run();
  };
}
const billsListSwr = createSwrCache({ freshMs: 20_000, staleMs: 90_000 });
const billDetailSwr = createSwrCache({ freshMs: 120_000, staleMs: 600_000 });

const billsQuery = z.object({
  search: z.string().max(40).optional().default(""),
  from: ymd.optional(),
  to: ymd.optional(),
  sort: z.enum(["newest", "oldest", "amount-desc", "amount-asc"]).default("newest"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).passthrough();

router.get("/bills", validate(billsQuery, "query"), sigmaRoute(async (req, res) => {
  const { search, from, to, sort, page, limit } = req.q;
  if (from && to && from > to) throw badRequest("The start date must be on or before the end date.");
  const customerEnabled = sigmaCustomer360Enabled();
  const cacheKey = JSON.stringify({ search, from, to, sort, page, limit, customerEnabled });
  const result = await billsListSwr(cacheKey, async () => {
    // Run Sigma bill list and Customer 360 index load in parallel to eliminate a sequential Tailscale round-trip.
    const [bills, index] = await Promise.all([
      offlineSales.offlineListBills({ search, from, to, sort, page, limit }),
      customerEnabled
        ? loadSigmaCustomerIndex().catch((error) => {
          console.warn(`Sigma Customer 360 enrichment unavailable (${error?.code || error?.name || "error"}).`);
          return null;
        })
        : Promise.resolve(null),
    ]);
    if (customerEnabled && bills.items?.length) {
      bills.items = bills.items.map((item) => {
        const discountPercent = discountPercentFor(item.gross, item.discounts);
        const meta = index?.adminBillsByNo?.get(item.billNo);
        if (!meta) return { ...item, discountPercent };
        return {
          ...item,
          discountPercent,
          customerLabel: meta.name,
          customerPhone: meta.phone,
          customerType: meta.customerType,
          customerLinked: meta.linked,
          matchStatus: meta.matchStatus,
          profileKey: meta.profileKey,
        };
      });
      if (index) bills.customerFieldsEnabled = true;
    }
    return bills;
  });
  res.json(result);
}));

router.get("/bills/:billNo", sigmaRoute(async (req, res) => {
  const billNo = req.params.billNo;
  if (!billNo || billNo !== billNo.trim() || billNo.length > 40) throw notFound("Offline bill");
  const customerEnabled = sigmaCustomer360Enabled();
  const enriched = await billDetailSwr(`${customerEnabled ? "c1" : "c0"}:${billNo}`, async () => {
    // Run itemized bill fetch and Customer 360 lookup in parallel.
    const [bill, index] = await Promise.all([
      offlineSales.offlineBillDetail(billNo),
      customerEnabled
        ? loadSigmaCustomerIndex().catch((error) => {
          console.warn(`Sigma Customer 360 detail unavailable (${error?.code || error?.name || "error"}).`);
          return null;
        })
        : Promise.resolve(null),
    ]);
    if (!bill) return null;
    const originalAmount = Number(bill.discounts?.originalMrpSubtotal || bill.subtotal || 0);
    const discountTotal = Number(bill.discounts?.total || 0);
    const out = {
      ...bill,
      originalAmount,
      discountPercent: discountPercentFor(originalAmount, discountTotal),
    };
    const customer = index?.adminBillsByNo?.get(bill.billNo);
    if (customer) {
      out.customer = customer;
      out.customerFieldsEnabled = true;
    }
    return out;
  });
  if (!enriched) throw notFound("Offline bill");
  res.json({ bill: enriched });
}));

/* Manual bill-to-customer linking stays disabled until sql/migrations/006-offline-bill-links.sql is approved & applied (never writes to Sigma). */
router.post("/bills/:billNo/link", can("customers:write"), (_req, res) => res.status(503).json({
  error: "Offline bill customer linking requires the approved dbo.OfflineBillCustomerLinks migration in AD_STYLE_COMMERCE (Sigma remains read-only).",
}));

/* ---------- product intelligence (owner/manager only — purchase cost & profit) ---------- */
const productIntelQuery = z.object({
  search: z.string().max(100).optional().default(""),
  category: z.string().max(64).optional().default(""),
  stock: z.enum(["all", "in", "zero", "negative"]).default("all"),
  costStatus: z.enum(["all", "purchase_verified", "opening_stock_estimate", "cost_unavailable", "multi_rate", "profitable", "loss"]).default("all"),
  sort: z.enum([
    "profit-desc", "profit-asc", "margin-desc", "margin-asc",
    "purchase-desc", "purchase-asc", "sales-desc", "sales-asc",
    "stock-desc", "stock-value-desc", "name", "id",
  ]).default("profit-desc"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).passthrough();

router.get("/product-intelligence", can("reports:read"), validate(productIntelQuery, "query"), sigmaRoute(async (req, res) => {
  res.json(await profitAnalytics.listProductIntelligence(req.q));
}));

const profitReportQuery = z.object({
  period: z.enum(["weekly", "monthly", "yearly"]).default("monthly"),
  anchor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().default(""),
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
}).passthrough();

router.get("/profit-report", can("reports:read"), validate(profitReportQuery, "query"), sigmaRoute(async (req, res) => {
  res.json(await profitAnalytics.getProfitPeriodReport(req.q));
}));

router.get("/product-intelligence/:id", can("reports:read"), sigmaRoute(async (req, res) => {
  const detail = await profitAnalytics.getProductIntelligenceDetail(req.params.id);
  if (!detail) throw notFound("Product");
  res.json(detail);
}));

/* ---------- product mapping is a SQL business-data workflow ---------- */
router.get("/mapping", businessDataUnavailable);
router.put("/mapping/:productId", can("catalog:write"), businessDataUnavailable);
router.delete("/mapping/:productId", can("catalog:write"), businessDataUnavailable);

export default router;
