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
export async function listProducts({ search = "", category = "", stock = "all", sort = "id", page = 1, limit = 25, threshold = 5, codeMatches = [], batchMatches = [] }) {
  const term = search.trim();
  // Printed tag codes resolved to batches (Master_Batch.BatchNo / BarcodeTable.StickerNo), exact only.
  const batchOf = new Map();
  for (const b of batchMatches) if (!batchOf.has(b.productId)) batchOf.set(b.productId, b);
  codeMatches = [...codeMatches, ...batchMatches.map((b) => ({ sigmaId: b.productId, code: null }))];
  // Sigma IDs found through a saved "other code" (e.g. 7994 -> BA-3598); matched exactly as stored.
  const codeIds = [...new Set(codeMatches.map((m) => m.sigmaId).filter((id) => typeof id === "string" && id.length > 0 && id.length <= 16))].slice(0, 20);
  const codeOf = new Map(codeMatches.filter((m) => m.code).map((m) => [m.sigmaId, m.code]));
  const codeParams = Object.fromEntries(codeIds.map((id, i) => [`cid${i}`, { type: ID_TYPE, value: id }]));
  const codeSql = codeIds.length ? ` OR p.ID IN (${codeIds.map((_, i) => `@cid${i}`).join(", ")})` : "";
  // Number forms of the same code: "3598", "BA3598", "ba-3598" -> "BA-3598". Used for EXACT matches only
  // (product ID, or a batch number in the stock ledger), so a number never matches a different product.
  const digits = /^(?:ba\s*-?\s*)?(\d{1,10})$/i.exec(term)?.[1] || "";
  const code = digits ? `BA-${digits}` : term;
  const rows = await readQuery(`
    SELECT ${PRODUCT_COLUMNS},
           CASE WHEN @term <> N'' AND (p.ID = @code OR (p.ID = @term AND CAST(p.ID AS varbinary(64)) = CAST(@term AS varbinary(64)))) THEN 1 ELSE 0 END AS exactId,
           (SELECT TOP 1 s.BatchNo FROM dbo.Trans_Inventory_SOM s WHERE @term <> N'' AND s.ProductName = p.ID AND (s.BatchNo = @code OR s.BatchNo = @term)) AS matchedBatch,
           COUNT(*) OVER () AS total
    FROM dbo.Master_Inventory_Product p
    WHERE (@term = N'' OR p.ID = @term OR p.ID = @code OR p.ID LIKE @like ESCAPE '\\' OR p.Name LIKE @like ESCAPE '\\' OR p.ShortName LIKE @like ESCAPE '\\'
           OR p.ID IN (SELECT s.ProductName FROM dbo.Trans_Inventory_SOM s WHERE s.BatchNo = @code OR s.BatchNo = @term)${codeSql})
      AND (@category = N'' OR p.Category = @category)
      AND (@stock = 'all'
           OR (@stock = 'in' AND p.Stock > @threshold)
           OR (@stock = 'low' AND p.Stock > 0 AND p.Stock <= @threshold)
           OR (@stock = 'out' AND p.Stock = 0)
           OR (@stock = 'negative' AND p.Stock < 0))
    ORDER BY exactId DESC, ${SORTS[sort] || SORTS.id}
    OFFSET @skip ROWS FETCH NEXT @limit ROWS ONLY`, {
    term: { type: sql.NVarChar(100), value: term },
    code: { type: sql.NVarChar(100), value: code },
    ...codeParams,
    like: { type: sql.NVarChar(210), value: `%${likeEscape(term)}%` },
    category: { type: sql.NVarChar(64), value: category },
    stock: { type: sql.VarChar(10), value: stock },
    threshold: { type: sql.Int, value: threshold },
    skip: { type: sql.Int, value: (page - 1) * limit },
    limit: { type: sql.Int, value: limit },
  });
  const total = rows[0]?.total ?? 0;
  return {
    items: rows.map((r) => ({
      ...shapeProduct(r),
      exactIdMatch: r.exactId === 1,
      matchedBatch: r.matchedBatch || batchOf.get(r.ID)?.batchId || null,
      matchedVia: r.matchedBatch ? "batch no." : batchOf.get(r.ID)?.via || null,
      matchedCode: codeOf.get(r.ID) || null,
    })),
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
    SELECT TOP (50) s.AID, s.Date, s.FormName, s.Type, s.VNO, s.Qty, s.InputQty, s.OutputQty, s.BatchNo, s.Comments6 AS Size
    FROM dbo.Trans_Inventory_SOM s
    WHERE s.ProductName = @id
    ORDER BY s.Date DESC, s.AID DESC`, params);
  const inQty = Number(ledger.inQty ?? 0);
  const outQty = Number(ledger.outQty ?? 0);
  // Selling prices only (never the purchase cost OtherInfo4). Checked against bills (586 sold products):
  // OtherInfo3 = the MRP printed on the bill (539 match), OtherInfo5 = the billed selling rate (450 match).
  const [rate] = await readQuery(`
    SELECT TRY_CAST(p.OtherInfo3 AS decimal(12,2)) AS mrp, TRY_CAST(p.OtherInfo5 AS decimal(12,2)) AS rate
    FROM dbo.Master_Inventory_Product p WHERE p.ID = @id AND CAST(p.ID AS varbinary(64)) = CAST(@id AS varbinary(64))`, params);
  const [lastSale] = await readQuery(`
    SELECT TOP (1) s.Date, s.VNO, s.InclusivePrice, s.MRP FROM dbo.Trans_Inventory_SOM s
    WHERE s.ProductName = @id AND s.FormName = N'Sales' AND s.Type = N'Bill' AND s.OutputQty > 0 AND s.InclusivePrice > 0
    ORDER BY s.Date DESC, s.AID DESC`, params);
  const money = (v) => (v != null && Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : null);
  return {
    product: shapeProduct(row),
    prices: {
      mrp: money(rate?.mrp),
      sellingRate: money(rate?.rate),
      lastSale: lastSale ? { date: lastSale.Date, billNo: lastSale.VNO, price: money(lastSale.InclusivePrice), mrp: money(lastSale.MRP) } : null,
    },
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
      batchNo: m.BatchNo,
      size: String(m.Size ?? "").trim(),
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

/**
 * Live stock for the public website: ONLY the original product ID and its current stock quantity
 * (Master_Inventory_Product.ID, .Stock), matched EXACTLY. No other Sigma column is read for the website.
 */
export async function stockByIds(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 16))];
  const out = [];
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const params = Object.fromEntries(chunk.map((id, j) => [`id${j}`, { type: ID_TYPE, value: id }]));
    const rows = await readQuery(`SELECT p.ID, p.Stock FROM dbo.Master_Inventory_Product p WHERE p.ID IN (${chunk.map((_, j) => `@id${j}`).join(", ")})`, params);
    for (const r of rows) if (chunk.includes(r.ID)) out.push({ id: r.ID, stock: r.Stock });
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

/* ---------- batches (one Sigma batch = one size / colour of a product) ----------
 * Verified 13 Dec 2026: every Trans_Inventory_SOM line has a BatchNo (-> Master_Batch.ID); no batch is shared
 * by two products; per product, SUM over batches of (In - Out) equals Master_Inventory_Product.Stock (949/949).
 * Size and colour: Master_Batch.Size / .Colour when the login may read Master_Batch (sql/grant-read-batch-sizes.sql);
 * otherwise the copies Sigma writes on each bill line (Comments6 = size, Comments5 = colour), taking the latest
 * non-empty value. Opening-stock lines carry no copy, so a batch never purchased or sold since has no size there.
 * Only ID, size, colour and stock are read from Master_Batch: never its cost or rate columns. */

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "XXXL", "4XL", "5XL", "6XL"];
export function compareSizes(a, b) {
  const x = String(a ?? "").trim().toUpperCase();
  const y = String(b ?? "").trim().toUpperCase();
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  const nx = /^\d+(\.\d+)?$/.test(x) ? Number(x) : null;
  const ny = /^\d+(\.\d+)?$/.test(y) ? Number(y) : null;
  if (nx != null && ny != null) return nx - ny;
  if (nx != null) return -1;
  if (ny != null) return 1;
  const ix = SIZE_ORDER.indexOf(x);
  const iy = SIZE_ORDER.indexOf(y);
  if (ix >= 0 && iy >= 0) return ix - iy;
  if (ix >= 0) return -1;
  if (iy >= 0) return 1;
  return x.localeCompare(y);
}

let batchTableReadable = null;
let batchTableCheckedAt = 0;
/** Whether adstyle_web_ro may read Master_Batch (re-checked every 5 minutes, so a new GRANT is picked up). */
export async function canReadBatchTable() {
  if (batchTableReadable === null || Date.now() - batchTableCheckedAt > 5 * 60000) {
    // Column-level check: the grant script allows only these columns, never cost or rate columns.
    const [r] = await readQuery(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.Master_Batch') IS NOT NULL
                   AND HAS_PERMS_BY_NAME(N'dbo.Master_Batch', N'OBJECT', N'SELECT', N'ID', N'COLUMN') = 1
                   AND HAS_PERMS_BY_NAME(N'dbo.Master_Batch', N'OBJECT', N'SELECT', N'ProductName', N'COLUMN') = 1
                   AND HAS_PERMS_BY_NAME(N'dbo.Master_Batch', N'OBJECT', N'SELECT', N'Size', N'COLUMN') = 1
                   AND HAS_PERMS_BY_NAME(N'dbo.Master_Batch', N'OBJECT', N'SELECT', N'Colour', N'COLUMN') = 1
                   AND HAS_PERMS_BY_NAME(N'dbo.Master_Batch', N'OBJECT', N'SELECT', N'Stock', N'COLUMN') = 1
              THEN 1 ELSE 0 END AS ok`);
    batchTableReadable = r?.ok === 1;
    batchTableCheckedAt = Date.now();
  }
  return batchTableReadable;
}

