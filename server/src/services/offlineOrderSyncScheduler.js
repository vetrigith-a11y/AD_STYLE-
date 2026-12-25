import { offlineSyncSchedulerEnabled } from "../config/customerCommerce.js";

const DEFAULT_INTERVAL_MS = 30_000;

/**
 * Background scheduler syncing paid cloud-fallback website orders into AD_STYLE_COMMERCE SQL
 * when the Shop PC reconnects. Disabled by default (`OFFLINE_SYNC_SCHEDULER_ENABLED=NO`).
 * Non-overlapping, jittered, and gracefully stoppable.
 */
export function createOfflineOrderSyncScheduler({
  syncBatch,
  isEnabled = offlineSyncSchedulerEnabled,
  intervalMs = DEFAULT_INTERVAL_MS,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  onError = (error) => console.error("Offline cloud order SQL sync failed.", error),
  onResult = (stats) => {
    if (stats && (stats.synced || stats.conflicts || stats.alreadySynced)) {
      console.info("Offline cloud order sync tick.", stats);
    }
  },
} = {}) {
  if (typeof syncBatch !== "function") throw new TypeError("Offline order sync scheduler requires syncBatch().");
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000) {
    throw new TypeError("Offline order sync interval must be at least one second.");
  }

  let timer = null;
  let running = false;
  let stopped = false;

  async function runOnce() {
    if (stopped || running || !isEnabled()) return;
    running = true;
    try {
      const stats = await syncBatch({ now: new Date() });
      onResult(stats);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer || !isEnabled()) return this.stop;
      stopped = false;
      const jitterMs = Math.floor(Math.random() * 5000);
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

    runOnce,
  };
}
