export function customerCommerceSqlEnabled(source = process.env) {
  return source.CUSTOMER_COMMERCE_SQL_ENABLED === "YES" && source.COMMERCE_SQL_ENABLED === "YES";
}

export function offlineCatalogMirrorEnabled(source = process.env) {
  return String(source.OFFLINE_CATALOG_MIRROR_ENABLED || "NO").trim().toUpperCase() === "YES";
}

export function offlineCloudCheckoutEnabled(source = process.env) {
  return String(source.OFFLINE_CLOUD_CHECKOUT_ENABLED || "NO").trim().toUpperCase() === "YES";
}

export function offlineSyncSchedulerEnabled(source = process.env) {
  return String(source.OFFLINE_SYNC_SCHEDULER_ENABLED || "NO").trim().toUpperCase() === "YES";
}

export function offlineSnapshotMaxAgeHours(source = process.env) {
  const parsed = Number(source.OFFLINE_SNAPSHOT_MAX_AGE_HOURS);
  if (!Number.isFinite(parsed) || parsed <= 0) return 48;
  return Math.min(168, Math.max(1, parsed));
}

/**
 * Conservative offline stock buffer held back per variant against unseen physical shop sales
 * while Shop PC SQL / Sigma is unreachable. Defaults to 1 (never 0 automatically).
 */
export function offlineStockBufferQty(source = process.env) {
  const raw = source.OFFLINE_STOCK_BUFFER_QTY;
  if (raw === undefined || raw === null || String(raw).trim() === "") return 1;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 1;
  return Math.trunc(parsed);
}

const SQL_UNAVAILABLE_CODES = new Set([
  "ESOCKET",
  "ETIMEOUT",
  "ELOGIN",
  "ECONNCLOSED",
  "ENOTOPEN",
  "EINSTLOOKUP",
  "ECONNREFUSED",
  "ENOTFOUND",
  "WEB_SQL_NOT_CONFIGURED",
  "SQL_NOT_CONFIGURED",
]);

/** True ONLY for genuine SQL connectivity errors — never for 400/409 business errors. */
export function isCommerceSqlUnavailable(error) {
  if (!error) return false;
  if (error.name === "ConnectionError") return true;
  if (SQL_UNAVAILABLE_CODES.has(error.code)) return true;
  if (error.originalError && isCommerceSqlUnavailable(error.originalError)) return true;
  return false;
}

export function assertCommerceFlagsConsistent(source = process.env) {
  const commerceEnabled = source.COMMERCE_SQL_ENABLED === "YES";
  const customerEnabled = source.CUSTOMER_COMMERCE_SQL_ENABLED === "YES";
  if (commerceEnabled !== customerEnabled) {
    throw new Error("COMMERCE_SQL_ENABLED and CUSTOMER_COMMERCE_SQL_ENABLED must be enabled together; partial commerce cutovers are not supported.");
  }
}
