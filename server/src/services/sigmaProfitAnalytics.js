/*
 * Read-only Sigma Product Intelligence & Customer 360 Profit Analytics (AD_STYLES2026).
 *
 * Security & data integrity rules:
 *  - Every query uses readQuery() via the existing read-only login adstyle_web_ro (zero writes/grants).
 *  - NEVER selects Remarks1..20, Account, customer names, phone numbers, or obfuscated OtherInfo4.
 *  - Customer profit joins ONLY by exact bill numbers supplied by adstyle_customer_ro (26-column scope).
 *  - Master_Inventory_Product.PPurchaseRate is verified 0 on all 981 products; true cost comes from
 *    Trans_Inventory_SOM (Purchase > OpeningStock > Sales CostRate), with OpeningStock placeholder
 *    costs explicitly flagged as opening_stock_estimate and NEVER mixed into verified profit totals.
 *  - Profit formulas (ex-GST basis, matching Indian GST accounting):
 *      Unit profit (ex-GST)  = Net sales value (ex-GST) - comparable purchase cost (ex-GST)
 *      Profit margin %       = Profit / Net sales value (ex-GST) * 100
 *      Stock purchase value  = Unit purchase cost (ex-GST) * max(available stock, 0)
 *      Est. stock profit     = Unit profit (ex-GST) * max(available stock, 0)  [ESTIMATE, not realized]
 *  - Sigma's raw inc-GST CostRate & Profit are preserved alongside in detail views for cross-checking.
 */
import { readQuery, sql } from "./sqlServer.js";
import { isWebDbUnavailable, productsBySigmaIds } from "./webDb.js";

const round2 = (v) => Math.round((Number(v ?? 0) + Number.EPSILON) * 100) / 100;
const n = (v) => Number(v ?? 0);

const GST_SLAB_PCT = new Map([
  [1, 5],
  [2, 12],
  [3, 18],
  [4, 28],
  [5, 0],
  [6, 3],
  [7, 0.25],
  [8, 28],
]);

