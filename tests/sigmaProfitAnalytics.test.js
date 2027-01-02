import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  buildProductIntelligenceItem,
  computeCustomerProfit,
  getProductIntelligenceDetail,
  isLikelyMrpPlaceholder,
  listProductIntelligence,
  resetProductIntelligenceCache,
  unitCostExGstFromPurchase,
  unitCostExGstFromTransaction,
} from "../server/src/services/sigmaProfitAnalytics.js";
import { PERMISSIONS } from "../server/src/middleware/auth.js";

test("unitCostExGstFromPurchase handles GST-inclusive and GST-exclusive purchase lines accurately", () => {
  // Verified Sigma pattern: Price = ex-GST, CostRate = Price * (1 + GST%)
  assert.equal(
    unitCostExGstFromPurchase({ price: 285.71, costRate: 300, gstPercent: 5, inclusiveType: true }),
    285.71,
  );
  // Zero-GST / exclusive cost rate equal to Price
  assert.equal(
    unitCostExGstFromPurchase({ price: 8, costRate: 8, gstPercent: 0, inclusiveType: false }),
    8,
  );
  // Inclusive CostRate only (Price missing)
  assert.equal(
    unitCostExGstFromPurchase({ price: 0, costRate: 1050, gstPercent: 5, inclusiveType: true }),
    1000,
  );
  // Missing both -> null (never invents 0)
  assert.equal(
    unitCostExGstFromPurchase({ price: 0, costRate: 0, gstPercent: 5, inclusiveType: true }),
    null,
  );
});

test("unitCostExGstFromTransaction distinguishes purchase-backed inc-GST vs opening-stock ex-GST", () => {
  // Verified SIB-970 BA-3458: CostRate=799 inc-GST 5% -> 760.95 ex-GST
  assert.equal(
    unitCostExGstFromTransaction({ costRateIncGst: 799, gstPercent: 5, costSource: "purchase_verified" }),
    760.95,
  );
  // Verified BA-3220 opening stock: InclusiveType=false -> ProductCost=1100.85 already ex-GST
  assert.equal(
    unitCostExGstFromTransaction({ costRateIncGst: 1100.85, gstPercent: 5, costSource: "opening_stock_estimate", openingInclusive: false }),
    1100.85,
  );
  assert.equal(
    unitCostExGstFromTransaction({ costRateIncGst: 0, gstPercent: 5, costSource: "purchase_verified" }),
    null,
  );
});

test("1. Complete purchase + sales data computes exact ex-GST profit and margin (SIB-969 BA-3750)", () => {
  const item = buildProductIntelligenceItem({
    id: "BA-3750",
    shortName: "CULT-1002-1PC-Crusoe",
    category: "MENS WEAR",
    hsnCode: "6203",
    gstInSlab: 1,
    gstOutSlab: 1,
    stock: 37,
    purchLines: 2,
    purchBills: 1,
    distinctPurchRates: 1,
    minPurchPrice: 128.89,
    maxPurchPrice: 128.89,
    lastPurchPrice: 128.89,
    lastPurchCostRate: 135.33,
    lastPurchGstPct: 5,
    lastPurchInclusive: true,
    openLines: 0,
    salesLines: 2,
    unitsSold: 2,
    unitsReturned: 0,
    salesBeforeGst: 360,
    returnBeforeGst: 0,
    salesNetAmount: 378,
    returnNetAmount: 0,
    salesNetCostRate: 270.66,
    returnNetCostRate: 0,
    salesSigmaProfit: 107.34,
    returnSigmaProfit: 0,
    lastSaleQty: 1,
    lastSaleBeforeGst: 180,
    lastSaleIncPrice: 189,
    lastSaleMrp: 189,
    lastSaleGstPct: 5,
    lastSaleCostRate: 135.33,
  });

  assert.equal(item.costSource, "purchase_verified");
  assert.equal(item.purchaseRateExGst, 128.89);
  assert.equal(item.salesRateExGst, 180);
  // Unit profit = 180 - 128.89 = 51.11; Margin = 51.11 / 180 * 100 = 28.39%
  assert.equal(item.unitProfitExGst, 51.11);
  assert.equal(item.profitMarginPct, 28.39);
  // Stock purchase value = 128.89 * 37 = 4768.93; Est. stock profit = 51.11 * 37 = 1891.07
  assert.equal(item.stockPurchaseValue, 4768.93);
  assert.equal(item.estimatedStockProfit, 1891.07);
  assert.equal(item.estimatedStockProfitLabel, "Estimate (not realized)");
  assert.equal(item.realized.sigmaReportedProfitIncGst, 107.34);
});

