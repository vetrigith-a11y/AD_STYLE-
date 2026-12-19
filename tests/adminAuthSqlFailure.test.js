import assert from "node:assert/strict";
import { after, it } from "node:test";

process.env.ADMIN_AUTH_SQL_SERVER = "127.0.0.1";
process.env.ADMIN_AUTH_SQL_PORT = "1";
process.env.ADMIN_AUTH_SQL_DATABASE = "AD_STYLE_ADMIN_AUTH";
process.env.ADMIN_AUTH_SQL_USER = "adstyle_admin_auth_app";
process.env.ADMIN_AUTH_SQL_PASSWORD = "synthetic-test-password";
process.env.ADMIN_AUTH_SQL_ENCRYPT = "false";
process.env.ADMIN_AUTH_SQL_TRUST_SERVER_CERTIFICATE = "true";
process.env.ADMIN_AUTH_SQL_INTEGRATION = "1";
process.env.ADMIN_AUTH_SQL_DISPOSABLE = "YES";

const { adminAuthRepository, closeAdminAuthPool } = await import("../server/src/services/adminAuthRepository.js");

after(async () => {
  await closeAdminAuthPool();
});

it("fails closed when the dedicated SQL authentication store is unreachable", async () => {
  await assert.rejects(
    adminAuthRepository.countUsers(),
    (error) => error.status === 503 && error.message === "Admin authentication storage is unavailable.",
  );
});