const BATCH_LEDGER_SQL = (where) => `
  WITH l AS (
    SELECT s.ProductName, s.BatchNo,
           SUM(CAST(ISNULL(s.InputQty, 0) AS decimal(19,3))) AS inQty,
           SUM(CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3))) AS outQty,
           SUM(CASE WHEN s.FormName = N'Sales' AND s.Type = N'Bill' THEN CAST(ISNULL(s.OutputQty, 0) AS decimal(19,3)) ELSE 0 END) AS soldQty,
           MIN(s.Date) AS firstDate, MAX(s.Date) AS lastDate
    FROM dbo.Trans_Inventory_SOM s
    WHERE ${where}
    GROUP BY s.ProductName, s.BatchNo)
  SELECT l.*,
         (SELECT TOP 1 x.Comments6 FROM dbo.Trans_Inventory_SOM x WHERE x.BatchNo = l.BatchNo AND LTRIM(RTRIM(ISNULL(x.Comments6, N''))) <> N'' ORDER BY x.Date DESC, x.AID DESC) AS ledgerSize,
         (SELECT TOP 1 x.Comments5 FROM dbo.Trans_Inventory_SOM x WHERE x.BatchNo = l.BatchNo AND LTRIM(RTRIM(ISNULL(x.Comments5, N''))) <> N'' ORDER BY x.Date DESC, x.AID DESC) AS ledgerColour
  FROM l`;

