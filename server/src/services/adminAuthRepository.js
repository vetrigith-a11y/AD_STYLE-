import { randomBytes } from "node:crypto";
import sql from "mssql";
import {
  adminAuthSqlConfigured,
  adminAuthSqlConnectionConfig,
  adminAuthSqlEnv,
  isApprovedAdminAuthTestPair,
} from "../config/adminAuthSql.js";
import { HttpError } from "../utils/http.js";
import { assertTestSqlIdentity, isTestRuntime } from "../utils/testSqlIdentity.js";

const AUTH_UNAVAILABLE = "Admin authentication storage is unavailable.";
const MAX_FAILED_LOGINS = 5;

const USER_COLUMNS = `
  Id, Name, Username, Email, PasswordHash, Role, Active, Avatar, TokenVersion,
  NewOrderNotifications, LowStockNotifications, ReviewNotifications,
  LastLoginAt, FailedLogins, LockUntil, CreatedAt, UpdatedAt`;
const USER_PUBLIC_COLUMNS = `
  Id, Name, Username, Email, Role, Active, Avatar, TokenVersion,
  NewOrderNotifications, LowStockNotifications, ReviewNotifications,
  LastLoginAt, FailedLogins, LockUntil, CreatedAt, UpdatedAt`;

let poolPromise;

const normalizeIdentifier = (value) => String(value || "").trim().toLowerCase();

function unavailable(error) {
  console.error("Admin authentication SQL operation failed.", {
    code: error?.code || "sql_error",
    number: Number.isInteger(error?.number) ? error.number : undefined,
  });
  return new HttpError(503, AUTH_UNAVAILABLE);
}

async function getPool() {
  if (!adminAuthSqlConfigured()) {
    throw new HttpError(503, "Admin authentication SQL is not configured for the dedicated database.");
  }
  if (isTestRuntime()) {
    const port = Number(process.env.ADMIN_AUTH_SQL_PORT);
    if (
      process.env.ADMIN_AUTH_SQL_INTEGRATION !== "1"
      || process.env.ADMIN_AUTH_SQL_DISPOSABLE !== "YES"
      || process.env.ADMIN_AUTH_SQL_SERVER !== "127.0.0.1"
      || !isApprovedAdminAuthTestPair(process.env.ADMIN_AUTH_SQL_DATABASE, process.env.ADMIN_AUTH_SQL_USER)
      || !Number.isInteger(port)
      || port < 1
      || port > 65535
      || process.env.ADMIN_AUTH_SQL_INSTANCE
    ) {
      throw new HttpError(503, "Admin authentication SQL integration requires its approved local test database.");
    }
  }
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(adminAuthSqlConnectionConfig());
    pool.on("error", (error) => {
      console.error("Admin authentication SQL pool error.", {
        code: error?.code || "sql_error",
        number: Number.isInteger(error?.number) ? error.number : undefined,
      });
    });
    poolPromise = pool.connect()
      .then(async (connected) => {
        try {
          await assertTestSqlIdentity(connected, adminAuthSqlEnv.database);
          return connected;
        } catch (error) {
          await connected.close().catch(() => {});
          throw error;
        }
      })
      .catch((error) => {
        poolPromise = undefined;
        throw unavailable(error);
      });
  }
  return poolPromise;
}

async function query(statement, inputs = {}, transaction) {
  const target = transaction || await getPool();
  const request = new sql.Request(target);
  for (const [name, [type, value]] of Object.entries(inputs)) request.input(name, type, value);
  try {
    return await request.query(statement);
  } catch (error) {
    if ([2601, 2627].includes(error?.number)) throw new HttpError(409, "That username or email is already in use.");
    throw unavailable(error);
  }
}

async function inTransaction(action) {
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const result = await action(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback().catch((rollbackError) => {
      console.error("Admin authentication SQL transaction rollback failed.", {
        code: rollbackError?.code || "sql_error",
        number: Number.isInteger(rollbackError?.number) ? rollbackError.number : undefined,
      });
    });
    if (error instanceof HttpError) throw error;
    throw unavailable(error);
  }
}

