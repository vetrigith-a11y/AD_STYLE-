import { sanitizeSqlErrorMeta } from "./sqlPoolLifecycle.js";

const DEFAULT_TUNNEL_DEGRADED_THRESHOLD = 2;

export class TailscaleStatus {
  constructor({ tunnelDegradedThreshold = DEFAULT_TUNNEL_DEGRADED_THRESHOLD } = {}) {
    this.socks5Ready = false;
    this.tailscaleReady = false;
    this.lastError = null;
    this.tunnelDegradedThreshold = tunnelDegradedThreshold;
    this.consecutiveTunnelFailures = 0;
    this.lastTunnelErrorCode = null;
    this.lastTunnelErrorAt = null;
    this.lastTunnelSuccessAt = null;
  }

  markSocks5Ready() {
    this.socks5Ready = true;
  }

  markTailscaleReady() {
    this.tailscaleReady = true;
    this.lastError = null;
  }

  markReady() {
    this.markSocks5Ready();
    this.markTailscaleReady();
  }

  markUnavailable(error) {
    this.socks5Ready = false;
    this.tailscaleReady = false;
    this.lastError = error instanceof Error ? error : new Error(String(error || "Tailscale is unavailable."));
  }

  recordSqlSuccess() {
    this.consecutiveTunnelFailures = 0;
    this.lastTunnelErrorCode = null;
    this.lastTunnelSuccessAt = new Date().toISOString();
  }

  recordSqlFailure(error) {
    const meta = sanitizeSqlErrorMeta(error);
    this.consecutiveTunnelFailures += 1;
    this.lastTunnelErrorCode = meta.code;
    this.lastTunnelErrorAt = new Date().toISOString();
  }

  tunnelState() {
    if (this.consecutiveTunnelFailures >= this.tunnelDegradedThreshold) return "degraded";
    if (this.lastTunnelSuccessAt) return "healthy";
    return "unknown";
  }

  tunnelHealth() {
    return {
      state: this.tunnelState(),
      consecutiveFailures: this.consecutiveTunnelFailures,
      lastErrorCode: this.lastTunnelErrorCode,
      lastErrorAt: this.lastTunnelErrorAt,
      lastSuccessAt: this.lastTunnelSuccessAt,
    };
  }

  isSocks5Ready() {
    return this.socks5Ready;
  }

  isTailscaleReady() {
    return this.tailscaleReady;
  }

  isReady() {
    return this.socks5Ready && this.tailscaleReady;
  }

  assertReady() {
    if (this.isReady()) return;
    const error = new Error("Tailscale SOCKS5 networking is not ready.");
    error.code = "TAILSCALE_NOT_READY";
    throw error;
  }

  snapshot() {
    return {
      socks5Ready: this.socks5Ready,
      tailscaleReady: this.tailscaleReady,
      tunnel: this.tunnelHealth(),
    };
  }
}

export const tailscaleStatus = new TailscaleStatus();
