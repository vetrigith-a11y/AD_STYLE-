import { isCommerceSqlUnavailable } from "../config/customerCommerce.js";

const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_OPEN_MS = 30_000;

export class SqlCircuitOpenError extends Error {
  constructor(name, openUntil) {
    super(`${name} SQL circuit breaker is OPEN; using cloud fallback until recovery probe.`);
    this.name = "ConnectionError";
    this.code = "ETIMEDOUT";
    this.circuitOpen = true;
    this.breakerName = name;
    this.openUntil = openUntil;
  }
}

/**
 * Independent, concurrency-safe SQL health circuit breaker:
 *   CLOSED -> OPEN after `failureThreshold` (default 2) consecutive connectivity failures.
 *   OPEN   -> fast-fails with `SqlCircuitOpenError` for `openMs` (default 30s).
 *   HALF_OPEN -> allows EXACTLY ONE probe request; concurrent callers fast-fail until it finishes.
 *
 * Business errors (400/401/403/404/409, etc.) NEVER increment failure count or open the breaker.
 * If a business error occurs during HALF_OPEN, SQL responded so the breaker closes cleanly
 * and the original business error is rethrown unchanged.
 */
export function createSqlHealthBreaker({
  name,
  isUnavailable = isCommerceSqlUnavailable,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
  openMs = DEFAULT_OPEN_MS,
  nowFn = () => Date.now(),
} = {}) {
  if (!name) throw new TypeError("Circuit breaker requires a name.");
  let state = "CLOSED"; // "CLOSED" | "OPEN" | "HALF_OPEN"
  let consecutiveFailures = 0;
  let openedAt = 0;
  let openUntil = 0;
  let probeInFlight = false;
  let lastErrorCode = "";

  function snapshot() {
    return {
      name,
      state,
      consecutiveFailures,
      openedAt: openedAt || null,
      openUntil: openUntil || null,
      probeInFlight,
      lastErrorCode,
    };
  }

  function reset() {
    state = "CLOSED";
    consecutiveFailures = 0;
    openedAt = 0;
    openUntil = 0;
    probeInFlight = false;
    lastErrorCode = "";
  }

  function recordSuccess() {
    reset();
  }

  function recordFailure(error, isProbe = false) {
    if (!isUnavailable(error)) {
      // Non-connectivity (business) error proves SQL answered — never trip breaker.
      if (isProbe) reset();
      return;
    }
    const now = nowFn();
    lastErrorCode = String(error?.code || error?.name || "sql_unavailable").slice(0, 60);
    if (isProbe) {
      state = "OPEN";
      openedAt = now;
      openUntil = now + openMs;
      return;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= failureThreshold) {
      state = "OPEN";
      openedAt = now;
      openUntil = now + openMs;
    }
  }

  async function run(operation) {
    const now = nowFn();
    let isProbe = false;

    if (state === "OPEN") {
      if (now < openUntil) {
        throw new SqlCircuitOpenError(name, openUntil);
      }
      // Transition OPEN -> HALF_OPEN atomically before awaiting.
      state = "HALF_OPEN";
      probeInFlight = true;
      isProbe = true;
    } else if (state === "HALF_OPEN") {
      // Never allow simultaneous recovery probes.
      throw new SqlCircuitOpenError(name, openUntil || now + openMs);
    }

    try {
      const result = await operation();
      if (isProbe || consecutiveFailures > 0 || state !== "CLOSED") {
        recordSuccess();
      }
      return result;
    } catch (error) {
      recordFailure(error, isProbe);
      throw error;
    } finally {
      if (isProbe) probeInFlight = false;
    }
  }

  return { run, snapshot, reset, recordSuccess, recordFailure };
}

/** Four independent breakers — a Sigma or Customer 360 outage never trips Web SQL or Commerce SQL. */
export const sqlHealthBreakers = {
  webSql: createSqlHealthBreaker({ name: "webSql" }),
  commerceSql: createSqlHealthBreaker({ name: "commerceSql" }),
  sigmaSql: createSqlHealthBreaker({ name: "sigmaSql" }),
  sigmaCustomerSql: createSqlHealthBreaker({ name: "sigmaCustomerSql" }),
};