function hydrate(row, permissions = []) {
  if (!row) return null;
  return {
    _id: row.Id,
    name: row.Name,
    username: row.Username || "",
    email: row.Email || "",
    passwordHash: row.PasswordHash,
    role: row.Role,
    active: Boolean(row.Active),
    avatar: row.Avatar || "",
    tokenVersion: row.TokenVersion,
    notificationPrefs: {
      newOrders: Boolean(row.NewOrderNotifications),
      lowStock: Boolean(row.LowStockNotifications),
      reviews: Boolean(row.ReviewNotifications),
    },
    lastLoginAt: row.LastLoginAt || undefined,
    failedLogins: row.FailedLogins,
    lockUntil: row.LockUntil || undefined,
    createdAt: row.CreatedAt,
    updatedAt: row.UpdatedAt,
    permissions,
    toSafeJSON() {
      return {
        id: String(this._id),
        name: this.name,
        username: this.username,
        email: this.email,
        role: this.role,
        active: this.active,
        avatar: this.avatar,
        notificationPrefs: this.notificationPrefs,
        lastLoginAt: this.lastLoginAt,
        createdAt: this.createdAt,
      };
    },
  };
}

async function permissionsForRole(role, transaction) {
  const result = await query(
    "SELECT PermissionKey FROM dbo.AdminRolePermissions WHERE Role = @role ORDER BY PermissionKey",
    { role: [sql.NVarChar(20), role] },
    transaction,
  );
  return result.recordset.map((row) => row.PermissionKey);
}

async function findById(id, transaction) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || ""))) return null;
  const result = await query(
    `SELECT ${USER_COLUMNS} FROM dbo.AdminUsers WHERE Id = @id`,
    { id: [sql.Char(24), id] },
    transaction,
  );
  const row = result.recordset[0];
  return row ? hydrate(row, await permissionsForRole(row.Role, transaction)) : null;
}

async function findByLogin(login) {
  const identifier = normalizeIdentifier(login);
  const result = await query(
    `SELECT TOP (2) ${USER_COLUMNS} FROM dbo.AdminUsers
     WHERE LOWER(LTRIM(RTRIM(Username))) = @login OR LOWER(LTRIM(RTRIM(Email))) = @login`,
    { login: [sql.NVarChar(160), identifier] },
  );
  if (result.recordset.length !== 1) return null;
  const row = result.recordset[0];
  return row ? hydrate(row, await permissionsForRole(row.Role)) : null;
}

async function findUsers() {
  const result = await query(
    `SELECT ${USER_PUBLIC_COLUMNS}
     FROM dbo.AdminUsers ORDER BY CreatedAt, Id`,
  );
  return Promise.all(result.recordset.map(async (row) => hydrate(row, await permissionsForRole(row.Role))));
}

async function countUsers() {
  const result = await query("SELECT COUNT_BIG(*) AS Count FROM dbo.AdminUsers");
  return Number(result.recordset[0].Count);
}

async function existsByUsername(username) {
  const identifier = normalizeIdentifier(username);
  const result = await query(
    `SELECT CASE WHEN EXISTS (
       SELECT 1 FROM dbo.AdminUsers
       WHERE LOWER(LTRIM(RTRIM(Username))) = @identifier OR LOWER(LTRIM(RTRIM(Email))) = @identifier
     ) THEN 1 ELSE 0 END AS Found`,
    { identifier: [sql.NVarChar(160), identifier] },
  );
  return Boolean(result.recordset[0].Found);
}

async function existsByEmail(email) {
  const identifier = normalizeIdentifier(email);
  const result = await query(
    `SELECT CASE WHEN EXISTS (
       SELECT 1 FROM dbo.AdminUsers
       WHERE LOWER(LTRIM(RTRIM(Username))) = @identifier OR LOWER(LTRIM(RTRIM(Email))) = @identifier
     ) THEN 1 ELSE 0 END AS Found`,
    { identifier: [sql.NVarChar(160), identifier] },
  );
  return Boolean(result.recordset[0].Found);
}

