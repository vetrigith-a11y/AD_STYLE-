export function healthStatus({ mongoReady, tailscaleEnabled, tailscaleStatus, replicaId = process.env.RAILWAY_REPLICA_ID }) {
  const tailscale = tailscaleEnabled
    ? (tailscaleStatus.isTailscaleReady() ? "ready" : "not_ready")
    : "disabled";
  const socks5 = tailscaleEnabled
    ? (tailscaleStatus.isSocks5Ready() ? "ready" : "not_ready")
    : "disabled";
  const healthy = mongoReady && (!tailscaleEnabled || (tailscale === "ready" && socks5 === "ready"));
  const replica = String(replicaId || "").trim().replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase();
  const rawTunnel = tailscaleEnabled && typeof tailscaleStatus.tunnelHealth === "function"
    ? tailscaleStatus.tunnelHealth()
    : null;
  const tunnel = rawTunnel && rawTunnel.state !== "unknown"
    ? {
      state: rawTunnel.state,
      consecutiveFailures: rawTunnel.consecutiveFailures,
      ...(rawTunnel.lastErrorCode ? { lastErrorCode: rawTunnel.lastErrorCode } : {}),
    }
    : null;

  return {
    status: healthy ? "ok" : "degraded",
    ...(replica ? { replica } : {}),
    ...(tunnel ? { tunnel } : {}),
    checks: {
      api: "ready",
      mongodb: mongoReady ? "connected" : "disconnected",
      tailscale,
      socks5,
    },
  };
}
