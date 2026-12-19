import assert from "node:assert/strict";
import os from "node:os";
import { it } from "node:test";
import { assertTestSqlIdentity } from "../server/src/utils/testSqlIdentity.js";

it("does not load application secrets from server/.env in test mode", async () => {
  const { env } = await import("../server/src/config/env.js");
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.AD_STYLE_TEST_MODE, "1");
  assert.equal(env.mongoUri, "");
  assert.equal(env.jwtSecret, "");
});

it("refuses Sigma and website SQL pools without explicit disposable loopback targets", async () => {
  const sigma = await import("../server/src/services/sqlServer.js");
  const website = await import("../server/src/services/webDb.js");
  if (process.env.SIGMA_SQL_INTEGRATION !== "1") {
    await assert.rejects(async () => sigma.getPool(), (error) => error.code === "SQL_TEST_TARGET_REFUSED");
  }
  if (process.env.WEBSITE_SQL_INTEGRATION !== "1") {
    await assert.rejects(async () => website.getWebPool(), (error) => error.code === "WEB_SQL_NOT_CONFIGURED");
  }
});

it("accepts only the expected local test SQL database identity", async () => {
  const identity = {
    databaseName: "AD_STYLE_COMMERCE_TEST",
    machineName: process.env.COMPUTERNAME || os.hostname(),
    instanceName: "ADSTYLE_COMMERCE_TEST",
  };
  const pool = { request: () => ({ query: async () => ({ recordset: [identity] }) }) };
  await assertTestSqlIdentity(pool, "AD_STYLE_COMMERCE_TEST");
  await assert.rejects(assertTestSqlIdentity(pool, "AD_STYLE_ADMIN_AUTH"), /identity check failed/);
  await assert.rejects(
    assertTestSqlIdentity({ request: () => ({ query: async () => ({ recordset: [{ ...identity, instanceName: "SQLEXPRESS" }] }) }) }, "AD_STYLE_COMMERCE_TEST"),
    /identity check failed/,
  );
});