async function assertIdentifiersAvailable({ username, email, excludeId }, transaction) {
  const result = await query(
    `SELECT TOP (1) Id FROM dbo.AdminUsers WITH (UPDLOCK, HOLDLOCK)
     WHERE (
       (@username IS NOT NULL AND (LOWER(LTRIM(RTRIM(Username))) = @username OR LOWER(LTRIM(RTRIM(Email))) = @username))
       OR (@email IS NOT NULL AND (LOWER(LTRIM(RTRIM(Username))) = @email OR LOWER(LTRIM(RTRIM(Email))) = @email))
     )
     AND (@excludeId IS NULL OR Id <> @excludeId)`,
    {
      username: [sql.NVarChar(160), username],
      email: [sql.NVarChar(160), email],
      excludeId: [sql.Char(24), excludeId],
    },
    transaction,
  );
  if (result.recordset.length) throw new HttpError(409, "That username or email is already in use.");
}

async function createUser({ name, username, email, passwordHash, role }) {
  const id = randomBytes(12).toString("hex");
  const normalizedUsername = normalizeIdentifier(username) || null;
  const normalizedEmail = normalizeIdentifier(email) || null;
  await inTransaction(async (transaction) => {
    await assertIdentifiersAvailable({
      username: normalizedUsername,
      email: normalizedEmail,
      excludeId: null,
    }, transaction);
    await query(
      `INSERT INTO dbo.AdminUsers
        (Id, Name, Username, Email, PasswordHash, Role, Active, Avatar, TokenVersion,
         NewOrderNotifications, LowStockNotifications, ReviewNotifications, FailedLogins, CreatedAt, UpdatedAt)
       VALUES
        (@id, @name, @username, @email, @passwordHash, @role, 1, N'', 0, 1, 1, 1, 0,
         SYSUTCDATETIME(), SYSUTCDATETIME())`,
      {
        id: [sql.Char(24), id],
        name: [sql.NVarChar(80), name],
        username: [sql.NVarChar(40), normalizedUsername],
        email: [sql.NVarChar(160), normalizedEmail],
        passwordHash: [sql.NVarChar(255), passwordHash],
        role: [sql.NVarChar(20), role],
      },
      transaction,
    );
  });
  return findById(id);
}

async function recordFailedLogin(id) {
  await query(
    `UPDATE dbo.AdminUsers
     SET FailedLogins = CASE WHEN FailedLogins + 1 >= @maxFailed THEN 0 ELSE FailedLogins + 1 END,
         LockUntil = CASE WHEN FailedLogins + 1 >= @maxFailed
                          THEN DATEADD(minute, 15, SYSUTCDATETIME()) ELSE LockUntil END,
         UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id`,
    { id: [sql.Char(24), id], maxFailed: [sql.Int, MAX_FAILED_LOGINS] },
  );
}

async function recordSuccessfulLogin(id) {
  const result = await query(
    `UPDATE dbo.AdminUsers
     SET FailedLogins = 0, LockUntil = NULL, LastLoginAt = SYSUTCDATETIME(), UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id AND Active = 1`,
    { id: [sql.Char(24), id] },
  );
  return result.rowsAffected[0] === 1;
}

async function updateProfile(id, { name, username, email, avatar }) {
  const normalizedUsername = normalizeIdentifier(username) || null;
  const normalizedEmail = normalizeIdentifier(email) || null;
  const updated = await inTransaction(async (transaction) => {
    const current = await query(
      "SELECT Id FROM dbo.AdminUsers WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id",
      { id: [sql.Char(24), id] },
      transaction,
    );
    if (!current.recordset.length) return false;
    await assertIdentifiersAvailable({
      username: normalizedUsername,
      email: normalizedEmail,
      excludeId: id,
    }, transaction);
    await query(
      `UPDATE dbo.AdminUsers
       SET Name = @name, Username = @username, Email = @email, Avatar = @avatar, UpdatedAt = SYSUTCDATETIME()
       WHERE Id = @id`,
      {
        id: [sql.Char(24), id],
        name: [sql.NVarChar(80), name],
        username: [sql.NVarChar(40), normalizedUsername],
        email: [sql.NVarChar(160), normalizedEmail],
        avatar: [sql.NVarChar(500), avatar],
      },
      transaction,
    );
    return true;
  });
  return updated ? findById(id) : null;
}

