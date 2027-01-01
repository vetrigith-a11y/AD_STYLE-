import { clampTimeoutMs, isFatalSqlError } from "./sqlPoolLifecycle.js";

const DEFAULT_INTERVAL_MS = clampTimeoutMs(process.env.RESERVATION_EXPIRY_INTERVAL_MS, 60_000, 10_000, 300_000);
const DEFAULT_MAX_BACKOFF_MS = 300_000;

export function createReservationExpiryScheduler({
  expireDue,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  nowFn = () => Date.now(),
  isConnectivityError = isFatalSqlError,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  onError = (error) => console.error("SQL checkout reservation expiry failed.", error),
  onExpired = (count) => {
    if (count > 0) console.info(`Expired ${count} SQL checkout reservation${count === 1 ? "" : "s"}.`);
  },
} = {}) {
  if (typeof expireDue !== "function") throw new TypeError("Reservation expiry requires an expiry operation.");
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000) {
    throw new TypeError("Reservation expiry interval must be at least one second.");
  }

  let timer = null;
  let running = false;
  let stopped = false;
  let consecutiveConnectivityFailures = 0;
  let nextAllowedAt = 0;

  async function runOnce() {
    if (stopped || running) return;
    if (nextAllowedAt > 0 && nowFn() < nextAllowedAt) return;
    running = true;
    try {
      const count = await expireDue(new Date());
      consecutiveConnectivityFailures = 0;
      nextAllowedAt = 0;
      onExpired(count);
    } catch (error) {
      if (isConnectivityError(error)) {
        consecutiveConnectivityFailures += 1;
        const backoffMs = Math.min(
          maxBackoffMs,
          intervalMs * (2 ** Math.max(0, consecutiveConnectivityFailures - 1)),
        );
        nextAllowedAt = nowFn() + backoffMs;
      }
      onError(error);
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer) return this.stop;
      if (/^(0|false|no|off)$/i.test(String(process.env.RESERVATION_SCHEDULER_ENABLED || "").trim())) {
        return this.stop;
      }
      stopped = false;
      consecutiveConnectivityFailures = 0;
      nextAllowedAt = 0;
      // Add small random jitter (0–3s) so multi-replica containers do not poll SQL on the exact same tick.
      const jitterMs = Math.floor(Math.random() * 3000);
      timer = setIntervalFn(() => { void runOnce(); }, intervalMs + jitterMs);
      timer?.unref?.();
      void runOnce();
      return this.stop;
    },

    stop() {
      stopped = true;
      if (timer) clearIntervalFn(timer);
      timer = null;
    },

    state() {
      return {
        running,
        stopped,
        consecutiveConnectivityFailures,
        nextAllowedAt: nextAllowedAt || null,
      };
    },
  };
}
