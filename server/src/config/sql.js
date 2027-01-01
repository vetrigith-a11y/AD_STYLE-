import { env } from "./env.js"; // loads server/.env
import { withTailscaleConnector } from "./tailscaleSql.js";
import { clampTimeoutMs } from "../services/sqlPoolLifecycle.js";

/*
 * Connection settings for the shop's Microsoft SQL Server (Sigma billing database).
 * Read only from server-side environment variables; never sent to the browser or returned by any API.
 */
const bool = (value, fallback) => (value === undefined || value === "" ? fallback : /^(1|true|yes)$/i.test(value));

export const sqlEnv = {
  server: process.env.SQL_SERVER || "",
  // A named instance such as SQLEXPRESS normally listens on a dynamic port: set SQL_PORT to it,
  // or set SQL_INSTANCE so the driver asks the SQL Browser service (UDP 1434) for the port.
  port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined,
  instanceName: process.env.SQL_INSTANCE || undefined,
  database: process.env.SQL_DATABASE || "AD_STYLES2026",
  user: process.env.SQL_USER || "",
  password: process.env.SQL_PASSWORD || "",
  encrypt: bool(process.env.SQL_ENCRYPT, true),
  trustServerCertificate: bool(process.env.SQL_TRUST_SERVER_CERTIFICATE, false),
};

export const sqlConfigured = () => Boolean(sqlEnv.server && sqlEnv.user && sqlEnv.password);

export function sqlConnectionConfig() {
  const config = {
    server: sqlEnv.server,
    port: sqlEnv.port,
    database: sqlEnv.database,
    user: sqlEnv.user,
    password: sqlEnv.password,
    options: {
      encrypt: sqlEnv.encrypt,
      trustServerCertificate: sqlEnv.trustServerCertificate,
      instanceName: sqlEnv.port ? undefined : sqlEnv.instanceName,
      appName: "AD STYLE admin (read-only)",
      readOnlyIntent: true,
    },
    pool: { max: 8, min: 1, idleTimeoutMillis: 180_000 },
    connectionTimeout: clampTimeoutMs(process.env.SQL_CONNECTION_TIMEOUT_MS, 10_000, 2_000, 30_000),
    requestTimeout: clampTimeoutMs(process.env.SQL_REQUEST_TIMEOUT_MS, 30_000, 3_000, 120_000),
  };
  return withTailscaleConnector(config, "Sigma");
}

// Keep the unused import referenced so linters don't drop the .env side effect.
void env;
