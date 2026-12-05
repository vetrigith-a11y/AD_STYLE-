/*
 * Read-only access to Sigma billing data (AD_STYLES2026) for the admin dashboard.
 *
 * Every query is a fixed, parameterised SELECT sent through readQuery() (SELECT-only guard,
 * rolled-back transaction) as the read-only login adstyle_web_ro. Nothing here writes to SQL Server.
 *
 * Verified facts this module relies on (see docs/SIGMA-INSPECTION-REPORT.md):
 *  - Master_Inventory_Product.ID (nvarchar(16), primary key) is the product number. It is returned and
 *    compared exactly as stored, as a string. Exact lookups also compare the raw bytes, so case or
 *    trailing-space differences never match a different product.
 *  - Trans_Inventory_SOM.ProductName -> Master_Inventory_Product.ID (declared foreign key).
 *  - Master_Inventory_Product.Stock = SUM(InputQty) - SUM(OutputQty) of Trans_Inventory_SOM (verified 877/877).
 *  - Offline sales = Trans_Inventory_Finance rows with FormName 'Sales' and Type 'Bill'; returns are booked
 *    inside those bills (ReturnNetAmount); InvoiceAmount is the net invoiced amount.
 * Deliberately NOT exposed: prices/cost (OtherInfo3/4/5, meanings unverified), customer columns
 * (Account, Remarks*, phone numbers), batch data (Master_Batch is not granted).
 */
import { readQuery, sql } from "./sqlServer.js";

const ID_TYPE = sql.NVarChar(16);
const PRODUCT_COLUMNS = `p.ID, p.Name, p.ShortName, p.Category, p.Company, p.Rack, p.Variety, p.Model, p.Kind, p.Branch, p.Stock, p.Status`;

