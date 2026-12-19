import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import sql from "mssql";
import { it } from "node:test";
import { adminAuthSqlConnectionConfig } from "../server/src/config/adminAuthSql.js";
import { assertTestSqlIdentity } from "../server/src/utils/testSqlIdentity.js";

const enabled = process.env.ADMIN_AUTH_SQL_INTEGRATION === "1";
const isolatedTest = enabled ? it : it.skip;
const cleanupUser = process.env.ADMIN_AUTH_TEST_CLEANUP_USER?.trim();
const cleanupPassword = process.env.ADMIN_AUTH_TEST_CLEANUP_PASSWORD;
const syntheticPrefix = "sqltest-";

if (enabled) {
  const server = (process.env.ADMIN_AUTH_SQL_SERVER || "").toLowerCase();
  const database = process.env.ADMIN_AUTH_SQL_DATABASE;
  const port = Number(process.env.ADMIN_AUTH_SQL_PORT);
  const confirmedDisposable = process.env.ADMIN_AUTH_SQL_DISPOSABLE === "YES";
  if (server !== "127.0.0.1"
      || database !== "AD_STYLE_ADMIN_AUTH"
      || !Number.isInteger(port)
      || port < 1
      || port > 65535
      || process.env.ADMIN_AUTH_SQL_USER !== "adstyle_admin_auth_app"
      || !confirmedDisposable) {
    throw new Error("SQL integration tests require the approved loopback instance, dedicated database and test login.");
  }
  if (!cleanupUser || !cleanupPassword
      || cleanupUser.toLowerCase() === process.env.ADMIN_AUTH_SQL_USER?.trim().toLowerCase()) {
    throw new Error("SQL integration tests require a separate cleanup login; the application login must never delete accounts.");
  }
}

async function cleanupSyntheticUsers(pool, accounts) {
  const request = pool.request();
  let predicate;
  if (accounts) {
    request.input("ownerUsername", sql.NVarChar(40), accounts.ownerUsername);
    request.input("managerUsername", sql.NVarChar(40), accounts.managerUsername);
    request.input("ownerEmail", sql.NVarChar(160), accounts.ownerEmail);
    request.input("managerEmail", sql.NVarChar(160), accounts.managerEmail);
    predicate = "Username IN (@ownerUsername, @managerUsername) OR Email IN (@ownerEmail, @managerEmail)";
  } else {
    request.input("usernamePattern", sql.NVarChar(40), `${syntheticPrefix}%`);
    request.input("emailPattern", sql.NVarChar(160), `${syntheticPrefix}%@example.test`);
    predicate = "Username LIKE @usernamePattern OR Email LIKE @emailPattern";
  }
  await request.query(`DELETE FROM dbo.AdminUsers WHERE ${predicate}`);

  const verify = pool.request();
  if (accounts) {
    verify.input("ownerUsername", sql.NVarChar(40), accounts.ownerUsername);
    verify.input("managerUsername", sql.NVarChar(40), accounts.managerUsername);
    verify.input("ownerEmail", sql.NVarChar(160), accounts.ownerEmail);
    verify.input("managerEmail", sql.NVarChar(160), accounts.managerEmail);
    predicate = "Username IN (@ownerUsername, @managerUsername) OR Email IN (@ownerEmail, @managerEmail)";
  } else {
    verify.input("usernamePattern", sql.NVarChar(40), `${syntheticPrefix}%`);
    verify.input("emailPattern", sql.NVarChar(160), `${syntheticPrefix}%@example.test`);
    predicate = "Username LIKE @usernamePattern OR Email LIKE @emailPattern";
  }
  const result = await verify.query(`SELECT COUNT_BIG(*) AS remaining FROM dbo.AdminUsers WHERE ${predicate}`);
  assert.equal(Number(result.recordset?.[0]?.remaining), 0, "synthetic SQL accounts must be removed");
}

