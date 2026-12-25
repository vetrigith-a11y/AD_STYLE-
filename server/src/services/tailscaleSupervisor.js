import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { tailscaleStatus } from "./tailscaleStatus.js";
import { sanitizeLogText } from "../utils/safeStartupError.js";

export function tailscaleEnabled(source = process.env) {
  return /^(1|true|yes|on)$/i.test(String(source.TAILSCALE_ENABLED || "").trim());
}

export function resolveReplicaHostname(source = process.env) {
  const base = String(source.TAILSCALE_HOSTNAME || "railway-ad-style")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "railway-ad-style";
  const replica = String(source.RAILWAY_REPLICA_ID || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  if (!replica) return base.slice(0, 63).replace(/-$/g, "");
  return `${base.slice(0, 54).replace(/-$/g, "")}-${replica}`;
}

export function tailscaleSupervisorConfig(source = process.env) {
  return {
    authKey: String(source.TAILSCALE_AUTH_KEY || "").trim(),
    hostname: resolveReplicaHostname(source),
    proxyHost: String(source.TAILSCALE_SOCKS5_HOST || "127.0.0.1").trim(),
    proxyPort: Number(source.TAILSCALE_SOCKS5_PORT || 1055),
    tailscaledBinary: String(source.TAILSCALE_DAEMON_BINARY || "/usr/sbin/tailscaled").trim(),
    tailscaleBinary: String(source.TAILSCALE_CLI_BINARY || "/usr/bin/tailscale").trim(),
    socketPath: String(source.TAILSCALE_SOCKET || "/tmp/tailscaled.sock").trim(),
    timeoutMs: Number(source.TAILSCALE_STARTUP_TIMEOUT_MS || 30_000),
    restartDelayMs: Number(source.TAILSCALE_RESTART_DELAY_MS || 5_000),
    maxRestarts: Number(source.TAILSCALE_MAX_RESTARTS || 3),
  };
}

export function assertSafeSupervisorConfig(config) {
  if (!config.authKey) throw new Error("TAILSCALE_AUTH_KEY is required for Tailscale userspace startup.");
  if (config.proxyHost !== "127.0.0.1") {
    throw new Error("TAILSCALE_SOCKS5_HOST must be 127.0.0.1.");
  }
  if (!Number.isInteger(config.proxyPort) || config.proxyPort < 1 || config.proxyPort > 65535) {
    throw new Error("TAILSCALE_SOCKS5_PORT is invalid.");
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1) {
    throw new Error("TAILSCALE_STARTUP_TIMEOUT_MS is invalid.");
  }
  if (!Number.isInteger(config.restartDelayMs) || config.restartDelayMs < 0) {
    throw new Error("TAILSCALE_RESTART_DELAY_MS is invalid.");
  }
  if (!Number.isInteger(config.maxRestarts) || config.maxRestarts < 0) {
    throw new Error("TAILSCALE_MAX_RESTARTS is invalid.");
  }
}

function safeErrorMessage(error, secret) {
  let message = String(error?.message || "Unknown Tailscale error.");
  if (secret) message = message.split(secret).join("[redacted]");
  return sanitizeLogText(message);
}

export function waitForLoopbackTcp({ host, port, timeoutMs = 15_000, intervalMs = 100, spawnSocket = net.createConnection }) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const probe = () => {
      if (Date.now() >= deadline) {
        reject(new Error("Loopback SOCKS5 proxy readiness timeout."));
        return;
      }
      const socket = spawnSocket({ host, port });
      let finished = false;
      const finish = (error) => {
        if (finished) return;
        finished = true;
        socket.removeAllListeners();
        socket.destroy();
        if (error) reject(error);
        else resolve();
      };
      socket.once("connect", () => finish());
      socket.once("error", (error) => {
        if (error.code === "ECONNREFUSED" || error.code === "ENOENT") {
          socket.removeAllListeners();
          socket.destroy();
          setTimeout(probe, intervalMs);
        } else {
          finish(error);
        }
      });
    };
    probe();
  });
}

