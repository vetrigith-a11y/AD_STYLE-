import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { createSocks5Connector } from "../server/src/services/socks5Connector.js";
import { tailscaleStatus } from "../server/src/services/tailscaleStatus.js";
import { TailscaleSupervisor } from "../server/src/services/tailscaleSupervisor.js";
import { withTailscaleConnector, assertSafeSqlTls } from "../server/src/config/tailscaleSql.js";

const servers = [];

async function startMockProxy(mode = "success") {
  const connections = new Set();
  const server = net.createServer((socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
    socket.once("data", (greeting) => {
      if (greeting.length !== 3) {
        socket.destroy();
        return;
      }
      if (mode === "invalid") {
        socket.write(Buffer.from([0x04, 0x00]));
        return;
      }
      if (mode === "timeout") return;
      if (mode === "close") {
        socket.destroy();
        return;
      }
      socket.write(Buffer.from([0x05, 0x00]));
      socket.once("data", (request) => {
        if (mode === "rejected") {
          socket.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          socket.end();
          return;
        }
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        if (mode === "hold") socket.on("end", () => socket.destroy());
      });
    });
  });
  servers.push(server);
  server.__phase2Connections = connections;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => {
    for (const socket of server.__phase2Connections || []) socket.destroy();
    server.closeAllConnections?.();
    server.close(() => resolve());
  })));
  tailscaleStatus.markUnavailable(new Error("test reset"));
  delete process.env.TAILSCALE_ENABLED;
  delete process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS;
  delete process.env.TAILSCALE_SOCKS5_HOST;
  delete process.env.TAILSCALE_SOCKS5_PORT;
  delete process.env.TAILSCALE_SQL_TLS_SERVER_NAME;
});