async function updateNotificationPrefs(id, prefs) {
  await query(
    `UPDATE dbo.AdminUsers
     SET NewOrderNotifications = @newOrders, LowStockNotifications = @lowStock,
         ReviewNotifications = @reviews, UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id`,
    {
      id: [sql.Char(24), id],
      newOrders: [sql.Bit, prefs.newOrders],
      lowStock: [sql.Bit, prefs.lowStock],
      reviews: [sql.Bit, prefs.reviews],
    },
  );
  return findById(id);
}

async function updatePassword(id, passwordHash) {
  const result = await query(
    `UPDATE dbo.AdminUsers
     SET PasswordHash = @passwordHash, TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id AND Active = 1`,
    { id: [sql.Char(24), id], passwordHash: [sql.NVarChar(255), passwordHash] },
  );
  return result.rowsAffected[0] === 1 ? findById(id) : null;
}

async function revokeSessions(id, tokenVersion) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || "")) || !Number.isInteger(tokenVersion)) return false;
  const result = await query(
    `UPDATE dbo.AdminUsers
     SET TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id AND TokenVersion = @tokenVersion`,
    { id: [sql.Char(24), id], tokenVersion: [sql.Int, tokenVersion] },
  );
  return result.rowsAffected[0] === 1;
}

async function resetPassword(id, passwordHash) {
  const result = await query(
    `UPDATE dbo.AdminUsers
     SET PasswordHash = @passwordHash, Active = 1, FailedLogins = 0, LockUntil = NULL,
         TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME()
     WHERE Id = @id`,
    { id: [sql.Char(24), id], passwordHash: [sql.NVarChar(255), passwordHash] },
  );
  return result.rowsAffected[0] === 1 ? findById(id) : null;
}

async function updateAccess({ id, actorId, role, active, invalidateSessions }) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || ""))) return { error: "missing" };
  const outcome = await inTransaction(async (transaction) => {
    const currentResult = await query(
      `SELECT Id, Role, Active FROM dbo.AdminUsers WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id`,
      { id: [sql.Char(24), id] },
      transaction,
    );
    const current = currentResult.recordset[0];
    if (!current) return { error: "missing" };
    if (String(current.Id) === String(actorId)) return { error: "self" };
    const nextRole = role || current.Role;
    const nextActive = active === undefined ? Boolean(current.Active) : active;
    const losingOwner = current.Role === "owner" && (nextRole !== "owner" || !nextActive);
    if (losingOwner) {
      const count = await query(
        "SELECT COUNT_BIG(*) AS Count FROM dbo.AdminUsers WITH (UPDLOCK, HOLDLOCK) WHERE Role = N'owner' AND Active = 1",
        {},
        transaction,
      );
      if (Number(count.recordset[0].Count) <= 1) return { error: "lastOwner" };
    }
    await query(
      `UPDATE dbo.AdminUsers
       SET Role = @role, Active = @active, TokenVersion = TokenVersion + @invalidate,
           UpdatedAt = SYSUTCDATETIME()
       WHERE Id = @id`,
      {
        id: [sql.Char(24), id],
        role: [sql.NVarChar(20), nextRole],
        active: [sql.Bit, nextActive],
        invalidate: [sql.Int, invalidateSessions ? 1 : 0],
      },
      transaction,
    );
    return { error: "" };
  });
  if (outcome.error) return outcome;
  return { user: await findById(id) };
}

export async function closeAdminAuthPool() {
  if (!poolPromise) return;
  const pool = await poolPromise.catch(() => null);
  poolPromise = undefined;
  if (pool) await pool.close();
}

export const adminAuthRepository = {
  findById,
  findByLogin,
  findUsers,
  countUsers,
  existsByUsername,
  existsByEmail,
  createUser,
  recordFailedLogin,
  recordSuccessfulLogin,
  updateProfile,
  updateNotificationPrefs,
  updatePassword,
  revokeSessions,
  resetPassword,
  updateAccess,
};