function runCli(binary, args, timeoutMs, secretToRedact = null, spawnCli = spawn) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    let stdout = "";
    let stderr = "";
    try {
      const childEnv = { ...process.env };
      delete childEnv.TAILSCALE_AUTH_KEY;
      child = spawnCli(binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("Tailscale CLI command timed out."));
    }, timeoutMs);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const cleanStderr = safeErrorMessage({ message: stderr.trim() }, secretToRedact).replace(/\s+/g, " ").slice(0, 500);
      const detail = stderr.trim() ? `: ${cleanStderr}` : "";
      reject(new Error(`Tailscale CLI command failed${signal ? ` (${signal})` : ` (exit ${code})`}${detail}`));
    });
  });
}

export class TailscaleSupervisor {
  constructor({
    config,
    spawnProcess = spawn,
    spawnCli = spawn,
    waitForTcp = waitForLoopbackTcp,
    authenticateAction = null,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    daemonShutdownTimeoutMs = 5_000,
  } = {}) {
    this.config = config || tailscaleSupervisorConfig();
    assertSafeSupervisorConfig(this.config);
    this.spawnProcess = spawnProcess;
    this.spawnCli = spawnCli;
    this.waitForTcp = waitForTcp;
    this.authenticateAction = authenticateAction;
    this.sleep = sleep;
    this.daemonShutdownTimeoutMs = daemonShutdownTimeoutMs;
    this.daemon = null;
    this.stopping = false;
    this.starting = false;
    this.started = false;
    this.restartCount = 0;
    this.recoveryScheduled = false;
    this.recoveryTimer = null;
    this.stopPromise = null;
  }

  async authenticate() {
    if (this.authenticateAction) {
      await this.authenticateAction();
      return;
    }
    // Use an ephemeral 0600 file rather than /proc/self/fd/3 because Node's spawn pipe fd
    // is an AF_UNIX socketpair on Linux, which fails open("/proc/self/fd/3") with ENXIO.
    const authDir = mkdtempSync(join(tmpdir(), "ts-auth-"));
    const authFile = join(authDir, "auth-key");
    try {
      chmodSync(authDir, 0o700);
      writeFileSync(authFile, this.config.authKey, { encoding: "utf8", mode: 0o600 });
      chmodSync(authFile, 0o600);
      await runCli(
        this.config.tailscaleBinary,
        [
          `--socket=${this.config.socketPath}`,
          "up",
          `--auth-key=file:${authFile}`,
          "--reset",
          `--hostname=${this.config.hostname}`,
          "--accept-dns=false",
          "--accept-routes=false",
          "--shields-up=true",
        ],
        this.config.timeoutMs,
        this.config.authKey,
        this.spawnCli,
      );
    } finally {
      try {
        rmSync(authDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of ephemeral auth key directory.
      }
    }
    const status = await runCli(
      this.config.tailscaleBinary,
      [`--socket=${this.config.socketPath}`, "status", "--json"],
      this.config.timeoutMs,
      this.config.authKey,
      this.spawnCli,
    );
    let parsed;
    try {
      parsed = JSON.parse(status);
    } catch {
      throw new Error("Tailscale returned an invalid status response.");
    }
    if (parsed.BackendState !== "Running" || parsed.Self?.Online !== true) {
      throw new Error("Tailscale has not reached authenticated online state.");
    }
  }

  startDaemon() {
    const args = [
      "--tun=userspace-networking",
      `--socks5-server=${this.config.proxyHost}:${this.config.proxyPort}`,
      "--state=mem:",
      `--socket=${this.config.socketPath}`,
    ];
    const daemonEnv = { ...process.env };
    delete daemonEnv.TAILSCALE_AUTH_KEY;
    const child = this.spawnProcess(this.config.tailscaledBinary, args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: daemonEnv,
      windowsHide: true,
    });
    child.stderr?.resume();
    this.daemon = child;
    child.once("error", (error) => {
      tailscaleStatus.markUnavailable(error);
      console.error(`Tailscale daemon process error: ${safeErrorMessage(error, this.config.authKey)}`);
      if (this.daemon === child) this.daemon = null;
      if (!this.starting) this.queueRecovery(true);
    });
    child.once("exit", () => {
      if (this.stopping) return;
      tailscaleStatus.markUnavailable(new Error("tailscaled exited."));
      if (this.daemon === child) this.daemon = null;
      if (!this.starting) {
        console.error("Tailscale daemon exited unexpectedly; SQL connections will fail closed during recovery.");
        this.queueRecovery(true);
      }
    });
  }