test("2. Missing purchase cost returns null profit and Cost unavailable label (never invents 0)", () => {
  const item = buildProductIntelligenceItem({
    id: "BA-3811",
    shortName: "PURE+-VLD-34",
    category: "Footwear",
    stock: 0,
    purchLines: 0,
    openLines: 0,
    salesLines: 0,
  });
  assert.equal(item.costSource, "cost_unavailable");
  assert.equal(item.costLabel, "Cost unavailable");
  assert.equal(item.purchaseRateExGst, null);
  assert.equal(item.unitProfitExGst, null);
  assert.equal(item.profitMarginPct, null);
  assert.equal(item.stockPurchaseValue, null);
  assert.equal(item.estimatedStockProfit, null);
});

test("3. Zero stock and negative stock clamp potential stock value safely to 0 while keeping realized history", () => {
  const zero = buildProductIntelligenceItem({
    id: "ZERO-1",
    shortName: "Sold Out Shoe",
    stock: 0,
    purchLines: 1,
    lastPurchPrice: 300,
    lastPurchCostRate: 315,
    lastPurchGstPct: 5,
    salesLines: 2,
    unitsSold: 2,
    salesBeforeGst: 1000,
    salesNetCostRate: 630,
    lastSaleQty: 1,
    lastSaleBeforeGst: 500,
    lastSaleGstPct: 5,
  });
  assert.equal(zero.stockStatus, "zero");
  assert.equal(zero.stockPurchaseValue, 0);
  assert.equal(zero.estimatedStockProfit, 0);
  assert.equal(zero.realized.unitsSold, 2);
  assert.equal(zero.realized.profitExGst, 400);

  const neg = buildProductIntelligenceItem({
    id: "NEG-1",
    shortName: "Oversold Item",
    stock: -2,
    purchLines: 1,
    lastPurchPrice: 300,
    lastPurchCostRate: 315,
    lastPurchGstPct: 5,
    lastSaleQty: 1,
    lastSaleBeforeGst: 500,
    lastSaleGstPct: 5,
  });
  assert.equal(neg.stockStatus, "negative");
  assert.equal(neg.availableStock, 0);
  assert.equal(neg.stockPurchaseValue, 0);
  assert.equal(neg.estimatedStockProfit, 0);
});

test("4. Multiple purchase rates are flagged clearly with min/max range", () => {
  const item = buildProductIntelligenceItem({
    id: "BA-4195",
    shortName: "Multi Rate Shirt",
    stock: 12,
    purchLines: 5,
    purchBills: 3,
    distinctPurchRates: 2,
    minPurchPrice: 295.24,
    maxPurchPrice: 352.38,
    lastPurchPrice: 352.38,
    lastPurchCostRate: 370,
    lastPurchGstPct: 5,
    lastSaleQty: 1,
    lastSaleBeforeGst: 600,
    lastSaleGstPct: 5,
  });
  assert.equal(item.hasMultiplePurchaseRates, true);
  assert.equal(item.distinctPurchaseRates, 2);
  assert.equal(item.minPurchaseRateExGst, 295.24);
  assert.equal(item.maxPurchaseRateExGst, 352.38);
  assert.equal(item.purchaseBillCount, 3);
});

