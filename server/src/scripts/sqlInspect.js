/*
 * PHASE 1–2: read-only inspection of the Sigma billing database (AD_STYLES2026).
 *
 *   npm run sql:inspect                 (from the project root)
 *
 * Every query is a SELECT run through readQuery(), which refuses anything else and rolls back each
 * query's transaction. Nothing is written to SQL Server. The report is written to
 * server/sql-inspection/<timestamp>/ (git-ignored: it contains business data such as product names
 * and sales totals). Customer contact details are redacted from sample rows.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../config/env.js";
import { checkLoginPrivileges, closePool, getPool, readQuery, sqlTarget } from "../services/sqlServer.js";

const FOCUS = ["Master_Inventory_Product", "Master_Inventory_Product_Qty", "Trans_Inventory_Finance", "Trans_Inventory_SOM", "Online_Sales", "Online_SalesOrder", "Online_Product"];
const PII = /mobile|phone|email|e_mail|address|addr|customer|gstin|gst_?no|^pan$|pan_?no|aadhaa?r|contact|password|pwd/i;
const ONLINE_PERSON_NAME = /^name$/i;

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = resolve(env.serverRoot, "sql-inspection", stamp);
const defsDir = join(outDir, "definitions");

const report = [];
const data = { target: sqlTarget(), startedAt: new Date().toISOString(), sections: {} };
const line = (text = "") => report.push(text);
const q = (name) => `[${String(name).replace(/]/g, "]]")}]`;

async function attempt(label, fn) {
  try {
    const result = await fn();
    data.sections[label] = result;
    return result;
  } catch (error) {
    line(`> ⚠ ${label}: query failed: ${error.message}`);
    line();
    data.sections[label] = { error: error.message };
    return null;
  }
}

function table(rows, columns) {
  if (!rows?.length) return "_(no rows)_\n";
  const cols = columns || Object.keys(rows[0]);
  const cell = (value) => (value === null || value === undefined ? "" : value instanceof Date ? value.toISOString() : String(value)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 120);
  return [`| ${cols.join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${cols.map((c) => cell(row[c])).join(" | ")} |`)].join("\n") + "\n";
}

// Free-text columns (Sigma stores customer phone numbers in Remarks*) and any value that looks like an
// Indian mobile number are masked too, whatever the column is called.
const FREE_TEXT = /^(remarks\d*|comments\d*|shippingaddress|pointscustomer|referredby|displayname)$/i;
const MOBILE = /(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/;
const redact = (tableName, rows) => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
  if (value == null) return [key, value];
  const sensitiveColumn = PII.test(key) || FREE_TEXT.test(key) || (/^online_/i.test(tableName) && ONLINE_PERSON_NAME.test(key));
  return [key, sensitiveColumn || MOBILE.test(String(value)) ? "[redacted]" : value];
})));

async function main() {
  console.info(`Connecting to ${sqlTarget()} (read-only)…`);
  await getPool(); // fail fast, before creating any report files
  mkdirSync(defsDir, { recursive: true });
  line(`# Sigma database inspection: ${sqlTarget()}`);
  line();
  line(`Generated ${new Date().toLocaleString("en-IN")} by \`npm run sql:inspect\`. Read-only: every query was a SELECT inside a rolled-back transaction.`);
  line();

  /* ---------- 1. Server, login and permissions ---------- */
  line("## 1. Server and login");
  const server = await attempt("server", async () => (await readQuery(`SELECT @@VERSION AS version, SERVERPROPERTY('Edition') AS edition, SERVERPROPERTY('ProductVersion') AS productVersion, DB_NAME() AS db, SYSDATETIME() AS serverTime, SYSDATETIMEOFFSET() AS serverTimeOffset`))[0]);
  if (server) line(table([server]));
  const privileges = await attempt("privileges", checkLoginPrivileges);
  if (privileges) {
    line(table([privileges]));
    line(privileges.readOnly
      ? "✅ This login is read-only, as required for inspection."
      : "❌ **This login can change data.** Use adstyle_web_ro with the explicit read-only grants required by sqlVerifyLogin.js. Do not use a fixed database role or Sigma's own login.");
    line();
  }

  /* ---------- 2. Tables and row counts ---------- */
  line("## 2. Tables");
  const tables = await attempt("tables", () => readQuery(`
    SELECT s.name AS [schema], t.name AS [table], SUM(p.rows) AS [rows], t.create_date AS created, t.modify_date AS modified
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
    JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
    GROUP BY s.name, t.name, t.create_date, t.modify_date ORDER BY t.name`));
  if (tables) {
    line(`${tables.length} tables.`);
    line();
    line(table(tables));
  }
  const tableNames = new Set((tables || []).map((row) => row.table));
  const missing = FOCUS.filter((name) => !tableNames.has(name));
  if (missing.length) {
    line(`> ⚠ Not found: ${missing.join(", ")}`);
    line();
  }

  /* ---------- 3. Columns, keys, indexes ---------- */
  const columns = await attempt("columns", () => readQuery(`
    SELECT c.TABLE_NAME AS [table], c.ORDINAL_POSITION AS pos, c.COLUMN_NAME AS [column], c.DATA_TYPE AS type,
           c.CHARACTER_MAXIMUM_LENGTH AS len, c.NUMERIC_PRECISION AS prec, c.NUMERIC_SCALE AS scale, c.IS_NULLABLE AS nullable,
           COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsIdentity') AS isIdentity,
           COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsComputed') AS isComputed,
           c.COLUMN_DEFAULT AS [default]
    FROM INFORMATION_SCHEMA.COLUMNS c JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_NAME = c.TABLE_NAME AND t.TABLE_SCHEMA = c.TABLE_SCHEMA
    WHERE t.TABLE_TYPE = 'BASE TABLE' ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`)) || [];
  const colsOf = (name) => columns.filter((c) => c.table === name).map((c) => c.column);
  const has = (name, ...cols) => cols.every((col) => colsOf(name).some((c) => c.toLowerCase() === col.toLowerCase()));

  line("## 3. Focus tables: full columns");
  for (const name of FOCUS.filter((n) => tableNames.has(n))) {
    line(`### ${name}`);
    line(table(columns.filter((c) => c.table === name), ["pos", "column", "type", "len", "prec", "scale", "nullable", "isIdentity", "isComputed", "default"]));
  }
  line("<details><summary>All other tables' columns</summary>");
  line();
  for (const name of [...tableNames].filter((n) => !FOCUS.includes(n)).sort()) line(`- **${name}**: ${colsOf(name).join(", ")}`);
  line();
  line("</details>");
  line();

  line("## 4. Keys, foreign keys and indexes");
  const keys = await attempt("keys", () => readQuery(`
    SELECT OBJECT_NAME(i.object_id) AS [table], i.name AS [index], i.type_desc AS kind, i.is_primary_key AS pk, i.is_unique AS [unique],
           STUFF((SELECT ', ' + c.name FROM sys.index_columns ic
                  JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                  WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
                  ORDER BY ic.key_ordinal FOR XML PATH('')), 1, 2, '') AS columns
    FROM sys.indexes i
    WHERE OBJECTPROPERTY(i.object_id, 'IsUserTable') = 1 AND i.name IS NOT NULL
    ORDER BY [table], [index]`));
  if (keys) line(table(keys.filter((k) => FOCUS.includes(k.table))));
  const fks = await attempt("foreignKeys", () => readQuery(`
    SELECT fk.name AS fk, OBJECT_NAME(fk.parent_object_id) AS [table], pc.name AS [column], OBJECT_NAME(fk.referenced_object_id) AS refTable, rc.name AS refColumn
    FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
    JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id ORDER BY [table]`));
  if (fks) {
    line(`Foreign keys: ${fks.length}${fks.length ? "" : " (none declared, so relationships must be inferred from data and Sigma's code, not from the schema)"}.`);
    line();
    if (fks.length) line(table(fks));
  }

  /* ---------- 5. Code: triggers, procedures, functions, views ---------- */
  line("## 5. Triggers, stored procedures, functions and views");
  const modules = await attempt("modules", () => readQuery(`
    SELECT o.name, o.type_desc AS kind, OBJECT_NAME(o.parent_object_id) AS parentTable, o.modify_date AS modified,
           CASE WHEN o.type = 'TR' THEN tr.is_disabled END AS disabled,
           CASE WHEN m.definition IS NULL THEN 1 ELSE 0 END AS encrypted,
           m.definition
    FROM sys.objects o LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
    LEFT JOIN sys.triggers tr ON tr.object_id = o.object_id
    WHERE o.type IN ('TR', 'P', 'FN', 'IF', 'TF', 'V') AND o.is_ms_shipped = 0 ORDER BY o.type_desc, o.name`)) || [];
  for (const module of modules) {
    if (module.definition) writeFileSync(join(defsDir, `${module.kind}__${module.name.replace(/[^\w.-]/g, "_")}.sql`), module.definition);
  }
  const touches = (module) => {
    const text = module.definition || "";
    return FOCUS.filter((name) => new RegExp(`\\b${name}\\b`, "i").test(text)).concat(/\bStock\b/i.test(text) ? ["Stock column"] : []);
  };
  const relevant = modules.filter((module) => touches(module).length || FOCUS.includes(module.parentTable));
  line(`${modules.length} code objects (${modules.filter((m) => m.kind === "SQL_TRIGGER").length} triggers). Full source of each is saved in \`definitions/\`.`);
  line();
  line(table(modules.map((m) => ({ name: m.name, kind: m.kind, parentTable: m.parentTable, disabled: m.disabled, encrypted: m.encrypted, modified: m.modified })), ["name", "kind", "parentTable", "disabled", "encrypted", "modified"]));
  line("### Code that touches the inventory tables or a Stock column");
  line(relevant.length ? table(relevant.map((m) => ({ name: m.name, kind: m.kind, on: m.parentTable, touches: touches(m).join(", ") }))) : "**None.** No trigger, procedure or function in this database updates stock, so Sigma most likely calculates or writes stock in the desktop application itself. That must be confirmed with the Sigma vendor before any website write.\n");
  if (modules.some((m) => m.encrypted && m.kind !== "VIEW")) line("> ⚠ Some objects are encrypted (WITH ENCRYPTION), so their logic cannot be read here. Ask the Sigma vendor for it.\n");
  const deps = await attempt("dependencies", () => readQuery(`
    SELECT OBJECT_NAME(d.referencing_id) AS referencingObject, o.type_desc AS kind, d.referenced_entity_name AS referencedTable, COL_NAME(d.referenced_id, d.referenced_minor_id) AS referencedColumn
    FROM sys.sql_expression_dependencies d JOIN sys.objects o ON o.object_id = d.referencing_id
    WHERE d.referenced_entity_name IN (${FOCUS.map((n) => `'${n}'`).join(", ")}) ORDER BY referencedTable, referencingObject`));
  if (deps?.length) {
    line("### Declared dependencies on the focus tables");
    line(table(deps));
  }

  /* ---------- 6. How transactions are classified ---------- */
  line("## 6. Transaction classification (FormName / Type)");
  if (has("Trans_Inventory_Finance", "FormName", "Type", "Date")) {
    const amount = has("Trans_Inventory_Finance", "NetAmount") ? ", SUM(CAST(NetAmount AS decimal(19,2))) AS netAmount" : "";
    const rows = await attempt("financeTypes", () => readQuery(`SELECT FormName, Type, COUNT(*) AS rows, MIN(Date) AS firstDate, MAX(Date) AS lastDate${amount} FROM dbo.Trans_Inventory_Finance GROUP BY FormName, Type ORDER BY rows DESC`));
    line("### Trans_Inventory_Finance (headers)");
    if (rows) line(table(rows));
  }
  if (has("Trans_Inventory_SOM", "FormName", "Type")) {
    const sums = ["Qty", "InputQty", "OutputQty", "OrderIn", "OrderOut"].filter((c) => has("Trans_Inventory_SOM", c)).map((c) => `SUM(CAST(${q(c)} AS decimal(19,3))) AS ${q(`sum${c}`)}`);
    const rows = await attempt("somTypes", () => readQuery(`SELECT FormName, Type, COUNT(*) AS rows${sums.length ? `, ${sums.join(", ")}` : ""} FROM dbo.Trans_Inventory_SOM GROUP BY FormName, Type ORDER BY rows DESC`));
    line("### Trans_Inventory_SOM (lines): which forms move stock in and out");
    line("Look for which FormName/Type pairs carry InputQty (stock in) versus OutputQty (stock out), and which carry neither (e.g. quotations, orders).");
    line();
    if (rows) line(table(rows));
  }
  for (const [name, col] of [["Trans_Inventory_SOM", "Branch"], ["Trans_Inventory_SOM", "Location"], ["Trans_Inventory_SOM", "ToLocation"], ["Master_Inventory_Product", "Branch"], ["Master_Inventory_Product", "Status"], ["Trans_Inventory_Finance", "Branch"]]) {
    if (!has(name, col)) continue;
    const rows = await attempt(`${name}.${col}`, () => readQuery(`SELECT TOP 30 ${q(col)} AS value, COUNT(*) AS rows FROM dbo.${q(name)} GROUP BY ${q(col)} ORDER BY rows DESC`));
    line(`### ${name}.${col}: distinct values`);
    if (rows) line(table(rows));
  }
  if (has("Trans_Inventory_SOM", "VNO", "FormName") && has("Trans_Inventory_Finance", "VNo", "FormName")) {
    const rows = await attempt("headerLineJoin", () => readQuery(`
      SELECT TOP 20 s.FormName, COUNT(*) AS lines,
             SUM(CASE WHEN EXISTS (SELECT 1 FROM dbo.Trans_Inventory_Finance f WHERE f.VNo = s.VNO AND f.FormName = s.FormName) THEN 1 ELSE 0 END) AS linesWithMatchingHeader
      FROM dbo.Trans_Inventory_SOM s GROUP BY s.FormName ORDER BY lines DESC`));
    line("### Do SOM lines join to Finance headers on (VNo, FormName)?");
    line("A hypothesis test only: if most lines match, that pair is the likely header↔line link.");
    line();
    if (rows) line(table(rows));
  }

  /* ---------- 7. Product identifiers ---------- */
  line("## 7. Product identifiers: which field links products to transactions?");
  if (has("Master_Inventory_Product", "ID", "Name") && has("Trans_Inventory_SOM", "ProductName")) {
    const rows = await attempt("identifierMatch", () => readQuery(`
      SELECT
        (SELECT COUNT(*) FROM dbo.Master_Inventory_Product) AS products,
        (SELECT COUNT(DISTINCT ID) FROM dbo.Master_Inventory_Product) AS distinctIDs,
        (SELECT COUNT(DISTINCT Name) FROM dbo.Master_Inventory_Product) AS distinctNames,
        (SELECT COUNT(DISTINCT ProductName) FROM dbo.Trans_Inventory_SOM) AS distinctSomProductNames,
        (SELECT COUNT(DISTINCT s.ProductName) FROM dbo.Trans_Inventory_SOM s WHERE EXISTS (SELECT 1 FROM dbo.Master_Inventory_Product p WHERE p.ID = s.ProductName)) AS somMatchingProductID,
        (SELECT COUNT(DISTINCT s.ProductName) FROM dbo.Trans_Inventory_SOM s WHERE EXISTS (SELECT 1 FROM dbo.Master_Inventory_Product p WHERE p.Name = s.ProductName)) AS somMatchingProductName`));
    if (rows) {
      line(table(rows));
      const r = rows[0];
      line(`- ID unique per product: **${r.distinctIDs === r.products ? "yes" : "NO"}**. Name unique per product: **${r.distinctNames === r.products ? "yes" : "NO"}**.`);
      line(`- Transaction ProductName values that equal a product **ID**: ${r.somMatchingProductID} of ${r.distinctSomProductNames}; that equal a product **Name**: ${r.somMatchingProductName}.`);
      line();
    }
    const nameShape = await attempt("nameShape", () => readQuery(`
      SELECT
        SUM(CASE WHEN Name NOT LIKE '%[^0-9]%' AND Name <> '' THEN 1 ELSE 0 END) AS allDigitNames,
        SUM(CASE WHEN Name LIKE '0%' THEN 1 ELSE 0 END) AS namesWithLeadingZero,
        MIN(LEN(Name)) AS minNameLength, MAX(LEN(Name)) AS maxNameLength,
        SUM(CASE WHEN ShortName IS NOT NULL AND ShortName <> '' THEN 1 ELSE 0 END) AS withShortName
      FROM dbo.Master_Inventory_Product`));
    line("### Shape of Master_Inventory_Product.Name (is it a barcode?)");
    if (nameShape) line(table(nameShape));
  }
  const barcodeCols = columns.filter((c) => /barcode|bar_code|ean|upc|itemcode|item_code|productcode|product_code|pcode/i.test(c.column));
  line("### Columns whose name suggests a barcode or code");
  line(barcodeCols.length ? table(barcodeCols, ["table", "column", "type", "len"]) : "_None found._\n");

  /* ---------- 8. Is Master_Inventory_Product.Stock live, or derived? ---------- */
  line("## 8. Stock: is Master_Inventory_Product.Stock the live figure?");
  if (has("Master_Inventory_Product", "ID", "Stock") && has("Trans_Inventory_SOM", "ProductName", "InputQty", "OutputQty")) {
    line("A hypothesis test: compare each product's Stock with SUM(InputQty) − SUM(OutputQty) from the ledger (all forms, all branches). A near-perfect match suggests Stock is a running total of the ledger; a poor match means a different rule (branch, form filter, opening stock, or the app maintains it). Confirm against the figures Sigma shows on screen.");
    line();
    const rows = await attempt("stockVsLedger", () => readQuery(`
      WITH ledger AS (
        SELECT ProductName, SUM(CAST(ISNULL(InputQty, 0) AS decimal(19,3))) AS inQty, SUM(CAST(ISNULL(OutputQty, 0) AS decimal(19,3))) AS outQty
        FROM dbo.Trans_Inventory_SOM GROUP BY ProductName)
      SELECT COUNT(*) AS productsCompared,
             SUM(CASE WHEN CAST(p.Stock AS decimal(19,3)) = l.inQty - l.outQty THEN 1 ELSE 0 END) AS exactMatches,
             SUM(CASE WHEN ABS(CAST(p.Stock AS decimal(19,3)) - (l.inQty - l.outQty)) <= 1 THEN 1 ELSE 0 END) AS withinOne
      FROM dbo.Master_Inventory_Product p JOIN ledger l ON l.ProductName = p.ID`));
    if (rows) line(table(rows));
    const sample = await attempt("stockVsLedgerSample", () => readQuery(`
      WITH ledger AS (
        SELECT ProductName, SUM(CAST(ISNULL(InputQty, 0) AS decimal(19,3))) AS inQty, SUM(CAST(ISNULL(OutputQty, 0) AS decimal(19,3))) AS outQty, MAX(Date) AS lastMovement
        FROM dbo.Trans_Inventory_SOM GROUP BY ProductName)
      SELECT TOP 25 p.ID, p.Stock, l.inQty, l.outQty, l.inQty - l.outQty AS ledgerBalance, l.lastMovement
      FROM dbo.Master_Inventory_Product p JOIN ledger l ON l.ProductName = p.ID ORDER BY l.lastMovement DESC`));
    line("### 25 most recently moved products: compare these with Sigma's stock screen");
    if (sample) line(table(sample));
  } else {
    line("_Skipped: the columns needed for this comparison were not all found._\n");
  }

  /* ---------- 9. Online tables ---------- */
  line("## 9. Online_* tables");
  for (const name of ["Online_Sales", "Online_SalesOrder", "Online_Product"].filter((n) => tableNames.has(n))) {
    if (has(name, "Status")) {
      const rows = await attempt(`${name}.Status`, () => readQuery(`SELECT Status, COUNT(*) AS rows FROM dbo.${q(name)} GROUP BY Status ORDER BY rows DESC`));
      line(`### ${name}.Status`);
      if (rows) line(table(rows));
    }
    const writers = modules.filter((m) => new RegExp(`\\b${name}\\b`, "i").test(m.definition || ""));
    line(`Code referencing ${name}: ${writers.length ? writers.map((m) => `${m.name} (${m.kind})`).join(", ") : "none in the database (written by an application, if at all)"}.`);
    line();
  }

  /* ---------- 10. Samples (PII redacted) ---------- */
  line("## 10. Sample rows (5 newest per focus table, customer details redacted)");
  for (const name of FOCUS.filter((n) => tableNames.has(n))) {
    const order = ["Date", "ID", "AID"].find((c) => has(name, c));
    const rows = await attempt(`sample.${name}`, () => readQuery(`SELECT TOP 5 * FROM dbo.${q(name)}${order ? ` ORDER BY ${q(order)} DESC` : ""}`));
    line(`### ${name}`);
    if (rows) line(table(redact(name, rows)));
  }

  line("## Next step");
  line("Send this report (README.md and the `definitions/` folder) for Phase 3: explaining how Sigma updates stock and how website orders can safely share it. No write path will be built until that is verified with Sigma's real behaviour and approved.");

  writeFileSync(join(outDir, "README.md"), report.join("\n"));
  writeFileSync(join(outDir, "inspection.json"), JSON.stringify(data, (key, value) => (key === "definition" ? undefined : value), 2));
  console.info(`Inspection report written to ${outDir}`);
}

main()
  .catch((error) => {
    console.error(error.code === "SQL_NOT_CONFIGURED" ? error.message : `Inspection failed: ${error.message}`);
    if (/ETIMEOUT|ESOCKET|ECONNREFUSED|ENOTFOUND|Failed to connect|getaddrinfo/i.test(error.message)) {
      console.error("The SQL Server could not be reached. Check SQL_SERVER and SQL_PORT/SQL_INSTANCE, and that this computer has a VPN or tunnel to the shop network.");
    }
    process.exitCode = 1;
  })
  .finally(() => closePool());
