import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { describe, it } from "node:test";
import app from "../server/src/app.js";
import { healthStatus } from "../server/src/services/health.js";
import { closeHttpServer, createGracefulShutdown, installShutdownSignalHandlers } from "../server/src/services/gracefulShutdown.js";
import { tailscaleStatus, TailscaleStatus } from "../server/src/services/tailscaleStatus.js";
import { TailscaleSupervisor } from "../server/src/services/tailscaleSupervisor.js";

function supervisorConfig({ maxRestarts = 2, restartDelayMs = 0 } = {}) {
  return {
    authKey: "test-only-auth-secret",
    hostname: "test-host",
    proxyHost: "127.0.0.1",
    proxyPort: 1055,
    tailscaledBinary: "tailscaled",
    tailscaleBinary: "tailscale",
    socketPath: "/tmp/tailscaled-test.sock",
    timeoutMs: 100,
    restartDelayMs,
    maxRestarts,
  };
}

function mockDaemon(signals) {
  const daemon = new EventEmitter();
  daemon.exitCode = null;
  daemon.signalCode = null;
  daemon.kill = (signal) => {
    signals.push(signal);
    if (signal === "SIGTERM") {
      setImmediate(() => {
        daemon.signalCode = signal;
        daemon.emit("exit", null, signal);
      });
    }
    return true;
  };
  return daemon;
}

describe("runtime health reporting", () => {
  it("reports component readiness without returning configuration or error details", () => {
    const status = new TailscaleStatus();
    const starting = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    assert.deepEqual(starting, {
      status: "degraded",
      checks: { api: "ready", mongodb: "connected", tailscale: "not_ready", socks5: "not_ready" },
    });

    status.markSocks5Ready();
    const proxyOnly = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    assert.equal(proxyOnly.checks.socks5, "ready");
    assert.equal(proxyOnly.checks.tailscale, "not_ready");

    status.markTailscaleReady();
    const ready = healthStatus({ mongoReady: true, tailscaleEnabled: true, tailscaleStatus: status });
    assert.equal(ready.status, "ok");
    assert.deepEqual(ready.checks, {
      api: "ready", mongodb: "connected", tailscale: "ready", socks5: "ready",
    });
    assert.doesNotMatch(JSON.stringify(ready), /secret|hostname|proxyHost|password/i);
  });

  it("treats disabled Tailscale as disabled and reports MongoDB failure", () => {
    const status = new TailscaleStatus();
    assert.deepEqual(healthStatus({ mongoReady: true, tailscaleEnabled: false, tailscaleStatus: status }), {
      status: "ok",
      checks: { api: "ready", mongodb: "connected", tailscale: "disabled", socks5: "disabled" },
    });
    assert.equal(healthStatus({ mongoReady: false, tailscaleEnabled: false, tailscaleStatus: status }).status, "degraded");
  });

  it("serves component health over the API without exposing secret values", async () => {
    const previous = process.env.TAILSCALE_ENABLED;
    process.env.TAILSCALE_ENABLED = "true";
    tailscaleStatus.markUnavailable(new Error("a private error that must not be returned"));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
      const body = await response.json();
      assert.equal(response.status, 503);
      assert.equal(body.status, "degraded");
      assert.equal(body.checks.api, "ready");
      assert.equal(body.checks.tailscale, "not_ready");
      assert.equal(body.checks.socks5, "not_ready");
      assert.doesNotMatch(JSON.stringify(body), /private error|secret|password/i);
    } finally {
      await closeHttpServer(server, { timeoutMs: 100 });
      if (previous === undefined) delete process.env.TAILSCALE_ENABLED;
      else process.env.TAILSCALE_ENABLED = previous;
      tailscaleStatus.markUnavailable(new Error("test reset"));
    }
  });
});

