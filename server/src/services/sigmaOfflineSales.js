/*
 * Read-only access to Sigma offline (in-store) historical sales data (AD_STYLES2026).
 *
 * Kept separate from services/sigma.js so the inventory service stays strictly physical-stock-only.
 * Every query is a fixed, parameterised SELECT sent through readQuery() (assertReadOnlySql() guard +
 * always-rolled-back READ_COMMITTED transaction) using the read-only login adstyle_web_ro.
 *
 * Verified facts and safety rules:
 *  - Source of offline bill revenue: dbo.Trans_Inventory_Finance (FormName = N'Sales', Type = N'Bill').
 *  - Revenue column: NetInvoiceAmount (already reflects return adjustments in verified daily examples).
 *    DO NOT subtract ReturnNetAmount a second time.
 *  - InvoiceAmount is returned alongside NetInvoiceAmount for rounding/reconciliation transparency
 *    (verified totals across 1,299 bills, 2026-05-22..2026-12-22: NetInvoiceAmount Rs.14,90,709.57 vs
 *    InvoiceAmount Rs.14,90,705.00; delta Rs.4.57).
 *  - Authendication = 0 for both normal sales and returns: DO NOT filter on Authendication.
 *  - Trans_Inventory_SOM.NetAmount is NOT final bill revenue (e.g. SI-1: SOM Rs.1,359 vs Finance
 *    NetInvoiceAmount Rs.951.30). SOM is queried ONLY for unit counts and best-sellers ranking.
 *  - Zero PII: NEVER select Remarks1..20, Account, customer names, phone numbers, or cost (OtherInfo4).
 */
import { readQuery, sql } from "./sqlServer.js";
import { canReadBatchTable, isRealSize, isSigmaUnavailable } from "./sigma.js";

export const STORE_TIMEZONE = process.env.STORE_TIMEZONE || "Asia/Kolkata";
export const OFFLINE_REVENUE_FIELD = "NetInvoiceAmount";

export const OFFLINE_UNVERIFIED_NOTES = Object.freeze([
  "Revenue uses Finance NetInvoiceAmount (returns already reflected; ReturnNetAmount is not subtracted a second time).",
  "NetInvoiceAmount vs InvoiceAmount shows a small rounding delta (verified 22 May–22 Dec 2026: ₹14,90,709.57 vs ₹14,90,705.00, delta ₹4.57) pending final owner confirmation.",
  "Authendication is not filtered because both normal sales and returns carry Authendication=0 in Sigma.",
  "How Sigma marks cancelled or edited bills is not yet confirmed; all Sales/Bill rows are counted as recorded.",
  "Payment split is shown as recorded on the bill; it may not add up to the invoice total (e.g. change returned or rounding).",
]);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

const round2 = (value) => Math.round((Number(value ?? 0) + Number.EPSILON) * 100) / 100;
const n = (value) => Number(value ?? 0);

/** Validates a calendar date string (yyyy-mm-dd) without silently rolling over invalid dates (e.g. 2026-02-31). */
export function isValidYmd(value) {
  if (typeof value !== "string" || !YMD_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function assertYmd(value, label) {
  if (!isValidYmd(value)) {
    throw new TypeError(`${label} must be a valid yyyy-mm-dd date.`);
  }
  return value;
}

/** Shifts a yyyy-mm-dd date string by `days` calendar days (UTC date arithmetic avoids host DST shifts). */
export function addDays(ymd, days) {
  assertYmd(ymd, "Date");
  const date = new Date(`${ymd}T00:00:00.000Z`);
  return new Date(date.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Today's calendar date (yyyy-mm-dd) in the store's timezone (default Asia/Kolkata). */
export function localTodayKey(now = new Date(), timeZone = STORE_TIMEZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Converts a local yyyy-mm-dd (or yyyy-mm / yyyy) key to its UTC instant at local midnight in `timeZone`. */
export function zonedMidnight(key, timeZone = STORE_TIMEZONE) {
  const [year, month = 1, day = 1] = String(key).split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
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
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, Number(value)]),
    );
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const adjustment = target - represented;
    instant += adjustment;
    if (adjustment === 0) break;
  }
  return new Date(instant);
}

/** Half-open SQL date params for an inclusive [from, to] store-local range: from <= Date < to + 1 day. */
function inclusiveRangeParams(from, to) {
  assertYmd(from, "Start date");
  assertYmd(to, "End date");
  if (from > to) throw new TypeError("Start date must be on or before end date.");
  return {
    from: { type: sql.Date, value: from },
    toExclusive: { type: sql.Date, value: addDays(to, 1) },
  };
}

/** Half-open SQL date params for [from, to). */
function halfOpenRangeParams(from, to) {
  assertYmd(from, "Start date");
  assertYmd(to, "End date");
  if (from >= to) throw new TypeError("Start date must be before end date.");
  return {
    from: { type: sql.Date, value: from },
    to: { type: sql.Date, value: to },
  };
}

function sqlDateIso(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value ?? "");
  return YMD_RE.test(text.slice(0, 10)) ? text.slice(0, 10) : new Date(value).toISOString().slice(0, 10);
}