async function batchMasterRows(productIds) {
  if (!productIds.length || !(await canReadBatchTable())) return new Map();
  const params = Object.fromEntries(productIds.map((id, j) => [`id${j}`, { type: ID_TYPE, value: id }]));
  const rows = await readQuery(`
    SELECT b.ID, b.ProductName, b.Size, b.Colour, CAST(b.Stock AS decimal(19,3)) AS Stock
    FROM dbo.Master_Batch b WHERE b.ProductName IN (${productIds.map((_, j) => `@id${j}`).join(", ")})`, params);
  return new Map(rows.map((r) => [r.ID, r]));
}

const clean = (v) => {
  const t = String(v ?? "").trim();
  return t && t !== "-" ? t : "";
};

/** Every batch of one product with its size, colour and live stock (ledger balance). Sorted by colour, then size. */
export async function getBatches(id) {
  const params = { id: { type: ID_TYPE, value: id } };
  const rows = await readQuery(BATCH_LEDGER_SQL(`s.ProductName = @id`), params);
  const exact = rows.filter((r) => r.ProductName === id);
  const master = await batchMasterRows([id]);
  const source = master.size ? "Master_Batch" : "ledger";
  const batches = exact.map((r) => {
    const m = master.get(r.BatchNo);
    const inQty = Number(r.inQty ?? 0);
    const outQty = Number(r.outQty ?? 0);
    return {
      batchNo: r.BatchNo,
      size: clean(m?.Size) || clean(r.ledgerSize),
      colour: clean(m?.Colour) || clean(r.ledgerColour),
      sizeFrom: clean(m?.Size) ? "Master_Batch" : clean(r.ledgerSize) ? "bill lines" : null,
      inQty,
      outQty,
      sold: Number(r.soldQty ?? 0),
      stock: inQty - outQty,
      masterStock: m ? Number(m.Stock) : null,
      firstDate: r.firstDate,
      lastDate: r.lastDate,
    };
  }).sort((a, b) => a.colour.localeCompare(b.colour) || compareSizes(a.size, b.size) || a.batchNo.localeCompare(b.batchNo));

  // Size-wise totals (batches of the same size and colour added together).
  const bySize = new Map();
  for (const b of batches) {
    const key = `${b.colour}\u0000${b.size}`;
    const g = bySize.get(key) || { colour: b.colour, size: b.size, stock: 0, sold: 0, batches: [] };
    g.stock += b.stock;
    g.sold += b.sold;
    g.batches.push(b.batchNo);
    bySize.set(key, g);
  }
  return {
    source,
    batchTableReadable: master.size > 0 || (await canReadBatchTable()),
    total: batches.reduce((s, b) => s + b.stock, 0),
    withoutSize: batches.filter((b) => !b.size).length,
    batches,
    sizes: [...bySize.values()],
  };
}