isolatedTest("integrates the SQL repository using synthetic accounts in an empty disposable database", async () => {
  const { adminAuthRepository, closeAdminAuthPool } = await import("../server/src/services/adminAuthRepository.js");
  const suffix = randomUUID().replace(/-/g, "").slice(0, 16);
  const accounts = {
    ownerUsername: `${syntheticPrefix}owner-${suffix}`,
    managerUsername: `${syntheticPrefix}manager-${suffix}`,
    ownerEmail: `${syntheticPrefix}owner-${suffix}@example.test`,
    managerEmail: `${syntheticPrefix}manager-${suffix}@example.test`,
  };
  const appConfig = adminAuthSqlConnectionConfig();
  const cleanupPool = new sql.ConnectionPool({
    ...appConfig,
    user: cleanupUser,
    password: cleanupPassword,
    options: { ...appConfig.options, appName: "AD STYLE admin-auth test cleanup" },
  });
  let cleanupConnected = false;
  let cleanupSafe = false;
  let appPermissionPool;
  try {
    await cleanupPool.connect();
    cleanupConnected = true;
    await assertTestSqlIdentity(cleanupPool, "AD_STYLE_ADMIN_AUTH");
    const cleanupPermissions = await cleanupPool.request().query(`
      SELECT
        IS_SRVROLEMEMBER(N'sysadmin') AS isSysadmin,
        IS_ROLEMEMBER(N'db_owner') AS isDbOwner,
        IS_ROLEMEMBER(N'db_datareader') AS isDbDataReader,
        IS_ROLEMEMBER(N'db_datawriter') AS isDbDataWriter,
        HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'SELECT') AS canSelect,
        HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'DELETE') AS canDelete,
        HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'INSERT') AS canInsert,
        HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'UPDATE') AS canUpdate,
        HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'CONTROL') AS hasControl
    `);
    assert.equal(cleanupPermissions.recordset?.[0]?.isSysadmin, 0, "cleanup login must not be a server administrator");
    assert.equal(cleanupPermissions.recordset?.[0]?.isDbOwner, 0, "cleanup login must not be a database owner");
    assert.equal(cleanupPermissions.recordset?.[0]?.isDbDataReader, 0, "cleanup login must not read the entire database");
    assert.equal(cleanupPermissions.recordset?.[0]?.isDbDataWriter, 0, "cleanup login must not write the entire database");
    assert.equal(cleanupPermissions.recordset?.[0]?.canSelect, 1, "cleanup login must be able to verify removed rows");
    assert.equal(cleanupPermissions.recordset?.[0]?.canDelete, 1, "cleanup login must be able to delete synthetic rows");
    assert.equal(cleanupPermissions.recordset?.[0]?.canInsert, 0, "cleanup login must not create accounts");
    assert.equal(cleanupPermissions.recordset?.[0]?.canUpdate, 0, "cleanup login must not update accounts");
    assert.equal(cleanupPermissions.recordset?.[0]?.hasControl, 0, "cleanup login must not control the account table");
    cleanupSafe = true;

    appPermissionPool = new sql.ConnectionPool(appConfig);
    await appPermissionPool.connect();
    await assertTestSqlIdentity(appPermissionPool, "AD_STYLE_ADMIN_AUTH");
    const appPermissions = await appPermissionPool.request().query(`
      SELECT HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'DELETE') AS canDelete
    `);
    assert.equal(appPermissions.recordset?.[0]?.canDelete, 0, "application login must not be able to delete accounts");
    await appPermissionPool.close();
    appPermissionPool = undefined;

    await cleanupSyntheticUsers(cleanupPool);
    assert.equal(await adminAuthRepository.countUsers(), 0, "refusing to test against a database containing accounts");
    const owner = await adminAuthRepository.createUser({
      name: "Synthetic SQL Owner",
      username: accounts.ownerUsername,
      email: accounts.ownerEmail,
      passwordHash: await bcrypt.hash(`synthetic-owner-${suffix}`, 12),
      role: "owner",
    });
    assert.equal(Object.hasOwn(owner.toSafeJSON(), "passwordHash"), false);
    const manager = await adminAuthRepository.createUser({
      name: "Synthetic SQL Manager",
      username: accounts.managerUsername,
      email: accounts.managerEmail,
      passwordHash: await bcrypt.hash(`synthetic-manager-${suffix}`, 12),
      role: "manager",
    });

    assert.equal((await adminAuthRepository.findByLogin(` ${owner.username.toUpperCase()} `))._id, owner._id);
    assert.equal(owner.permissions.includes("users:manage"), true);
    assert.equal(manager.permissions.includes("catalog:write"), true);

    await assert.rejects(adminAuthRepository.createUser({
      name: "Synthetic Collision",
      username: owner.email.toUpperCase(),
      email: `collision-${suffix}@example.test`,
      passwordHash: await bcrypt.hash(`synthetic-collision-${suffix}`, 12),
      role: "staff",
    }), (error) => error.status === 409);

    const protectedOwner = await adminAuthRepository.updateAccess({
      id: owner._id,
      actorId: manager._id,
      role: "manager",
    });
    assert.equal(protectedOwner.error, "lastOwner");

    await adminAuthRepository.updateAccess({ id: manager._id, actorId: owner._id, active: false });
    assert.equal((await adminAuthRepository.findById(manager._id)).active, false);
    await adminAuthRepository.updateAccess({ id: manager._id, actorId: owner._id, active: true });
    await adminAuthRepository.updateAccess({ id: manager._id, actorId: owner._id, role: "staff" });
    const staff = await adminAuthRepository.findById(manager._id);
    assert.equal(staff.permissions.includes("catalog:write"), false);
    assert.equal(staff.permissions.includes("orders:write"), true);

    for (let attempt = 0; attempt < 5; attempt += 1) await adminAuthRepository.recordFailedLogin(manager._id);
    const locked = await adminAuthRepository.findById(manager._id);
    assert.equal(locked.failedLogins, 0);
    assert.ok(locked.lockUntil > new Date());
    const reset = await adminAuthRepository.resetPassword(manager._id, await bcrypt.hash(`synthetic-reset-${suffix}`, 12));
    assert.equal(reset.failedLogins, 0);
    assert.equal(reset.lockUntil, undefined);
    assert.equal(await adminAuthRepository.recordSuccessfulLogin(manager._id), true);
    assert.equal(await adminAuthRepository.revokeSessions(manager._id, reset.tokenVersion), true);
    const revoked = await adminAuthRepository.findById(manager._id);
    assert.equal(revoked.tokenVersion, reset.tokenVersion + 1);
    assert.equal(await adminAuthRepository.revokeSessions(manager._id, reset.tokenVersion), false);
  } finally {
    try {
    if (cleanupConnected && cleanupSafe) await cleanupSyntheticUsers(cleanupPool, accounts);
    } finally {
    try {
      if (appPermissionPool) await appPermissionPool.close();
    } finally {
      try {
        if (cleanupConnected) await cleanupPool.close();
      } finally {
        await closeAdminAuthPool();
      }
    }
    }
  }
});
