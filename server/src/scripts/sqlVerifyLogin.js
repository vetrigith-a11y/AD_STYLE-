/*
 * Final read-only verification of the AD STYLE SQL login, run AS that login (adstyle_web_ro)
 * with the credentials in server/.env.
 *
 *   npm run sql:verify            (from the project root)
 *
 * Makes ONE connection. Every query is a single SELECT sent through readQuery(), which refuses
 * anything else and rolls back each query's transaction. Nothing is written, granted or changed.
 * The password is never printed. Exit code 0 only if every check passes.
 */
import { closePool, getPool, readQuery, sqlTarget } from "../services/sqlServer.js";
import { sqlEnv } from "../config/sql.js";

const APPROVED = [
  "Master_Inventory_Product", "Master_Inventory_Product_Qty", "Trans_Inventory_Finance",
  "Trans_Inventory_SOM", "Online_Sales", "Online_SalesOrder", "Online_Product",
];
const APPROVED_QUALIFIED = APPROVED.map((name) => `[dbo].[${name}]`);
const results = [];
const check = (group, name, pass, detail) => results.push({ group, name, pass: Boolean(pass), detail: String(detail ?? "") });
const list = (items) => (items.length ? items.join(", ") : "(none)");

async function main() {
  console.info(`Connecting to ${sqlTarget()} as ${sqlEnv.user || "(SQL_USER not set)"} (read-only)…`);

  /* ---------- 1. One real connection ---------- */
  try {
    await getPool();
    check("1. Connection", "Signs in as adstyle_web_ro with the password from server/.env", true, "connected");
  } catch (error) {
    check("1. Connection", "Signs in as adstyle_web_ro with the password from server/.env", false, `${error.code || ""} ${error.message}`.trim());
    return; // nothing else can be checked
  }

  /* ---------- 2. Login and user ---------- */
  const [who] = await readQuery(`
    SELECT SUSER_SNAME() AS login_name, USER_NAME() AS user_name, DB_NAME() AS db_name,
           (SELECT type_desc FROM sys.server_principals WHERE sid = SUSER_SID()) AS login_type,
           (SELECT is_disabled FROM sys.server_principals WHERE sid = SUSER_SID()) AS is_disabled,
           CAST(LOGINPROPERTY(SUSER_SNAME(), 'IsLocked') AS int) AS is_locked,
           (SELECT type_desc FROM sys.database_principals WHERE principal_id = USER_ID()) AS user_type,
           (SELECT default_schema_name FROM sys.database_principals WHERE principal_id = USER_ID()) AS default_schema,
           CASE WHEN (SELECT sid FROM sys.database_principals WHERE principal_id = USER_ID()) = SUSER_SID() THEN 1 ELSE 0 END AS sid_matches,
           CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(30)) AS version`);
  check("2. Login", "Connected login is adstyle_web_ro", who.login_name === "adstyle_web_ro", who.login_name);
  check("2. Login", "SQL authentication login (SQL_LOGIN)", who.login_type === "SQL_LOGIN", who.login_type);
  check("2. Login", "Enabled", who.is_disabled === false || who.is_disabled === 0, who.is_disabled ? "DISABLED" : "enabled");
  check("2. Login", "Not locked", who.is_locked !== 1, who.is_locked === null ? "not reported (no visibility); signing in proves it is not locked" : who.is_locked ? "LOCKED" : "unlocked");
  check("2. Login", "Database is AD_STYLES2026", who.db_name === "AD_STYLES2026", who.db_name);
  check("2. Login", "Database user is adstyle_web_ro (SQL_USER, default schema dbo)",
    who.user_name === "adstyle_web_ro" && who.user_type === "SQL_USER" && who.default_schema === "dbo",
    `${who.user_name}, ${who.user_type}, default schema ${who.default_schema}`);
  check("2. Login", "Database user SID matches the login SID", who.sid_matches === 1, who.sid_matches === 1 ? "match" : "MISMATCH");

  /* ---------- Coverage: can the login see every object it is being checked against? ---------- */
  const dbPerms = (await readQuery(`SELECT permission_name FROM fn_my_permissions(NULL, 'DATABASE') ORDER BY permission_name`)).map((r) => r.permission_name);
  check("Coverage", "VIEW DEFINITION held, so every object is visible to the per-object checks",
    dbPerms.includes("VIEW DEFINITION"), dbPerms.includes("VIEW DEFINITION") ? "yes" : "NO: object checks below may be incomplete");

  /* ---------- 3 & 4. Effective permissions on every user object ---------- */
  const objects = await readQuery(`
    SELECT QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name) AS qname, o.type,
           CASE WHEN o.type IN ('U', 'V', 'IF', 'TF', 'FT') THEN HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'SELECT') END AS can_select,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'INSERT') END AS can_insert,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'UPDATE') END AS can_update,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'DELETE') END AS can_delete,
           HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'ALTER') AS can_alter,
           HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'CONTROL') AS can_control,
           HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'TAKE OWNERSHIP') AS can_take_ownership,
           CASE WHEN o.type IN ('P', 'FN', 'X', 'PC', 'FS') THEN HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name), 'OBJECT', 'EXECUTE') END AS can_execute
    FROM sys.objects o
    WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'X', 'PC', 'FS', 'FT')`);

  const approvedFound = objects.filter((o) => o.type.trim() === "U" && APPROVED_QUALIFIED.includes(o.qname));
  const missingApproved = APPROVED_QUALIFIED.filter((q) => !approvedFound.some((o) => o.qname === q));
  const approvedWithoutSelect = approvedFound.filter((o) => o.can_select !== 1).map((o) => o.qname);
  check("3. SELECT", "All 7 approved tables exist in dbo", missingApproved.length === 0, missingApproved.length ? `missing: ${list(missingApproved)}` : "7 of 7");
  check("3. SELECT", "SELECT allowed on all 7 approved tables", approvedWithoutSelect.length === 0 && approvedFound.length === 7,
    approvedWithoutSelect.length ? `no SELECT on: ${list(approvedWithoutSelect)}` : `${approvedFound.length} of 7`);

  const otherSelect = objects.filter((o) => o.can_select === 1 && !APPROVED_QUALIFIED.includes(o.qname)).map((o) => o.qname);
  check("3. SELECT", "No SELECT on any other user table, view or function", otherSelect.length === 0, list(otherSelect));

  const writable = objects.filter((o) => [o.can_insert, o.can_update, o.can_delete].includes(1)).map((o) => o.qname);
  check("4. Blocked", "No INSERT / UPDATE / DELETE on any table or view", writable.length === 0, list(writable));
  const alterable = objects.filter((o) => [o.can_alter, o.can_control].includes(1)).map((o) => o.qname);
  check("4. Blocked", "No ALTER / CONTROL on any object (TRUNCATE and DROP need these)", alterable.length === 0, list(alterable));
  const ownable = objects.filter((o) => o.can_take_ownership === 1).map((o) => o.qname);
  check("4. Blocked", "No TAKE OWNERSHIP on any object", ownable.length === 0, list(ownable));
  const executable = objects.filter((o) => o.can_execute === 1).map((o) => `${o.qname} (${o.type.trim()})`);
  const procCount = objects.filter((o) => ["P", "FN", "X", "PC", "FS"].includes(o.type.trim())).length;
  check("4. Blocked", `No EXECUTE on any Sigma/user procedure or function (${procCount} checked)`, executable.length === 0, list(executable));

  const schemaExec = (await readQuery(`
    SELECT s.name FROM sys.schemas s
    WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA') AND HAS_PERMS_BY_NAME(QUOTENAME(s.name), 'SCHEMA', 'EXECUTE') = 1`)).map((r) => r.name);
  check("4. Blocked", "No EXECUTE on any user schema (covers procedures added later)", schemaExec.length === 0, list(schemaExec));

  const dbLevel = await readQuery(`
    SELECT d.perm FROM (VALUES (N'INSERT'), (N'UPDATE'), (N'DELETE'), (N'EXECUTE'), (N'ALTER'), (N'CONTROL'), (N'TAKE OWNERSHIP'),
                               (N'CREATE TABLE'), (N'CREATE VIEW'), (N'CREATE PROCEDURE'), (N'CREATE FUNCTION'), (N'CREATE SCHEMA'),
                               (N'ALTER ANY USER'), (N'ALTER ANY ROLE'), (N'ALTER ANY SCHEMA'), (N'ALTER ANY APPLICATION ROLE'),
                               (N'BACKUP DATABASE'), (N'BACKUP LOG')) d(perm)
    WHERE HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', d.perm) = 1`);
  check("4. Blocked", "No database-level write, schema, permission or ownership rights", dbLevel.length === 0, list(dbLevel.map((r) => r.perm)));

  const [roles] = await readQuery(`
    SELECT IS_ROLEMEMBER('db_owner') AS db_owner, IS_ROLEMEMBER('db_datawriter') AS db_datawriter, IS_ROLEMEMBER('db_ddladmin') AS db_ddladmin,
           IS_ROLEMEMBER('db_securityadmin') AS db_securityadmin, IS_ROLEMEMBER('db_accessadmin') AS db_accessadmin,
           IS_ROLEMEMBER('db_backupoperator') AS db_backupoperator, IS_ROLEMEMBER('db_datareader') AS db_datareader,
           IS_SRVROLEMEMBER('sysadmin') AS sysadmin, IS_SRVROLEMEMBER('securityadmin') AS securityadmin,
           IS_SRVROLEMEMBER('serveradmin') AS serveradmin, IS_SRVROLEMEMBER('setupadmin') AS setupadmin,
           IS_SRVROLEMEMBER('processadmin') AS processadmin, IS_SRVROLEMEMBER('diskadmin') AS diskadmin,
           IS_SRVROLEMEMBER('dbcreator') AS dbcreator, IS_SRVROLEMEMBER('bulkadmin') AS bulkadmin`);
  const dbRoles = ["db_owner", "db_datawriter", "db_ddladmin", "db_securityadmin", "db_accessadmin", "db_backupoperator", "db_datareader"].filter((r) => roles[r] === 1);
  const srvRoles = ["sysadmin", "securityadmin", "serveradmin", "setupadmin", "processadmin", "diskadmin", "dbcreator", "bulkadmin"].filter((r) => roles[r] === 1);
  check("4. Blocked", "Not in any fixed database role", dbRoles.length === 0, list(dbRoles));
  check("4. Blocked", "Not in any server role", srvRoles.length === 0, list(srvRoles));

  const serverPerms = (await readQuery(`SELECT permission_name FROM fn_my_permissions(NULL, 'SERVER') ORDER BY permission_name`)).map((r) => r.permission_name);
  const extraServer = serverPerms.filter((p) => !["CONNECT SQL", "VIEW ANY DATABASE"].includes(p));
  check("4. Blocked", "No server administration permissions (only CONNECT SQL, VIEW ANY DATABASE)", extraServer.length === 0, list(extraServer));

  /* ---------- 5. Parameterised SELECT via sys.sp_executesql ---------- */
  // readQuery sends parameterised SQL as an RPC to sys.sp_executesql (the website's path).
  try {
    const [row] = await readQuery(`SELECT COUNT_BIG(*) AS n FROM dbo.Master_Inventory_Product WHERE 1 = @one`, { one: 1 });
    check("5. Queries", "Parameterised SELECT through sys.sp_executesql works", true, `returned a row count (${row.n} products)`);
  } catch (error) {
    check("5. Queries", "Parameterised SELECT through sys.sp_executesql works", false, error.message);
  }
  check("Info", "Server version", true, who.version);
}

main()
  .catch((error) => check("Run", "Verification completed without errors", false, error.message))
  .finally(async () => {
    await closePool();
    const width = Math.max(...results.map((r) => r.name.length), 10);
    console.log("");
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.group.padEnd(14)} ${r.name.padEnd(width)}  ${r.detail}`);
    const failed = results.filter((r) => !r.pass);
    console.log("");
    console.log(failed.length ? `RESULT: FAIL (${failed.length} check(s) failed). Nothing was changed; review the FAIL lines.` : `RESULT: ALL ${results.length} CHECKS PASSED.`);
    process.exitCode = failed.length ? 1 : 0;
  });
