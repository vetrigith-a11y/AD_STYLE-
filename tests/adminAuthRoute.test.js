import assert from "node:assert/strict";
import { once } from "node:events";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import { after, before, it } from "node:test";

process.env.JWT_SECRET = "admin-auth-route-test-secret".padEnd(64, "x");
process.env.SESSION_HOURS = "1";
process.env.COOKIE_SECURE = "false";

const { default: authRouter } = await import("../server/src/routes/auth.js");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");

const repository = createMemoryAdminAuthRepository();
const password = "Synthetic-admin-pass-1";
let owner;
let server;
let baseUrl;

before(async () => {
  owner = await repository.createUser({
    name: "Synthetic Owner",
    username: "synthetic-owner",
    passwordHash: await bcrypt.hash(password, 4),
    role: "owner",
  });

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.locals.adminAuthRepository = repository;
  app.locals.phaseOneReadOnly = false;
  app.use("/api/admin/auth", authRouter);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

it("authenticates with bcrypt and rejects a session after token-version revocation", async () => {
  const invalid = await fetch(`${baseUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: owner.username, password: "wrong-password" }),
  });
  assert.equal(invalid.status, 401);

  const login = await fetch(`${baseUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: owner.username.toUpperCase(), password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const body = await login.json();
  assert.equal(body.user.role, "owner");
  assert.equal(body.permissions.includes("users:manage"), true);
  assert.equal(body.user.passwordHash, undefined);

  const authenticated = await fetch(`${baseUrl}/api/admin/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(authenticated.status, 200);
  assert.equal(await repository.revokeSessions(owner._id, owner.tokenVersion), true);

  const revoked = await fetch(`${baseUrl}/api/admin/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(revoked.status, 401);
});
