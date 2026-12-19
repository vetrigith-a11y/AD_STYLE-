import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, it } from "node:test";

process.env.JWT_SECRET = "phase-one-safety-test-secret".padEnd(64, "x");
process.env.CLIENT_ORIGIN = "http://storefront.test";

const { default: bcrypt } = await import("bcryptjs");
const { default: app } = await import("../server/src/app.js");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");

const repository = createMemoryAdminAuthRepository();
const password = "Phase-one-test-password-1";
let server;
let baseUrl;
let cookie = "";

async function request(method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

before(async () => {
  app.locals.adminAuthRepository = repository;
  await repository.createUser({
    name: "Phase One Owner",
    username: "phase-one-owner",
    passwordHash: await bcrypt.hash(password, 4),
    role: "owner",
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

it("keeps customer commerce endpoints unavailable without customer authentication", async () => {
  for (const [method, path] of [
    ["POST", "/api/public/customer/cart"],
    ["POST", "/api/public/orders"],
    ["POST", "/api/public/customer/checkout"],
    ["POST", "/api/public/customer/payments/order"],
  ]) {
    const response = await request(method, path, {});
    assert.equal(response.status, 503, `${method} ${path}`);
  }
});

it("does not serve legacy MongoDB business data to customers or Admin", async () => {
  for (const path of [
    "/api/public/catalog",
    "/api/public/store",
    "/api/public/banners",
    "/api/public/categories",
    "/api/public/products/example/availability",
    "/api/public/products/example/reviews",
  ]) {
    assert.equal((await request("GET", path)).status, 503, `GET ${path}`);
  }

  assert.equal((await request("GET", "/api/public/website/products")).status, 503);
});

it("allows admin login but rejects admin account and business-data writes", async () => {
  const login = await request("POST", "/api/admin/auth/login", { login: "phase-one-owner", password });
  assert.equal(login.status, 200);

  for (const path of [
    "/api/admin/dashboard/summary",
    "/api/admin/products",
    "/api/admin/orders",
    "/api/admin/customers",
    "/api/admin/inventory",
    "/api/admin/settings",
  ]) {
    assert.equal((await request("GET", path)).status, 503, `GET ${path}`);
  }

  for (const [method, path, body] of [
    ["POST", "/api/admin/products", {}],
    ["PUT", "/api/admin/settings", {}],
    ["PUT", "/api/admin/auth/password", { currentPassword: password, newPassword: "Another-phase-one-password-1" }],
  ]) {
    const response = await request(method, path, body);
    assert.equal(response.status, 503, `${method} ${path}`);
  }

  assert.equal((await request("GET", "/api/admin/users")).status, 200);
  for (const path of [
    "/api/admin/website-products",
    "/api/admin/sigma/health",
    "/api/admin/sigma/categories",
  ]) {
    const response = await request("GET", path);
    assert.equal(response.status, 503, path);
    assert.doesNotMatch(response.body.error, /MongoDB business data/);
  }
  const legacySigmaProducts = await request("GET", "/api/admin/sigma/products");
  assert.equal(legacySigmaProducts.status, 503);
  assert.match(legacySigmaProducts.body.error, /MongoDB business data/);
});

it("rejects public customer submissions during Phase 1", async () => {
  const response = await request("POST", "/api/public/products/example/reviews", {
    customerName: "Test Customer",
    email: "customer@example.test",
    rating: 5,
    body: "A synthetic review that must not be stored.",
  });
  assert.equal(response.status, 503);
});
