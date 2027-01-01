import { env } from "./env.js"; // loads server/.env
import { withTailscaleConnector } from "./tailscaleSql.js";
import { clampTimeoutMs } from "../services/sqlPoolLifecycle.js";

/*
 * Connection settings for the website products database AD_STYLE_WEBSITE (same SQL Server instance as Sigma).
 * Uses its own login (adstyle_website_app), which can read and write ONLY inside AD_STYLE_WEBSITE.
 * The Sigma database AD_STYLES2026 is never reached through this connection.
 * Read only from server-side environment variables; never sent to the browser or returned by any API.
 */
const bool = (value, fallback) => (value === undefined || value === "" ? fallback : /^(1|true|yes)$/i.test(value));

export const webSqlEnv = {
  server: process.env.WEB_SQL_SERVER || process.env.SQL_SERVER || "",
  port: process.env.WEB_SQL_PORT ? Number(process.env.WEB_SQL_PORT) : (process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined),
  instanceName: process.env.WEB_SQL_INSTANCE || process.env.SQL_INSTANCE || undefined,
  database: process.env.WEB_SQL_DATABASE || "AD_STYLE_WEBSITE",
  user: process.env.WEB_SQL_USER || "",
  password: process.env.WEB_SQL_PASSWORD || "",
  encrypt: bool(process.env.WEB_SQL_ENCRYPT ?? process.env.SQL_ENCRYPT, true),
  trustServerCertificate: bool(process.env.WEB_SQL_TRUST_SERVER_CERTIFICATE ?? process.env.SQL_TRUST_SERVER_CERTIFICATE, false),
};

export const webSqlConfigured = () => Boolean(webSqlEnv.server && webSqlEnv.user && webSqlEnv.password);

export function webSqlConnectionConfig() {
  const config = {
    server: webSqlEnv.server,
    port: webSqlEnv.port,
    database: webSqlEnv.database,
    user: webSqlEnv.user,
    password: webSqlEnv.password,
    options: {
      encrypt: webSqlEnv.encrypt,
      trustServerCertificate: webSqlEnv.trustServerCertificate,
      instanceName: webSqlEnv.port ? undefined : webSqlEnv.instanceName,
      appName: "AD STYLE admin (website products)",
    },
    pool: { max: 8, min: 1, idleTimeoutMillis: 180_000 },
    connectionTimeout: clampTimeoutMs(process.env.WEB_SQL_CONNECTION_TIMEOUT_MS, 10_000, 2_000, 30_000),
    requestTimeout: clampTimeoutMs(process.env.WEB_SQL_REQUEST_TIMEOUT_MS, 20_000, 3_000, 60_000),
  };
  return withTailscaleConnector(config, "Website");
}

void env;
