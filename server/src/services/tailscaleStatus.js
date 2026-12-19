export class TailscaleStatus {
  constructor() {
    this.socks5Ready = false;
    this.tailscaleReady = false;
    this.lastError = null;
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
    };
  }
}

export const tailscaleStatus = new TailscaleStatus();
