import net from "node:net";
import { createSocks5Connector } from "../services/socks5Connector.js";
import { tailscaleStatus } from "../services/tailscaleStatus.js";
import { applySqlCa } from "./sqlTlsCa.js";

const enabledValue = (value) => /^(1|true|yes|on)$/i.test(String(value || "").trim());

export function tailscaleSqlEnabled(source = process.env) {
  return enabledValue(source.TAILSCALE_ENABLED);
}

export function tailscaleProxyConfig(source = process.env) {
  return {
    host: String(source.TAILSCALE_SOCKS5_HOST || "127.0.0.1").trim(),
    port: Number(source.TAILSCALE_SOCKS5_PORT || 1055),
  };
}

export function assertSafeSqlTls(config, label) {
  if (config.options?.encrypt !== true) {
    throw new Error(`${label} SQL TLS encryption must remain enabled.`);
  }
  if (config.options?.trustServerCertificate === true) {
    throw new Error(`${label} SQL certificate verification cannot be disabled.`);
  }
}

function validDestination(value) {
  const match = String(value || "").trim().match(/^([^:]+):([1-9][0-9]{0,4})$/);
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port > 65535) return null;
  return `${match[1].toLowerCase()}:${port}`;
}

export function withTailscaleConnector(config, label) {
  applySqlCa(config);
  if (!tailscaleSqlEnabled()) return config;

  const proxy = tailscaleProxyConfig();
  if (proxy.host !== "127.0.0.1") {
    throw new Error("The Tailscale SOCKS5 proxy must bind to loopback only.");
  }
  if (!Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    throw new Error("TAILSCALE_SOCKS5_PORT is invalid.");
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`${label} SQL requires an explicit TCP port; named-instance discovery is not allowed through Tailscale.`);
  }
  if (config.options?.instanceName) {
    throw new Error(`${label} SQL named-instance discovery is not allowed through Tailscale.`);
  }
  assertSafeSqlTls(config, label);

  const destination = `${String(config.server).trim().toLowerCase()}:${config.port}`;
  const configuredDestinations = String(process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!configuredDestinations.length) {
    throw new Error("TAILSCALE_ALLOWED_SQL_DESTINATIONS must explicitly list approved SQL IP:port endpoints.");
  }
  const explicitlyAllowed = configuredDestinations.map(validDestination);
  if (explicitlyAllowed.some((value) => !value)) {
    throw new Error("TAILSCALE_ALLOWED_SQL_DESTINATIONS contains an invalid IP:port endpoint.");
  }
  const allowed = new Set(explicitlyAllowed);
  if (!allowed.has(destination)) {
    throw new Error(`${label} SQL destination is not in TAILSCALE_ALLOWED_SQL_DESTINATIONS.`);
  }
  if (!net.isIP(config.server)) {
    throw new Error(`${label} SQL destination must be an explicit IP address when Tailscale SQL routing is enabled.`);
  }
  const configuredTlsName = label === "Admin authentication"
    ? config.options?.serverName
    : config.options?.serverName || process.env.TAILSCALE_SQL_TLS_SERVER_NAME;
  const tlsServerName = String(configuredTlsName || "").trim();
  if (!tlsServerName) {
    const variable = label === "Admin authentication"
      ? "ADMIN_AUTH_SQL_TLS_SERVER_NAME"
      : "TAILSCALE_SQL_TLS_SERVER_NAME";
    throw new Error(`${variable} must match the verified SQL Server certificate identity.`);
  }

  config.options = {
    ...config.options,
    serverName: tlsServerName,
    connector: createSocks5Connector({
      proxyHost: proxy.host,
      proxyPort: proxy.port,
      destinationHost: config.server,
      destinationPort: config.port,
      allowedDestinations: allowed,
      readiness: tailscaleStatus,
    }),
  };
  return config;
}
