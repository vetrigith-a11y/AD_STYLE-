import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import {
  clampTimeoutMs,
  createManagedSqlPool,
  isAbortedTransactionError,
  isFatalSqlError,
  safeRollback,
} from "../server/src/services/sqlPoolLifecycle.js";
import { createSqlHealthBreaker, SqlCircuitOpenError } from "../server/src/services/sqlHealthBreaker.js";
import { createCommerceRepositories } from "../server/src/services/commerceRepositories.js";
import { createReservationExpiryScheduler } from "../server/src/services/reservationExpiryScheduler.js";
import { TailscaleStatus } from "../server/src/services/tailscaleStatus.js";
import { healthStatus } from "../server/src/services/health.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function sqlError(code, message = code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

class FakePool extends EventEmitter {
  constructor(id, { connectImpl } = {}) {
    super();
    this.id = id;
    this.connected = false;
    this.closed = false;
    this.connectCalls = 0;
    this._connectImpl = connectImpl || (async () => {
      this.connected = true;
      return this;
    });
  }

  async connect() {
    this.connectCalls += 1;
    return this._connectImpl(this);
  }

  async close() {
    this.closed = true;
    this.connected = false;
  }
}

describe("SQL pool lifecycle and recovery", () => {
  it("recovers from ETIMEOUT by invalidating the stale pool and recreating a healthy pool", async () => {
    const pools = [];
    const fatalEvents = [];
    const manager = createManagedSqlPool({
      name: "TestTimeout",
      createPool: () => {
        const pool = new FakePool(pools.length + 1);
        pools.push(pool);
        return pool;
      },
      onFatalError: (err) => fatalEvents.push(err.code),
      onErrorLog: () => {},
    });

    const first = await manager.get();
    assert.equal(first.id, 1);
    assert.equal(manager.stats().creationCount, 1);

    // Simulate ETIMEOUT on the active pool (e.g. tedious request cancel timeout).
    const invalidated = manager.invalidate(sqlError("ETIMEOUT", "Failed to cancel request in 5000ms"));
    assert.equal(invalidated, true);
    assert.equal(first.closed, true);
    assert.deepEqual(fatalEvents, ["ETIMEOUT"]);

    // Next call transparently creates pool #2.
    const second = await manager.get();
    assert.equal(second.id, 2);
    assert.notEqual(second, first);
    assert.equal(manager.stats().creationCount, 2);
    assert.equal(manager.stats().invalidationCount, 1);
    await manager.close();
  });

  it("recovers from ECONNCLOSED and disconnected pool state", async () => {
    const pools = [];
    const manager = createManagedSqlPool({
      name: "TestClosed",
      createPool: () => {
        const pool = new FakePool(pools.length + 1);
        pools.push(pool);
        return pool;
      },
      onErrorLog: () => {},
    });

    const first = await manager.get();
    first.emit("error", sqlError("ECONNCLOSED", "Connection is closed."));
    assert.equal(first.closed, true);

    const second = await manager.get();
    assert.equal(second.id, 2);

    // Simulate silent disconnect where connected becomes false without an error event.
    second.connected = false;
    const third = await manager.get();
    assert.equal(third.id, 3);
    assert.equal(second.closed, true);
    await manager.close();
  });

  it("protects a newly recreated pool from late error events emitted by a stale old pool", async () => {
    const pools = [];
    const manager = createManagedSqlPool({
      name: "TestIdentity",
      createPool: () => {
        const pool = new FakePool(pools.length + 1);
        pools.push(pool);
        return pool;
      },
      onErrorLog: () => {},
    });

    const stale = await manager.get();
    manager.invalidate(sqlError("ETIMEOUT"));
    const healthy = await manager.get();
    assert.equal(healthy.id, 2);

    // Late error emitted by the already-evicted pool MUST NOT clear pool #2.
    stale.emit("error", sqlError("ESOCKET", "Late socket reset on stale pool"));
    assert.equal(healthy.closed, false);

    const stillHealthy = await manager.get();
    assert.equal(stillHealthy, healthy);
    assert.equal(manager.stats().creationCount, 2);
    await manager.close();
  });

  it("prevents concurrent duplicate pool recreation under a reconnect storm", async () => {
    let releaseConnect;
    const connectGate = new Promise((resolve) => { releaseConnect = resolve; });
    const pools = [];
    const manager = createManagedSqlPool({
      name: "TestConcurrency",
      createPool: () => {
        const pool = new FakePool(pools.length + 1, {
          connectImpl: async (p) => {
            await connectGate;
            p.connected = true;
            return p;
          },
        });
        pools.push(pool);
        return pool;
      },
      onErrorLog: () => {},
    });

    const callers = Array.from({ length: 10 }, () => manager.get());
    releaseConnect();
    const resolved = await Promise.all(callers);

    assert.equal(pools.length, 1);
    assert.equal(pools[0].connectCalls, 1);
    for (const p of resolved) assert.equal(p, pools[0]);
    await manager.close();
  });

  it("clears failed initial connect() promises so subsequent calls retry cleanly", async () => {
    let attempt = 0;
    const manager = createManagedSqlPool({
      name: "TestRetryConnect",
      createPool: () => new FakePool(++attempt, {
        connectImpl: async (p) => {
          if (attempt === 1) throw sqlError("ETIMEOUT", "Connect timeout");
          p.connected = true;
          return p;
        },
      }),
      onErrorLog: () => {},
    });

    await assert.rejects(() => manager.get(), /Connect timeout/);
    assert.equal(manager.isActive(), false);

    const recovered = await manager.get();
    assert.equal(recovered.id, 2);
    await manager.close();
  });
});

