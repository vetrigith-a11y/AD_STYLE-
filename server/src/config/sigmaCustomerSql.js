import { env } from "./env.js"; // loads server/.env
import { withTailscaleConnector } from "./tailscaleSql.js";
import { clampTimeoutMs } from "../services/sqlPoolLifecycle.js";

/*
 * Dedicated least-privilege read-only connection settings for Customer 360 offline bills.
 * Strictly isolated from adstyle_web_ro (sql.js / sqlServer.js) — zero shared pool or env fallback.
 * Login MUST be [adstyle_customer_ro] scoped to the exact 26 approved columns of
 * AD_STYLES2026.dbo.Trans_Inventory_Finance (24 billing columns + Remarks1 + Remarks2).
 */
const REQUIRED_DATABASE = "AD_STYLES2026";
const REQUIRED_USER = "adstyle_customer_ro";

const bool = (value, fallback) => (value === undefined || value === "" ? fallback : /^(1|true|yes|on)$/i.test(String(value).trim()));

export function sigmaCustomer360Enabled(source = process.env) {
  return /^(1|true|yes|on)$/i.test(String(source.SIGMA_CUSTOMER_360_ENABLED || "").trim());
}

export function readSigmaCustomerSqlEnv(source = process.env) {
  const portRaw = source.SIGMA_CUSTOMER_SQL_PORT?.trim();
  return {
    server: String(source.SIGMA_CUSTOMER_SQL_SERVER || "").trim(),
    port: portRaw ? Number(portRaw) : undefined,
    instanceName: String(source.SIGMA_CUSTOMER_SQL_INSTANCE || "").trim() || undefined,
    database: String(source.SIGMA_CUSTOMER_SQL_DATABASE || "").trim(),
    user: String(source.SIGMA_CUSTOMER_SQL_USER || "").trim(),
    password: source.SIGMA_CUSTOMER_SQL_PASSWORD || "",
    encrypt: bool(source.SIGMA_CUSTOMER_SQL_ENCRYPT, true),
    trustServerCertificate: bool(source.SIGMA_CUSTOMER_SQL_TRUST_SERVER_CERTIFICATE, false),
    tlsServerName: String(source.SIGMA_CUSTOMER_SQL_TLS_SERVER_NAME || "").trim() || undefined,
  };
}

export function sigmaCustomerSqlConfigured(source = process.env) {
  const cfg = readSigmaCustomerSqlEnv(source);
  const validPort = cfg.port === undefined || (Number.isInteger(cfg.port) && cfg.port >= 1 && cfg.port <= 65535);
  return Boolean(
    cfg.server
    && cfg.database === REQUIRED_DATABASE
    && cfg.user.toLowerCase() === REQUIRED_USER
    && cfg.password
    && validPort
    && !(cfg.port && cfg.instanceName),
  );
}

export function sigmaCustomerSqlConnectionConfig(source = process.env) {
  const cfg = readSigmaCustomerSqlEnv(source);
  if (!cfg.server || !cfg.password) {
    throw new Error("Customer 360 Sigma SQL is not configured.");
  }
  if (cfg.database !== REQUIRED_DATABASE) {
    throw new Error(`Customer 360 Sigma SQL database must be exactly ${REQUIRED_DATABASE}.`);
  }
  if (cfg.user.toLowerCase() !== REQUIRED_USER) {
    throw new Error(`Customer 360 Sigma SQL login must be exactly ${REQUIRED_USER}.`);
  }
  if (cfg.port !== undefined && (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535)) {
    throw new Error("Customer 360 Sigma SQL port is invalid.");
  }
  if (cfg.port && cfg.instanceName) {
    throw new Error("Specify either SIGMA_CUSTOMER_SQL_PORT or SIGMA_CUSTOMER_SQL_INSTANCE, not both.");
  }

  const config = {
    server: cfg.server,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    options: {
      encrypt: cfg.encrypt,
      trustServerCertificate: cfg.trustServerCertificate,
      instanceName: cfg.port ? undefined : cfg.instanceName,
      serverName: cfg.tlsServerName,
      appName: "AD STYLE Customer 360 (read-only)",
      readOnlyIntent: true,
    },
    pool: { max: 4, min: 0, idleTimeoutMillis: 60_000 },
    connectionTimeout: clampTimeoutMs(source.SIGMA_CUSTOMER_SQL_CONNECTION_TIMEOUT_MS, 10_000, 2_000, 30_000),
    requestTimeout: clampTimeoutMs(source.SIGMA_CUSTOMER_SQL_REQUEST_TIMEOUT_MS, 20_000, 3_000, 60_000),
  };
  return withTailscaleConnector(config, "SigmaCustomer");
}

void env;