/** Convert Sigma GST slab id to percentage when explicit line GSTPercentage is missing. */
export function gstPercentFromSlab(slab, fallback = 0) {
  const num = Number(slab);
  if (GST_SLAB_PCT.has(num)) return GST_SLAB_PCT.get(num);
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** Ex-GST unit cost derived from a purchase line (prefers exact Price ex-GST when CostRate = Price*(1+GST)). */
export function unitCostExGstFromPurchase({ price, costRate, gstPercent, inclusiveType }) {
  const p = n(price);
  const cr = n(costRate);
  const g = Math.max(0, n(gstPercent));
  if (p > 0 && cr > 0) {
    // Verified Sigma rule: on 4,441 / 4,505 purchase lines, Price is ex-GST and CostRate = Price*(1+GST).
    if (Math.abs(cr - p * (1 + g / 100)) < 0.15) return round2(p);
    // On 39 lines, CostRate == Price (zero input tax or exclusive cost rate already net).
    if (Math.abs(cr - p) < 0.05) return round2(inclusiveType && g > 0 ? cr / (1 + g / 100) : cr);
    return round2(p);
  }
  if (cr > 0) return round2(g > 0 ? cr / (1 + g / 100) : cr);
  if (p > 0) return round2(inclusiveType && g > 0 ? p / (1 + g / 100) : p);
  return null;
}

/** Ex-GST unit cost derived from a sales/return line's exact historical CostRate. */
export function unitCostExGstFromTransaction({
  costRateIncGst,
  gstPercent,
  costSource,
  openingInclusive = false,
}) {
  const cr = n(costRateIncGst);
  if (!(cr > 0)) return null;
  const g = Math.max(0, n(gstPercent));
  if (costSource === "opening_stock_estimate" && !openingInclusive) {
    // Verified: OpeningStock.ProductCost has InclusiveType=false and was copied raw into Sales.CostRate.
    return round2(cr);
  }
  return round2(g > 0 ? cr / (1 + g / 100) : cr);
}

/** Detect OpeningStock-only rows where Sigma stored MRP or MRP/(1+GST) instead of wholesale cost. */
export function isLikelyMrpPlaceholder({ openingCost, mrp, salePriceInc }) {
  const oc = n(openingCost);
  const refMrp = n(mrp) || n(salePriceInc);
  if (!(oc > 0) || !(refMrp > 0)) return false;
  if (Math.abs(oc - refMrp) < 1.5) return true;
  if (Math.abs(oc - refMrp / 1.18) < 1.5) return true;
  if (Math.abs(oc - refMrp / 1.12) < 1.5) return true;
  if (Math.abs(oc - refMrp / 1.05) < 1.5) return true;
  return oc >= refMrp * 0.78;
}

/** Build a single honest Product Intelligence item from aggregated SQL row + optional website image. */
export function buildProductIntelligenceItem(row, websiteInfo = null) {
  const stock = n(row.stock);
  const availableStock = Math.max(0, stock);
  const gstOutPct = n(row.lastSaleGstPct) > 0
    ? n(row.lastSaleGstPct)
    : gstPercentFromSlab(row.gstOutSlab, 0);
  const gstInPct = n(row.lastPurchGstPct) > 0
    ? n(row.lastPurchGstPct)
    : gstPercentFromSlab(row.gstInSlab, gstOutPct);

  const hasPurchase = n(row.purchLines) > 0 && (n(row.lastPurchPrice) > 0 || n(row.lastPurchCostRate) > 0);
  const hasOpening = n(row.openLines) > 0 && n(row.lastOpenCost) > 0;
  const hasSalesCost = n(row.salesLines) > 0 && n(row.lastSaleCostRate) > 0;

  let costSource = "cost_unavailable";
  let costLabel = "Cost unavailable";
  let costBasis = null;
  let purchaseRateExGst = null;
  let purchaseRateIncGst = null;
  let costNeedsVerification = false;

  if (hasPurchase) {
    costSource = "purchase_verified";
    costLabel = "Purchase Bill (Verified)";
    costBasis = "purchase_history";
    purchaseRateExGst = unitCostExGstFromPurchase({
      price: row.lastPurchPrice,
      costRate: row.lastPurchCostRate,
      gstPercent: row.lastPurchGstPct,
      inclusiveType: row.lastPurchInclusive === true || row.lastPurchInclusive === 1,
    });
    purchaseRateIncGst = n(row.lastPurchCostRate) > 0
      ? round2(row.lastPurchCostRate)
      : (purchaseRateExGst != null ? round2(purchaseRateExGst * (1 + gstInPct / 100)) : null);
  } else if (hasOpening) {
    costSource = "opening_stock_estimate";
    costBasis = "opening_stock";
    purchaseRateExGst = round2(row.lastOpenCost);
    purchaseRateIncGst = round2(n(row.lastOpenCost) * (1 + gstInPct / 100));
    costNeedsVerification = isLikelyMrpPlaceholder({
      openingCost: row.lastOpenCost,
      mrp: row.lastSaleMrp,
      salePriceInc: row.lastSaleIncPrice,
    }) || n(row.salesLines) === 0;
    costLabel = costNeedsVerification ? "Opening Stock (Verify Cost)" : "Opening Stock";
  } else if (hasSalesCost) {
    costSource = "sales_cost_only";
    costLabel = "Sales Tx Cost";
    costBasis = "sales_cost_rate";
    purchaseRateIncGst = round2(row.lastSaleCostRate);
    purchaseRateExGst = unitCostExGstFromTransaction({
      costRateIncGst: row.lastSaleCostRate,
      gstPercent: gstInPct,
      costSource: "purchase_verified",
    });
  }

  // Sales rate basis: prefer latest actual non-zero sale rate ex-GST, else MRP ex-GST.
  const soldQtyLatest = n(row.lastSaleQty);
  const lastSaleBeforeGst = n(row.lastSaleBeforeGst);
  let salesRateExGst = null;
  let salesRateIncGst = null;
  let salesRateSource = "unavailable";

  if (soldQtyLatest > 0 && lastSaleBeforeGst > 0) {
    salesRateExGst = round2(lastSaleBeforeGst / soldQtyLatest);
    salesRateIncGst = n(row.lastSaleIncPrice) > 0
      ? round2(row.lastSaleIncPrice)
      : round2(salesRateExGst * (1 + gstOutPct / 100));
    salesRateSource = "last_sale";
  } else if (n(row.lastSaleIncPrice) > 0) {
    salesRateIncGst = round2(row.lastSaleIncPrice);
    salesRateExGst = round2(gstOutPct > 0 ? salesRateIncGst / (1 + gstOutPct / 100) : salesRateIncGst);
    salesRateSource = "last_sale";
  } else if (n(row.lastSaleMrp) > 0) {
    salesRateIncGst = round2(row.lastSaleMrp);
    salesRateExGst = round2(gstOutPct > 0 ? salesRateIncGst / (1 + gstOutPct / 100) : salesRateIncGst);
    salesRateSource = "mrp_estimate";
  }

  const canComputeUnitProfit = purchaseRateExGst != null && salesRateExGst != null && salesRateExGst > 0;
  const unitProfitExGst = canComputeUnitProfit ? round2(salesRateExGst - purchaseRateExGst) : null;
  const profitMarginPct = canComputeUnitProfit ? round2((unitProfitExGst / salesRateExGst) * 100) : null;

  const stockPurchaseValue = purchaseRateExGst != null ? round2(purchaseRateExGst * availableStock) : null;
  const estimatedStockProfit = unitProfitExGst != null ? round2(unitProfitExGst * availableStock) : null;

  // Realized historical sales / returns (strictly line-level CostRate at sale time)
  const unitsSold = n(row.unitsSold);
  const unitsReturned = n(row.unitsReturned);
  const netUnitsSold = unitsSold - unitsReturned;
  const realizedRevenueExGst = round2(n(row.salesBeforeGst) + n(row.returnBeforeGst));
  const realizedRevenueIncGst = round2(n(row.salesNetAmount) + n(row.returnNetAmount));
  const realizedSigmaProfit = round2(n(row.salesSigmaProfit) + n(row.returnSigmaProfit));
  const rawRealizedCostInc = round2(n(row.salesNetCostRate) + n(row.returnNetCostRate));
  const realizedCostExGst = hasPurchase
    ? round2(gstInPct > 0 ? rawRealizedCostInc / (1 + gstInPct / 100) : rawRealizedCostInc)
    : (hasOpening ? round2(rawRealizedCostInc) : null);
  const realizedProfitExGst = (unitsSold > 0 || unitsReturned > 0) && realizedCostExGst != null
    ? round2(realizedRevenueExGst - realizedCostExGst)
    : null;
  const realizedMarginPct = realizedProfitExGst != null && realizedRevenueExGst >= 1
    ? round2((realizedProfitExGst / realizedRevenueExGst) * 100)
    : null;

  const distinctPurchRates = n(row.distinctPurchRates);
  const name = String(row.shortName || "").trim() || String(row.name || "").trim() || String(row.id || "");

  return {
    id: String(row.id),
    code: String(row.id),
    name,
    shortName: String(row.shortName || "").trim(),
    category: String(row.category || "").trim().replace(/\s+/g, " ").toUpperCase() || "UNCATEGORIZED",
    hsnCode: String(row.hsnCode || "").trim(),
    gstOutputPercent: gstOutPct,
    gstInputPercent: gstInPct,
    imageUrl: websiteInfo?.imageUrl || null,
    stock,
    availableStock,
    stockStatus: stock < 0 ? "negative" : stock === 0 ? "zero" : "in",
    costSource,
    costLabel,
    costBasis,
    costNeedsVerification,
    purchaseRateExGst,
    purchaseRateIncGst,
    minPurchaseRateExGst: n(row.minPurchPrice) > 0 ? round2(row.minPurchPrice) : null,
    maxPurchaseRateExGst: n(row.maxPurchPrice) > 0 ? round2(row.maxPurchPrice) : null,
    purchaseBillCount: n(row.purchBills),
    hasMultiplePurchaseRates: distinctPurchRates > 1,
    distinctPurchaseRates: distinctPurchRates,
    salesRateExGst,
    salesRateIncGst,
    salesRateSource,
    unitProfitExGst,
    profitMarginPct,
    stockPurchaseValue,
    estimatedStockProfit,
    estimatedStockProfitLabel: estimatedStockProfit != null ? "Estimate (not realized)" : null,
    realized: {
      unitsSold,
      unitsReturned,
      netUnitsSold,
      revenueExGst: realizedRevenueExGst,
      revenueIncGst: realizedRevenueIncGst,
      costExGst: realizedCostExGst,
      profitExGst: realizedProfitExGst,
      marginPct: realizedMarginPct,
      sigmaReportedCostIncGst: rawRealizedCostInc,
      sigmaReportedProfitIncGst: realizedSigmaProfit,
      lastSaleDate: row.lastSaleDate || null,
      lastPurchaseDate: row.lastPurchDate || null,
    },
  };
}

/** In-memory SWR cache (60s TTL, singleflight) matching sigmaOfflineSales.js speed profile. */
const INTEL_TTL_MS = 60_000;
let intelCache = { at: 0, promise: null, data: null };

export function resetProductIntelligenceCache() {
  intelCache = { at: 0, promise: null, data: null };
}

const PRODUCT_INTEL_SQL = `
  WITH PurchAgg AS (
    SELECT ProductName AS pid,
           COUNT(*) AS purchLines,
           COUNT(DISTINCT VNO) AS purchBills,
           COUNT(DISTINCT NULLIF(ROUND(Price, 2), 0)) AS distinctPurchRates,
           MIN(NULLIF(Price, 0)) AS minPurchPrice,
           MAX(NULLIF(Price, 0)) AS maxPurchPrice,
           MAX(CAST([Date] AS date)) AS lastPurchDate
    FROM dbo.Trans_Inventory_SOM
    WHERE FormName = N'Purchase' AND ISNULL(InputQty, 0) > 0
    GROUP BY ProductName
  ),
  LastPurch AS (
    SELECT pid, Price, CostRate, GSTPercentage, InclusiveType
    FROM (
      SELECT ProductName AS pid, Price, CostRate, GSTPercentage, InclusiveType,
             ROW_NUMBER() OVER (PARTITION BY ProductName ORDER BY [Date] DESC, AID DESC) AS rn
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Purchase' AND ISNULL(InputQty, 0) > 0 AND (ISNULL(Price, 0) > 0 OR ISNULL(CostRate, 0) > 0)
    ) x WHERE rn = 1
  ),
  OpenAgg AS (
    SELECT ProductName AS pid,
           COUNT(*) AS openLines,
           MAX(NULLIF(ProductCost, 0)) AS lastOpenCost
    FROM dbo.Trans_Inventory_SOM
    WHERE FormName = N'OpeningStock' AND ISNULL(InputQty, 0) > 0
    GROUP BY ProductName
  ),
  SalesAgg AS (
    SELECT ProductName AS pid,
           SUM(CASE WHEN Type = N'Bill' THEN 1 ELSE 0 END) AS salesLines,
           SUM(CASE WHEN Type = N'Bill' THEN ISNULL(OutputQty, 0) ELSE 0 END) AS unitsSold,
           SUM(CASE WHEN Type = N'Return' THEN ISNULL(InputQty, 0) ELSE 0 END) AS unitsReturned,
           SUM(CASE WHEN Type = N'Bill' THEN ISNULL(BeforeGst, 0) ELSE 0 END) AS salesBeforeGst,
           SUM(CASE WHEN Type = N'Return' THEN ISNULL(BeforeGst, 0) ELSE 0 END) AS returnBeforeGst,
           SUM(CASE WHEN Type = N'Bill' THEN ISNULL(NetAmount, 0) ELSE 0 END) AS salesNetAmount,
           SUM(CASE WHEN Type = N'Return' THEN ISNULL(NetAmount, 0) ELSE 0 END) AS returnNetAmount,
           SUM(CASE WHEN Type = N'Bill' THEN ISNULL(NetCostRate, 0) ELSE 0 END) AS salesNetCostRate,
           SUM(CASE WHEN Type = N'Return' THEN ISNULL(NetCostRate, 0) ELSE 0 END) AS returnNetCostRate,
           SUM(CASE WHEN Type = N'Bill' THEN ISNULL(Profit, 0) ELSE 0 END) AS salesSigmaProfit,
           SUM(CASE WHEN Type = N'Return' THEN ISNULL(Profit, 0) ELSE 0 END) AS returnSigmaProfit,
           MAX(CASE WHEN Type = N'Bill' THEN CAST([Date] AS date) END) AS lastSaleDate
    FROM dbo.Trans_Inventory_SOM
    WHERE FormName = N'Sales'
    GROUP BY ProductName
  ),
  LastSale AS (
    SELECT pid, OutputQty, BeforeGst, InclusivePrice, MRP, GSTPercentage, CostRate
    FROM (
      SELECT ProductName AS pid, OutputQty, BeforeGst, InclusivePrice, MRP, GSTPercentage, CostRate,
             ROW_NUMBER() OVER (PARTITION BY ProductName ORDER BY [Date] DESC, AID DESC) AS rn
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Sales' AND Type = N'Bill' AND ISNULL(OutputQty, 0) > 0
    ) x WHERE rn = 1
  )
  SELECT
    p.ID AS id,
    p.Name AS name,
    p.ShortName AS shortName,
    p.Category AS category,
    p.HSNCode AS hsnCode,
    p.GSTInterStateInput AS gstInSlab,
    p.GSTInterStateOutput AS gstOutSlab,
    ISNULL(p.Stock, 0) AS stock,
    ISNULL(pa.purchLines, 0) AS purchLines,
    ISNULL(pa.purchBills, 0) AS purchBills,
    ISNULL(pa.distinctPurchRates, 0) AS distinctPurchRates,
    pa.minPurchPrice,
    pa.maxPurchPrice,
    pa.lastPurchDate,
    lp.Price AS lastPurchPrice,
    lp.CostRate AS lastPurchCostRate,
    lp.GSTPercentage AS lastPurchGstPct,
    lp.InclusiveType AS lastPurchInclusive,
    ISNULL(oa.openLines, 0) AS openLines,
    oa.lastOpenCost,
    ISNULL(sa.salesLines, 0) AS salesLines,
    ISNULL(sa.unitsSold, 0) AS unitsSold,
    ISNULL(sa.unitsReturned, 0) AS unitsReturned,
    ISNULL(sa.salesBeforeGst, 0) AS salesBeforeGst,
    ISNULL(sa.returnBeforeGst, 0) AS returnBeforeGst,
    ISNULL(sa.salesNetAmount, 0) AS salesNetAmount,
    ISNULL(sa.returnNetAmount, 0) AS returnNetAmount,
    ISNULL(sa.salesNetCostRate, 0) AS salesNetCostRate,
    ISNULL(sa.returnNetCostRate, 0) AS returnNetCostRate,
    ISNULL(sa.salesSigmaProfit, 0) AS salesSigmaProfit,
    ISNULL(sa.returnSigmaProfit, 0) AS returnSigmaProfit,
    sa.lastSaleDate,
    ls.OutputQty AS lastSaleQty,
    ls.BeforeGst AS lastSaleBeforeGst,
    ls.InclusivePrice AS lastSaleIncPrice,
    ls.MRP AS lastSaleMrp,
    ls.GSTPercentage AS lastSaleGstPct,
    ls.CostRate AS lastSaleCostRate
  FROM dbo.Master_Inventory_Product p
  LEFT JOIN PurchAgg pa ON pa.pid = p.ID
  LEFT JOIN LastPurch lp ON lp.pid = p.ID
  LEFT JOIN OpenAgg oa ON oa.pid = p.ID
  LEFT JOIN SalesAgg sa ON sa.pid = p.ID
  LEFT JOIN LastSale ls ON ls.pid = p.ID
  ORDER BY p.ID ASC
`;

async function loadAllProductIntelligence({ query = readQuery, force = false } = {}) {
  if (!force && query === readQuery && intelCache.data && Date.now() - intelCache.at < INTEL_TTL_MS) {
    return intelCache.data;
  }
  if (!force && query === readQuery && intelCache.promise) return intelCache.promise;

  const task = (async () => {
    const rows = await query(PRODUCT_INTEL_SQL);
    const items = rows.map((r) => buildProductIntelligenceItem(r, null));
    const categories = [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));

    let purchaseVerifiedCount = 0;
    let openingEstimateCount = 0;
    let costUnavailableCount = 0;
    let multiRateCount = 0;
    let zeroStockCount = 0;
    let negativeStockCount = 0;
    let verifiedStockPurchaseValue = 0;
    let verifiedEstimatedStockProfit = 0;
    let verifiedRealizedRevenueExGst = 0;
    let verifiedRealizedProfitExGst = 0;
    let openingStockValue = 0;

    for (const item of items) {
      if (item.costSource === "purchase_verified") {
        purchaseVerifiedCount += 1;
        if (item.stockPurchaseValue != null) verifiedStockPurchaseValue = round2(verifiedStockPurchaseValue + item.stockPurchaseValue);
        if (item.estimatedStockProfit != null) verifiedEstimatedStockProfit = round2(verifiedEstimatedStockProfit + item.estimatedStockProfit);
        if (item.realized.profitExGst != null) {
          verifiedRealizedRevenueExGst = round2(verifiedRealizedRevenueExGst + item.realized.revenueExGst);
          verifiedRealizedProfitExGst = round2(verifiedRealizedProfitExGst + item.realized.profitExGst);
        }
      } else if (item.costSource === "opening_stock_estimate") {
        openingEstimateCount += 1;
        if (item.stockPurchaseValue != null) openingStockValue = round2(openingStockValue + item.stockPurchaseValue);
      } else if (item.costSource === "cost_unavailable") {
        costUnavailableCount += 1;
      }
      if (item.hasMultiplePurchaseRates) multiRateCount += 1;
      if (item.stock === 0) zeroStockCount += 1;
      if (item.stock < 0) negativeStockCount += 1;
    }

    const payload = {
      items,
      categories,
      summary: {
        totalProducts: items.length,
        purchaseVerifiedCount,
        openingEstimateCount,
        costUnavailableCount,
        multiRateCount,
        zeroStockCount,
        negativeStockCount,
        verifiedStockPurchaseValue,
        verifiedEstimatedStockProfit,
        verifiedRealizedRevenueExGst,
        verifiedRealizedProfitExGst,
        verifiedRealizedMarginPct: verifiedRealizedRevenueExGst > 0
          ? round2((verifiedRealizedProfitExGst / verifiedRealizedRevenueExGst) * 100)
          : null,
        openingStockValue,
        basisNote: "Verified KPI totals include only Purchase-backed products (ex-GST revenue minus ex-GST purchase cost). Opening Stock placeholder values are separated to avoid distorted margins.",
      },
      generatedAt: new Date().toISOString(),
    };
    if (query === readQuery) {
      intelCache = { at: Date.now(), promise: null, data: payload };
    }
    return payload;
  })();

  if (query === readQuery) {
    intelCache.promise = task.finally(() => {
      if (intelCache.promise === task) intelCache.promise = null;
    });
  }
  return task;
}