test("5. OpeningStock MRP placeholder detection separates estimated costs from verified purchase costs", () => {
  assert.equal(isLikelyMrpPlaceholder({ openingCost: 1100.85, mrp: 1299 }), true); // 1299 / 1.18
  assert.equal(isLikelyMrpPlaceholder({ openingCost: 1299, mrp: 1299 }), true); // exact MRP
  assert.equal(isLikelyMrpPlaceholder({ openingCost: 500, mrp: 1299 }), false); // real wholesale cost

  const openOnly = buildProductIntelligenceItem({
    id: "BA-3220",
    shortName: "ALBUS SLIP",
    stock: 4,
    purchLines: 0,
    openLines: 1,
    lastOpenCost: 1100.85,
    salesLines: 1,
    lastSaleMrp: 1299,
    lastSaleIncPrice: 1299,
    lastSaleBeforeGst: 1237.14,
    lastSaleQty: 1,
    lastSaleGstPct: 5,
    gstInSlab: 1,
    gstOutSlab: 1,
  });
  assert.equal(openOnly.costSource, "opening_stock_estimate");
  assert.equal(openOnly.costNeedsVerification, true);
  assert.equal(openOnly.costLabel, "Opening Stock (Verify Cost)");
});

test("6 & 7. Discounted sales line (SIB-968 BA-4131) and returned product restore COGS accurately", () => {
  const item = buildProductIntelligenceItem({
    id: "BA-4131",
    shortName: "LINEN",
    stock: 87,
    purchLines: 1,
    purchBills: 1,
    distinctPurchRates: 1,
    minPurchPrice: 285.71,
    maxPurchPrice: 285.71,
    lastPurchPrice: 285.71,
    lastPurchCostRate: 300,
    lastPurchGstPct: 5,
    salesLines: 2,
    unitsSold: 2,
    unitsReturned: 1,
    salesBeforeGst: 1141.9, // 2 units @ 570.95 ex-GST after 50% discount
    returnBeforeGst: -570.95, // 1 returned unit
    salesNetAmount: 1199,
    returnNetAmount: -599.5,
    salesNetCostRate: 600, // 2 * 300 inc-GST
    returnNetCostRate: -300, // -1 * 300 inc-GST restored!
    salesSigmaProfit: 599,
    returnSigmaProfit: -299.5,
    lastSaleQty: 1,
    lastSaleBeforeGst: 570.95,
    lastSaleIncPrice: 599.5,
    lastSaleMrp: 1199,
    lastSaleGstPct: 5,
    lastSaleCostRate: 300,
  });

  // Net realized: 1 unit sold, rev ex-GST = 570.95, cost ex-GST = (600 - 300)/1.05 = 285.71
  assert.equal(item.realized.netUnitsSold, 1);
  assert.equal(item.realized.revenueExGst, 570.95);
  assert.equal(item.realized.costExGst, 285.71);
  assert.equal(item.realized.profitExGst, 285.24);
  assert.equal(item.realized.marginPct, 49.96);
});