/** Exact size, colour and stock of the given batch numbers (exact match). Map batchNo -> { productId, size, colour, stock }. */
export async function batchesByNos(batchNos) {
  const unique = [...new Set(batchNos.filter((b) => typeof b === "string" && b.length > 0 && b.length <= 32))].slice(0, 100);
  if (!unique.length) return new Map();
  const params = Object.fromEntries(unique.map((b, j) => [`b${j}`, { type: sql.NVarChar(32), value: b }]));
  const inList = unique.map((_, j) => `@b${j}`).join(", ");
  const rows = await readQuery(BATCH_LEDGER_SQL(`s.BatchNo IN (${inList})`), params);
  let master = new Map();
  if (await canReadBatchTable()) {
    const m = await readQuery(`SELECT b.ID, b.Size, b.Colour FROM dbo.Master_Batch b WHERE b.ID IN (${inList})`, params);
    master = new Map(m.map((r) => [r.ID, r]));
  }
  const out = new Map();
  for (const r of rows) {
    if (!unique.includes(r.BatchNo)) continue;
    const m = master.get(r.BatchNo);
    out.set(r.BatchNo, {
      batchNo: r.BatchNo,
      productId: r.ProductName,
      size: clean(m?.Size) || clean(r.ledgerSize),
      colour: clean(m?.Colour) || clean(r.ledgerColour),
      stock: Number(r.inQty ?? 0) - Number(r.outQty ?? 0),
    });
  }
  return out;
}

/* ---------- printed codes on tags (sticker / barcode numbers such as 7215) ----------
 * Sigma prints a short number on each tag. It is not the batch ID (BA-22021…BA-29140) and is not in the
 * tables granted today: it lives in BarcodeTable.StickerNo and/or Master_Batch.BatchNo. Those are searched
 * only when the login may read the needed columns (sql/grant-read-batch-sizes.sql); otherwise no match. */
