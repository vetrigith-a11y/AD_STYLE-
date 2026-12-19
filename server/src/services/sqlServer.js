import sql from "mssql";
import { sqlConfigured, sqlConnectionConfig, sqlEnv } from "../config/sql.js";
import { assertTestSqlIdentity, isTestRuntime } from "../utils/testSqlIdentity.js";

/*
 * Read-only access to the Sigma billing database (AD_STYLES2026).
 *
 * Two independent safety layers:
 *  1. assertReadOnlySql() accepts only a single SELECT / WITH … SELECT statement and refuses anything
 *     that can change data or call code (INSERT, UPDATE, DELETE, MERGE, EXEC, DDL, SELECT … INTO, …).
 *  2. Every query runs inside a transaction that is always rolled back, so nothing can be committed.
 * The SQL login itself should also be read-only (db_datareader); checkLoginPrivileges() reports it.
 *
 * Nothing in this module writes stock. Stock writes are deliberately not implemented until Sigma's
 * stock mechanism has been verified and approved (see docs/SQL-SERVER-INTEGRATION.md).
 */

const FORBIDDEN = /\b(insert|update|delete|merge|truncate|drop|alter|create|exec|execute|grant|revoke|deny|backup|restore|dbcc|bulk|openrowset|opendatasource|openquery|shutdown|kill|waitfor|xp_\w+|sp_\w+)\b|\binto\b/i;

/** Strips string literals and comments so keywords inside them don't count. */
function stripLiteralsAndComments(text) {
  return text
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

export function assertReadOnlySql(text) {
  const body = stripLiteralsAndComments(String(text)).trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(body)) throw new Error("Only SELECT queries are allowed against the Sigma database.");
  if (body.includes(";")) throw new Error("Only a single statement is allowed.");
  const hit = body.match(FORBIDDEN);
  if (hit) throw new Error(`Refused: "${hit[0]}" is not allowed in a read-only query.`);
}

let poolPromise = null;

function assertTestSqlTarget() {
  if (!isTestRuntime()) return;
  const validPort = Number.isInteger(sqlEnv.port) && sqlEnv.port > 0 && sqlEnv.port <= 65535;
  if (
    process.env.SIGMA_SQL_INTEGRATION !== "1"
    || process.env.SIGMA_SQL_DISPOSABLE !== "YES"
    || sqlEnv.server !== "127.0.0.1"
    || sqlEnv.database !== "AD_STYLES2026_TEST"
    || !validPort
    || sqlEnv.instanceName
  ) {
    const error = new Error("Sigma SQL integration is disabled unless it targets the approved loopback test database.");
    error.code = "SQL_TEST_TARGET_REFUSED";
    throw error;
  }
}

export function getPool() {
  assertTestSqlTarget();
  if (!sqlConfigured()) {
    const error = new Error("SQL Server is not configured. Set SQL_SERVER, SQL_USER and SQL_PASSWORD in server/.env.");
    error.code = "SQL_NOT_CONFIGURED";
    throw error;
  }
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(sqlConnectionConfig());
    pool.on("error", (error) => console.error("SQL Server pool error:", error.message));
    poolPromise = pool.connect()
      .then(async (connected) => {
        try {
          await assertTestSqlIdentity(connected, "AD_STYLES2026_TEST");
          return connected;
        } catch (error) {
          await connected.close().catch(() => {});
          throw error;
        }
      })
      .catch((error) => {
        poolPromise = null; // allow a retry on the next call
        throw error;
      });
  }
  return poolPromise;
}

/**
 * Runs one parameterised read-only query. `params` maps names to values, or to { type, value }
 * where type is an mssql type (e.g. sql.NVarChar). Reference them as @name in the SQL text.
 */
export async function readQuery(text, params = {}) {
  assertReadOnlySql(text);
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    const request = new sql.Request(transaction);
    for (const [name, param] of Object.entries(params)) {
      if (param && typeof param === "object" && "type" in param) request.input(name, param.type, param.value);
      else request.input(name, param);
    }
    const result = await request.query(text);
    return result.recordsets.length > 1 ? result.recordsets : result.recordset;
  } finally {
    await transaction.rollback().catch(() => {});
  }
}

/** What the connected login is allowed to do: used to warn when it is not read-only. */
export async function checkLoginPrivileges() {
  const [row] = await readQuery(`
    SELECT SUSER_SNAME() AS login, USER_NAME() AS dbUser, DB_NAME() AS db,
           IS_SRVROLEMEMBER('sysadmin') AS sysadmin,
           IS_ROLEMEMBER('db_owner') AS dbOwner,
           IS_ROLEMEMBER('db_datawriter') AS dataWriter,
           IS_ROLEMEMBER('db_ddladmin') AS ddlAdmin,
           IS_ROLEMEMBER('db_datareader') AS dataReader,
           HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'INSERT') AS canInsert,
           HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'UPDATE') AS canUpdate,
           HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'DELETE') AS canDelete,
           HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'EXECUTE') AS canExecute`);
  const writes = Boolean(row.sysadmin || row.dbOwner || row.dataWriter || row.ddlAdmin || row.canInsert || row.canUpdate || row.canDelete);
  return { ...row, readOnly: !writes };
}

export async function closePool() {
  if (!poolPromise) return;
  const pool = await poolPromise.catch(() => null);
  poolPromise = null;
  if (pool) await pool.close();
}

export const sqlTarget = () => `${sqlEnv.server}${sqlEnv.port ? `:${sqlEnv.port}` : sqlEnv.instanceName ? `\\${sqlEnv.instanceName}` : ""}/${sqlEnv.database}`;
export { sql };