test("8, 9 & 10. Customer 360 profit handles multiple bills, bill-level discounts, returns, and missing cost honestly", () => {
  const productCostMeta = new Map([
    ["P-DISC", { costSource: "purchase_verified", gstInPct: 5 }],
    ["P-RET", { costSource: "purchase_verified", gstInPct: 5 }],
    ["P-OPEN", { costSource: "opening_stock_estimate", gstInPct: 5 }],
  ]);

  // Customer A: 2 bills, bill-level discount on B1, return on B2
  const custA = computeCustomerProfit({
    financeRows: [
      { billNo: "SIB-1", netAmount: 1050, discount1: 105, discount2: 0, pointsDiscount: 0, gst: 50, returnNetAmount: 0, netInvoiceAmount: 945 },
      { billNo: "SIB-2", netAmount: 525, discount1: 0, discount2: 0, pointsDiscount: 0, gst: 25, returnNetAmount: -525, netInvoiceAmount: 0 },
    ],
    somRows: [
      { billNo: "SIB-1", type: "Bill", productId: "P-DISC", outputQty: 1, beforeGst: 1000, gstPercent: 5, costRate: 525, discount1: 0, discount2: 0, sigmaProfit: 525 },
      { billNo: "SIB-2", type: "Bill", productId: "P-RET", outputQty: 1, beforeGst: 500, gstPercent: 5, costRate: 315, discount1: 0, discount2: 0, sigmaProfit: 210 },
      { billNo: "SIB-2", type: "Return", productId: "P-RET", inputQty: 1, beforeGst: -500, gstPercent: 5, costRate: 315, discount1: 0, discount2: 0, sigmaProfit: -210 },
    ],
    productCostMeta,
  });

  assert.equal(custA.totalBills, 2);
  assert.equal(custA.totalItemsSold, 2);
  assert.equal(custA.totalItemsReturned, 1);
  assert.equal(custA.totalItemsPurchased, 1);
  assert.equal(custA.totalBillDiscounts, 105);
  assert.equal(custA.totalReturns, -525);
  assert.equal(custA.totalSales, 945);
  assert.equal(custA.averageBillValue, 472.5);
  assert.equal(custA.costStatus, "complete");
  // B1: rev ex-GST 1000 - (105 / 1.05 = 100) = 900; cost ex-GST = 525 / 1.05 = 500; profit = 400
  // B2: 1 sold + 1 returned -> rev 0, cost 0, profit 0
  assert.equal(custA.grossProfitExGst, 400);
  assert.equal(custA.profitMarginPct, 44.44);

  // Customer B: opening-stock-only items -> never invents false profit number
  const custB = computeCustomerProfit({
    financeRows: [{ billNo: "SIB-3", netAmount: 1299, discount1: 0, gst: 61.86, returnNetAmount: 0, netInvoiceAmount: 1299 }],
    somRows: [{ billNo: "SIB-3", type: "Bill", productId: "P-OPEN", outputQty: 1, beforeGst: 1237.14, gstPercent: 5, costRate: 1100.85, sigmaProfit: 198.15 }],
    productCostMeta,
  });
  assert.equal(custB.costStatus, "opening_estimate");
  assert.equal(custB.grossProfitExGst, null);
  assert.equal(custB.profitMarginPct, null);
  assert.equal(custB.costCoverage.openingEstimateLines, 1);

  // Customer C: no cost history at all
  const custC = computeCustomerProfit({
    financeRows: [{ billNo: "SIB-4", netAmount: 500, discount1: 0, gst: 23.81, returnNetAmount: 0, netInvoiceAmount: 500 }],
    somRows: [{ billNo: "SIB-4", type: "Bill", productId: "UNKNOWN", outputQty: 1, beforeGst: 476.19, gstPercent: 5, costRate: 0, sigmaProfit: 0 }],
    productCostMeta,
  });
  assert.equal(custC.costStatus, "unavailable");
  assert.equal(custC.grossProfitExGst, null);
  assert.equal(custC.profitMarginPct, null);

  // Near-zero promotional line (e.g. Rs. 0.01 Paper Bag) suppresses extreme % distortion
  const custBag = computeCustomerProfit({
    financeRows: [{ billNo: "SIB-BAG", netAmount: 0.01, discount1: 0, gst: 0, returnNetAmount: 0, netInvoiceAmount: 0.01 }],
    somRows: [{ billNo: "SIB-BAG", type: "Bill", productId: "P-DISC", outputQty: 1, beforeGst: 0.01, gstPercent: 18, costRate: 16, sigmaProfit: -15.99 }],
    productCostMeta,
  });
  assert.equal(custBag.grossProfitExGst, -15.23);
  assert.equal(custBag.profitMarginPct, null);
});

