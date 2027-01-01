export const FATAL_SQL_ERROR_CODES = new Set([
  "ETIMEOUT",
  "ECONNCLOSED",
  "ESOCKET",
  "ENOTOPEN",
  "ECONNRESET",
  "EPIPE",
  "EINSTLOOKUP",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ELOGIN",
  "TAILSCALE_NOT_READY",
]);

const ABORTED_TX_CODES = new Set([
  "EINVALIDSTATE",
  "ENOTBEGUN",
  "EABORT",
  "ECONNCLOSED",
  "ESOCKET",
  "ENOTOPEN",
  "ECONNRESET",
  "EPIPE",
]);

const FATAL_MESSAGE_RE = /failed to cancel request|connection (is )?closed|socket hang up|cannot call write after a stream was destroyed/i;
const ABORTED_TX_MESSAGE_RE = /failed to cancel request|no transaction|transaction has been aborted|cannot rollback|already rolled back|already committed/i;

export function sanitizeSqlErrorMeta(error) {
  const code = String(error?.code || error?.name || "sql_error").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 60) || "sql_error";
  return {
    code,
    number: Number.isInteger(error?.number) ? error.number : undefined,
  };
}

export function isFatalSqlError(error, depth = 0) {
  if (!error || depth > 3) return false;
  if (error.circuitOpen === true) return false;
  if (error.name === "ConnectionError") return true;
  if (FATAL_SQL_ERROR_CODES.has(error.code)) return true;
  if (typeof error.message === "string" && FATAL_MESSAGE_RE.test(error.message)) return true;
  if (error.originalError && isFatalSqlError(error.originalError, depth + 1)) return true;
  return false;
}

export function isAbortedTransactionError(error, depth = 0) {
  if (!error || depth > 3) return false;
  if (ABORTED_TX_CODES.has(error.code)) return true;
  if (typeof error.message === "string" && ABORTED_TX_MESSAGE_RE.test(error.message)) return true;
  if (error.originalError && isAbortedTransactionError(error.originalError, depth + 1)) return true;
  return false;
}

export function clampTimeoutMs(raw, fallback, min = 1_000, max = 120_000) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Concurrency-safe SQL connection pool manager:
 *  - Ensures only ONE in-flight connect() promise exists at a time (prevents reconnect stampedes).
 *  - Automatically detects disconnected pools (`pool.connected === false`) on `get()`.
 *  - Invalidates stale pool promises on fatal `pool.on("error")` or query errors using identity
 *    checks so a late error from an old pool can never clear a newer healthy pool.
 *  - Closes evicted pools best-effort without throwing or blocking callers.
 */