/** Offline (in-store Sigma) sales summary for inclusive store-local dates [from, to]. */
export async function offlineSalesSummary(from, to, { query = readQuery } = {}) {
  const params = inclusiveRangeParams(from, to);
  const [h = {}] = await query(`
    SELECT COUNT(*) AS bills,
           SUM(CAST(NetAmount AS decimal(19,2))) AS gross,
           SUM(CAST(ReturnNetAmount AS decimal(19,2))) AS returns,
           SUM(CASE WHEN ReturnNetAmount <> 0 THEN 1 ELSE 0 END) AS billsWithReturns,
           SUM(CAST(NetInvoiceAmount AS decimal(19,2))) AS netInvoiced,
           SUM(CAST(InvoiceAmount AS decimal(19,2))) AS invoiceAmount,
           SUM(CAST(Cash AS decimal(19,2))) AS cash,
           SUM(CAST(Card AS decimal(19,2))) AS card,
           SUM(CAST(GPay AS decimal(19,2))) AS gpay,
           SUM(CAST(Paytm AS decimal(19,2))) AS paytm,
           SUM(CAST(PhonePay AS decimal(19,2))) AS phonepay
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @toExclusive`, params);
  const [u = {}] = await query(`
    SELECT SUM(CASE WHEN Type = N'Bill' THEN CAST(ISNULL(OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsSold,
           SUM(CASE WHEN Type = N'Return' THEN CAST(ISNULL(InputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsReturned
    FROM dbo.Trans_Inventory_SOM
    WHERE FormName = N'Sales' AND Date >= @from AND Date < @toExclusive`, params);

  const netInvoiced = round2(h.netInvoiced);
  const invoiceAmount = round2(h.invoiceAmount);
  const unitsSold = n(u.unitsSold);
  const unitsReturned = n(u.unitsReturned);
  return {
    source: "Sigma (in-store billing): Trans_Inventory_Finance, FormName 'Sales', Type 'Bill'",
    revenueField: OFFLINE_REVENUE_FIELD,
    timeZone: STORE_TIMEZONE,
    from,
    to,
    bills: n(h.bills),
    gross: round2(h.gross),
    returns: round2(h.returns),
    billsWithReturns: n(h.billsWithReturns),
    netInvoiced,
    invoiceAmount,
    roundingDelta: round2(netInvoiced - invoiceAmount),
    payments: {
      cash: round2(h.cash),
      card: round2(h.card),
      gpay: round2(h.gpay),
      paytm: round2(h.paytm),
      phonepay: round2(h.phonepay),
    },
    unitsSold,
    unitsReturned,
    netUnits: unitsSold - unitsReturned,
    unverified: [...OFFLINE_UNVERIFIED_NOTES],
  };
}

/** Offline daily sales series for inclusive store-local dates [from, to]. */
export async function offlineSalesDaily(from, to, { query = readQuery } = {}) {
  const rows = await query(`
    SELECT CAST(Date AS date) AS day,
           COUNT(*) AS bills,
           SUM(CAST(NetInvoiceAmount AS decimal(19,2))) AS netInvoiced,
           SUM(CAST(InvoiceAmount AS decimal(19,2))) AS invoiceAmount,
           SUM(CAST(ReturnNetAmount AS decimal(19,2))) AS returns
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @toExclusive
    GROUP BY CAST(Date AS date)
    ORDER BY day ASC`, inclusiveRangeParams(from, to));
  return rows.map((r) => ({
    day: sqlDateIso(r.day),
    bills: n(r.bills),
    netInvoiced: round2(r.netInvoiced),
    invoiceAmount: round2(r.invoiceAmount),
    returns: round2(r.returns),
  }));
}

/** Best-selling products by units (bill lines out minus return lines in). Zero prices, margins or PII. */
export async function offlineTopProducts(from, to, limit = 10, { query = readQuery } = {}) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 10), 1), 50);
  const rows = await query(`
    SELECT TOP (@limit)
           s.ProductName AS ID,
           MAX(p.Name) AS Name,
           MAX(p.ShortName) AS ShortName,
           MAX(p.Category) AS Category,
           MAX(p.Stock) AS Stock,
           SUM(CASE WHEN s.Type = N'Bill' THEN CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsSold,
           SUM(CASE WHEN s.Type = N'Return' THEN CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsReturned
    FROM dbo.Trans_Inventory_SOM s
    LEFT JOIN dbo.Master_Inventory_Product p ON p.ID = s.ProductName
    WHERE s.FormName = N'Sales' AND s.Date >= @from AND s.Date < @toExclusive
    GROUP BY s.ProductName
    ORDER BY SUM(CASE WHEN s.Type = N'Bill' THEN CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) ELSE 0 END)
           - SUM(CASE WHEN s.Type = N'Return' THEN CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)) ELSE 0 END) DESC,
           s.ProductName ASC`, {
    ...inclusiveRangeParams(from, to),
    limit: { type: sql.Int, value: safeLimit },
  });
  return rows.map((r) => {
    const unitsSold = n(r.unitsSold);
    const unitsReturned = n(r.unitsReturned);
    return {
      id: r.ID,
      name: r.Name ?? "",
      shortName: r.ShortName ?? "",
      category: r.Category ?? "",
      stock: r.Stock ?? null,
      unitsSold,
      unitsReturned,
      netUnits: unitsSold - unitsReturned,
    };
  });
}

/** Offline net revenue (NetInvoiceAmount) and bill count for half-open store-local dates [from, to). */
export async function offlineBetween(from, to, { query = readQuery } = {}) {
  const [r = {}] = await query(`
    SELECT COUNT(*) AS bills,
           SUM(CAST(NetInvoiceAmount AS decimal(19,2))) AS net
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @to`, halfOpenRangeParams(from, to));
  return { revenue: round2(r.net), orders: n(r.bills) };
}

/**
 * Offline revenue and bill counts for multiple half-open [from, to) store-local windows in one query.
 * Used by GET /api/admin/dashboard/overview to align offline windows exactly with online IST buckets.
 */