  queueRecovery(restartDaemon) {
    if (this.stopping || this.recoveryScheduled) return;
    this.recoveryScheduled = true;
    this.recoveryTimer = setTimeout(async () => {
      this.recoveryScheduled = false;
      this.recoveryTimer = null;
      await this.recover(restartDaemon);
    }, this.config.restartDelayMs);
  }

  async recover(restartDaemon) {
    if (this.stopping) return;
    if (this.restartCount >= this.config.maxRestarts) {
      tailscaleStatus.markUnavailable(new Error("Tailscale restart limit reached."));
      return;
    }
    this.restartCount += 1;
    try {
      if (restartDaemon || !this.daemon) this.startDaemon();
      await this.waitForTcp({
        host: this.config.proxyHost,
        port: this.config.proxyPort,
        timeoutMs: this.config.timeoutMs,
      });
      tailscaleStatus.markSocks5Ready();
      await this.authenticate();
      tailscaleStatus.markTailscaleReady();
      this.restartCount = 0;
    } catch (error) {
      tailscaleStatus.markUnavailable(error);
      console.error(`Tailscale recovery failed: ${safeErrorMessage(error, this.config.authKey)}`);
      this.queueRecovery(!this.daemon || this.daemon.exitCode !== null);
    }
  }

  async start() {
    if (this.started || this.starting) throw new Error("Tailscale supervisor is already started.");
    this.started = true;
    this.starting = true;
    let lastError;
    try {
      const attempts = this.config.maxRestarts + 1;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (this.stopping) throw new Error("Tailscale startup was cancelled.");
        try {
          if (!this.daemon) this.startDaemon();
          await this.waitForTcp({
            host: this.config.proxyHost,
            port: this.config.proxyPort,
            timeoutMs: this.config.timeoutMs,
          });
          if (this.stopping) throw new Error("Tailscale startup was cancelled.");
          tailscaleStatus.markSocks5Ready();
          await this.authenticate();
          if (this.stopping) throw new Error("Tailscale startup was cancelled.");
          tailscaleStatus.markTailscaleReady();
          this.restartCount = 0;
          return;
        } catch (error) {
          lastError = error;
          tailscaleStatus.markUnavailable(error);
          if (attempt === attempts || this.stopping) break;
          this.restartCount = attempt;
          await this.sleep(this.config.restartDelayMs);
        }
      }
      await this.stop();
      throw new Error(
        `Tailscale startup failed after ${attempts} attempt${attempts === 1 ? "" : "s"}: ${safeErrorMessage(lastError, this.config.authKey)}`,
      );
    } finally {
      this.starting = false;
    }
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    this.recoveryScheduled = false;
    tailscaleStatus.markUnavailable(new Error("Tailscale supervisor stopped."));
    const daemon = this.daemon;
    this.stopPromise = (async () => {
      if (!daemon || daemon.exitCode != null || daemon.signalCode != null) return;
      const exited = await new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = (didExit) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          daemon.off("exit", onExit);
          daemon.off("error", onExit);
          resolve(didExit);
        };
        const onExit = () => finish(true);
        const forceStop = () => {
          try {
            daemon.kill("SIGKILL");
          } catch (error) {
            console.error("Could not send SIGKILL to the Tailscale daemon.", { name: error.name });
          }
          finish(false);
        };
        daemon.once("exit", onExit);
        daemon.once("error", onExit);
        timer = setTimeout(forceStop, this.daemonShutdownTimeoutMs);
        try {
          daemon.kill("SIGTERM");
        } catch (error) {
          console.error("Could not send SIGTERM to the Tailscale daemon.", { name: error.name });
          forceStop();
        }
      });
      if (!exited) console.error("Tailscale daemon did not exit after SIGTERM; SIGKILL was sent.");
      if (this.daemon === daemon) this.daemon = null;
    })();
    return this.stopPromise;
  }
}
