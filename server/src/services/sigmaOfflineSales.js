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
import { isSigmaUnavailable } from "./sigma.js";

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

export { isSigmaUnavailable };