const compareNullable = (a, b, desc = false) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return desc ? b - a : a - b;
};

/** Paginated Product Intelligence listing with search, filters, sorting, and graceful image enrichment. */
export async function listProductIntelligence(
  {
    search = "",
    category = "",
    stock = "all",
    costStatus = "all",
    sort = "profit-desc",
    page = 1,
    limit = 25,
  } = {},
  { query = readQuery, loadImages = productsBySigmaIds } = {},
) {
  const data = await loadAllProductIntelligence({ query });
  const needle = String(search || "").trim().toLowerCase();
  const cat = String(category || "").trim().toLowerCase();

  let filtered = data.items;
  if (needle) {
    filtered = filtered.filter((i) => (
      i.id.toLowerCase().includes(needle)
      || i.name.toLowerCase().includes(needle)
      || i.category.toLowerCase().includes(needle)
      || i.hsnCode.toLowerCase().includes(needle)
    ));
  }
  if (cat) {
    filtered = filtered.filter((i) => i.category.toLowerCase() === cat);
  }
  if (stock === "in") filtered = filtered.filter((i) => i.stock > 0);
  else if (stock === "zero") filtered = filtered.filter((i) => i.stock === 0);
  else if (stock === "negative") filtered = filtered.filter((i) => i.stock < 0);

  if (costStatus === "purchase_verified") filtered = filtered.filter((i) => i.costSource === "purchase_verified");
  else if (costStatus === "opening_stock_estimate") filtered = filtered.filter((i) => i.costSource === "opening_stock_estimate");
  else if (costStatus === "cost_unavailable") filtered = filtered.filter((i) => i.costSource === "cost_unavailable");
  else if (costStatus === "multi_rate") filtered = filtered.filter((i) => i.hasMultiplePurchaseRates);
  else if (costStatus === "profitable") filtered = filtered.filter((i) => i.unitProfitExGst != null && i.unitProfitExGst > 0);
  else if (costStatus === "loss") filtered = filtered.filter((i) => i.unitProfitExGst != null && i.unitProfitExGst < 0);

  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case "profit-asc": return compareNullable(a.unitProfitExGst, b.unitProfitExGst, false) || a.id.localeCompare(b.id);
      case "profit-desc": return compareNullable(a.unitProfitExGst, b.unitProfitExGst, true) || a.id.localeCompare(b.id);
      case "margin-desc": return compareNullable(a.profitMarginPct, b.profitMarginPct, true) || a.id.localeCompare(b.id);
      case "margin-asc": return compareNullable(a.profitMarginPct, b.profitMarginPct, false) || a.id.localeCompare(b.id);
      case "purchase-desc": return compareNullable(a.purchaseRateExGst, b.purchaseRateExGst, true) || a.id.localeCompare(b.id);
      case "purchase-asc": return compareNullable(a.purchaseRateExGst, b.purchaseRateExGst, false) || a.id.localeCompare(b.id);
      case "sales-desc": return compareNullable(a.salesRateExGst, b.salesRateExGst, true) || a.id.localeCompare(b.id);
      case "sales-asc": return compareNullable(a.salesRateExGst, b.salesRateExGst, false) || a.id.localeCompare(b.id);
      case "stock-desc": return (b.stock - a.stock) || a.id.localeCompare(b.id);
      case "stock-value-desc": return compareNullable(a.stockPurchaseValue, b.stockPurchaseValue, true) || a.id.localeCompare(b.id);
      case "name": return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
      case "id":
      default: return a.id.localeCompare(b.id);
    }
  });

  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 25), 1), 100);
  const total = sorted.length;
  const pages = Math.max(1, Math.ceil(total / safeLimit));
  const safePage = Math.min(Math.max(Math.trunc(Number(page) || 1), 1), pages);
  const start = (safePage - 1) * safeLimit;
  const pageItems = sorted.slice(start, start + safeLimit);

  // Enrich ONLY the current page's image URLs (bounded, non-fatal if website DB is down).
  let imageMap = new Map();
  if (pageItems.length && typeof loadImages === "function") {
    imageMap = await loadImages(pageItems.map((p) => p.id)).catch((err) => {
      if (!isWebDbUnavailable(err)) console.warn(`Product image enrichment skipped: ${err?.code || err?.name}`);
      return new Map();
    });
  }
  const items = pageItems.map((item) => {
    const wp = imageMap.get(item.id);
    const img = wp?.primaryImage || wp?.imageUrl || (Array.isArray(wp?.images) ? wp.images[0] : null) || null;
    return img ? { ...item, imageUrl: typeof img === "string" ? img : (img.url || null) } : item;
  });

  return {
    items,
    total,
    page: safePage,
    limit: safeLimit,
    pages,
    categories: data.categories,
    summary: data.summary,
    generatedAt: data.generatedAt,
  };
}