describe("SOCKS5 Tedious socket connector", () => {
  it("negotiates a successful CONNECT and permits only an explicit destination", async () => {
    const proxy = await startMockProxy("success");
    const port = proxy.address().port;
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 500,
    });
    const socket = await connector();
    assert.equal(socket.remoteAddress, "127.0.0.1");
    socket.destroy();
  });

  it("rejects a destination outside the explicit allowlist", () => {
    assert.throws(() => createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: 1055,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["192.0.2.10:1433"]),
      readiness: tailscaleStatus,
    }), /not explicitly allowed/);
  });

  it("handles rejected destinations", async () => {
    const proxy = await startMockProxy("rejected");
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: proxy.address().port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 500,
    });
    await assert.rejects(connector, (error) => error.code === "SOCKS5_DESTINATION_REJECTED");
  });

  it("rejects invalid SOCKS5 responses", async () => {
    const proxy = await startMockProxy("invalid");
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: proxy.address().port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 500,
    });
    await assert.rejects(connector, /Invalid SOCKS5 authentication response/);
  });

  it("times out when the proxy does not reply", async () => {
    const proxy = await startMockProxy("timeout");
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: proxy.address().port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 100,
    });
    await assert.rejects(connector, (error) => error.code === "SOCKS5_TIMEOUT");
  });

  it("handles proxy socket closure without direct fallback", async () => {
    const proxy = await startMockProxy("close");
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: proxy.address().port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 500,
    });
    await assert.rejects(connector);
  });

  it("supports reconnection and simultaneous pooled connections", async () => {
    const proxy = await startMockProxy("success");
    tailscaleStatus.markReady();
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: proxy.address().port,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 500,
    });
    const first = await Promise.all([connector(), connector(), connector()]);
    const second = await connector();
    first.forEach((socket) => socket.destroy());
    second.destroy();
  });

  it("fails closed before Tailscale readiness and never opens a direct SQL socket", async () => {
    tailscaleStatus.markUnavailable(new Error("startup"));
    const connector = createSocks5Connector({
      proxyHost: "127.0.0.1",
      proxyPort: 1,
      destinationHost: "100.99.201.49",
      destinationPort: 51535,
      allowedDestinations: new Set(["100.99.201.49:51535"]),
      readiness: tailscaleStatus,
      timeoutMs: 100,
    });
    assert.throws(connector, (error) => error.code === "TAILSCALE_NOT_READY");
  });

  it("fails startup readiness and reports unavailable state", async () => {
    const supervisor = new TailscaleSupervisor({
      config: {
        authKey: "not-a-real-secret",
        hostname: "test-host",
        proxyHost: "127.0.0.1",
        proxyPort: 1055,
        tailscaledBinary: "not-used",
        tailscaleBinary: "not-used",
        socketPath: "/tmp/tailscale/test.sock",
        timeoutMs: 100,
        restartDelayMs: 1,
        maxRestarts: 0,
      },
      spawnProcess: () => {
        const child = new EventEmitter();
        child.killed = false;
        child.kill = (signal) => {
          child.killed = true;
          child.signalCode = signal;
          child.emit("exit", null, signal);
        };
        return child;
      },
      waitForTcp: async () => {
        throw new Error("readiness failure");
      },
      authenticateAction: async () => {},
    });
    await assert.rejects(supervisor.start(), /readiness failure/);
    assert.equal(tailscaleStatus.isReady(), false);
  });

  it("starts a userspace daemon with loopback-only SOCKS5 before marking ready", async () => {
    let daemonArgs;
    const daemon = new EventEmitter();
    daemon.killed = false;
    daemon.kill = (signal) => {
      daemon.killed = true;
      daemon.signalCode = signal;
      daemon.emit("exit", null, signal);
    };
    const supervisor = new TailscaleSupervisor({
      config: {
        authKey: "not-a-real-secret",
        hostname: "test-host",
        proxyHost: "127.0.0.1",
        proxyPort: 1055,
        tailscaledBinary: "tailscaled",
        tailscaleBinary: "tailscale",
        socketPath: "/tmp/tailscale/test.sock",
        timeoutMs: 100,
        restartDelayMs: 1,
        maxRestarts: 0,
      },
      spawnProcess: (_binary, args) => {
        daemonArgs = args;
        return daemon;
      },
      waitForTcp: async () => {},
      authenticateAction: async () => {},
    });

    await supervisor.start();
    assert.ok(daemonArgs.includes("--tun=userspace-networking"));
    assert.ok(daemonArgs.includes("--socks5-server=127.0.0.1:1055"));
    assert.equal(tailscaleStatus.isReady(), true);
    await supervisor.stop();
  });

  it("re-authenticates after a daemon exit and restores readiness", async () => {
    const daemons = [];
    const supervisor = new TailscaleSupervisor({
      config: {
        authKey: "not-a-real-secret",
        hostname: "test-host",
        proxyHost: "127.0.0.1",
        proxyPort: 1055,
        tailscaledBinary: "tailscaled",
        tailscaleBinary: "tailscale",
        socketPath: "/tmp/tailscale/test.sock",
        timeoutMs: 100,
        restartDelayMs: 1,
        maxRestarts: 2,
      },
      spawnProcess: () => {
        const daemon = new EventEmitter();
        daemon.killed = false;
        daemon.kill = (signal) => {
          daemon.killed = true;
          daemon.signalCode = signal;
          daemon.emit("exit", null, signal);
        };
        daemons.push(daemon);
        return daemon;
      },
      waitForTcp: async () => {},
      authenticateAction: async () => {},
    });

    await supervisor.start();
    daemons[0].emit("exit", 1, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(daemons.length, 2);
    assert.equal(tailscaleStatus.isReady(), true);
    await supervisor.stop();
  });

  it("passes the runtime auth key through an ephemeral file, not CLI arguments or child environment", async () => {
    const calls = [];
    let receivedAuth = "";
    let authFilePath = "";
    const supervisor = new TailscaleSupervisor({
      config: {
        authKey: "test-only-auth-material",
        hostname: "test-host",
        proxyHost: "127.0.0.1",
        proxyPort: 1055,
        tailscaledBinary: "tailscaled",
        tailscaleBinary: "tailscale",
        socketPath: "/tmp/tailscaled.sock",
        timeoutMs: 100,
        restartDelayMs: 1,
        maxRestarts: 0,
      },
      spawnCli: (_binary, args, options) => {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const authFlag = args.find((arg) => arg.startsWith("--auth-key=file:"));
        if (authFlag) {
          authFilePath = authFlag.slice("--auth-key=file:".length);
          receivedAuth = readFileSync(authFilePath, "utf8");
        }
        const child = new EventEmitter();
        child.stdout = stdout;
        child.stderr = stderr;
        child.stdio = [null, stdout, stderr];
        child.kill = () => {};
        calls.push({ args, env: options.env });
        setImmediate(() => {
          stdout.end(args.includes("status")
            ? JSON.stringify({ BackendState: "Running", Self: { Online: true } })
            : "");
          stdout.once("end", () => child.emit("exit", 0, null));
        });
        return child;
      },
    });

    await supervisor.authenticate();
    assert.equal(receivedAuth, "test-only-auth-material");
    assert.ok(authFilePath && !existsSync(authFilePath));
    assert.ok(calls[0].args.some((arg) => arg.startsWith("--auth-key=file:")));
    assert.ok(calls.every(({ args }) => !args.some((arg) => arg.includes("test-only-auth-material"))));
    assert.equal(calls[0].env.TAILSCALE_AUTH_KEY, undefined);
  });

  it("rejects SQL TLS verification bypass and named instances", () => {
    assert.throws(() => assertSafeSqlTls({
      options: { encrypt: true, trustServerCertificate: true },
    }, "Sigma"), /certificate verification/);
    assert.throws(() => assertSafeSqlTls({
      options: { encrypt: false, trustServerCertificate: false },
    }, "Website"), /TLS encryption/);

    process.env.TAILSCALE_ENABLED = "true";
    process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS = "100.99.201.49:51535";
    process.env.TAILSCALE_SQL_TLS_SERVER_NAME = "sql.example.invalid";
    assert.throws(() => withTailscaleConnector({
      server: "100.99.201.49",
      port: undefined,
      database: "AD_STYLES2026",
      options: { encrypt: true, trustServerCertificate: false, instanceName: "SQLEXPRESS" },
    }, "Sigma"), /explicit TCP port/);
  });

  it("keeps SQL routing restricted to explicit loopback SOCKS configuration", () => {
    process.env.TAILSCALE_ENABLED = "true";
    process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS = "100.99.201.49:51535";
    process.env.TAILSCALE_SQL_TLS_SERVER_NAME = "sql.example.invalid";
    process.env.TAILSCALE_SOCKS5_HOST = "0.0.0.0";
    assert.throws(() => withTailscaleConnector({
      server: "100.99.201.49",
      port: 51535,
      database: "AD_STYLES2026",
      options: { encrypt: true, trustServerCertificate: false },
    }, "Sigma"), /loopback only/);
  });

  it("adds the connector only for an explicitly allowed endpoint and keeps TLS identity verification", () => {
    process.env.TAILSCALE_ENABLED = "true";
    process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS = "100.99.201.49:51535";
    process.env.TAILSCALE_SQL_TLS_SERVER_NAME = "sql.example.invalid";
    const config = withTailscaleConnector({
      server: "100.99.201.49",
      port: 51535,
      database: "AD_STYLES2026",
      options: { encrypt: true, trustServerCertificate: false },
    }, "Sigma");
    assert.equal(config.options.encrypt, true);
    assert.equal(config.options.trustServerCertificate, false);
    assert.equal(config.options.serverName, "sql.example.invalid");
    assert.equal(typeof config.options.connector, "function");
    assert.throws(() => withTailscaleConnector({
      server: "100.99.201.50",
      port: 51535,
      database: "AD_STYLE_ADMIN_AUTH",
      options: {
        encrypt: true,
        trustServerCertificate: false,
        serverName: "admin-auth.example.invalid",
      },
    }, "Admin authentication"), /not in TAILSCALE_ALLOWED_SQL_DESTINATIONS/);

    process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS += ",100.99.201.50:51535";
    assert.throws(() => withTailscaleConnector({
      server: "100.99.201.50",
      port: 51535,
      database: "AD_STYLE_ADMIN_AUTH",
      options: { encrypt: true, trustServerCertificate: false },
    }, "Admin authentication"), /ADMIN_AUTH_SQL_TLS_SERVER_NAME must match/);
    const adminConfig = withTailscaleConnector({
      server: "100.99.201.50",
      port: 51535,
      database: "AD_STYLE_ADMIN_AUTH",
      options: {
        encrypt: true,
        trustServerCertificate: false,
        serverName: "admin-auth.example.invalid",
      },
    }, "Admin authentication");
    assert.equal(adminConfig.options.serverName, "admin-auth.example.invalid");
  });

  it("preserves existing direct SQL configuration when Tailscale is explicitly disabled", () => {
    process.env.TAILSCALE_ENABLED = "false";
    const config = {
      server: "127.0.0.1",
      port: 1433,
      database: "AD_STYLE_ADMIN_AUTH",
      options: { encrypt: true, trustServerCertificate: false },
    };
    assert.equal(withTailscaleConnector(config, "Admin authentication"), config);
    assert.equal(config.options.connector, undefined);
  });
});
