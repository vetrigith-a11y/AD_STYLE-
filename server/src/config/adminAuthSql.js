import { withTailscaleConnector } from "./tailscaleSql.js";
import { clampTimeoutMs } from "../services/sqlPoolLifecycle.js";

const bool = (value, fallback) => (value === undefined || value === "" ? fallback : /^(1|true|yes)$/i.test(value));

export const ALLOWED_ADMIN_AUTH_DATABASES = Object.freeze([
  "AD_STYLE_ADMIN_AUTH",
  "AD_STYLE_ADMIN_AUTH_STAGING",
]);
const ALLOWED_DATABASES = new Set(ALLOWED_ADMIN_AUTH_DATABASES);

export const APPROVED_ADMIN_AUTH_TEST_PAIRS = Object.freeze({
  AD_STYLE_ADMIN_AUTH: "adstyle_admin_auth_app",
  AD_STYLE_ADMIN_AUTH_STAGING: "adstyle_admin_auth_staging",
});

export const isAllowedAdminAuthDatabase = (database) => ALLOWED_DATABASES.has(String(database || ""));

export const isApprovedAdminAuthTestPair = (database, user) => {
  const expectedUser = Object.prototype.hasOwnProperty.call(APPROVED_ADMIN_AUTH_TEST_PAIRS, database)
    ? APPROVED_ADMIN_AUTH_TEST_PAIRS[database]
    : undefined;
  return Boolean(expectedUser && user === expectedUser);
};

const portValue = process.env.ADMIN_AUTH_SQL_PORT?.trim();

export const adminAuthSqlEnv = {
  server: process.env.ADMIN_AUTH_SQL_SERVER || "",
  port: portValue ? Number(portValue) : undefined,
  instanceName: process.env.ADMIN_AUTH_SQL_INSTANCE?.trim() || undefined,
  database: process.env.ADMIN_AUTH_SQL_DATABASE || "",
  user: process.env.ADMIN_AUTH_SQL_USER || "",
  password: process.env.ADMIN_AUTH_SQL_PASSWORD || "",
  encrypt: bool(process.env.ADMIN_AUTH_SQL_ENCRYPT, true),
  trustServerCertificate: bool(process.env.ADMIN_AUTH_SQL_TRUST_SERVER_CERTIFICATE, false),
};

export const adminAuthSqlConfigured = () => Boolean(
  adminAuthSqlEnv.server
  && isAllowedAdminAuthDatabase(adminAuthSqlEnv.database)
  && adminAuthSqlEnv.user
  && adminAuthSqlEnv.password
  && (adminAuthSqlEnv.port === undefined
    || (Number.isInteger(adminAuthSqlEnv.port) && adminAuthSqlEnv.port >= 1 && adminAuthSqlEnv.port <= 65535))
  && !(adminAuthSqlEnv.port && adminAuthSqlEnv.instanceName),
);

export function adminAuthSqlConnectionConfig() {
  if (!adminAuthSqlConfigured()) {
    throw new Error("Admin authentication SQL is not configured for an approved AD_STYLE_ADMIN_AUTH database.");
  }
  const config = {
    server: adminAuthSqlEnv.server,
    port: adminAuthSqlEnv.port,
    database: adminAuthSqlEnv.database,
    user: adminAuthSqlEnv.user,
    password: adminAuthSqlEnv.password,
    options: {
      encrypt: adminAuthSqlEnv.encrypt,
      trustServerCertificate: adminAuthSqlEnv.trustServerCertificate,
      instanceName: adminAuthSqlEnv.port ? undefined : adminAuthSqlEnv.instanceName,
      serverName: process.env.ADMIN_AUTH_SQL_TLS_SERVER_NAME?.trim() || undefined,
      appName: "AD STYLE admin authentication",
    },
    pool: { max: 5, min: 0, idleTimeoutMillis: 30_000 },
    connectionTimeout: clampTimeoutMs(process.env.ADMIN_AUTH_SQL_CONNECTION_TIMEOUT_MS, 8_000, 2_000, 30_000),
    requestTimeout: clampTimeoutMs(process.env.ADMIN_AUTH_SQL_REQUEST_TIMEOUT_MS, 15_000, 3_000, 60_000),
  };
  return withTailscaleConnector(config, "Admin authentication");
}