export async function offlineOverviewRanges(windows, { query = readQuery } = {}) {
  if (!Array.isArray(windows) || !windows.length) return {};
  const params = {};
  const values = windows.map(({ key, from, to }, index) => {
    if (!key || typeof key !== "string" || key.length > 40) throw new TypeError("Window key must be a non-empty string.");
    assertYmd(from, `Window ${key} start`);
    assertYmd(to, `Window ${key} end`);
    if (from >= to) throw new TypeError(`Window ${key} end must be after its start.`);
    params[`key${index}`] = { type: sql.NVarChar(40), value: key };
    params[`from${index}`] = { type: sql.Date, value: from };
    params[`to${index}`] = { type: sql.Date, value: to };
    return `(@key${index}, @from${index}, @to${index})`;
  });
  const rows = await query(`
    SELECT w.BucketKey,
           COUNT(f.ID) AS bills,
           COALESCE(SUM(CAST(f.NetAmount AS decimal(19,2))), 0) AS gross,
           COALESCE(SUM(CAST(f.NetInvoiceAmount AS decimal(19,2))), 0) AS net
    FROM (VALUES ${values.join(", ")}) AS w(BucketKey, FromDate, ToDate)
    LEFT JOIN dbo.Trans_Inventory_Finance f
      ON f.FormName = N'Sales' AND f.Type = N'Bill'
     AND f.Date >= w.FromDate AND f.Date < w.ToDate
    GROUP BY w.BucketKey`, params);
  const out = Object.fromEntries(windows.map(({ key }) => [key, { revenue: 0, gross: 0, orders: 0 }]));
  for (const row of rows) {
    out[row.BucketKey] = { revenue: round2(row.net), gross: round2(row.gross), orders: n(row.bills) };
  }
  return out;
}

const SERIES_KEYS = Object.freeze({
  day: "CONVERT(char(10), CAST(Date AS date), 23)",
  week: "CONVERT(char(10), DATEADD(day, -((DATEPART(weekday, Date) + @@DATEFIRST - 2) % 7), CAST(Date AS date)), 23)",
  month: "LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7)",
  year: "CAST(YEAR(Date) AS varchar(4))",
});

/** Earliest and latest Sigma Sales/Bill calendar dates (read-only, zero PII). */
export async function offlineDateBounds({ query = readQuery } = {}) {
  const [row = {}] = await query(`
    SELECT MIN(CAST(Date AS date)) AS earliest,
           MAX(CAST(Date AS date)) AS latest
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill'`);
  return {
    earliest: row.earliest ? sqlDateIso(row.earliest) : null,
    latest: row.latest ? sqlDateIso(row.latest) : null,
  };
}

/** Offline revenue/bills per bucket for half-open [since, until). `unit`: day | week (Monday start) | month | year. */
export async function offlineSeries(unit, since, { query = readQuery, until } = {}) {
  const keyExpr = SERIES_KEYS[unit];
  if (!keyExpr) throw new TypeError(`Unsupported series unit "${unit}".`);
  assertYmd(since, "Since date");
  const params = { since: { type: sql.Date, value: since } };
  let upperFilter = "";
  if (until !== undefined) {
    assertYmd(until, "Until date");
    if (since >= until) throw new TypeError("Since date must be before until date.");
    params.until = { type: sql.Date, value: until };
    upperFilter = " AND Date < @until";
  }
  const rows = await query(`
    SELECT ${keyExpr} AS bucket,
           COUNT(*) AS bills,
           SUM(CAST(NetAmount AS decimal(19,2))) AS gross,
           SUM(CAST(NetInvoiceAmount AS decimal(19,2))) AS net
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @since${upperFilter}
    GROUP BY ${keyExpr}`, params);
  return Object.fromEntries(rows.map((r) => [r.bucket, { revenue: round2(r.net), gross: round2(r.gross), orders: n(r.bills) }]));
}

/**
 * Offline monthly revenue breakdown for half-open [since, until) store-local windows.
 * Combines dbo.Trans_Inventory_Finance headers (NetInvoiceAmount primary, returns NOT subtracted twice)
 * with dbo.Trans_Inventory_SOM unit counts. Zero PII, zero cost columns, read-only parameterised SQL.
 */
