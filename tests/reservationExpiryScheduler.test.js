import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createReservationExpiryScheduler } from "../server/src/services/reservationExpiryScheduler.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("SQL reservation expiry scheduler", () => {
  it("runs immediately, avoids overlapping SQL work, and stops cleanly", async () => {
    let releaseFirst;
    let calls = 0;
    const ticks = [];
    const expired = [];
    let cleared;
    const scheduler = createReservationExpiryScheduler({
      intervalMs: 1_000,
      expireDue: () => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { releaseFirst = resolve; });
        return Promise.resolve(2);
      },
      setIntervalFn: (callback) => {
        ticks.push(callback);
        return { unref() {} };
      },
      clearIntervalFn: (timer) => { cleared = timer; },
      onExpired: (count) => expired.push(count),
      onError: (error) => { throw error; },
    });

    scheduler.start();
    await settle();
    ticks[0]();
    await settle();
    assert.equal(calls, 1);

    releaseFirst(0);
    await settle();
    ticks[0]();
    await settle();
    assert.equal(calls, 2);
    assert.deepEqual(expired, [0, 2]);

    scheduler.stop();
    assert.equal(cleared?.unref instanceof Function, true);
    ticks[0]();
    await settle();
    assert.equal(calls, 2);
  });

  it("reports expiry failures without stopping later ticks", async () => {
    const ticks = [];
    const errors = [];
    let attempts = 0;
    const scheduler = createReservationExpiryScheduler({
      expireDue: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("offline");
        return 0;
      },
      setIntervalFn: (callback) => {
        ticks.push(callback);
        return { unref() {} };
      },
      clearIntervalFn() {},
      onError: (error) => errors.push(error.message),
      onExpired() {},
    });

    scheduler.start();
    await settle();
    ticks[0]();
    await settle();
    scheduler.stop();

    assert.equal(attempts, 2);
    assert.deepEqual(errors, ["offline"]);
  });
});