describe("Transaction cancellation and safe EINVALIDSTATE rollback", () => {
  it("skips rollback after a failed request cancel timeout without masking the original error", async () => {
    let rollbackCalls = 0;
    const suppressed = [];
    const tx = {
      rollback: async () => {
        rollbackCalls += 1;
        throw sqlError("EINVALIDSTATE", "No transaction is in progress.");
      },
    };
    const cancelErr = sqlError("ETIMEOUT", "Failed to cancel request in 5000ms");
    assert.equal(isFatalSqlError(cancelErr), true);
    assert.equal(isAbortedTransactionError(cancelErr), true);

    const res = await safeRollback(tx, {
      label: "Commerce SQL",
      originalError: cancelErr,
      onWarn: () => { throw new Error("Should not warn on aborted cancel rollback"); },
      onSuppressed: (reason) => suppressed.push(reason),
    });
    assert.equal(rollbackCalls, 0);
    assert.equal(res.attempted, false);
    assert.equal(res.skippedReason, "connection_or_cancel_aborted");
    assert.deepEqual(suppressed, ["ETIMEOUT"]);
  });

  it("handles EINVALIDSTATE thrown directly by rollback cleanly without noisy warnings", async () => {
    const warnings = [];
    const suppressed = [];
    const tx = {
      rollback: async () => {
        throw sqlError("EINVALIDSTATE", "Transaction has been aborted.");
      },
    };

    const res = await safeRollback(tx, {
      label: "Commerce SQL",
      originalError: new Error("Some other SQL error"),
      onWarn: (msg, meta) => warnings.push({ msg, meta }),
      onSuppressed: (reason) => suppressed.push(reason),
    });
    assert.equal(res.attempted, true);
    assert.equal(res.ok, false);
    assert.equal(res.skippedReason, "already_aborted");
    assert.equal(warnings.length, 0);
    assert.deepEqual(suppressed, ["EINVALIDSTATE"]);
  });

  it("triggers onFatalError and skips redundant rollback inside commerceRepositories.transactions.run", async () => {
    const fatalCodes = [];
    let rollbackCalls = 0;
    const driver = {
      ISOLATION_LEVEL: { SERIALIZABLE: "SERIALIZABLE" },
      Transaction: class MockTx {
        async begin() {}
        async commit() { throw new Error("should not commit"); }
        async rollback() {
          rollbackCalls += 1;
          throw sqlError("EINVALIDSTATE");
        }
      },
    };
    const repos = createCommerceRepositories({
      getPool: async () => ({}),
      driver,
      onFatalError: (err) => fatalCodes.push(err.code),
    });

    await assert.rejects(
      () => repos.transactions.run(async () => {
        throw sqlError("ETIMEOUT", "Failed to cancel request in 5000ms");
      }),
      (err) => err.code === "ETIMEOUT",
    );
    assert.deepEqual(fatalCodes, ["ETIMEOUT"]);
    assert.equal(rollbackCalls, 0);
  });
});

