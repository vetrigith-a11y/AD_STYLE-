import os from "node:os";

const EXPECTED_TEST_INSTANCE = "ADSTYLE_COMMERCE_TEST";

export function isTestRuntime() {
  return process.env.NODE_ENV === "test"
    || process.env.AD_STYLE_TEST_MODE === "1"
    || Boolean(process.env.NODE_TEST_CONTEXT);
}

export async function assertTestSqlIdentity(pool, expectedDatabase) {
  if (!isTestRuntime()) return;

  const result = await pool.request().query(`
    SELECT DB_NAME() AS databaseName,
           CONVERT(nvarchar(128), SERVERPROPERTY('MachineName')) AS machineName,
           CONVERT(nvarchar(128), SERVERPROPERTY('InstanceName')) AS instanceName
  `);
  const row = result.recordset?.[0];
  const expectedMachine = (process.env.COMPUTERNAME || os.hostname()).toLowerCase();
  if (
    !row
    || row.databaseName !== expectedDatabase
    || String(row.machineName || "").toLowerCase() !== expectedMachine
    || String(row.instanceName || "").toUpperCase() !== EXPECTED_TEST_INSTANCE
  ) {
    throw new Error("SQL test database identity check failed; refusing to run the integration test.");
  }
}