export async function offlineMonthlyBreakdown(since, until, { query = readQuery } = {}) {
  const params = halfOpenRangeParams(since, until);
  const [headerRows, unitRows] = await Promise.all([
    query(`
      SELECT LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7) AS monthKey,
             COUNT(*) AS bills,
             SUM(CAST(ISNULL(NetAmount, 0) AS decimal(19,2))) AS gross,
             SUM(CAST(ISNULL(DiscountAmount1, 0) + ISNULL(DiscountAmount2, 0) + ISNULL(PointsDiscount, 0) AS decimal(19,2))) AS discounts,
             SUM(CAST(ISNULL(OtherCharge, 0) AS decimal(19,2))) AS otherCharges,
             SUM(CASE WHEN ISNULL(ReturnNetAmount, 0) <> 0 THEN 1 ELSE 0 END) AS returnBills,
             SUM(CAST(ISNULL(ReturnNetAmount, 0) AS decimal(19,2))) AS returns,
             SUM(CAST(ISNULL(NetInvoiceAmount, 0) AS decimal(19,2))) AS netInvoiced,
             SUM(CAST(ISNULL(InvoiceAmount, 0) AS decimal(19,2))) AS invoiceAmount,
             SUM(CAST(ISNULL(RoundedOff, 0) AS decimal(19,2))) AS roundedOff,
             SUM(CAST(ISNULL(Cash, 0) AS decimal(19,2))) AS cash,
             SUM(CAST(ISNULL(Card, 0) AS decimal(19,2))) AS card,
             SUM(CAST(ISNULL(GPay, 0) AS decimal(19,2))) AS gpay,
             SUM(CAST(ISNULL(Paytm, 0) AS decimal(19,2))) AS paytm,
             SUM(CAST(ISNULL(PhonePay, 0) AS decimal(19,2))) AS phonepay,
             SUM(CAST(ISNULL(Cheque, 0) AS decimal(19,2))) AS cheque,
             SUM(CAST(ISNULL(SwipeAmount, 0) AS decimal(19,2))) AS swipe,
             SUM(CAST(ISNULL(LoanAmount, 0) AS decimal(19,2))) AS loan
      FROM dbo.Trans_Inventory_Finance
      WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @to
      GROUP BY LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7)`, params),
    query(`
      SELECT LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7) AS monthKey,
             SUM(CASE WHEN Type = N'Bill' THEN CAST(ISNULL(OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsSold,
             SUM(CASE WHEN Type = N'Return' THEN CAST(ISNULL(InputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsReturned
      FROM dbo.Trans_Inventory_SOM
      WHERE FormName = N'Sales' AND Date >= @from AND Date < @to
      GROUP BY LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7)`, params),
  ]);

  const unitsByMonth = new Map(unitRows.map((r) => [r.monthKey, r]));
  const result = {};
  for (const r of headerRows) {
    const u = unitsByMonth.get(r.monthKey) || {};
    const netInvoiced = round2(r.netInvoiced);
    const invoiceAmount = round2(r.invoiceAmount);
    const payments = {
      cash: round2(r.cash),
      card: round2(r.card),
      gpay: round2(r.gpay),
      paytm: round2(r.paytm),
      phonepay: round2(r.phonepay),
      cheque: round2(r.cheque),
      swipe: round2(r.swipe),
      loan: round2(r.loan),
    };
    const paymentsTotal = round2(Object.values(payments).reduce((sum, v) => sum + v, 0));
    const unitsSold = n(u.unitsSold);
    const unitsReturned = n(u.unitsReturned);
    result[r.monthKey] = {
      bills: n(r.bills),
      gross: round2(r.gross),
      discounts: round2(r.discounts),
      otherCharges: round2(r.otherCharges),
      returnBills: n(r.returnBills),
      returns: round2(r.returns),
      netInvoiced,
      invoiceAmount,
      roundedOff: round2(r.roundedOff),
      roundingDelta: round2(invoiceAmount - netInvoiced),
      payments,
      paymentsTotal,
      unitsSold,
      unitsReturned,
      netUnits: unitsSold - unitsReturned,
    };
  }
  return result;
}

/** Converts a timezone-naive SQL datetime (read by mssql with useUTC: true) from store-local wall clock to its true UTC Date. */
export function localSqlDateTimeToUtc(value, timeZone = STORE_TIMEZONE) {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString() : String(value);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (!match) return value;
  const [, ymd, hh, mm, ss, msRaw = "0"] = match;
  const [year, month, day] = ymd.split("-").map(Number);
  const ms = Number(msRaw.padEnd(3, "0"));
  const target = Date.UTC(year, month - 1, day, Number(hh), Number(mm), Number(ss), ms);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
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
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(instant)).map(({ type, value: v }) => [type, Number(v)]),
    );
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, ms);
    const adjustment = target - represented;
    instant += adjustment;
    if (adjustment === 0) break;
  }
  return new Date(instant);
}

/** Most recent offline bills: bill number, date, NetInvoiceAmount and item count only (ZERO PII). */
export async function offlineRecentBills(limit = 8, { query = readQuery } = {}) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 8), 1), 50);
  const rows = await query(`
    SELECT TOP (@limit)
           f.VNo,
           f.Date,
           f.SaveDate,
           CAST(f.NetInvoiceAmount AS decimal(19,2)) AS amount,
           (SELECT SUM(CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)))
              FROM dbo.Trans_Inventory_SOM s
             WHERE s.VNO = f.VNo AND s.FormName = f.FormName AND s.Type = N'Bill') AS items
    FROM dbo.Trans_Inventory_Finance f
    WHERE f.FormName = N'Sales' AND f.Type = N'Bill'
    ORDER BY f.Date DESC, f.ID DESC`, { limit: { type: sql.Int, value: safeLimit } });
  return rows.map((r) => ({
    billNo: r.VNo,
    // Sigma stores SaveDate/Date as timezone-naive IST datetime; convert to true UTC so browsers never shift +05:30.
    date: localSqlDateTimeToUtc(r.SaveDate || r.Date),
    amount: round2(r.amount),
    items: n(r.items),
  }));
}

const PAYMENT_KEYS = [
  ["cash", "Cash"],
  ["card", "Card"],
  ["gpay", "GPay"],
  ["paytm", "Paytm"],
  ["phonepay", "PhonePe"],
  ["cheque", "Cheque"],
  ["swipe", "Swipe"],
  ["loan", "Loan"],
];

function extractPayments(row = {}) {
  const payments = {
    cash: round2(row.cash),
    card: round2(row.card),
    gpay: round2(row.gpay),
    paytm: round2(row.paytm),
    phonepay: round2(row.phonepay),
    cheque: round2(row.cheque),
    swipe: round2(row.swipe),
    loan: round2(row.loan),
  };
  const methods = PAYMENT_KEYS
    .filter(([key]) => payments[key] > 0)
    .map(([key, label]) => ({ key, label, amount: payments[key] }));
  const total = round2(Object.values(payments).reduce((sum, v) => sum + v, 0));
  return { ...payments, total, methods };
}

function escapeSqlLike(value) {
  return String(value).replace(/[\\%_[\]]/g, (ch) => `\\${ch}`);
}

const cleanAttr = (v) => {
  const text = String(v ?? "").trim();
  return text && text !== "-" ? text : "";
};

const BILL_SORT_SQL = Object.freeze({
  newest: "f.Date DESC, f.ID DESC",
  oldest: "f.Date ASC, f.ID ASC",
  "amount-desc": "f.NetInvoiceAmount DESC, f.Date DESC, f.ID DESC",
  "amount-asc": "f.NetInvoiceAmount ASC, f.Date DESC, f.ID DESC",
});

