const DEFAULT_INTERVAL_MS = 30_000;

export function createReservationExpiryScheduler({
  expireDue,
  intervalMs = DEFAULT_INTERVAL_MS,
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

  async function runOnce() {
    if (stopped || running) return;
    running = true;
    try {
      const count = await expireDue(new Date());
      onExpired(count);
    } catch (error) {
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
  };
}
