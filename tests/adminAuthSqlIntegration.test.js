import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import sql from "mssql";
import { it } from "node:test";
import { adminAuthSqlConnectionConfig } from "../server/src/config/adminAuthSql.js";

const enabled = process.env.ADMIN_AUTH_SQL_INTEGRATION === "1";
const isolatedTest = enabled ? it : it.skip;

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
}

isolatedTest("integrates the SQL repository using synthetic accounts in an empty disposable database", async () => {
  const { adminAuthRepository, closeAdminAuthPool } = await import("../server/src/services/adminAuthRepository.js");
  const syntheticIds = [];
  try {
    assert.equal(await adminAuthRepository.countUsers(), 0, "refusing to test against a database containing accounts");
    const suffix = randomUUID().replace(/-/g, "");
    const owner = await adminAuthRepository.createUser({
      name: "Synthetic SQL Owner",
      username: `sql-owner-${suffix.slice(0, 16)}`,
      email: `sql-owner-${suffix}@example.test`,
      passwordHash: await bcrypt.hash(`synthetic-owner-${suffix}`, 12),
      role: "owner",
    });
    syntheticIds.push(owner._id);
    assert.equal(Object.hasOwn(owner.toSafeJSON(), "passwordHash"), false);
    const manager = await adminAuthRepository.createUser({
      name: "Synthetic SQL Manager",
      username: `sql-manager-${suffix.slice(0, 14)}`,
      email: `sql-manager-${suffix}@example.test`,
      passwordHash: await bcrypt.hash(`synthetic-manager-${suffix}`, 12),
      role: "manager",
    });
    syntheticIds.push(manager._id);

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
      if (syntheticIds.length) {
        const cleanupPool = new sql.ConnectionPool(adminAuthSqlConnectionConfig());
        try {
          await cleanupPool.connect();
          const request = cleanupPool.request();
          syntheticIds.forEach((id, index) => request.input(`id${index}`, sql.Char(24), id));
          await request.query(`DELETE FROM dbo.AdminUsers WHERE Id IN (${syntheticIds.map((_, index) => `@id${index}`).join(", ")})`);
        } finally {
          await cleanupPool.close();
        }
        assert.equal(await adminAuthRepository.countUsers(), 0, "synthetic SQL accounts must be rolled back after the test");
      }
    } finally {
      await closeAdminAuthPool();
    }
  }
});