describe("Tunnel health tracking, fast-fail breaker, and scheduler backoff", () => {
  it("tracks tunnel degradation and recovery without breaking /api/health cloud fallback status", () => {
    const status = new TailscaleStatus({ tunnelDegradedThreshold: 2 });
    status.markReady();

    // Fresh ready state keeps original shape (no tunnel field until traffic observed).
    const initial = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    assert.equal(initial.status, "ok");
    assert.equal("tunnel" in initial, false);

    status.recordSqlFailure(sqlError("ETIMEOUT"));
    assert.equal(status.tunnelState(), "unknown"); // below threshold of 2

    status.recordSqlFailure(sqlError("ETIMEOUT"));
    assert.equal(status.tunnelState(), "degraded");
    const degraded = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    // Keeps status "ok" when MongoDB + loopback SOCKS5 are healthy so cloud fallback stays online.
    assert.equal(degraded.status, "ok");
    assert.deepEqual(degraded.tunnel, { state: "degraded", consecutiveFailures: 2, lastErrorCode: "ETIMEOUT" });

    // Recovery after tunnel restoration.
    status.recordSqlSuccess();
    assert.equal(status.tunnelState(), "healthy");
    const recovered = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    assert.deepEqual(recovered.tunnel, { state: "healthy", consecutiveFailures: 0 });
  });

  it("fast-fails SQL calls while breaker is open and recovers cleanly after openMs", async () => {
    let now = 5_000_000;
    const breaker = createSqlHealthBreaker({
      name: "adminAuthSqlTest",
      isUnavailable: (err) => isFatalSqlError(err),
      failureThreshold: 2,
      openMs: 20_000,
      nowFn: () => now,
    });

    await assert.rejects(() => breaker.run(async () => { throw sqlError("ETIMEOUT"); }));
    await assert.rejects(() => breaker.run(async () => { throw sqlError("ECONNCLOSED"); }));
    assert.equal(breaker.snapshot().state, "OPEN");

    let executed = false;
    await assert.rejects(
      () => breaker.run(async () => { executed = true; return "ok"; }),
      (err) => err instanceof SqlCircuitOpenError && err.circuitOpen === true,
    );
    assert.equal(executed, false);

    now += 20_001;
    const result = await breaker.run(async () => "recovered");
    assert.equal(result, "recovered");
    assert.equal(breaker.snapshot().state, "CLOSED");
  });

  it("backs off reservation expiry polling on consecutive SQL timeouts and resets on recovery", async () => {
    let now = 1_000_000;
    let attempts = 0;
    let shouldFail = true;
    const ticks = [];
    const errors = [];

    const scheduler = createReservationExpiryScheduler({
      intervalMs: 10_000,
      maxBackoffMs: 40_000,
      nowFn: () => now,
      expireDue: async () => {
        attempts += 1;
        if (shouldFail) throw sqlError("ETIMEOUT");
        return 1;
      },
      setIntervalFn: (cb) => {
        ticks.push(cb);
        return { unref() {} };
      },
      clearIntervalFn() {},
      onError: (err) => errors.push(err.code),
      onExpired() {},
    });

    scheduler.start();
    await settle();
    assert.equal(attempts, 1);
    assert.equal(scheduler.state().consecutiveConnectivityFailures, 1);
    assert.equal(scheduler.state().nextAllowedAt, now + 10_000);

    // Tick at +5s MUST be skipped during backoff.
    now += 5_000;
    ticks[0]();
    await settle();
    assert.equal(attempts, 1);

    // Tick at +10s runs again, fails, and doubles backoff to 20s.
    now += 5_000;
    ticks[0]();
    await settle();
    assert.equal(attempts, 2);
    assert.equal(scheduler.state().consecutiveConnectivityFailures, 2);
    assert.equal(scheduler.state().nextAllowedAt, now + 20_000);

    // Tunnel recovers at +20s -> resets backoff immediately.
    shouldFail = false;
    now += 20_000;
    ticks[0]();
    await settle();
    assert.equal(attempts, 3);
    assert.equal(scheduler.state().consecutiveConnectivityFailures, 0);
    assert.equal(scheduler.state().nextAllowedAt, null);
    assert.deepEqual(errors, ["ETIMEOUT", "ETIMEOUT"]);
    scheduler.stop();
  });

  it("clamps SQL timeout settings safely within approved bounds", () => {
    assert.equal(clampTimeoutMs(undefined, 8_000, 2_000, 30_000), 8_000);
    assert.equal(clampTimeoutMs("", 8_000, 2_000, 30_000), 8_000);
    assert.equal(clampTimeoutMs("0", 8_000, 2_000, 30_000), 8_000);
    assert.equal(clampTimeoutMs("-500", 8_000, 2_000, 30_000), 8_000);
    assert.equal(clampTimeoutMs("500", 8_000, 2_000, 30_000), 2_000);
    assert.equal(clampTimeoutMs("999999", 8_000, 2_000, 30_000), 30_000);
    assert.equal(clampTimeoutMs("12500", 8_000, 2_000, 30_000), 12_500);
  });
});