test("listProductIntelligence supports search, filters, sorting, and graceful image fallback", async () => {
  resetProductIntelligenceCache();
  const fakeQuery = async () => [
    { id: "A-1", shortName: "Alpha Shoe", category: "Footwear", stock: 10, purchLines: 1, lastPurchPrice: 300, lastPurchCostRate: 315, lastPurchGstPct: 5, lastSaleQty: 1, lastSaleBeforeGst: 700, lastSaleGstPct: 5 },
    { id: "B-1", shortName: "Beta Shirt", category: "MENS WEAR", stock: 0, purchLines: 1, lastPurchPrice: 200, lastPurchCostRate: 210, lastPurchGstPct: 5, lastSaleQty: 1, lastSaleBeforeGst: 300, lastSaleGstPct: 5 },
    { id: "C-1", shortName: "Gamma Missing", category: "Footwear", stock: 0, purchLines: 0, openLines: 0, salesLines: 0 },
  ];
  const res = await listProductIntelligence(
    { sort: "profit-desc", page: 1, limit: 10 },
    { query: fakeQuery, loadImages: async () => { throw new Error("webDb down"); } },
  );
  assert.equal(res.total, 3);
  assert.equal(res.items[0].id, "A-1"); // profit 400
  assert.equal(res.items[1].id, "B-1"); // profit 100
  assert.equal(res.items[2].id, "C-1"); // null pushed last
  assert.equal(res.summary.costUnavailableCount, 1);

  const filtered = await listProductIntelligence(
    { category: "Footwear", stock: "in" },
    { query: fakeQuery, loadImages: async () => new Map() },
  );
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0].id, "A-1");

  // Combines mixed-case duplicate categories ("Footwear" + "FOOTWEAR" -> "FOOTWEAR")
  resetProductIntelligenceCache();
  const mixedCatQuery = async () => [
    { id: "F-1", shortName: "Shoe One", category: "Footwear", stock: 5, purchLines: 1, lastPurchPrice: 300, lastPurchCostRate: 315, lastPurchGstPct: 5, lastSaleQty: 1, lastSaleBeforeGst: 600, lastSaleGstPct: 5 },
    { id: "F-2", shortName: "Shoe Two", category: "FOOTWEAR", stock: 3, purchLines: 1, lastPurchPrice: 400, lastPurchCostRate: 420, lastPurchGstPct: 5, lastSaleQty: 1, lastSaleBeforeGst: 800, lastSaleGstPct: 5 },
    { id: "M-1", shortName: "Shirt One", category: "MENS WEAR", stock: 2, purchLines: 1, lastPurchPrice: 200, lastPurchCostRate: 210, lastPurchGstPct: 5, lastSaleQty: 1, lastSaleBeforeGst: 500, lastSaleGstPct: 5 },
  ];
  const combined = await listProductIntelligence(
    { category: "FOOTWEAR", page: 1, limit: 10 },
    { query: mixedCatQuery, loadImages: async () => new Map() },
  );
  assert.deepEqual(combined.categories, ["FOOTWEAR", "MENS WEAR"]);
  assert.equal(combined.total, 2);
  assert.ok(combined.items.every((i) => i.category === "FOOTWEAR"));

  const detail = await getProductIntelligenceDetail("A-1", {
    query: async (sqlText) => (sqlText.includes("WITH PurchAgg") ? await fakeQuery() : []),
    loadImages: async () => new Map(),
  });
  assert.equal(detail.product.id, "A-1");
  assert.ok(detail.formula.unitProfit.includes("ex-GST"));
});

test("security: reports:read excludes staff and sigmaProfitAnalytics.js never selects PII or OtherInfo4", () => {
  assert.deepEqual(PERMISSIONS["reports:read"], ["owner", "manager"]);
  const src = fs.readFileSync(new URL("../server/src/services/sigmaProfitAnalytics.js", import.meta.url), "utf8");
  // Ensure SQL queries never reference Remarks1..20 or OtherInfo4
  const sqlLiterals = src.match(/`[\s\S]*?`/g) || [];
  for (const q of sqlLiterals) {
    assert.ok(!/\bRemarks\d+\b/i.test(q), `Found Remarks column in SQL: ${q.slice(0, 120)}`);
    assert.ok(!/\bOtherInfo4\b/i.test(q), `Found OtherInfo4 in SQL: ${q.slice(0, 120)}`);
  }
});

