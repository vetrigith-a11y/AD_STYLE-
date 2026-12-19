import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";

process.env.SQL_SERVER = "127.0.0.1";
process.env.SQL_USER = "legacy-sigma-user";
process.env.SQL_PASSWORD = "not-a-real-credential";
process.env.WEB_SQL_USER = "legacy-website-user";
process.env.WEB_SQL_PASSWORD = "not-a-real-credential";
for (const name of [
  "ADMIN_AUTH_SQL_SERVER",
  "ADMIN_AUTH_SQL_PORT",
  "ADMIN_AUTH_SQL_INSTANCE",
  "ADMIN_AUTH_SQL_DATABASE",
  "ADMIN_AUTH_SQL_USER",
  "ADMIN_AUTH_SQL_PASSWORD",
]) delete process.env[name];

const { PERMISSIONS } = await import("../server/src/middleware/auth.js");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");
const { adminAuthRepository } = await import("../server/src/services/adminAuthRepository.js");

it("fails closed instead of reusing Sigma or website SQL credentials", async () => {
  await assert.rejects(
    adminAuthRepository.countUsers(),
    (error) => error.status === 503 && /not configured/i.test(error.message),
  );
});

it("normalizes login identifiers and rejects case-insensitive same-field and cross-field collisions", async () => {
  const repository = createMemoryAdminAuthRepository();
  await repository.createUser({
    name: "First",
    username: "mixed-case",
    email: "first@example.test",
    passwordHash: "synthetic-hash",
    role: "owner",
  });

  assert.equal((await repository.findByLogin("  MIXED-CASE ")).username, "mixed-case");
  assert.equal((await repository.findByLogin("FIRST@EXAMPLE.TEST")).email, "first@example.test");
  assert.equal(await repository.existsByUsername("FIRST@EXAMPLE.TEST"), true);
  assert.equal(await repository.existsByEmail("MIXED-CASE"), true);

  const collisions = [
    { username: "MIXED-CASE", email: "second@example.test" },
    { username: " MIXED-CASE ", email: "trimmed@example.test" },
    { username: "second-user", email: "FIRST@EXAMPLE.TEST" },
    { username: "FIRST@example.test", email: "third@example.test" },
    { username: "third-user", email: "MIXED-CASE" },
  ];
  for (const identifiers of collisions) {
    await assert.rejects(
      repository.createUser({ name: "Collision", ...identifiers, passwordHash: "synthetic-hash", role: "staff" }),
      (error) => error.status === 409,
    );
  }
});

it("rejects profile changes that collide with another account's username or email", async () => {
  const repository = createMemoryAdminAuthRepository();
  const first = await repository.createUser({
    name: "First",
    username: "first-user",
    email: "first@example.test",
    passwordHash: "synthetic-hash",
    role: "owner",
  });
  const second = await repository.createUser({
    name: "Second",
    username: "second-user",
    email: "second@example.test",
    passwordHash: "synthetic-hash",
    role: "staff",
  });

  await assert.rejects(
    repository.updateProfile(second._id, {
      name: "Second",
      username: "SECOND-USER",
      email: "FIRST-USER",
      avatar: "",
    }),
    (error) => error.status === 409,
  );
  await assert.rejects(
    repository.updateProfile(second._id, {
      name: "Second",
      username: "FIRST@EXAMPLE.TEST",
      email: "second@example.test",
      avatar: "",
    }),
    (error) => error.status === 409,
  );
  assert.equal((await repository.findById(first._id)).email, "first@example.test");
});

it("keeps the SQL permission seed in parity with the application permission map", async () => {
  const schema = await readFile(new URL("../sql/admin-auth/001-create-schema.sql", import.meta.url), "utf8");
  const seedStart = schema.indexOf("INSERT dbo.AdminRolePermissions");
  const seedEnd = schema.indexOf(") AS expected(Role, PermissionKey)", seedStart);
  assert.notEqual(seedStart, -1, "permission seed insert must exist");
  assert.notEqual(seedEnd, -1, "permission seed values must be parseable");
  const seed = schema.slice(seedStart, seedEnd);
  const seededPermissions = [...seed.matchAll(/\(N'(owner|manager|staff)', N'([^']+)'\)/g)]
    .map(([, role, permission]) => `${role}:${permission}`)
    .sort();
  const applicationPermissions = Object.entries(PERMISSIONS)
    .flatMap(([permission, roles]) => roles.map((role) => `${role}:${permission}`))
    .sort();
  assert.deepEqual(seededPermissions, applicationPermissions);
});