/** Detailed view for one Sigma product: formula proof, purchase-rate history, and recent sales/returns. */
export async function getProductIntelligenceDetail(
  productId,
  { query = readQuery, loadImages = productsBySigmaIds } = {},
) {
  const id = String(productId || "").trim();
  if (!id || id.length > 40) return null;

  const data = await loadAllProductIntelligence({ query });
  const item = data.items.find((i) => i.id.toUpperCase() === id.toUpperCase());
  if (!item) return null;

  const [purchaseHistory, recentSales, imageMap] = await Promise.all([
    query(`
      SELECT TOP 25
        VNO AS billNo,
        CAST([Date] AS date) AS date,
        CAST(ISNULL(InputQty, 0) AS decimal(19,2)) AS qty,
        CAST(ISNULL(Price, 0) AS decimal(19,2)) AS rateExGst,
        CAST(ISNULL(CostRate, 0) AS decimal(19,2)) AS rateIncGst,
        CAST(ISNULL(GSTPercentage, 0) AS decimal(19,2)) AS gstPercent,
        CAST(ISNULL(NetAmount, 0) AS decimal(19,2)) AS lineTotalIncGst,
        InclusiveType AS inclusive
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Purchase' AND ProductName = @pid AND ISNULL(InputQty, 0) > 0
      ORDER BY [Date] DESC, AID DESC
    `, { pid: { type: sql.NVarChar(80), value: item.id } }),
    query(`
      SELECT TOP 30
        VNO AS billNo,
        Type AS type,
        CAST([Date] AS date) AS date,
        CAST(CASE WHEN Type = N'Return' THEN -ISNULL(InputQty, 0) ELSE ISNULL(OutputQty, 0) END AS decimal(19,2)) AS qty,
        CAST(ISNULL(MRP, 0) AS decimal(19,2)) AS mrp,
        CAST(ISNULL(InclusivePrice, 0) AS decimal(19,2)) AS unitSaleIncGst,
        CAST(ISNULL(DiscountAmount1, 0) + ISNULL(DiscountAmount2, 0) AS decimal(19,2)) AS lineDiscount,
        CAST(ISNULL(BeforeGst, 0) AS decimal(19,2)) AS revenueExGst,
        CAST(ISNULL(GSTPercentage, 0) AS decimal(19,2)) AS gstPercent,
        CAST(ISNULL(NetAmount, 0) AS decimal(19,2)) AS revenueIncGst,
        CAST(ISNULL(CostRate, 0) AS decimal(19,2)) AS txCostRateIncGst,
        CAST(ISNULL(NetCostRate, 0) AS decimal(19,2)) AS txNetCostIncGst,
        CAST(ISNULL(Profit, 0) AS decimal(19,2)) AS sigmaProfitIncGst
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Sales' AND ProductName = @pid
      ORDER BY [Date] DESC, AID DESC
    `, { pid: { type: sql.NVarChar(80), value: item.id } }),
    typeof loadImages === "function"
      ? loadImages([item.id]).catch(() => new Map())
      : Promise.resolve(new Map()),
  ]);

  const wp = imageMap.get(item.id);
  const img = wp?.primaryImage || wp?.imageUrl || (Array.isArray(wp?.images) ? wp.images[0] : null) || null;
  const txSales = recentSales.map((r) => {
    const isReturn = String(r.type || "").toLowerCase() === "return";
    const sign = isReturn ? -1 : 1;
    const qtyAbs = Math.abs(n(r.qty));
    const unitCostExGst = unitCostExGstFromTransaction({
      costRateIncGst: r.txCostRateIncGst,
      gstPercent: item.costSource === "purchase_verified" ? item.gstInputPercent : 0,
      costSource: item.costSource,
      openingInclusive: false,
    });
    const txCostExGst = unitCostExGst != null ? round2(sign * unitCostExGst * qtyAbs) : null;
    const revExGst = round2(n(r.revenueExGst));
    const profitExGst = txCostExGst != null ? round2(revExGst - txCostExGst) : null;
    return {
      ...r,
      type: isReturn ? "return" : "sale",
      qty: n(r.qty),
      revenueExGst: revExGst,
      txCostExGst,
      profitExGst,
      marginPct: profitExGst != null && Math.abs(revExGst) >= 1 ? round2((profitExGst / Math.abs(revExGst)) * 100) : null,
      sigmaProfitIncGst: round2(r.sigmaProfitIncGst),
    };
  });

  return {
    product: {
      ...item,
      imageUrl: img ? (typeof img === "string" ? img : (img.url || null)) : item.imageUrl,
    },
    formula: {
      unitProfit: "Net sales value (ex-GST) − comparable purchase cost (ex-GST)",
      profitMargin: "(Profit / Net sales value ex-GST) × 100",
      stockPurchaseValue: "Unit purchase cost (ex-GST) × max(available stock, 0)",
      estimatedStockProfit: "Unit profit (ex-GST) × max(available stock, 0) [Estimate, not realized]",
      sigmaCrossCheckNote: "Sigma's own Profit column subtracts inc-GST CostRate from inc-GST NetAmount; both are shown here for exact reconciliation.",
    },
    purchaseHistory: purchaseHistory.map((p) => ({
      ...p,
      qty: n(p.qty),
      rateExGst: round2(p.rateExGst),
      rateIncGst: round2(p.rateIncGst),
      gstPercent: round2(p.gstPercent),
      lineTotalIncGst: round2(p.lineTotalIncGst),
      inclusive: p.inclusive === true || p.inclusive === 1,
    })),
    recentSales: txSales,
  };
}