/**
 * Paginated list of Sigma offline (in-store) shop bills from dbo.Trans_Inventory_Finance.
 * Preserves exact bill numbers (e.g. SIB-965). Strictly read-only, ZERO PII, ZERO cost columns.
 */
export async function offlineListBills(
  { search = "", from, to, sort = "newest", page = 1, limit = 20 } = {},
  { query = readQuery } = {},
) {
  const safePage = Math.min(Math.max(Math.trunc(Number(page) || 1), 1), 100000);
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 20), 1), 100);
  const offset = (safePage - 1) * safeLimit;
  const orderBy = BILL_SORT_SQL[sort] || BILL_SORT_SQL.newest;

  const where = ["f.FormName = N'Sales'", "f.Type = N'Bill'"];
  const params = {};

  const trimmedSearch = String(search || "").trim();
  if (trimmedSearch) {
    where.push("f.VNo LIKE @search ESCAPE '\\'");
    params.search = { type: sql.NVarChar(80), value: `%${escapeSqlLike(trimmedSearch.slice(0, 40))}%` };
  }
  if (from) {
    assertYmd(from, "Start date");
    where.push("f.Date >= @from");
    params.from = { type: sql.Date, value: from };
  }
  if (to) {
    assertYmd(to, "End date");
    if (from && from > to) throw new TypeError("Start date must be on or before end date.");
    where.push("f.Date < @toExclusive");
    params.toExclusive = { type: sql.Date, value: addDays(to, 1) };
  }

  const whereSql = where.join(" AND ");
  const [countRows, rows] = await Promise.all([
    query(`
      SELECT COUNT_BIG(*) AS total,
             COALESCE(SUM(CAST(ISNULL(f.NetInvoiceAmount, 0) AS decimal(19,2))), 0) AS totalAmount
      FROM dbo.Trans_Inventory_Finance f
      WHERE ${whereSql}`, params),
    query(`
      SELECT f.ID,
             f.VNo,
             f.Date,
             f.SaveDate,
             f.BillType,
             CAST(ISNULL(f.NetAmount, 0) AS decimal(19,2)) AS gross,
             CAST(ISNULL(f.DiscountAmount1, 0) + ISNULL(f.DiscountAmount2, 0) + ISNULL(f.PointsDiscount, 0) AS decimal(19,2)) AS discounts,
             CAST(ISNULL(f.ReturnNetAmount, 0) AS decimal(19,2)) AS returns,
             CAST(ISNULL(f.NetInvoiceAmount, 0) AS decimal(19,2)) AS netInvoiced,
             CAST(ISNULL(f.InvoiceAmount, 0) AS decimal(19,2)) AS invoiceAmount,
             CAST(ISNULL(f.RoundedOff, 0) AS decimal(19,2)) AS roundedOff,
             CAST(ISNULL(f.Cash, 0) AS decimal(19,2)) AS cash,
             CAST(ISNULL(f.Card, 0) AS decimal(19,2)) AS card,
             CAST(ISNULL(f.GPay, 0) AS decimal(19,2)) AS gpay,
             CAST(ISNULL(f.Paytm, 0) AS decimal(19,2)) AS paytm,
             CAST(ISNULL(f.PhonePay, 0) AS decimal(19,2)) AS phonepay,
             CAST(ISNULL(f.Cheque, 0) AS decimal(19,2)) AS cheque,
             CAST(ISNULL(f.SwipeAmount, 0) AS decimal(19,2)) AS swipe,
             CAST(ISNULL(f.LoanAmount, 0) AS decimal(19,2)) AS loan,
             (SELECT SUM(CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)))
                FROM dbo.Trans_Inventory_SOM s
               WHERE s.VNO = f.VNo AND s.FormName = f.FormName AND s.Type = N'Bill') AS items,
             (SELECT SUM(CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)))
                FROM dbo.Trans_Inventory_SOM s
               WHERE s.VNO = f.VNo AND s.FormName = f.FormName AND s.Type = N'Return') AS returnItems
      FROM dbo.Trans_Inventory_Finance f
      WHERE ${whereSql}
      ORDER BY ${orderBy}
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`, {
      ...params,
      offset: { type: sql.Int, value: offset },
      limit: { type: sql.Int, value: safeLimit },
    }),
  ]);

  const total = n(countRows?.[0]?.total);
  const totalAmount = round2(countRows?.[0]?.totalAmount);

  return {
    items: (rows || []).map((r) => {
      const payments = extractPayments(r);
      const netInvoiced = round2(r.netInvoiced);
      return {
        id: `sigma-${r.VNo}`,
        billNo: r.VNo,
        billType: r.BillType || "Cash Bill",
        channel: "offline",
        orderType: "OFFLINE",
        salesChannel: "PHYSICAL_STORE",
        source: "SIGMA_READ_ONLY",
        date: localSqlDateTimeToUtc(r.SaveDate || r.Date),
        itemsCount: n(r.items),
        returnItemsCount: n(r.returnItems),
        gross: round2(r.gross),
        discounts: round2(r.discounts),
        returns: round2(r.returns),
        roundedOff: round2(r.roundedOff),
        amount: netInvoiced,
        netInvoiced,
        invoiceAmount: round2(r.invoiceAmount),
        paymentStatus: "paid",
        status: "billed",
        payments,
        customerLabel: "Walk-in / Shop Customer",
        customerLinked: false,
      };
    }),
    total,
    totalAmount,
    page: safePage,
    limit: safeLimit,
    pages: Math.max(1, Math.ceil(total / safeLimit)),
    revenueField: OFFLINE_REVENUE_FIELD,
    timeZone: STORE_TIMEZONE,
    unverified: [...OFFLINE_UNVERIFIED_NOTES],
  };
}

