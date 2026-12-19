export function healthStatus({ mongoReady, tailscaleEnabled, tailscaleStatus }) {
  const tailscale = tailscaleEnabled
    ? (tailscaleStatus.isTailscaleReady() ? "ready" : "not_ready")
    : "disabled";
  const socks5 = tailscaleEnabled
    ? (tailscaleStatus.isSocks5Ready() ? "ready" : "not_ready")
    : "disabled";
  const healthy = mongoReady && (!tailscaleEnabled || (tailscale === "ready" && socks5 === "ready"));

  return {
    status: healthy ? "ok" : "degraded",
    checks: {
      api: "ready",
      mongodb: mongoReady ? "connected" : "disconnected",
      tailscale,
      socks5,
    },
  };
}
