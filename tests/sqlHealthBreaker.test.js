import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SqlCircuitOpenError,
  createSqlHealthBreaker,
  sqlHealthBreakers,
} from "../server/src/services/sqlHealthBreaker.js";
import {
  offlineCatalogMirrorEnabled,
  offlineCloudCheckoutEnabled,
  offlineSyncSchedulerEnabled,
} from "../server/src/config/customerCommerce.js";

function sqlConnErr(code = "ETIMEOUT") {
  const err = new Error(code);
  err.code = code;
  return err;
}

function businessErr(status = 409, msg = "Insufficient stock") {
  const err = new Error(msg);
  err.status = status;
  return err;
}

describe("sqlHealthBreaker state machine & concurrency", () => {
  it("exports three independent breakers (webSql, commerceSql, sigmaSql)", () => {
    assert.ok(sqlHealthBreakers.webSql);
    assert.ok(sqlHealthBreakers.commerceSql);
    assert.ok(sqlHealthBreakers.sigmaSql);
    assert.notEqual(sqlHealthBreakers.webSql, sqlHealthBreakers.commerceSql);
    assert.notEqual(sqlHealthBreakers.commerceSql, sqlHealthBreakers.sigmaSql);
  });

  it("opens after 2 consecutive connectivity failures and fast-fails for 30s", async () => {
    let now = 1_000_000;
    const breaker = createSqlHealthBreaker({ name: "testCommerce", failureThreshold: 2, openMs: 30_000, nowFn: () => now });

    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr("ETIMEOUT"); }), /ETIMEOUT/);
    assert.equal(breaker.snapshot().state, "CLOSED");
    assert.equal(breaker.snapshot().consecutiveFailures, 1);

    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr("ECONNREFUSED"); }), /ECONNREFUSED/);
    assert.equal(breaker.snapshot().state, "OPEN");

    // Fast-fail during open window without invoking operation!
    let called = false;
    await assert.rejects(() => breaker.run(async () => { called = true; return "ok"; }), (err) => err instanceof SqlCircuitOpenError && err.circuitOpen === true);
    assert.equal(called, false);

    // Still open at +29.9s
    now += 29_900;
    await assert.rejects(() => breaker.run(async () => "ok"), SqlCircuitOpenError);
  });

  it("never trips on business errors (400/401/409)", async () => {
    const breaker = createSqlHealthBreaker({ name: "testBiz", failureThreshold: 2, openMs: 30_000 });
    for (const status of [400, 401, 404, 409]) {
      await assert.rejects(() => breaker.run(async () => { throw businessErr(status); }));
    }
    assert.equal(breaker.snapshot().state, "CLOSED");
    assert.equal(breaker.snapshot().consecutiveFailures, 0);
  });

  it("allows exactly ONE half-open probe after 30s and blocks concurrent callers", async () => {
    let now = 1_000_000;
    const breaker = createSqlHealthBreaker({ name: "testProbe", failureThreshold: 2, openMs: 30_000, nowFn: () => now });
    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr(); }));
    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr(); }));
    assert.equal(breaker.snapshot().state, "OPEN");

    now += 30_001;
    let releaseProbe;
    const probeGate = new Promise((resolve) => { releaseProbe = resolve; });
    const p1 = breaker.run(async () => { await probeGate; return "recovered"; });
    assert.equal(breaker.snapshot().state, "HALF_OPEN");
    assert.equal(breaker.snapshot().probeInFlight, true);

    // Concurrent caller during active probe MUST fast-fail (no simultaneous probes!)
    let secondRan = false;
    await assert.rejects(() => breaker.run(async () => { secondRan = true; return "bad"; }), SqlCircuitOpenError);
    assert.equal(secondRan, false);

    releaseProbe();
    assert.equal(await p1, "recovered");
    assert.equal(breaker.snapshot().state, "CLOSED");
    assert.equal(breaker.snapshot().consecutiveFailures, 0);
    assert.equal(breaker.snapshot().probeInFlight, false);
  });

  it("re-opens for 30s if half-open probe fails connectivity, closes on business error", async () => {
    let now = 1_000_000;
    const breaker = createSqlHealthBreaker({ name: "testReopen", failureThreshold: 2, openMs: 30_000, nowFn: () => now });
    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr(); }));
    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr(); }));

    now += 30_000;
    await assert.rejects(() => breaker.run(async () => { throw sqlConnErr("ESOCKET"); }), /ESOCKET/);
    assert.equal(breaker.snapshot().state, "OPEN");
    assert.equal(breaker.snapshot().openUntil, now + 30_000);

    // Next half-open probe hits 404 business error -> SQL IS alive -> closes cleanly!
    now += 30_000;
    await assert.rejects(() => breaker.run(async () => { throw businessErr(404, "Not found"); }), /Not found/);
    assert.equal(breaker.snapshot().state, "CLOSED");
    assert.equal(breaker.snapshot().consecutiveFailures, 0);
  });

  it("keeps Sigma failure completely isolated from Web SQL and Commerce SQL", async () => {
    sqlHealthBreakers.webSql.reset();
    sqlHealthBreakers.commerceSql.reset();
    sqlHealthBreakers.sigmaSql.reset();
    await assert.rejects(() => sqlHealthBreakers.sigmaSql.run(async () => { throw sqlConnErr(); }));
    await assert.rejects(() => sqlHealthBreakers.sigmaSql.run(async () => { throw sqlConnErr(); }));
    assert.equal(sqlHealthBreakers.sigmaSql.snapshot().state, "OPEN");
    assert.equal(sqlHealthBreakers.webSql.snapshot().state, "CLOSED");
    assert.equal(sqlHealthBreakers.commerceSql.snapshot().state, "CLOSED");
    assert.equal(await sqlHealthBreakers.commerceSql.run(async () => "alive"), "alive");
    sqlHealthBreakers.sigmaSql.reset();
  });

  it("keeps all three fallback feature flags default NO", () => {
    assert.equal(offlineCatalogMirrorEnabled({}), false);
    assert.equal(offlineCloudCheckoutEnabled({}), false);
    assert.equal(offlineSyncSchedulerEnabled({}), false);
  });
});