describe("bounded Tailscale startup retries", () => {
  it("retries readiness failures and starts once the loopback proxy is ready", async () => {
    const signals = [];
    let readinessAttempts = 0;
    let authenticationAttempts = 0;
    const supervisor = new TailscaleSupervisor({
      config: supervisorConfig({ maxRestarts: 2 }),
      spawnProcess: () => mockDaemon(signals),
      waitForTcp: async () => {
        readinessAttempts += 1;
        if (readinessAttempts < 3) throw new Error("local readiness failure");
      },
      authenticateAction: async () => { authenticationAttempts += 1; },
      sleep: async () => {},
      daemonShutdownTimeoutMs: 100,
    });

    await supervisor.start();
    assert.equal(readinessAttempts, 3);
    assert.equal(authenticationAttempts, 1);
    assert.equal(tailscaleStatus.isReady(), true);
    await supervisor.stop();
    assert.deepEqual(signals, ["SIGTERM"]);
  });

  it("stops after the configured initial attempt plus bounded retries", async () => {
    const signals = [];
    let readinessAttempts = 0;
    const supervisor = new TailscaleSupervisor({
      config: supervisorConfig({ maxRestarts: 2 }),
      spawnProcess: () => mockDaemon(signals),
      waitForTcp: async () => {
        readinessAttempts += 1;
        throw new Error("readiness unavailable");
      },
      authenticateAction: async () => assert.fail("authentication must wait for SOCKS5 readiness"),
      sleep: async () => {},
      daemonShutdownTimeoutMs: 100,
    });

    await assert.rejects(supervisor.start(), /failed after 3 attempts/);
    assert.equal(readinessAttempts, 3);
    assert.deepEqual(signals, ["SIGTERM"]);
    assert.equal(supervisor.daemon, null);
  });

  it("waits for the daemon to exit after SIGTERM", async () => {
    const signals = [];
    let daemon;
    const supervisor = new TailscaleSupervisor({
      config: supervisorConfig(),
      spawnProcess: () => (daemon = mockDaemon(signals)),
      waitForTcp: async () => {},
      authenticateAction: async () => {},
      daemonShutdownTimeoutMs: 100,
    });
    await supervisor.start();
    const shutdown = supervisor.stop();
    assert.deepEqual(signals, ["SIGTERM"]);
    await shutdown;
    assert.equal(daemon.signalCode, "SIGTERM");
    assert.equal(supervisor.daemon, null);
  });
});

describe("graceful API shutdown", () => {
  it("wires both process termination signals to graceful shutdown", async () => {
    const processMock = new EventEmitter();
    const received = [];
    let shutdownCalls = 0;
    const removeHandlers = installShutdownSignalHandlers({
      processObject: processMock,
      shutdown: async () => { shutdownCalls += 1; },
      onSignal: (signal) => received.push(signal),
      onComplete: () => received.push("complete"),
      onError: (error) => assert.fail(error),
    });

    processMock.emit("SIGTERM");
    await new Promise((resolve) => setImmediate(resolve));
    processMock.emit("SIGINT");
    await new Promise((resolve) => setImmediate(resolve));
    removeHandlers();

    assert.equal(shutdownCalls, 2);
    assert.deepEqual(received, ["SIGTERM", "complete", "SIGINT", "complete"]);
  });

  it("closes HTTP before SQL resources and Tailscale, and is idempotent", async () => {
    const sequence = [];
    const server = http.createServer((_req, res) => res.end("ready"));
    server.once("close", () => sequence.push("http"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await response.text(), "ready");

    const shutdown = createGracefulShutdown({
      server,
      stopScheduler: async () => { sequence.push("scheduler"); },
      closeResources: [async () => { sequence.push("sql-and-mongo"); }],
      stopSupervisor: async () => { sequence.push("tailscale"); },
      timeoutMs: 100,
    });
    await Promise.all([shutdown(), shutdown()]);

    assert.deepEqual(sequence, ["scheduler", "http", "sql-and-mongo", "tailscale"]);
    assert.equal(server.listening, false);
  });
});