test("Weekly, Monthly, and Yearly profit closing reports compute exact period boundaries and separate Opening Stock", async () => {
  const { resolveProfitPeriodRange, computeProfitPeriodReport } = await import("../server/src/services/sigmaProfitAnalytics.js");

  const wk = resolveProfitPeriodRange({ period: "weekly", anchor: "2027-01-02" }); // Saturday -> Mon 2026-12-28..Sun 2027-01-03
  assert.equal(wk.from, "2026-12-28");
  assert.equal(wk.to, "2027-01-03");
  assert.equal(wk.toExclusive, "2027-01-04");
  assert.equal(wk.granularity, "day");

  const mo = resolveProfitPeriodRange({ period: "monthly", year: 2026, month: 12 });
  assert.equal(mo.from, "2026-12-01");
  assert.equal(mo.to, "2026-12-31");
  assert.equal(mo.toExclusive, "2027-01-01");

  const yr = resolveProfitPeriodRange({ period: "yearly", year: 2026 });
  assert.equal(yr.from, "2026-01-01");
  assert.equal(yr.to, "2026-12-31");
  assert.equal(yr.toExclusive, "2027-01-01");
  assert.equal(yr.granularity, "month");

  const productMetaMap = new Map([
    ["P-1", { id: "P-1", name: "Verified Shoe", category: "FOOTWEAR", costSource: "purchase_verified", gstInPct: 5 }],
    ["P-2", { id: "P-2", name: "Opening Shoe", category: "FOOTWEAR", costSource: "opening_stock_estimate", gstInPct: 5 }],
  ]);

  const report = computeProfitPeriodReport({
    range: mo,
    financeRows: [
      { billNo: "B1", date: "2026-12-05", netAmount: 1050, discount1: 105, discount2: 0, pointsDiscount: 0, gst: 50, cgst: 25, sgst: 25, igst: 0, returnNetAmount: 0, netInvoiceAmount: 945, invoiceAmount: 945, cash: 500, gpay: 445, card: 0 },
      { billNo: "B2", date: "2026-12-10", netAmount: 525, discount1: 0, discount2: 0, pointsDiscount: 0, gst: 25, cgst: 12.5, sgst: 12.5, igst: 0, returnNetAmount: -525, netInvoiceAmount: 0, invoiceAmount: 0, cash: 0, gpay: 0, card: 0 },
    ],
    somRows: [
      { billNo: "B1", type: "Bill", productId: "P-1", outputQty: 1, beforeGst: 1000, gstPercent: 5, costRate: 525, discount1: 0, discount2: 0, sigmaProfit: 525 },
      { billNo: "B2", type: "Bill", productId: "P-2", outputQty: 1, beforeGst: 500, gstPercent: 5, costRate: 450, discount1: 0, discount2: 0, sigmaProfit: 75 },
      { billNo: "B2", type: "Return", productId: "P-2", inputQty: 1, beforeGst: -500, gstPercent: 5, costRate: 450, discount1: 0, discount2: 0, sigmaProfit: -75 },
    ],
    productMetaMap,
  });

  assert.equal(report.summary.bills, 2);
  assert.equal(report.summary.netInvoicedIncGst, 945);
  assert.equal(report.summary.billDiscounts, 105);
  assert.equal(report.summary.returnsIncGst, -525);
  // Only P-1 is verified: rev ex-GST = 1000 - (105 / 1.05 = 100) = 900; cost ex-GST = 525 / 1.05 = 500; profit = 400
  assert.equal(report.summary.verifiedProfitExGst, 400);
  assert.equal(report.summary.verifiedMarginPct, 44.44);
  assert.equal(report.summary.openingLines, 2);
  assert.equal(report.payments.cash, 500);
  assert.equal(report.payments.upiTotal, 445);
  assert.equal(report.categories[0].category, "FOOTWEAR");
});