/**
 * Full itemized read-only detail for a single Sigma offline shop bill (exact VNo, e.g. SIB-965).
 * Joins dbo.Trans_Inventory_Finance (authoritative header/totals) with dbo.Trans_Inventory_SOM (lines)
 * and dbo.Master_Inventory_Product (names/categories). Enriches size/colour from Master_Batch when readable.
 * Strictly read-only, ZERO PII, ZERO cost columns (no OtherInfo4, CostRate, Profit).
 */
export async function offlineBillDetail(
  billNo,
  { query = readQuery, lookupBatches = null } = {},
) {
  const exactBillNo = typeof billNo === "string" ? billNo : String(billNo ?? "");
  if (!exactBillNo || exactBillNo !== exactBillNo.trim() || exactBillNo.length > 40) {
    return null;
  }

  const params = { billNo: { type: sql.NVarChar(40), value: exactBillNo } };
  const [headerRows, lineRows] = await Promise.all([
    query(`
      SELECT TOP (1)
             f.ID,
             f.VNo,
             f.FormName,
             f.Type,
             f.Date,
             f.SaveDate,
             f.BillType,
             CAST(ISNULL(f.NetAmount, 0) AS decimal(19,2)) AS gross,
             CAST(ISNULL(f.DiscountAmount1, 0) AS decimal(19,2)) AS discount1,
             CAST(ISNULL(f.DiscountAmount2, 0) AS decimal(19,2)) AS discount2,
             CAST(ISNULL(f.PointsDiscount, 0) AS decimal(19,2)) AS pointsDiscount,
             CAST(ISNULL(f.OtherCharge, 0) AS decimal(19,2)) AS otherCharges,
             CAST(ISNULL(f.ReturnNetAmount, 0) AS decimal(19,2)) AS returns,
             f.TaxType AS taxType,
             CAST(ISNULL(f.GST, 0) AS decimal(19,2)) AS gst,
             CAST(ISNULL(f.CGST, 0) AS decimal(19,2)) AS cgst,
             CAST(ISNULL(f.SGST, 0) AS decimal(19,2)) AS sgst,
             CAST(ISNULL(f.IGST, 0) AS decimal(19,2)) AS igst,
             CAST(ISNULL(f.Cess, 0) AS decimal(19,2)) AS cess,
             CAST(ISNULL(f.ReturnGST, 0) AS decimal(19,2)) AS returnGst,
             CAST(ISNULL(f.ReturnCGST, 0) AS decimal(19,2)) AS returnCgst,
             CAST(ISNULL(f.ReturnSGST, 0) AS decimal(19,2)) AS returnSgst,
             CAST(ISNULL(f.ReturnIGST, 0) AS decimal(19,2)) AS returnIgst,
             CAST(ISNULL(f.ReturnCess, 0) AS decimal(19,2)) AS returnCess,
             CAST(ISNULL(f.NetInvoiceAmount, 0) AS decimal(19,2)) AS netInvoiced,
             CAST(ISNULL(f.InvoiceAmount, 0) AS decimal(19,2)) AS invoiceAmount,
             CAST(ISNULL(f.RoundedOff, 0) AS decimal(19,2)) AS roundedOff,
             CAST(ISNULL(f.Cash, 0) AS decimal(19,2)) AS cash,
             CAST(ISNULL(f.Card, 0) AS decimal(19,2)) AS card,
             CAST(ISNULL(f.GPay, 0) AS decimal(19,2)) AS gpay,
             CAST(ISNULL(f.Paytm, 0) AS decimal(19,2)) AS paytm,
             CAST(ISNULL(f.PhonePay, 0) AS decimal(19,2)) AS phonepay,
             CAST(ISNULL(f.Cheque, 0) AS decimal(19,2)) AS cheque,
             CAST(ISNULL(f.SwipeAmount, 0) AS decimal(19,2)) AS swipe,
             CAST(ISNULL(f.LoanAmount, 0) AS decimal(19,2)) AS loan
      FROM dbo.Trans_Inventory_Finance f
      WHERE f.FormName = N'Sales' AND f.Type = N'Bill' AND f.VNo = @billNo`, params),
    query(`
      SELECT s.AID,
             s.VNO,
             s.Type,
             s.ProductName AS productId,
             p.Name AS modelName,
             p.ShortName AS shortName,
             p.Category AS category,
             s.BatchNo AS batchNo,
             CAST(ISNULL(s.Qty, 0) AS decimal(19,3)) AS qty,
             CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)) AS inputQty,
             CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) AS outputQty,
             CAST(ISNULL(s.Price, 0) AS decimal(19,2)) AS price,
             CAST(ISNULL(s.InclusivePrice, 0) AS decimal(19,2)) AS inclusivePrice,
             CAST(ISNULL(s.MRP, 0) AS decimal(19,2)) AS mrp,
             CAST(ISNULL(s.DiscountRate1, 0) AS decimal(19,2)) AS discountRate1,
             CAST(ISNULL(s.DiscountAmount1, 0) AS decimal(19,2)) AS discountAmount1,
             CAST(ISNULL(s.DiscountRate2, 0) AS decimal(19,2)) AS discountRate2,
             CAST(ISNULL(s.DiscountAmount2, 0) AS decimal(19,2)) AS discountAmount2,
             CAST(ISNULL(s.NetAmount, 0) AS decimal(19,2)) AS lineNetAmount,
             s.HSNCode AS hsnCode,
             s.InclusiveType AS inclusiveType,
             CAST(ISNULL(s.BeforeGst, 0) AS decimal(19,2)) AS beforeGst,
             CAST(ISNULL(s.GSTPercentage, 0) AS decimal(19,2)) AS gstPercent,
             CAST(ISNULL(s.GSTNetAmount, 0) AS decimal(19,2)) AS gstNetAmount,
             CAST(ISNULL(s.CGSTPer, 0) AS decimal(19,2)) AS cgstPercent,
             CAST(ISNULL(s.CGSTNetAmount, 0) AS decimal(19,2)) AS cgstNetAmount,
             CAST(ISNULL(s.SGSTPer, 0) AS decimal(19,2)) AS sgstPercent,
             CAST(ISNULL(s.SGSTNetAmount, 0) AS decimal(19,2)) AS sgstNetAmount,
             CAST(ISNULL(s.IGSTPer, 0) AS decimal(19,2)) AS igstPercent,
             CAST(ISNULL(s.IGSTNetAmount, 0) AS decimal(19,2)) AS igstNetAmount,
             s.Comments5 AS ledgerColour,
             s.Comments6 AS ledgerSize
      FROM dbo.Trans_Inventory_SOM s
      LEFT JOIN dbo.Master_Inventory_Product p ON p.ID = s.ProductName
      WHERE s.FormName = N'Sales' AND s.VNO = @billNo
      ORDER BY s.AID ASC`, params),
  ]);

  const h = (headerRows || []).find((r) => r.VNo === exactBillNo);
  if (!h) return null;

  const exactLines = (lineRows || []).filter((r) => r.VNO === exactBillNo);
  const batchNos = [...new Set(exactLines.map((r) => cleanAttr(r.batchNo)).filter(Boolean))].slice(0, 100);
  let batchMap = new Map();
  if (batchNos.length) {
    try {
      if (typeof lookupBatches === "function") {
        batchMap = await lookupBatches(batchNos);
      } else if (await canReadBatchTable()) {
        const bParams = Object.fromEntries(batchNos.map((b, idx) => [`b${idx}`, { type: sql.NVarChar(32), value: b }]));
        const inList = batchNos.map((_, idx) => `@b${idx}`).join(", ");
        const bRows = await query(
          `SELECT b.ID, b.Size, b.Colour FROM dbo.Master_Batch b WHERE b.ID IN (${inList})`,
          bParams,
        );
        batchMap = new Map((bRows || []).map((b) => [b.ID, b]));
      }
    } catch {
      batchMap = new Map();
    }
  }

  const items = exactLines.map((r, index) => {
    const isReturn = String(r.Type || "").toLowerCase() === "return";
    const sign = isReturn ? -1 : 1;
    const qty = isReturn ? n(r.inputQty || r.qty) : n(r.outputQty || r.qty);
    const unitPrice = round2(r.inclusivePrice || r.price || r.mrp);
    const lineTotal = round2(r.lineNetAmount || (qty * unitPrice));
    const batch = batchMap.get(cleanAttr(r.batchNo));
    const rawMasterSize = cleanAttr(batch?.Size);
    const rawLedgerSize = cleanAttr(r.ledgerSize);
    const size = isRealSize(rawMasterSize) ? rawMasterSize : isRealSize(rawLedgerSize) ? rawLedgerSize : "";
    const colour = cleanAttr(batch?.Colour) || cleanAttr(r.ledgerColour);
    const hsnCode = cleanAttr(r.hsnCode);
    const gstPercent = round2(r.gstPercent);
    const mrpVal = round2(r.mrp);
    const discRate1 = round2(r.discountRate1);
    const discRate2 = round2(r.discountRate2);
    const discAmtExGst = round2(n(r.discountAmount1) + n(r.discountAmount2));
    const hasExplicitDiscount = discAmtExGst > 0 || discRate1 > 0 || discRate2 > 0;
    const discAmtIncGst = hasExplicitDiscount
      ? (mrpVal > unitPrice && qty > 0
        ? round2(qty * (mrpVal - unitPrice))
        : round2(discAmtExGst * (1 + gstPercent / 100)))
      : 0;
    const discount = hasExplicitDiscount ? {
      rate1: discRate1,
      rate2: discRate2,
      amountExGst: sign * Math.abs(discAmtExGst),
      amountIncGst: sign * Math.abs(discAmtIncGst),
      mrpTotal: round2(qty * mrpVal),
    } : null;
    const hasLineTax = r.beforeGst != null || r.gstPercent != null || r.gstNetAmount != null;
    const tax = hasLineTax ? {
      hsnCode,
      inclusive: r.inclusiveType === true || r.inclusiveType === 1,
      taxableValue: sign * Math.abs(round2(r.beforeGst)),
      gstPercent,
      gstAmount: sign * Math.abs(round2(r.gstNetAmount)),
      cgstPercent: round2(r.cgstPercent),
      cgstAmount: sign * Math.abs(round2(r.cgstNetAmount)),
      sgstPercent: round2(r.sgstPercent),
      sgstAmount: sign * Math.abs(round2(r.sgstNetAmount)),
      igstPercent: round2(r.igstPercent),
      igstAmount: sign * Math.abs(round2(r.igstNetAmount)),
    } : null;
    return {
      lineNo: index + 1,
      aid: r.AID,
      type: isReturn ? "return" : "sale",
      productId: r.productId || "",
      sku: r.productId || r.modelName || "",
      name: cleanAttr(r.shortName) || cleanAttr(r.modelName) || r.productId || "Item",
      category: cleanAttr(r.category),
      batchNo: cleanAttr(r.batchNo),
      hsnCode,
      size,
      colour,
      quantity: qty,
      mrp: mrpVal,
      unitPrice,
      lineTotal: isReturn ? -Math.abs(lineTotal) : lineTotal,
      ...(discount ? { discount } : {}),
      ...(tax ? { tax } : {}),
    };
  });

  // Build exact GST slab breakdown strictly from stored Sigma line values (zero invented tax math).
  const slabMap = new Map();
  let lineTaxableTotal = 0;
  let hasAnyLineTax = false;
  for (const item of items) {
    if (!item.tax) continue;
    if (item.tax.gstPercent > 0 || item.tax.gstAmount !== 0 || item.tax.taxableValue !== 0) {
      hasAnyLineTax = true;
    }
    lineTaxableTotal = round2(lineTaxableTotal + item.tax.taxableValue);
    const key = `${item.tax.gstPercent}|${item.tax.cgstPercent}|${item.tax.sgstPercent}|${item.tax.igstPercent}`;
    const existing = slabMap.get(key) || {
      gstPercent: item.tax.gstPercent,
      cgstPercent: item.tax.cgstPercent,
      sgstPercent: item.tax.sgstPercent,
      igstPercent: item.tax.igstPercent,
      taxableValue: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      gstAmount: 0,
      lineCount: 0,
    };
    existing.taxableValue = round2(existing.taxableValue + item.tax.taxableValue);
    existing.cgstAmount = round2(existing.cgstAmount + item.tax.cgstAmount);
    existing.sgstAmount = round2(existing.sgstAmount + item.tax.sgstAmount);
    existing.igstAmount = round2(existing.igstAmount + item.tax.igstAmount);
    existing.gstAmount = round2(existing.gstAmount + item.tax.gstAmount);
    existing.lineCount += 1;
    slabMap.set(key, existing);
  }
  const gstSlabs = [...slabMap.values()].sort((a, b) => a.gstPercent - b.gstPercent);
  const headerGst = round2(h.gst);
  const headerCgst = round2(h.cgst);
  const headerSgst = round2(h.sgst);
  const headerIgst = round2(h.igst);
  const headerCess = round2(h.cess);
  const returnGst = round2(h.returnGst);
  const returnCgst = round2(h.returnCgst);
  const returnSgst = round2(h.returnSgst);
  const returnIgst = round2(h.returnIgst);
  const returnCess = round2(h.returnCess);
  const gstAvailable = Boolean(
    hasAnyLineTax
    || headerGst !== 0
    || headerCgst !== 0
    || headerSgst !== 0
    || headerIgst !== 0
    || returnGst !== 0,
  );
  const gst = {
    available: gstAvailable,
    taxType: cleanAttr(h.taxType) || (headerIgst !== 0 ? "Interstate" : "Local"),
    taxableValue: hasAnyLineTax ? lineTaxableTotal : 0,
    gstAmount: headerGst,
    cgstAmount: headerCgst,
    sgstAmount: headerSgst,
    igstAmount: headerIgst,
    cessAmount: headerCess,
    returnGstAmount: returnGst,
    returnCgstAmount: returnCgst,
    returnSgstAmount: returnSgst,
    returnIgstAmount: returnIgst,
    returnCessAmount: returnCess,
    slabs: gstSlabs,
  };

  const discount1 = round2(h.discount1);
  const discount2 = round2(h.discount2);
  const pointsDiscount = round2(h.pointsDiscount);
  const billLevelDiscount = round2(discount1 + discount2 + pointsDiscount);
  let lineLevelExGst = 0;
  let lineLevelIncGst = 0;
  let maxLineDiscountRate = 0;
  for (const item of items) {
    if (item.type === "return" || !item.discount) continue;
    lineLevelExGst = round2(lineLevelExGst + Math.abs(n(item.discount.amountExGst)));
    lineLevelIncGst = round2(lineLevelIncGst + Math.abs(n(item.discount.amountIncGst)));
    const topRate = Math.max(n(item.discount.rate1), n(item.discount.rate2));
    if (topRate > maxLineDiscountRate) maxLineDiscountRate = topRate;
  }
  const totalDiscount = round2(billLevelDiscount + lineLevelIncGst);
  const grossSubtotal = round2(h.gross);
  const originalMrpSubtotal = lineLevelIncGst > 0 ? round2(grossSubtotal + lineLevelIncGst) : grossSubtotal;
  const netInvoiced = round2(h.netInvoiced);
  const invoiceAmount = round2(h.invoiceAmount);
  const payments = extractPayments(h);

  return {
    id: `sigma-${h.VNo}`,
    billNo: h.VNo,
    billType: h.BillType || "Cash Bill",
    channel: "offline",
    orderType: "OFFLINE",
    salesChannel: "PHYSICAL_STORE",
    source: "SIGMA_READ_ONLY",
    date: localSqlDateTimeToUtc(h.SaveDate || h.Date),
    status: "billed",
    paymentStatus: "paid",
    items,
    itemsCount: items.filter((i) => i.type === "sale").reduce((s, i) => s + i.quantity, 0),
    returnItemsCount: items.filter((i) => i.type === "return").reduce((s, i) => s + i.quantity, 0),
    subtotal: grossSubtotal,
    discounts: {
      discount1,
      discount2,
      pointsDiscount,
      billLevelTotal: billLevelDiscount,
      lineLevelExGst,
      lineLevelIncGst,
      maxLineDiscountRate,
      originalMrpSubtotal,
      total: totalDiscount,
    },
    otherCharges: round2(h.otherCharges),
    returns: round2(h.returns),
    roundedOff: round2(h.roundedOff),
    netInvoiced,
    invoiceAmount,
    roundingDelta: round2(netInvoiced - invoiceAmount),
    total: netInvoiced,
    gst,
    revenueField: OFFLINE_REVENUE_FIELD,
    payments,
    customer: {
      name: "Walk-in / Shop Customer",
      linked: false,
      note: "Zero customer PII is read from Sigma in Phase 1. Customer linking is planned for Phase 2.",
    },
    timeZone: STORE_TIMEZONE,
    unverified: [...OFFLINE_UNVERIFIED_NOTES],
  };
}

export { isSigmaUnavailable };