export function createManagedSqlPool({
  name,
  createPool,
  onConnect,
  onSuccess,
  onFatalError,
  onErrorLog = (label, meta) => console.error(`${label} SQL pool error.`, meta),
  isFatal = isFatalSqlError,
  transformConnectError = (error) => error,
} = {}) {
  if (!name) throw new TypeError("Managed SQL pool requires a name.");
  if (typeof createPool !== "function") throw new TypeError("Managed SQL pool requires createPool().");

  let activePromise = null;
  let activePool = null;
  let creationCount = 0;
  let invalidationCount = 0;

  function closeQuietly(pool) {
    if (!pool || typeof pool.close !== "function") return;
    try {
      Promise.resolve(pool.close()).catch(() => {});
    } catch {
      // Best-effort close on an already broken pool.
    }
  }

  function invalidate(error, expectedPromise = activePromise) {
    if (error && !isFatal(error)) return false;
    if (expectedPromise && activePromise !== expectedPromise) return false;
    if (!activePromise && !activePool) return false;

    const poolToClose = activePool;
    activePromise = null;
    activePool = null;
    invalidationCount += 1;
    closeQuietly(poolToClose);
    if (error && typeof onFatalError === "function") onFatalError(error);
    return true;
  }

  function handlePoolError(error, boundPromise, pool) {
    const meta = sanitizeSqlErrorMeta(error);
    onErrorLog(name, meta);
    if (isFatal(error) && activePromise === boundPromise) {
      activePromise = null;
      if (activePool === pool) activePool = null;
      invalidationCount += 1;
      closeQuietly(pool);
      if (typeof onFatalError === "function") onFatalError(error);
    }
  }

  function get(...args) {
    if (activePromise && activePool && activePool.connected === false) {
      invalidate(null, activePromise);
    }
    if (!activePromise) {
      creationCount += 1;
      const pool = createPool(...args);
      let boundPromise;
      if (typeof pool?.on === "function") {
        pool.on("error", (error) => handlePoolError(error, boundPromise, pool));
      }
      boundPromise = Promise.resolve()
        .then(() => pool.connect())
        .then(async (connected) => {
          if (onConnect) {
            try {
              await onConnect(connected);
            } catch (error) {
              closeQuietly(connected);
              throw error;
            }
          }
          if (activePromise === boundPromise) {
            activePool = connected;
          } else {
            // Invalidated or closed while connect() was still in flight.
            closeQuietly(connected);
          }
          if (typeof onSuccess === "function") onSuccess();
          return connected;
        })
        .catch((error) => {
          if (activePromise === boundPromise) {
            activePromise = null;
            activePool = null;
            invalidationCount += 1;
          }
          closeQuietly(pool);
          if (isFatal(error) && typeof onFatalError === "function") onFatalError(error);
          throw transformConnectError(error);
        });
      activePromise = boundPromise;
    }
    return activePromise;
  }

  async function close() {
    const currentPromise = activePromise;
    const currentPool = activePool;
    activePromise = null;
    activePool = null;
    if (!currentPromise) {
      if (currentPool && typeof currentPool.close === "function") {
        await Promise.resolve(currentPool.close()).catch(() => {});
      }
      return;
    }
    const resolved = await currentPromise.catch(() => null);
    const target = resolved || currentPool;
    if (target && typeof target.close === "function") {
      await Promise.resolve(target.close()).catch(() => {});
    }
  }

  function currentPromise() {
    return activePromise;
  }

  function stats() {
    return {
      name,
      hasActivePool: Boolean(activePromise),
      connected: activePool ? activePool.connected !== false : false,
      creationCount,
      invalidationCount,
    };
  }

  return {
    get,
    invalidate,
    close,
    currentPromise,
    stats,
    isActive: () => Boolean(activePromise),
  };
}

/**
 * Safely roll back an mssql Transaction without throwing or spamming EINVALIDSTATE
 * when tedious has already aborted the transaction after a timeout / failed cancel.
 */
export async function safeRollback(
  transaction,
  {
    label = "SQL",
    originalError = null,
    onWarn = (message, meta) => console.error(message, meta),
    onSuppressed = null,
  } = {},
) {
  if (!transaction || typeof transaction.rollback !== "function") {
    return { attempted: false, skippedReason: "no_transaction" };
  }
  if (transaction._aborted === true) {
    if (onSuppressed) onSuppressed("transaction_aborted");
    return { attempted: false, skippedReason: "transaction_aborted" };
  }
  if (originalError && isAbortedTransactionError(originalError)) {
    if (onSuppressed) onSuppressed(sanitizeSqlErrorMeta(originalError).code);
    return { attempted: false, skippedReason: "connection_or_cancel_aborted" };
  }
  try {
    await transaction.rollback();
    return { attempted: true, ok: true };
  } catch (rollbackError) {
    if (isAbortedTransactionError(rollbackError)) {
      if (onSuppressed) onSuppressed(sanitizeSqlErrorMeta(rollbackError).code);
      return { attempted: true, ok: false, skippedReason: "already_aborted" };
    }
    onWarn(`${label} transaction rollback failed.`, sanitizeSqlErrorMeta(rollbackError));
    return { attempted: true, ok: false, error: rollbackError };
  }
}
