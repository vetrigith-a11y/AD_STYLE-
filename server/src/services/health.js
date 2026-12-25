export function healthStatus({ mongoReady, tailscaleEnabled, tailscaleStatus, replicaId = process.env.RAILWAY_REPLICA_ID }) {
  const tailscale = tailscaleEnabled
    ? (tailscaleStatus.isTailscaleReady() ? "ready" : "not_ready")
    : "disabled";
  const socks5 = tailscaleEnabled
    ? (tailscaleStatus.isSocks5Ready() ? "ready" : "not_ready")
    : "disabled";
  const healthy = mongoReady && (!tailscaleEnabled || (tailscale === "ready" && socks5 === "ready"));
  const replica = String(replicaId || "").trim().replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase();

  return {
    status: healthy ? "ok" : "degraded",
    ...(replica ? { replica } : {}),
    checks: {
      api: "ready",
      mongodb: mongoReady ? "connected" : "disconnected",
      tailscale,
      socks5,
    },
  };
}