/**
 * Pure Customer 360 Profit Analytics calculator from Finance headers + SOM lines + product cost-source map.
 * Accounts accurately for:
 *  - Line-level discounts (already netted in BeforeGst)
 *  - Bill-level discounts (DiscountAmount1 + DiscountAmount2 + PointsDiscount, allocated proportionally ex-GST!)
 *  - Returns (negative BeforeGst and negative NetCostRate restore COGS & reduce net items/sales)
 *  - Honest cost coverage (OpeningStock placeholder costs & missing costs are NEVER mixed into verified profit!)
 */
export function computeCustomerProfit({ financeRows = [], somRows = [], productCostMeta = new Map() } = {}) {
  const byBill = new Map();
  let totalBills = 0;
  let totalSalesInc = 0;
  let totalBillDiscounts = 0;
  let totalReturnsInc = 0;

  for (const f of financeRows) {
    const billNo = String(f.billNo || "").trim();
    if (!billNo) continue;
    totalBills += 1;
    const billDisc = round2(n(f.discount1) + n(f.discount2) + n(f.pointsDiscount));
    const netInv = round2(n(f.netInvoiceAmount));
    const retAmt = round2(n(f.returnNetAmount));
    const finGross = round2(n(f.netAmount));
    totalSalesInc = round2(totalSalesInc + netInv);
    totalBillDiscounts = round2(totalBillDiscounts + billDisc);
    totalReturnsInc = round2(totalReturnsInc + retAmt);
    byBill.set(billNo, {
      billNo,
      netInvoiceAmount: netInv,
      finNetAmount: finGross,
      billDiscountInc: billDisc,
      billDiscountExGst: finGross > 0 && n(f.gst) > 0
        ? round2(billDisc / (1 + n(f.gst) / Math.max(0.01, finGross - n(f.gst))))
        : round2(billDisc),
      returnNetAmount: retAmt,
      salesLines: [],
      returnLines: [],
    });
  }

  let totalLineDiscounts = 0;
  let itemsSold = 0;
  let itemsReturned = 0;
  let verifiedCostLines = 0;
  let openingEstimateLines = 0;
  let missingCostLines = 0;
  let verifiedRevenueExGst = 0;
  let verifiedCostExGst = 0;
  let totalRevenueExGst = 0;
  let totalSigmaProfitInc = 0;

  const billProfits = [];

  for (const s of somRows) {
    const billNo = String(s.billNo || "").trim();
    const bucket = byBill.get(billNo);
    if (!bucket) continue;
    const isReturn = String(s.type || "").toLowerCase() === "return";
    if (isReturn) bucket.returnLines.push(s);
    else bucket.salesLines.push(s);
  }

  for (const bucket of byBill.values()) {
    const grossBillBeforeGst = bucket.salesLines.reduce((sum, l) => sum + n(l.beforeGst), 0);
    let billRevExGst = 0;
    let billVerifiedRevExGst = 0;
    let billVerifiedCostExGst = 0;
    let billItemsSold = 0;
    let billItemsReturned = 0;
    let billVerifiedLines = 0;
    let billOpeningLines = 0;
    let billMissingLines = 0;
    let billSigmaProfit = 0;
    let billLineDisc = 0;

    const allLines = [...bucket.salesLines.map((l) => ({ ...l, isReturn: false })), ...bucket.returnLines.map((l) => ({ ...l, isReturn: true }))];
    for (const line of allLines) {
      const sign = line.isReturn ? -1 : 1;
      const qtyAbs = Math.abs(n(line.isReturn ? (line.inputQty || line.qty) : (line.outputQty || line.qty)));
      if (line.isReturn) {
        billItemsReturned += qtyAbs;
        itemsReturned += qtyAbs;
      } else {
        billItemsSold += qtyAbs;
        itemsSold += qtyAbs;
      }
      billLineDisc = round2(billLineDisc + n(line.discount1) + n(line.discount2));
      totalLineDiscounts = round2(totalLineDiscounts + n(line.discount1) + n(line.discount2));
      billSigmaProfit = round2(billSigmaProfit + n(line.sigmaProfit));
      totalSigmaProfitInc = round2(totalSigmaProfitInc + n(line.sigmaProfit));

      // Allocate any bill-level discount proportionally across positive sales lines (ex-GST).
      let allocatedBillDiscExGst = 0;
      if (!line.isReturn && bucket.billDiscountExGst > 0 && grossBillBeforeGst > 0) {
        allocatedBillDiscExGst = (n(line.beforeGst) / grossBillBeforeGst) * bucket.billDiscountExGst;
      }
      const lineRevExGst = round2(n(line.beforeGst) - allocatedBillDiscExGst);
      billRevExGst = round2(billRevExGst + lineRevExGst);
      totalRevenueExGst = round2(totalRevenueExGst + lineRevExGst);

      const meta = productCostMeta.get(String(line.productId || "")) || { costSource: "cost_unavailable", gstInPct: n(line.gstPercent) };
      const txCostInc = Math.abs(n(line.costRate));

      if (meta.costSource === "purchase_verified" && txCostInc > 0) {
        const unitCostExGst = unitCostExGstFromTransaction({
          costRateIncGst: txCostInc,
          gstPercent: meta.gstInPct,
          costSource: "purchase_verified",
        });
        const lineCostExGst = round2(sign * unitCostExGst * qtyAbs);
        billVerifiedRevExGst = round2(billVerifiedRevExGst + lineRevExGst);
        billVerifiedCostExGst = round2(billVerifiedCostExGst + lineCostExGst);
        verifiedRevenueExGst = round2(verifiedRevenueExGst + lineRevExGst);
        verifiedCostExGst = round2(verifiedCostExGst + lineCostExGst);
        billVerifiedLines += 1;
        verifiedCostLines += 1;
      } else if (meta.costSource === "opening_stock_estimate" && txCostInc > 0) {
        billOpeningLines += 1;
        openingEstimateLines += 1;
      } else {
        billMissingLines += 1;
        missingCostLines += 1;
      }
    }

    const billGrossProfit = billVerifiedLines > 0
      ? round2(billVerifiedRevExGst - billVerifiedCostExGst)
      : null;
    const billMarginPct = billGrossProfit != null && billVerifiedRevExGst >= 1
      ? round2((billGrossProfit / billVerifiedRevExGst) * 100)
      : null;
    const billCostStatus = billVerifiedLines > 0 && billOpeningLines === 0 && billMissingLines === 0
      ? "complete"
      : billVerifiedLines > 0
        ? "partial"
        : billOpeningLines > 0
          ? "opening_estimate"
          : "unavailable";

    billProfits.push({
      billNo: bucket.billNo,
      itemsCount: billItemsSold - billItemsReturned,
      revenueExGst: billRevExGst,
      lineDiscount: billLineDisc,
      billDiscount: bucket.billDiscountInc,
      returnAmount: bucket.returnNetAmount,
      grossProfitExGst: billGrossProfit,
      profitMarginPct: billMarginPct,
      sigmaReportedProfitIncGst: billSigmaProfit,
      costStatus: billCostStatus,
      verifiedCostLines: billVerifiedLines,
      openingEstimateLines: billOpeningLines,
      missingCostLines: billMissingLines,
    });
  }

  const totalCostLines = verifiedCostLines + openingEstimateLines + missingCostLines;
  const costStatus = totalCostLines === 0
    ? "unavailable"
    : verifiedCostLines === totalCostLines
      ? "complete"
      : verifiedCostLines > 0
        ? "partial"
        : openingEstimateLines > 0
          ? "opening_estimate"
          : "unavailable";

  const grossProfitExGst = verifiedCostLines > 0
    ? round2(verifiedRevenueExGst - verifiedCostExGst)
    : null;
  const profitMarginPct = grossProfitExGst != null && verifiedRevenueExGst >= 1
    ? round2((grossProfitExGst / verifiedRevenueExGst) * 100)
    : null;

  return {
    totalBills,
    totalSales: totalSalesInc,
    totalRevenueExGst,
    totalItemsSold: itemsSold,
    totalItemsReturned: itemsReturned,
    totalItemsPurchased: itemsSold - itemsReturned,
    totalLineDiscounts,
    totalBillDiscounts,
    totalDiscounts: round2(totalLineDiscounts + totalBillDiscounts),
    totalReturns: totalReturnsInc,
    averageBillValue: totalBills > 0 ? round2(totalSalesInc / totalBills) : 0,
    grossProfitExGst,
    profitMarginPct,
    verifiedRevenueExGst,
    verifiedCostExGst,
    sigmaReportedProfitIncGst: totalSigmaProfitInc,
    costStatus,
    costCoverage: {
      totalLines: totalCostLines,
      verifiedCostLines,
      openingEstimateLines,
      missingCostLines,
    },
    billProfits,
    note: costStatus === "complete"
      ? "All line items matched verified Purchase costs (ex-GST basis; discounts & returns accounted)."
      : costStatus === "partial"
        ? "Profit reflects verified Purchase-backed items only; Opening Stock / missing-cost items are excluded so margin is not distorted."
        : costStatus === "opening_estimate"
          ? "Items on this customer's bills only have Opening Stock values (verify cost in Product Intelligence)."
          : "Purchase cost history unavailable for this customer's bills.",
  };
}

