import assert from "node:assert/strict";
import { it } from "node:test";

const required = {
  ADMIN_AUTH_SQL_SERVER: "sql.example.test",
  ADMIN_AUTH_SQL_DATABASE: "AD_STYLE_ADMIN_AUTH",
  ADMIN_AUTH_SQL_USER: "adstyle_admin_auth_app",
  ADMIN_AUTH_SQL_PASSWORD: "synthetic-test-secret",
};
let configCase = 0;

async function loadConfig({ port, instanceName, database, user } = {}) {
  for (const [name, value] of Object.entries(required)) process.env[name] = value;
  if (database !== undefined) process.env.ADMIN_AUTH_SQL_DATABASE = database;
  if (user !== undefined) process.env.ADMIN_AUTH_SQL_USER = user;
  if (port === undefined) delete process.env.ADMIN_AUTH_SQL_PORT;
  else process.env.ADMIN_AUTH_SQL_PORT = port;
  if (instanceName === undefined) delete process.env.ADMIN_AUTH_SQL_INSTANCE;
  else process.env.ADMIN_AUTH_SQL_INSTANCE = instanceName;
  return import(`../server/src/config/adminAuthSql.js?case=${configCase++}`);
}

it("accepts a valid fixed port and rejects malformed or out-of-range values", async () => {
  const valid = await loadConfig({ port: "1433" });
  assert.equal(valid.adminAuthSqlConfigured(), true);
  assert.equal(valid.adminAuthSqlConnectionConfig().port, 1433);

  for (const port of ["not-a-port", "0", "-1", "65536", "1.5"]) {
    const config = await loadConfig({ port });
    assert.equal(config.adminAuthSqlConfigured(), false, `port ${port} must be rejected`);
    assert.throws(() => config.adminAuthSqlConnectionConfig(), /not configured/i);
  }
});

it("accepts a named instance without a port and rejects conflicting endpoint settings", async () => {
  const namedInstance = await loadConfig({ instanceName: "SQLINSTANCE" });
  assert.equal(namedInstance.adminAuthSqlConfigured(), true);
  assert.equal(namedInstance.adminAuthSqlConnectionConfig().options.instanceName, "SQLINSTANCE");

  const conflicting = await loadConfig({ port: "1433", instanceName: "SQLINSTANCE" });
  assert.equal(conflicting.adminAuthSqlConfigured(), false);
});

it("permits only AD_STYLE_ADMIN_AUTH and AD_STYLE_ADMIN_AUTH_STAGING and fails closed for all others", async () => {
  const prod = await loadConfig({
    port: "1433",
    database: "AD_STYLE_ADMIN_AUTH",
    user: "adstyle_admin_auth_app",
  });
  assert.equal(prod.adminAuthSqlConfigured(), true);
  assert.equal(prod.adminAuthSqlConnectionConfig().database, "AD_STYLE_ADMIN_AUTH");
  assert.equal(prod.isAllowedAdminAuthDatabase("AD_STYLE_ADMIN_AUTH"), true);
  assert.equal(prod.isAllowedAdminAuthDatabase("AD_STYLE_ADMIN_AUTH_STAGING"), true);

  const staging = await loadConfig({
    port: "1433",
    database: "AD_STYLE_ADMIN_AUTH_STAGING",
    user: "adstyle_admin_auth_staging",
  });
  assert.equal(staging.adminAuthSqlConfigured(), true);
  assert.equal(staging.adminAuthSqlConnectionConfig().database, "AD_STYLE_ADMIN_AUTH_STAGING");

  const rejected = [
    "",
    "ad_style_admin_auth",
    " AD_STYLE_ADMIN_AUTH ",
    "AD_STYLE_ADMIN_AUTH_TEST",
    "AD_STYLE_ADMIN_AUTH_DEV",
    "AD_STYLE_WEBSITE",
    "AD_STYLE_WEBSITE_STAGING",
    "AD_STYLE_COMMERCE_STAGING",
    "AD_STYLE_COMMERCE_TEST",
    "AD_STYLES2026",
    "AD_SS",
    "master",
  ];
  for (const db of rejected) {
    const cfg = await loadConfig({ port: "1433", database: db, user: "adstyle_admin_auth_staging" });
    assert.equal(cfg.isAllowedAdminAuthDatabase(db), false, `database "${db}" must be rejected`);
    assert.equal(cfg.adminAuthSqlConfigured(), false, `database "${db}" must fail closed`);
    assert.throws(() => cfg.adminAuthSqlConnectionConfig(), /not configured/i);
  }
});

it("enforces exact paired database/login combinations for test-runtime identity checks", async () => {
  const cfg = await loadConfig({ port: "1433" });
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH", "adstyle_admin_auth_app"), true);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH_STAGING", "adstyle_admin_auth_staging"), true);

  // Cross-environment mismatches and unintended logins MUST be rejected
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH_STAGING", "adstyle_admin_auth_app"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH", "adstyle_admin_auth_staging"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH_STAGING", "sa"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_WEBSITE", "adstyle_website_app"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLES2026", "adstyle_web_ro"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("AD_STYLE_ADMIN_AUTH_STAGING", ""), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("__proto__", "x"), false);
  assert.equal(cfg.isApprovedAdminAuthTestPair("toString", "x"), false);
});
