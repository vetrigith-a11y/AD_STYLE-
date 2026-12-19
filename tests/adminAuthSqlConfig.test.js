import assert from "node:assert/strict";
import { it } from "node:test";

const required = {
  ADMIN_AUTH_SQL_SERVER: "sql.example.test",
  ADMIN_AUTH_SQL_DATABASE: "AD_STYLE_ADMIN_AUTH",
  ADMIN_AUTH_SQL_USER: "adstyle_admin_auth_app",
  ADMIN_AUTH_SQL_PASSWORD: "synthetic-test-secret",
};
let configCase = 0;

async function loadConfig({ port, instanceName } = {}) {
  for (const [name, value] of Object.entries(required)) process.env[name] = value;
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