/**
 * Fetch exact Customer 360 Profit Analytics for a customer's bill numbers (strictly from adstyle_web_ro,
 * parameterized IN list, single round-trip — NEVER reads Remarks1..20 or PII).
 */
export async function getCustomerProfitAnalytics(
  billNos = [],
  { query = readQuery } = {},
) {
  const uniqueBills = [...new Set(billNos.map((b) => String(b || "").trim()).filter(Boolean))].slice(0, 500);
  if (!uniqueBills.length) {
    return computeCustomerProfit({ financeRows: [], somRows: [], productCostMeta: new Map() });
  }

  const intel = await loadAllProductIntelligence({ query });
  const productCostMeta = new Map(
    intel.items.map((i) => [i.id, { costSource: i.costSource, gstInPct: i.gstInputPercent }]),
  );

  const params = {};
  const placeholders = uniqueBills.map((b, idx) => {
    const key = `b${idx}`;
    params[key] = { type: sql.NVarChar(40), value: b };
    return `@${key}`;
  }).join(", ");

  const [financeRows, somRows] = await Promise.all([
    query(`
      SELECT
        VNo AS billNo,
        CAST(ISNULL(NetAmount, 0) AS decimal(19,2)) AS netAmount,
        CAST(ISNULL(DiscountAmount1, 0) AS decimal(19,2)) AS discount1,
        CAST(ISNULL(DiscountAmount2, 0) AS decimal(19,2)) AS discount2,
        CAST(ISNULL(PointsDiscount, 0) AS decimal(19,2)) AS pointsDiscount,
        CAST(ISNULL(GST, 0) AS decimal(19,2)) AS gst,
        CAST(ISNULL(ReturnNetAmount, 0) AS decimal(19,2)) AS returnNetAmount,
        CAST(ISNULL(NetInvoiceAmount, 0) AS decimal(19,2)) AS netInvoiceAmount
      FROM dbo.Trans_Inventory_Finance
      WHERE FormName = N'Sales' AND Type = N'Bill' AND VNo IN (${placeholders})
    `, params),
    query(`
      SELECT
        VNO AS billNo,
        Type AS type,
        ProductName AS productId,
        CAST(ISNULL(Qty, 0) AS decimal(19,2)) AS qty,
        CAST(ISNULL(OutputQty, 0) AS decimal(19,2)) AS outputQty,
        CAST(ISNULL(InputQty, 0) AS decimal(19,2)) AS inputQty,
        CAST(ISNULL(DiscountAmount1, 0) AS decimal(19,2)) AS discount1,
        CAST(ISNULL(DiscountAmount2, 0) AS decimal(19,2)) AS discount2,
        CAST(ISNULL(BeforeGst, 0) AS decimal(19,2)) AS beforeGst,
        CAST(ISNULL(GSTPercentage, 0) AS decimal(19,2)) AS gstPercent,
        CAST(ISNULL(CostRate, 0) AS decimal(19,2)) AS costRate,
        CAST(ISNULL(Profit, 0) AS decimal(19,2)) AS sigmaProfit
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Sales' AND VNO IN (${placeholders})
    `, params),
  ]);

  return computeCustomerProfit({ financeRows, somRows, productCostMeta });
}