const colsReadable = new Map();
async function canReadColumns(table, columns) {
  const key = `${table}:${columns.join(",")}`;
  const hit = colsReadable.get(key);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit.ok;
  const checks = columns.map((c) => `HAS_PERMS_BY_NAME(N'dbo.${table}', N'OBJECT', N'SELECT', N'${c}', N'COLUMN') = 1`).join(" AND ");
  const [r] = await readQuery(`SELECT CASE WHEN OBJECT_ID(N'dbo.${table}') IS NOT NULL AND ${checks} THEN 1 ELSE 0 END AS ok`);
  const ok = r?.ok === 1;
  colsReadable.set(key, { ok, at: Date.now() });
  return ok;
}

/** Batches whose printed tag code equals `term` exactly. [{ batchId, productId, via }] */
export async function batchesForPrintedCode(term) {
  const t = String(term ?? "").trim();
  if (!t || t.length > 32) return [];
  const out = [];
  if (await canReadColumns("Master_Batch", ["ID", "BatchNo", "ProductName"])) {
    const rows = await readQuery(`SELECT TOP (20) b.ID, b.ProductName FROM dbo.Master_Batch b WHERE b.BatchNo = @t AND b.ID <> @t`, { t: { type: sql.NVarChar(32), value: t } });
    for (const r of rows) out.push({ batchId: r.ID, productId: r.ProductName, via: "batch code" });
  }
  if (/^\d{1,9}$/.test(t) && (await canReadColumns("BarcodeTable", ["StickerNo", "BatchNo", "ProductName"]))) {
    const rows = await readQuery(`SELECT DISTINCT TOP (20) b.BatchNo, b.ProductName FROM dbo.BarcodeTable b WHERE b.StickerNo = @n`, { n: { type: sql.Int, value: Number(t) } });
    for (const r of rows) out.push({ batchId: r.BatchNo, productId: r.ProductName, via: "sticker no." });
  }
  return out.filter((b) => b.batchId && b.productId);
}

/** When a number finds nothing: batch IDs that END with those digits (e.g. 7215 -> BA-27215), as suggestions only. */
export async function suggestBatches(term) {
  const digits = /^(?:ba\s*-?\s*)?(\d{3,10})$/i.exec(String(term ?? "").trim())?.[1];
  if (!digits) return [];
  const rows = await readQuery(`
    SELECT DISTINCT TOP (8) s.BatchNo FROM dbo.Trans_Inventory_SOM s WHERE s.BatchNo LIKE @like ORDER BY s.BatchNo`,
  { like: { type: sql.NVarChar(40), value: `%${digits}` } });
  const info = await batchesByNos(rows.map((r) => r.BatchNo));
  return [...info.values()];
}

/** Sizes currently in stock for each product id (for the product list). Map id -> [{ size, colour, stock }]. */
export async function sizesInStockByIds(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 16))].slice(0, 100);
  if (!unique.length) return new Map();
  const params = Object.fromEntries(unique.map((id, j) => [`id${j}`, { type: ID_TYPE, value: id }]));
  const rows = await readQuery(BATCH_LEDGER_SQL(`s.ProductName IN (${unique.map((_, j) => `@id${j}`).join(", ")})`), params);
  const master = await batchMasterRows(unique);
  const out = new Map();
  for (const r of rows) {
    if (!unique.includes(r.ProductName)) continue;
    const stock = Number(r.inQty ?? 0) - Number(r.outQty ?? 0);
    if (stock <= 0) continue;
    const m = master.get(r.BatchNo);
    const size = clean(m?.Size) || clean(r.ledgerSize);
    const list = out.get(r.ProductName) || [];
    const same = list.find((x) => x.size === size);
    if (same) same.stock += stock; else list.push({ size, stock });
    out.set(r.ProductName, list);
  }
  for (const list of out.values()) list.sort((a, b) => compareSizes(a.size, b.size));
  return out;
}

/** Errors that mean "SQL Server is unreachable or refused us": mapped to 503 by the API. */
export function isSigmaUnavailable(error) {
  return ["SQL_NOT_CONFIGURED", "ESOCKET", "ETIMEOUT", "ELOGIN", "ECONNCLOSED", "ENOTOPEN", "EINSTLOOKUP", "ECONNREFUSED", "ENOTFOUND"].includes(error?.code)
    || error?.name === "ConnectionError";
}
