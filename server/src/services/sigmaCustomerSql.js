import sql from "mssql";
import {
  sigmaCustomer360Enabled,
  sigmaCustomerSqlConfigured,
  sigmaCustomerSqlConnectionConfig,
} from "../config/sigmaCustomerSql.js";
import { assertReadOnlySql } from "./sqlServer.js";
import { sqlHealthBreakers } from "./sqlHealthBreaker.js";
import { createManagedSqlPool, safeRollback } from "./sqlPoolLifecycle.js";
import { tailscaleStatus } from "./tailscaleStatus.js";

/*
 * Dedicated read-only query runner for [adstyle_customer_ro] on AD_STYLES2026.
 * Triple safety layer:
 *   1. assertReadOnlySql(): single SELECT / WITH ... SELECT statement only.
 *   2. assertApprovedFinanceQuery(): allows ONLY dbo.Trans_Inventory_Finance and blocks
 *      every restricted column (Remarks3..20, Account, Master_*, cost columns, SELECT *).
 *   3. Always-rolled-back READ_COMMITTED transaction + independent sigmaCustomerSql breaker.
 *
 * ZERO raw customer names, phones, or parameter values are ever logged.
 */
export const APPROVED_FINANCE_COLUMNS = Object.freeze([
  "ID", "VNo", "FormName", "Type", "Date", "SaveDate", "BillType",
  "NetAmount", "DiscountAmount1", "DiscountAmount2", "PointsDiscount",
  "OtherCharge", "ReturnNetAmount", "NetInvoiceAmount", "InvoiceAmount",
  "RoundedOff", "Cash", "Card", "GPay", "Paytm", "PhonePay",
  "Cheque", "SwipeAmount", "LoanAmount",
  "Remarks1", "Remarks2",
]);

const FORBIDDEN_TABLE_OR_COL_RE = /\b(remarks(?:[3-9]|1\d|20)|account|master_\w+|trans_inventory_som|online_\w+|otherinfo\d*|costrate|profit|address\d*|email|mobile\d*|phone\d*|gstno|bankremarks|pincodeno)\b/i;
const SELECT_STAR_RE = /\bselect\s+(?:distinct\s+)?(?:top\s*\([^)]*\)\s+)?(?:\w+\.)?\*/i;
const FROM_JOIN_RE = /\b(?:from|join)\s+([^\s,(;]+)/gi;

function stripLiteralsAndComments(text) {
  return String(text || "")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

export function assertApprovedFinanceQuery(text) {
  assertReadOnlySql(text);
  const body = stripLiteralsAndComments(text);

  if (SELECT_STAR_RE.test(body)) {
    throw new Error("Refused: SELECT * is not allowed on adstyle_customer_ro; list approved columns explicitly.");
  }

  const forbiddenHit = body.match(FORBIDDEN_TABLE_OR_COL_RE);
  if (forbiddenHit) {
    throw new Error(`Refused: "${forbiddenHit[0]}" is outside the approved Customer 360 column/table scope.`);
  }

  const tableMatches = [...body.matchAll(FROM_JOIN_RE)].map((m) => m[1].replace(/[[\]]/g, "").toLowerCase());
  if (!tableMatches.length) {
    throw new Error("Refused: Customer 360 query must explicitly reference dbo.Trans_Inventory_Finance.");
  }
  for (const tbl of tableMatches) {
    if (tbl !== "dbo.trans_inventory_finance" && tbl !== "trans_inventory_finance") {
      throw new Error(`Refused: table "${tbl}" is not allowed on adstyle_customer_ro.`);
    }
  }
}

const customerPoolManager = createManagedSqlPool({
  name: "SigmaCustomer",
  createPool: () => new sql.ConnectionPool(sigmaCustomerSqlConnectionConfig()),
  onSuccess: () => tailscaleStatus.recordSqlSuccess(),
  onFatalError: (error) => tailscaleStatus.recordSqlFailure(error),
  onErrorLog: (label, meta) => console.error(`${label} SQL pool error:`, meta.code),
});

export function getSigmaCustomerPool() {
  if (!sigmaCustomer360Enabled()) {
    const error = new Error("Sigma Customer 360 read-only integration is disabled.");
    error.code = "SIGMA_CUSTOMER_DISABLED";
    throw error;
  }
  if (!sigmaCustomerSqlConfigured()) {
    const error = new Error("Sigma Customer 360 SQL is not configured.");
    error.code = "SIGMA_CUSTOMER_NOT_CONFIGURED";
    throw error;
  }
  return customerPoolManager.get();
}

export async function readCustomerQuery(text, params = {}) {
  assertApprovedFinanceQuery(text);
  return sqlHealthBreakers.sigmaCustomerSql.run(async () => {
    const pool = await getSigmaCustomerPool();
    const transaction = new sql.Transaction(pool);
    let originalError = null;
    let begun = false;
    try {
      await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
      begun = true;
      const request = new sql.Request(transaction);
      for (const [name, param] of Object.entries(params)) {
        if (param && typeof param === "object" && "type" in param) request.input(name, param.type, param.value);
        else request.input(name, param);
      }
      const result = await request.query(text);
      tailscaleStatus.recordSqlSuccess();
      return result.recordset || [];
    } catch (error) {
      originalError = error;
      customerPoolManager.invalidate(error);
      throw error;
    } finally {
      if (begun) {
        await safeRollback(transaction, { label: "Sigma Customer SQL", originalError, onWarn: () => {} });
      }
    }
  });
}

export async function closeSigmaCustomerPool() {
  return customerPoolManager.close();
}

export { sql };
