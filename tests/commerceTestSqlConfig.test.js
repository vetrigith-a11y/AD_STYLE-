import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commerceTestSqlConnectionConfig } from "../server/src/config/commerceTestSql.js";

const validConfig = {
  COMMERCE_TEST_SQL_SERVER: "127.0.0.1",
  COMMERCE_TEST_SQL_PORT: "14331",
  COMMERCE_TEST_SQL_DATABASE: "AD_STYLE_COMMERCE_TEST",
  COMMERCE_TEST_SQL_USER: "adstyle_commerce_test_operator",
  COMMERCE_TEST_SQL_PASSWORD: "test-only-placeholder-not-a-secret",
};

describe("commerce test SQL configuration", () => {
  it("requires an explicit exact test database and dedicated operator login", () => {
    assert.throws(
      () => commerceTestSqlConnectionConfig({ ...validConfig, COMMERCE_TEST_SQL_DATABASE: "AD_STYLE_WEBSITE" }),
      /does not target the approved test database/,
    );
    assert.throws(
      () => commerceTestSqlConnectionConfig({ ...validConfig, COMMERCE_TEST_SQL_USER: "website_app" }),
      /does not target the approved test database/,
    );
  });

  it("requires explicit connection details and never falls back to production SQL settings", () => {
    assert.throws(
      () => commerceTestSqlConnectionConfig({
        SQL_SERVER: "production-host",
        SQL_PORT: "1433",
        SQL_DATABASE: "AD_STYLE_WEBSITE",
      }),
      /does not target the approved test database/,
    );
  });

  it("rejects the configured website SQL endpoint", () => {
    assert.throws(
      () => commerceTestSqlConnectionConfig({
        ...validConfig,
        WEB_SQL_SERVER: "127.0.0.1",
        WEB_SQL_PORT: "14331",
      }),
      /must be isolated from the configured website SQL endpoint/,
    );
  });

  it("rejects non-loopback SQL hosts", () => {
    assert.throws(
      () => commerceTestSqlConnectionConfig({ ...validConfig, COMMERCE_TEST_SQL_SERVER: "100.99.201.49" }),
      /must use the dedicated loopback-only test instance/,
    );
  });

  it("builds a TLS-enabled single-connection config without connecting", () => {
    const config = commerceTestSqlConnectionConfig(validConfig);
    assert.equal(config.database, "AD_STYLE_COMMERCE_TEST");
    assert.equal(config.user, "adstyle_commerce_test_operator");
    assert.equal(config.options.encrypt, true);
    assert.equal(config.options.trustServerCertificate, false);
    assert.equal(config.pool.max, 1);
    assert.equal(config.password, validConfig.COMMERCE_TEST_SQL_PASSWORD);
  });
});