/** Escapes LIKE wildcards so user text is matched literally. */
const likeEscape = (text) => text.replace(/[\\%_[]/g, (c) => `\\${c}`);

const shapeProduct = (row) => ({
  id: row.ID, // exact string from SQL, never modified
  name: row.Name,
  shortName: row.ShortName ?? "",
  category: row.Category ?? "",
  company: row.Company ?? "",
  rack: row.Rack ?? "",
  variety: row.Variety ?? "",
  model: row.Model ?? "",
  kind: row.Kind ?? "",
  branch: row.Branch,
  stock: row.Stock,
  status: row.Status === true || row.Status === 1,
});

export async function health() {
  const [row] = await readQuery(`SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(30)) AS version, DB_NAME() AS db, SUSER_SNAME() AS login`);
  return { status: "connected", version: row.version, database: row.db, login: row.login };
}

export async function listCategories() {
  const rows = await readQuery(`SELECT Category, COUNT(*) AS products FROM dbo.Master_Inventory_Product GROUP BY Category ORDER BY products DESC`);
  return rows.map((r) => ({ category: r.Category ?? "", products: r.products }));
}

const SORTS = {
  id: "p.ID ASC",
  "id-desc": "p.ID DESC",
  name: "p.Name ASC",
  "stock-asc": "p.Stock ASC, p.ID ASC",
  "stock-desc": "p.Stock DESC, p.ID ASC",
};

/**
 * Paginated product list. `stock` filter: all | in | low | out | negative, where low means
 * 0 < Stock <= threshold (threshold is the dashboard setting; Sigma's own Reorder/Minimum are all 0).
 */
export async function listProducts({ search = "", category = "", stock = "all", sort = "id", page = 1, limit = 25, threshold = 5 }) {
  const term = search.trim();
  const rows = await readQuery(`
    SELECT ${PRODUCT_COLUMNS},
           CASE WHEN @term <> N'' AND p.ID = @term AND CAST(p.ID AS varbinary(64)) = CAST(@term AS varbinary(64)) THEN 1 ELSE 0 END AS exactId,
           COUNT(*) OVER () AS total
    FROM dbo.Master_Inventory_Product p
    WHERE (@term = N'' OR p.ID = @term OR p.ID LIKE @like ESCAPE '\\' OR p.Name LIKE @like ESCAPE '\\' OR p.ShortName LIKE @like ESCAPE '\\')
      AND (@category = N'' OR p.Category = @category)
      AND (@stock = 'all'
           OR (@stock = 'in' AND p.Stock > @threshold)
           OR (@stock = 'low' AND p.Stock > 0 AND p.Stock <= @threshold)
           OR (@stock = 'out' AND p.Stock = 0)
           OR (@stock = 'negative' AND p.Stock < 0))
    ORDER BY exactId DESC, ${SORTS[sort] || SORTS.id}
    OFFSET @skip ROWS FETCH NEXT @limit ROWS ONLY`, {
    term: { type: sql.NVarChar(100), value: term },
    like: { type: sql.NVarChar(210), value: `%${likeEscape(term)}%` },
    category: { type: sql.NVarChar(64), value: category },
    stock: { type: sql.VarChar(10), value: stock },
    threshold: { type: sql.Int, value: threshold },
    skip: { type: sql.Int, value: (page - 1) * limit },
    limit: { type: sql.Int, value: limit },
  });
  const total = rows[0]?.total ?? 0;
  return {
    items: rows.map((r) => ({ ...shapeProduct(r), exactIdMatch: r.exactId === 1 })),
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** One product by EXACT id (byte-for-byte), with its ledger balance and recent stock movements. */
export async function getProduct(id) {
  const params = { id: { type: ID_TYPE, value: id } };
  const [row] = await readQuery(`
    SELECT ${PRODUCT_COLUMNS}
    FROM dbo.Master_Inventory_Product p
    WHERE p.ID = @id AND CAST(p.ID AS varbinary(64)) = CAST(@id AS varbinary(64))`, params);
  if (!row) return null;
  const [ledger] = await readQuery(`
    SELECT COUNT(*) AS lines,
           SUM(CAST(ISNULL(InputQty, 0) AS decimal(19,3))) AS inQty,
           SUM(CAST(ISNULL(OutputQty, 0) AS decimal(19,3))) AS outQty
    FROM dbo.Trans_Inventory_SOM WHERE ProductName = @id`, params);
  const movements = await readQuery(`
    SELECT TOP (50) s.AID, s.Date, s.FormName, s.Type, s.VNO, s.Qty, s.InputQty, s.OutputQty
    FROM dbo.Trans_Inventory_SOM s
    WHERE s.ProductName = @id
    ORDER BY s.Date DESC, s.AID DESC`, params);
  const inQty = Number(ledger.inQty ?? 0);
  const outQty = Number(ledger.outQty ?? 0);
  return {
    product: shapeProduct(row),
    ledger: {
      lines: ledger.lines,
      inQty,
      outQty,
      balance: inQty - outQty,
      matchesStock: inQty - outQty === Number(row.Stock),
    },
    movements: movements.map((m) => ({
      id: m.AID,
      date: m.Date,
      form: m.FormName,
      type: m.Type,
      billNo: m.VNO,
      qty: Number(m.Qty ?? 0),
      inQty: Number(m.InputQty ?? 0),
      outQty: Number(m.OutputQty ?? 0),
    })),
  };
}

/** Stock overview, plus a live re-check that Stock still equals the ledger balance for every product. */
export async function stockSummary(threshold = 5) {
  const [row] = await readQuery(`
    WITH ledger AS (
      SELECT ProductName, SUM(CAST(ISNULL(InputQty, 0) AS decimal(19,3))) - SUM(CAST(ISNULL(OutputQty, 0) AS decimal(19,3))) AS balance
      FROM dbo.Trans_Inventory_SOM GROUP BY ProductName)
    SELECT COUNT(*) AS products,
           SUM(CASE WHEN p.Stock > 0 THEN CAST(p.Stock AS bigint) ELSE 0 END) AS unitsInStock,
           SUM(CASE WHEN p.Stock > @threshold THEN 1 ELSE 0 END) AS inStock,
           SUM(CASE WHEN p.Stock > 0 AND p.Stock <= @threshold THEN 1 ELSE 0 END) AS lowStock,
           SUM(CASE WHEN p.Stock = 0 THEN 1 ELSE 0 END) AS outOfStock,
           SUM(CASE WHEN p.Stock < 0 THEN 1 ELSE 0 END) AS negativeStock,
           SUM(CASE WHEN CAST(p.Stock AS decimal(19,3)) = ISNULL(l.balance, 0) THEN 1 ELSE 0 END) AS stockMatchesLedger
    FROM dbo.Master_Inventory_Product p
    LEFT JOIN ledger l ON l.ProductName = p.ID`, { threshold: { type: sql.Int, value: threshold } });
  return {
    threshold,
    products: row.products,
    unitsInStock: Number(row.unitsInStock ?? 0),
    inStock: row.inStock,
    lowStock: row.lowStock,
    outOfStock: row.outOfStock,
    negativeStock: row.negativeStock,
    verification: {
      stockMatchesLedger: row.stockMatchesLedger,
      products: row.products,
      verified: row.stockMatchesLedger === row.products,
      rule: "Master_Inventory_Product.Stock = SUM(InputQty) - SUM(OutputQty) in Trans_Inventory_SOM",
    },
  };
}

/** Date range params: from inclusive, to inclusive (whole day). Dates are yyyy-mm-dd strings. */
const rangeParams = (from, to) => ({
  from: { type: sql.Date, value: from },
  toExclusive: { type: sql.Date, value: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10) },
});

/** Offline (in-store Sigma) sales: Sales/Bill headers and their lines. */
export async function offlineSalesSummary(from, to) {
  const params = rangeParams(from, to);
  const [h] = await readQuery(`
    SELECT COUNT(*) AS bills,
           SUM(CAST(NetAmount AS decimal(19,2))) AS gross,
           SUM(CAST(ReturnNetAmount AS decimal(19,2))) AS returns,
           SUM(CASE WHEN ReturnNetAmount <> 0 THEN 1 ELSE 0 END) AS billsWithReturns,
           SUM(CAST(InvoiceAmount AS decimal(19,2))) AS netInvoiced,
           SUM(CAST(Cash AS decimal(19,2))) AS cash, SUM(CAST(Card AS decimal(19,2))) AS card,
           SUM(CAST(GPay AS decimal(19,2))) AS gpay, SUM(CAST(Paytm AS decimal(19,2))) AS paytm,
           SUM(CAST(PhonePay AS decimal(19,2))) AS phonepay
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @toExclusive`, params);
  const [u] = await readQuery(`
    SELECT SUM(CASE WHEN Type = N'Bill' THEN CAST(ISNULL(OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsSold,
           SUM(CASE WHEN Type = N'Return' THEN CAST(ISNULL(InputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsReturned
    FROM dbo.Trans_Inventory_SOM
    WHERE FormName = N'Sales' AND Date >= @from AND Date < @toExclusive`, params);
  const n = (v) => Number(v ?? 0);
  return {
    source: "Sigma (in-store billing): Trans_Inventory_Finance, FormName 'Sales', Type 'Bill'",
    from,
    to,
    bills: h.bills,
    gross: n(h.gross),
    returns: n(h.returns),
    billsWithReturns: h.billsWithReturns ?? 0,
    netInvoiced: n(h.netInvoiced),
    payments: { cash: n(h.cash), card: n(h.card), gpay: n(h.gpay), paytm: n(h.paytm), phonepay: n(h.phonepay) },
    unitsSold: n(u.unitsSold),
    unitsReturned: n(u.unitsReturned),
    netUnits: n(u.unitsSold) - n(u.unitsReturned),
    unverified: [
      "How Sigma marks cancelled or edited bills is not yet confirmed; all Sales/Bill rows are counted as recorded.",
      "Payment split is shown as recorded on the bill; it may not add up to the invoice total (e.g. change returned).",
    ],
  };
}

export async function offlineSalesDaily(from, to) {
  const rows = await readQuery(`
    SELECT CAST(Date AS date) AS day, COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS netInvoiced
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @toExclusive
    GROUP BY CAST(Date AS date) ORDER BY day`, rangeParams(from, to));
  return rows.map((r) => ({ day: new Date(r.day).toISOString().slice(0, 10), bills: r.bills, netInvoiced: Number(r.netInvoiced ?? 0) }));
}

/** Best-selling products by units (bill lines out minus return lines in). No prices or margins. */
export async function offlineTopProducts(from, to, limit = 10) {
  const rows = await readQuery(`
    SELECT TOP (@limit) s.ProductName AS ID, MAX(p.Name) AS Name, MAX(p.ShortName) AS ShortName, MAX(p.Category) AS Category, MAX(p.Stock) AS Stock,
           SUM(CASE WHEN s.Type = N'Bill' THEN CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsSold,
           SUM(CASE WHEN s.Type = N'Return' THEN CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)) ELSE 0 END) AS unitsReturned
    FROM dbo.Trans_Inventory_SOM s
    LEFT JOIN dbo.Master_Inventory_Product p ON p.ID = s.ProductName
    WHERE s.FormName = N'Sales' AND s.Date >= @from AND s.Date < @toExclusive
    GROUP BY s.ProductName
    ORDER BY SUM(CASE WHEN s.Type = N'Bill' THEN CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) ELSE 0 END)
           - SUM(CASE WHEN s.Type = N'Return' THEN CAST(ISNULL(s.InputQty, 0) AS decimal(19,3)) ELSE 0 END) DESC, s.ProductName`,
    { ...rangeParams(from, to), limit: { type: sql.Int, value: limit } });
  return rows.map((r) => ({
    id: r.ID,
    name: r.Name ?? "",
    shortName: r.ShortName ?? "",
    category: r.Category ?? "",
    stock: r.Stock,
    unitsSold: Number(r.unitsSold),
    unitsReturned: Number(r.unitsReturned),
    netUnits: Number(r.unitsSold) - Number(r.unitsReturned),
  }));
}

/** Which of the given ids exist in Sigma EXACTLY (byte-for-byte). Returns a Set of matching ids. */
export async function existingIds(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 16))];
  const found = new Set();
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const params = Object.fromEntries(chunk.map((id, j) => [`id${j}`, { type: ID_TYPE, value: id }]));
    const rows = await readQuery(`SELECT ID FROM dbo.Master_Inventory_Product WHERE ID IN (${chunk.map((_, j) => `@id${j}`).join(", ")})`, params);
    for (const r of rows) if (chunk.includes(r.ID)) found.add(r.ID); // JS string equality = exact match
  }
  return found;
}

