import sql from "mssql";
import { assertSafeSqlTls, withTailscaleConnector } from "../config/tailscaleSql.js";
import { clampTimeoutMs, createManagedSqlPool } from "./sqlPoolLifecycle.js";
import { tailscaleStatus } from "./tailscaleStatus.js";

const BLOCKED_DATABASES = new Set([
  "AD_STYLE_COMMERCE_TEST",
  "AD_STYLE_ADMIN_AUTH",
  "AD_STYLES2026",
  "AD_SS",
]);

export function commerceSqlEnabled(source = process.env) {
  return source.COMMERCE_SQL_ENABLED === "YES";
}

function validPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

export function commerceSqlConnectionConfig(source = process.env) {
  if (!commerceSqlEnabled(source)) {
    throw new Error("Commerce SQL is disabled until its target and credentials are explicitly approved.");
  }

  const server = String(source.COMMERCE_SQL_SERVER || "").trim();
  const database = String(source.COMMERCE_SQL_DATABASE || "").trim();
  const user = String(source.COMMERCE_SQL_USER || "").trim();
  const password = source.COMMERCE_SQL_PASSWORD || "";
  const port = source.COMMERCE_SQL_PORT ? validPort(source.COMMERCE_SQL_PORT) : undefined;
  const instanceName = String(source.COMMERCE_SQL_INSTANCE || "").trim() || undefined;

  if (!server || !database || !user || !password || (!port && !instanceName) || (port && instanceName)) {
    throw new Error("Commerce SQL requires an explicit server, database, login, password, and either a port or instance.");
  }
  if (BLOCKED_DATABASES.has(database.toUpperCase())) {
    throw new Error(`Commerce SQL refuses the protected database ${database}.`);
  }

  const config = {
    server,
    port,
    database,
    user,
    password,
    options: {
      encrypt: source.COMMERCE_SQL_ENCRYPT === undefined ? true : /^(1|true|yes)$/i.test(source.COMMERCE_SQL_ENCRYPT),
      trustServerCertificate: /^(1|true|yes)$/i.test(source.COMMERCE_SQL_TRUST_SERVER_CERTIFICATE || ""),
      instanceName: port ? undefined : instanceName,
      serverName: String(source.COMMERCE_SQL_TLS_SERVER_NAME || "").trim() || undefined,
      appName: "AD STYLE commerce repository",
    },
    pool: { max: 8, min: 1, idleTimeoutMillis: 120_000 },
    connectionTimeout: clampTimeoutMs(source.COMMERCE_SQL_CONNECTION_TIMEOUT_MS, 10_000, 2_000, 30_000),
    requestTimeout: clampTimeoutMs(source.COMMERCE_SQL_REQUEST_TIMEOUT_MS, 20_000, 3_000, 60_000),
  };
  assertSafeSqlTls(config, "Commerce");
  return withTailscaleConnector(config, "Commerce");
}

const commercePoolManager = createManagedSqlPool({
  name: "Commerce",
  createPool: (config) => new sql.ConnectionPool(config),
  onSuccess: () => tailscaleStatus.recordSqlSuccess(),
  onFatalError: (error) => tailscaleStatus.recordSqlFailure(error),
});

export async function getCommercePool() {
  const config = commerceSqlConnectionConfig();
  return commercePoolManager.get(config);
}

export function invalidateCommercePool(error) {
  return commercePoolManager.invalidate(error);
}

export async function closeCommercePool() {
  return commercePoolManager.close();
}

export { sql };
