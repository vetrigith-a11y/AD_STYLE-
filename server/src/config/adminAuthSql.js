import { withTailscaleConnector } from "./tailscaleSql.js";

const bool = (value, fallback) => (value === undefined || value === "" ? fallback : /^(1|true|yes)$/i.test(value));

const REQUIRED_DATABASE = "AD_STYLE_ADMIN_AUTH";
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
  && adminAuthSqlEnv.database === REQUIRED_DATABASE
  && adminAuthSqlEnv.user
  && adminAuthSqlEnv.password
  && (adminAuthSqlEnv.port === undefined
    || (Number.isInteger(adminAuthSqlEnv.port) && adminAuthSqlEnv.port >= 1 && adminAuthSqlEnv.port <= 65535))
  && !(adminAuthSqlEnv.port && adminAuthSqlEnv.instanceName),
);

export function adminAuthSqlConnectionConfig() {
  if (!adminAuthSqlConfigured()) {
    throw new Error("Admin authentication SQL is not configured for the dedicated AD_STYLE_ADMIN_AUTH database.");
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
    connectionTimeout: 15_000,
    requestTimeout: 30_000,
  };
  return withTailscaleConnector(config, "Admin authentication");
}