/** Products for the given ids, matched EXACTLY (JS string equality after the SQL lookup). */
export async function productsByIds(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 16))];
  const out = [];
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const params = Object.fromEntries(chunk.map((id, j) => [`id${j}`, { type: ID_TYPE, value: id }]));
    const rows = await readQuery(`SELECT ${PRODUCT_COLUMNS} FROM dbo.Master_Inventory_Product p WHERE p.ID IN (${chunk.map((_, j) => `@id${j}`).join(", ")})`, params);
    for (const r of rows) if (chunk.includes(r.ID)) out.push(shapeProduct(r));
  }
  return out;
}

/** All product IDs straight from SQL (used by the ID validation check). */
export async function allProductIds() {
  return (await readQuery(`SELECT ID FROM dbo.Master_Inventory_Product ORDER BY ID`)).map((r) => r.ID);
}

/**
 * Offline (in-store) sales for today, the last 30 days and the 30 days before.
 * `today` is the store's local date (yyyy-mm-dd); Sigma stores bill dates without a time.
 */
export async function offlinePeriods(today) {
  const t = new Date(`${today}T00:00:00Z`);
  const day = (offset) => new Date(t.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const [r] = await readQuery(`
    SELECT
      SUM(CASE WHEN Date >= @today THEN CAST(InvoiceAmount AS decimal(19,2)) ELSE 0 END) AS todayNet,
      SUM(CASE WHEN Date >= @today THEN 1 ELSE 0 END) AS todayBills,
      SUM(CASE WHEN Date >= @d30 THEN CAST(InvoiceAmount AS decimal(19,2)) ELSE 0 END) AS last30Net,
      SUM(CASE WHEN Date >= @d30 THEN 1 ELSE 0 END) AS last30Bills,
      SUM(CASE WHEN Date < @d30 THEN CAST(InvoiceAmount AS decimal(19,2)) ELSE 0 END) AS prev30Net,
      SUM(CASE WHEN Date < @d30 THEN 1 ELSE 0 END) AS prev30Bills,
      SUM(CASE WHEN Date >= @d30 THEN CAST(Cash AS decimal(19,2)) ELSE 0 END) AS cash,
      SUM(CASE WHEN Date >= @d30 THEN CAST(Card AS decimal(19,2)) ELSE 0 END) AS card,
      SUM(CASE WHEN Date >= @d30 THEN CAST(GPay AS decimal(19,2)) + CAST(Paytm AS decimal(19,2)) + CAST(PhonePay AS decimal(19,2)) ELSE 0 END) AS upi
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @d60 AND Date < @tomorrow`, {
    today: { type: sql.Date, value: today },
    tomorrow: { type: sql.Date, value: day(1) },
    d30: { type: sql.Date, value: day(-29) },
    d60: { type: sql.Date, value: day(-59) },
  });
  const n = (v) => Number(v ?? 0);
  return {
    today: { revenue: n(r.todayNet), orders: n(r.todayBills) },
    last30: { revenue: n(r.last30Net), orders: n(r.last30Bills) },
    prev30: { revenue: n(r.prev30Net), orders: n(r.prev30Bills) },
    payments30: { cash: n(r.cash), card: n(r.card), upi: n(r.upi) },
  };
}

/** Offline net revenue and bill count for store-local dates from <= Date < to (yyyy-mm-dd). */
export async function offlineBetween(from, to) {
  const [r] = await readQuery(`
    SELECT COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS net
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @from AND Date < @to`, {
    from: { type: sql.Date, value: from },
    to: { type: sql.Date, value: to },
  });
  return { revenue: Number(r.net ?? 0), orders: r.bills };
}

/** Offline revenue/bills per bucket. `unit`: day | week (Monday start) | month | year. Keys match the dashboard buckets. */
export async function offlineSeries(unit, since) {
  const keyExpr = {
    day: "CONVERT(char(10), CAST(Date AS date), 23)",
    week: "CONVERT(char(10), DATEADD(day, -((DATEPART(weekday, Date) + @@DATEFIRST - 2) % 7), CAST(Date AS date)), 23)",
    month: "LEFT(CONVERT(char(10), CAST(Date AS date), 23), 7)",
    year: "CAST(YEAR(Date) AS varchar(4))",
  }[unit];
  const rows = await readQuery(`
    SELECT ${keyExpr} AS bucket, COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS net
    FROM dbo.Trans_Inventory_Finance
    WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @since
    GROUP BY ${keyExpr}`, { since: { type: sql.Date, value: since } });
  return Object.fromEntries(rows.map((r) => [r.bucket, { revenue: Number(r.net ?? 0), orders: r.bills }]));
}

/** Most recent offline bills: bill number, date, amount and item count only (no customer data). */
export async function offlineRecentBills(limit = 8) {
  const rows = await readQuery(`
    SELECT TOP (@limit) f.VNo, f.Date, f.SaveDate, CAST(f.InvoiceAmount AS decimal(19,2)) AS amount,
           (SELECT SUM(CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3))) FROM dbo.Trans_Inventory_SOM s
             WHERE s.VNO = f.VNo AND s.FormName = f.FormName AND s.Type = N'Bill') AS items
    FROM dbo.Trans_Inventory_Finance f
    WHERE f.FormName = N'Sales' AND f.Type = N'Bill'
    ORDER BY f.Date DESC, f.ID DESC`, { limit: { type: sql.Int, value: limit } });
  return rows.map((r) => ({ billNo: r.VNo, date: r.SaveDate || r.Date, amount: Number(r.amount ?? 0), items: Number(r.items ?? 0) }));
}

/** Errors that mean "SQL Server is unreachable or refused us": mapped to 503 by the API. */
export function isSigmaUnavailable(error) {
  return ["SQL_NOT_CONFIGURED", "ESOCKET", "ETIMEOUT", "ELOGIN", "ECONNCLOSED", "ENOTOPEN", "EINSTLOOKUP", "ECONNREFUSED", "ENOTFOUND"].includes(error?.code)
    || error?.name === "ConnectionError";
}
