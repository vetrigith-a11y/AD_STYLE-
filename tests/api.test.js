/* End-to-end API tests use in-memory admin auth and do not connect to a database. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";

process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/ad_style_admin_test";
process.env.JWT_SECRET = "test-secret-".padEnd(64, "x");
process.env.CLIENT_ORIGIN = "http://storefront.test";
process.env.PUBLIC_URL = "";
process.env.COMMERCE_SQL_ENABLED = "NO";
process.env.CUSTOMER_COMMERCE_SQL_ENABLED = "NO";

const { default: bcrypt } = await import("bcryptjs");
const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../server/src/app.js");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");

let server;
let base;
const adminAuthRepository = createMemoryAdminAuthRepository();
app.locals.adminAuthRepository = adminAuthRepository;
const PASSWORD = "Sup3rSecret!pw";

/** Minimal cookie-aware client. */
function client() {
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const type = response.headers.get("content-type") || "";
    return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
  };
  return {
    get: (path) => call("GET", path),
    post: (path, body) => call("POST", path, body ?? {}),
    put: (path, body) => call("PUT", path, body),
    patch: (path, body) => call("PATCH", path, body),
    del: (path) => call("DELETE", path),
    getCookie: () => cookie,
    setCookie: (value) => { cookie = value; },
  };
}

const owner = client();
const staff = client();
const staffOther = client();
const anon = client();
let inactiveId;

before(async () => {
  for (const [email, role] of [["owner@test.local", "owner"], ["staff@test.local", "staff"]]) {
    await adminAuthRepository.createUser({
      email,
      name: role === "owner" ? "Owner" : "Staffer",
      role,
      passwordHash: await bcrypt.hash(PASSWORD, 12),
    });
  }
  const inactive = await adminAuthRepository.createUser({
    email: "inactive@test.local",
    name: "Inactive",
    role: "staff",
    passwordHash: await bcrypt.hash(PASSWORD, 12),
  });
  inactiveId = inactive._id;
  await adminAuthRepository.updateAccess({ id: inactiveId, actorId: "test-actor", active: false });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

const productBody = (overrides = {}) => ({
  name: "Oxford Shirt",
  description: "A crisp cotton oxford shirt for everyday wear.",
  sku: "OX-01",
  category: "shirts",
  brand: "AD STYLE",
  regularPrice: 1999,
  salePrice: 1499,
  sizes: ["M", "L"],
  colors: [{ name: "White", hex: "#ffffff", images: [{ src: "/img/shirt.webp", label: "Front" }] }, { name: "Blue", hex: "#3355aa", images: [] }],
  variants: [
    { colorName: "White", size: "M", sku: "OX-01-WH-M", stock: 3 },
    { colorName: "White", size: "L", sku: "OX-01-WH-L", stock: 0 },
    { colorName: "Blue", size: "M", sku: "OX-01-BL-M", stock: 10 },
    { colorName: "Blue", size: "L", sku: "OX-01-BL-L", stock: 6 },
  ],
  lowStockThreshold: 5,
  status: "published",
  featured: true,
  newArrival: false,
  ...overrides,
});

const address = { fullName: "Ravi Kumar", phone: "9876543210", line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", postalCode: "560001" };

describe("authentication and authorization", () => {
  it("rejects unauthenticated access to admin routes", async () => {
    const response = await anon.get("/api/admin/dashboard/summary");
    assert.equal(response.status, 401);
  });

  it("rejects a wrong password and accepts the right one", async () => {
    const bad = await owner.post("/api/admin/auth/login", { email: "owner@test.local", password: "wrong-password1" });
    assert.equal(bad.status, 401);
    const unknown = await owner.post("/api/admin/auth/login", { email: "missing@test.local", password: "wrong-password1" });
    assert.equal(unknown.status, bad.status);
    assert.equal(unknown.body.error, bad.body.error);
    const inactive = await owner.post("/api/admin/auth/login", { email: "inactive@test.local", password: PASSWORD });
    assert.equal(inactive.status, 401);
    assert.equal(inactive.body.error, bad.body.error);
    const good = await owner.post("/api/admin/auth/login", { email: "OWNER@test.local", password: PASSWORD });
    assert.equal(good.status, 200);
    assert.equal(good.body.user.role, "owner");
    assert.ok(good.body.permissions.includes("settings:write"));
    assert.equal(good.body.user.passwordHash, undefined);
    const me = await owner.get("/api/admin/auth/me");
    assert.equal(me.status, 200);
    const staffLogin = await staff.post("/api/admin/auth/login", { email: "staff@test.local", password: PASSWORD });
    assert.equal(staffLogin.status, 200);
    assert.equal(staffLogin.body.permissions.includes("settings:write"), false);
    assert.equal(staffLogin.body.permissions.includes("orders:write"), true);
    assert.equal((await staffOther.post("/api/admin/auth/login", { email: "staff@test.local", password: PASSWORD })).status, 200);
  });

  it("protects the last active owner", async () => {
    const onlyOwner = await adminAuthRepository.findByLogin("owner@test.local");
    const result = await adminAuthRepository.updateAccess({
      id: onlyOwner._id,
      actorId: "f".repeat(24),
      role: "manager",
    });
    assert.equal(result.error, "lastOwner");
    assert.equal((await adminAuthRepository.findById(onlyOwner._id)).role, "owner");
  });

  it("applies role and activation changes to existing sessions", async () => {
    const created = await owner.post("/api/admin/users", {
      name: "Managed Test",
      username: "managed-test",
      email: "managed@test.local",
      role: "staff",
      password: PASSWORD,
    });
    assert.equal(created.status, 201);
    const managedId = created.body.user.id;
    const managed = client();
    const login = await managed.post("/api/admin/auth/login", { login: "MANAGED-TEST", password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.permissions.includes("catalog:write"), false);

    const promoted = await owner.patch(`/api/admin/users/${managedId}`, { role: "manager" });
    assert.equal(promoted.status, 200);
    const managerSession = await managed.get("/api/admin/auth/me");
    assert.equal(managerSession.body.permissions.includes("catalog:write"), true);
    assert.equal(managerSession.body.permissions.includes("users:manage"), false);

    const disabled = await owner.patch(`/api/admin/users/${managedId}`, { active: false });
    assert.equal(disabled.status, 200);
    assert.equal((await managed.get("/api/admin/auth/me")).status, 401);
    assert.equal((await managed.post("/api/admin/auth/login", { login: "managed-test", password: PASSWORD })).status, 401);

    const enabled = await owner.patch(`/api/admin/users/${managedId}`, { active: true });
    assert.equal(enabled.status, 200);
    assert.equal((await managed.get("/api/admin/auth/me")).status, 401);
    assert.equal((await managed.post("/api/admin/auth/login", { login: "managed-test", password: PASSWORD })).status, 200);
  });

  it("locks after five failures and clears lockout state after a successful login", async () => {
    await adminAuthRepository.createUser({
      email: "lockout@test.local",
      name: "Lockout Test",
      role: "staff",
      passwordHash: await bcrypt.hash(PASSWORD, 12),
    });
    const lockoutClient = client();
    const failures = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      failures.push(await lockoutClient.post("/api/admin/auth/login", {
        login: "LOCKOUT@TEST.LOCAL",
        password: "wrong-password1",
      }));
    }
    assert.ok(failures.every((result) => result.status === 401));
    const lockedState = adminAuthRepository.testOnly.snapshotByLogin("lockout@test.local");
    assert.equal(lockedState.failedLogins, 0);
    assert.ok(lockedState.lockUntil > new Date());
    const locked = await lockoutClient.post("/api/admin/auth/login", { login: "lockout@test.local", password: PASSWORD });
    assert.equal(locked.status, 401);
    assert.equal(locked.body.error, failures[0].body.error);

    adminAuthRepository.testOnly.expireLock("lockout@test.local");
    assert.equal((await lockoutClient.post("/api/admin/auth/login", { login: "lockout@test.local", password: PASSWORD })).status, 200);
    const resetState = adminAuthRepository.testOnly.snapshotByLogin("lockout@test.local");
    assert.equal(resetState.failedLogins, 0);
    assert.equal(resetState.lockUntil, undefined);
  });

  it("blocks cross-origin admin writes", async () => {
    const response = await fetch(`${base}/api/admin/auth/logout`, { method: "POST", headers: { Origin: "http://evil.test" } });
    assert.equal(response.status, 403);
  });
});

describe("SQL website product validation", () => {
  it("uses the custom category error before touching SQL", async () => {
    const response = await owner.post("/api/admin/website-products/from-sigma/NOT-REAL", {
      sku: "TEST-01",
      displayName: "Test product",
      websiteCategory: "not-a-category",
    });

    assert.equal(response.status, 400);
    assert.match(response.body.error, /Choose a website category/);
  });
});

let categoryId;
let productId;
let variants;

describe.skip("legacy MongoDB category behavior (disabled)", () => {
  it("creates categories, enforces unique keys and limits writes to managers", async () => {
    const created = await owner.post("/api/admin/categories", { name: "Men's Shirts", slug: "shirts" });
    assert.equal(created.status, 201);
    categoryId = created.body.category._id;
    assert.equal((await owner.post("/api/admin/categories", { name: "Shirts again", slug: "shirts" })).status, 409);
    assert.equal((await staff.post("/api/admin/categories", { name: "Sandals" })).status, 403);
    const list = await owner.get("/api/admin/categories");
    assert.equal(list.body.categories.length, 1);
  });
});

describe.skip("legacy MongoDB product behavior (disabled)", () => {
  it("validates product input", async () => {
    const response = await owner.post("/api/admin/products", productBody({ salePrice: 2500 }));
    assert.equal(response.status, 400);
    assert.match(response.body.error, /sale price/i);
    const unknownCategory = await owner.post("/api/admin/products", productBody({ category: "nope" }));
    assert.equal(unknownCategory.status, 400);
  });

  it("creates a product in the storefront-compatible shape with stock history", async () => {
    const response = await owner.post("/api/admin/products", productBody());
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const product = response.body.product;
    productId = product._id;
    variants = Object.fromEntries(product.variants.map((variant) => [variant.sku, variant]));
    assert.equal(product.id, "oxford-shirt");
    assert.equal(product.price, 1499);
    assert.equal(product.compareAtPrice, 1999);
    assert.deepEqual(product.unavailableSizes, []);
    assert.equal(product.inventoryTracked, true);
    const history = await owner.get(`/api/admin/inventory/history?product=${productId}`);
    assert.equal(history.body.total, 3); // the 0-stock variant has no initial movement
  });

  it("lists, filters and toggles products; staff cannot create", async () => {
    const list = await owner.get("/api/admin/products?search=oxford&stock=low");
    assert.equal(list.body.total, 1);
    assert.equal(list.body.items[0].totalStock, 19);
    assert.equal(list.body.items[0].outOfStockVariants, 1);
    assert.equal((await staff.post("/api/admin/products", productBody({ sku: "X-2" }))).status, 403);
    const toggled = await owner.patch(`/api/admin/products/${productId}/status`, { status: "draft" });
    assert.equal(toggled.body.product.status, "draft");
    await owner.patch(`/api/admin/products/${productId}/status`, { status: "published" });
  });

  it("blocks deleting a category that still has products", async () => {
    const response = await owner.del(`/api/admin/categories/${categoryId}`);
    assert.equal(response.status, 409);
  });
});

let couponCode = "WELCOME10";
let orderId;

describe.skip("legacy MongoDB orders and inventory behavior (disabled)", () => {
  it("creates a coupon", async () => {
    const response = await owner.post("/api/admin/coupons", {
      code: couponCode, type: "percentage", value: 10, minOrderAmount: 1000, maxDiscount: 200,
      startsAt: new Date(Date.now() - 86400000).toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), usageLimit: 1, active: true,
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.coupon.state, "live");
  });

  it("refuses to sell more than the available stock or an out-of-stock variant", async () => {
    const tooMany = await owner.post("/api/admin/orders", {
      customer: { name: "Ravi Kumar", email: "ravi@example.com" },
      items: [{ productId, variantId: variants["OX-01-WH-M"]._id, quantity: 4 }],
      shippingAddress: address, payment: { method: "cod" },
    });
    assert.equal(tooMany.status, 409);
    const soldOut = await owner.post("/api/admin/orders", {
      customer: { name: "Ravi Kumar", email: "ravi@example.com" },
      items: [{ productId, variantId: variants["OX-01-WH-L"]._id, quantity: 1 }],
      shippingAddress: address, payment: { method: "cod" },
    });
    assert.equal(soldOut.status, 409);
    assert.match(soldOut.body.error, /out of stock/);
  });

  it("places an order with server-side prices, a coupon and stock deduction", async () => {
    const response = await staff.post("/api/admin/orders", {
      customer: { name: "Ravi Kumar", email: "ravi@example.com", phone: "9876543210" },
      items: [
        { productId, variantId: variants["OX-01-WH-M"]._id, quantity: 3 },
        { productId: "oxford-shirt", variantId: variants["OX-01-BL-M"]._id, quantity: 1 },
      ],
      shippingAddress: address, payment: { method: "upi", status: "paid", transactionId: "UPI123" }, couponCode: "welcome10",
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const order = response.body.order;
    orderId = order._id;
    assert.match(order.orderNumber, /^ADS-\d{6}$/);
    assert.equal(order.subtotal, 1499 * 4);
    assert.equal(order.discount, 200); // 10% capped at 200
    assert.equal(order.total, 1499 * 4 - 200);
    assert.equal(order.inventoryCommitted, true);

    const product = (await owner.get(`/api/admin/products/${productId}`)).body.product;
    const stock = Object.fromEntries(product.variants.map((variant) => [variant.sku, variant.stock]));
    assert.equal(stock["OX-01-WH-M"], 0);
    assert.equal(stock["OX-01-BL-M"], 9);
    assert.deepEqual(product.unavailableSizes, []); // M is still available in Blue

    const coupon = (await owner.get("/api/admin/coupons")).body.items[0];
    assert.equal(coupon.usedCount, 1);
    assert.equal(coupon.state, "exhausted");

    const customers = await owner.get("/api/admin/customers?search=ravi");
    assert.equal(customers.body.items[0].ordersCount, 1);
    assert.equal(customers.body.items[0].totalSpent, order.total);

    const notifications = await owner.get("/api/admin/notifications");
    assert.ok(notifications.body.items.some((item) => item.type === "order"));
    assert.ok(notifications.body.items.some((item) => item.type === "out-of-stock"));
  });

  it("enforces the order status flow and shipping details", async () => {
    const skip = await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "delivered" });
    assert.equal(skip.status, 400);
    assert.equal((await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "confirmed" })).status, 200);
    assert.equal((await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "processing" })).status, 200);
    const noTracking = await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "shipped" });
    assert.equal(noTracking.status, 400);
    const noReason = await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "cancelled" });
    assert.equal(noReason.status, 400);
  });

  it("cancels an order, restoring stock, the coupon use and customer totals exactly once", async () => {
    const cancelled = await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "cancelled", cancelReason: "Customer request" });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.order.inventoryCommitted, false);
    const again = await owner.patch(`/api/admin/orders/${orderId}/status`, { status: "cancelled", cancelReason: "again" });
    assert.equal(again.status, 400);
    const product = (await owner.get(`/api/admin/products/${productId}`)).body.product;
    const stock = Object.fromEntries(product.variants.map((variant) => [variant.sku, variant.stock]));
    assert.equal(stock["OX-01-WH-M"], 3);
    assert.equal(stock["OX-01-BL-M"], 10);
    const coupon = (await owner.get("/api/admin/coupons")).body.items[0];
    assert.equal(coupon.usedCount, 0);
    const customer = (await owner.get("/api/admin/customers?search=ravi")).body.items[0];
    assert.equal(customer.ordersCount, 0);
    assert.equal(customer.totalSpent, 0);
    const history = await owner.get(`/api/admin/inventory/history?type=cancellation`);
    assert.equal(history.body.total, 2);
  });

  it("ships and delivers a COD order, marking it paid on delivery", async () => {
    const placed = await owner.post("/api/admin/orders", {
      customer: { name: "Arjun", email: "arjun@example.com" },
      items: [{ productId, variantId: variants["OX-01-BL-L"]._id, quantity: 2 }],
      shippingAddress: address, payment: { method: "cod" },
    });
    assert.equal(placed.status, 201);
    const id = placed.body.order._id;
    for (const status of ["confirmed", "processing"]) await owner.patch(`/api/admin/orders/${id}/status`, { status });
    const shipped = await owner.patch(`/api/admin/orders/${id}/status`, { status: "shipped", carrier: "Delhivery", trackingNumber: "DL123", trackingUrl: "https://track.example.com/DL123" });
    assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
    const cancelShipped = await owner.patch(`/api/admin/orders/${id}/status`, { status: "cancelled", cancelReason: "late" });
    assert.equal(cancelShipped.status, 400);
    const delivered = await owner.patch(`/api/admin/orders/${id}/status`, { status: "delivered" });
    assert.equal(delivered.body.order.payment.status, "paid");
    assert.ok(delivered.body.order.shipping.deliveredAt);
  });

  it("adjusts stock with a reason and never below zero", async () => {
    const variantId = variants["OX-01-WH-L"]._id;
    const missingReason = await staff.post("/api/admin/inventory/adjust", { productId, variantId, mode: "add", quantity: 5, reason: "" });
    assert.equal(missingReason.status, 400);
    const added = await staff.post("/api/admin/inventory/adjust", { productId, variantId, mode: "add", quantity: 5, reason: "Restock" });
    assert.equal(added.status, 200);
    assert.deepEqual([added.body.before, added.body.after], [0, 5]);
    const tooMuch = await owner.post("/api/admin/inventory/adjust", { productId, variantId, mode: "remove", quantity: 6, reason: "Damaged" });
    assert.equal(tooMuch.status, 409);
    const set = await owner.post("/api/admin/inventory/adjust", { productId, variantId, mode: "set", quantity: 2, reason: "Recount" });
    assert.equal(set.body.after, 2);
    const summary = await owner.get("/api/admin/inventory/summary");
    assert.equal(summary.body.trackedProducts, 1);
    const rows = await owner.get("/api/admin/inventory?stock=attention");
    assert.ok(rows.body.items.every((row) => row.state !== "in"));
  });

  it("applies product-form stock edits as deltas so concurrent sales are kept", async () => {
    const product = (await owner.get(`/api/admin/products/${productId}`)).body.product;
    const formVariants = product.variants.map((variant) => ({ _id: variant._id, colorName: variant.colorName, size: variant.size, sku: variant.sku, stock: variant.stock, stockOriginal: variant.stock }));
    // A sale happens while the form is open.
    await owner.post("/api/admin/orders", {
      customer: { name: "Meera", email: "meera@example.com" },
      items: [{ productId, variantId: variants["OX-01-BL-M"]._id, quantity: 1 }],
      shippingAddress: address, payment: { method: "cod" },
    });
    // The admin raises White/M from 3 to 8 and saves; Blue/M is untouched in the form.
    const edited = formVariants.map((variant) => (variant.sku === "OX-01-WH-M" ? { ...variant, stock: 8 } : variant));
    const saved = await owner.put(`/api/admin/products/${productId}`, productBody({ variants: edited }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const stock = Object.fromEntries(saved.body.product.variants.map((variant) => [variant.sku, variant.stock]));
    assert.equal(stock["OX-01-WH-M"], 8);
    assert.equal(stock["OX-01-BL-M"], 9); // the concurrent sale was not overwritten
  });
});

describe("SQL-only commerce boundary", () => {
  it("fails closed for Admin business reads and writes with both commerce flags disabled", async () => {
    const calls = [
      owner.get("/api/admin/products"),
      owner.post("/api/admin/products", productBody()),
      owner.get("/api/admin/categories"),
      owner.post("/api/admin/categories", { name: "Test", slug: "test" }),
      owner.get("/api/admin/orders"),
      owner.post("/api/admin/orders", { items: [] }),
      owner.get("/api/admin/inventory"),
      owner.post("/api/admin/inventory/adjust", { productId: "1", variantId: "1", mode: "add", quantity: 1, reason: "test" }),
      owner.get("/api/admin/coupons"),
      owner.post("/api/admin/coupons", { code: "TEST", type: "fixed", value: 1 }),
      owner.get("/api/admin/dashboard/summary"),
      owner.get("/api/admin/reports/orders"),
    ];
    const responses = await Promise.all(calls);
    assert.ok(responses.every((response) => response.status === 503), responses.map((response) => response.status).join(", "));
    assert.equal(mongoose.connection.readyState, 0, "the route checks must not connect to MongoDB");
  });

  it("blocks public checkout, coupon validation and review writes even with payment variables configured", async () => {
    assert.equal((await anon.post("/api/public/orders", { items: [], payment: { method: "cod" } })).status, 503);
    assert.equal((await anon.post("/api/public/coupons/validate", { code: "TEST", subtotal: 100 })).status, 503);
    assert.equal((await anon.post("/api/public/products/test/reviews", { customerName: "Test", email: "test@example.test", rating: 5, body: "A test review." })).status, 503);
  });

  it("restricts store settings and admin users to the owner", async () => {
    assert.equal((await staff.put("/api/admin/settings", { storeName: "X", shippingFee: 0, freeShippingThreshold: 0, defaultLowStockThreshold: 5 })).status, 503);
    assert.equal((await owner.put("/api/admin/settings", { storeName: "AD STYLE", email: "", shippingFee: 49, freeShippingThreshold: 999, defaultLowStockThreshold: 5 })).status, 503);
    assert.equal((await staff.get("/api/admin/users")).status, 403);
    const users = (await owner.get("/api/admin/users")).body.users;
    assert.equal(users.length, 5);
    assert.ok(users.every((user) => user.passwordHash === undefined));
  });

  it("invalidates other sessions after a password change", async () => {
    const changed = await staff.put("/api/admin/auth/password", { currentPassword: PASSWORD, newPassword: "An0ther-strong-pw" });
    assert.equal(changed.status, 200);
    assert.equal((await staff.get("/api/admin/auth/me")).status, 200); // this session was re-issued
    assert.equal((await staffOther.get("/api/admin/auth/me")).status, 401);
    const copiedSession = client();
    copiedSession.setCookie(owner.getCookie());
    const logout = await owner.post("/api/admin/auth/logout");
    assert.equal(logout.status, 200);
    assert.equal((await owner.get("/api/admin/auth/me")).status, 401);
    assert.equal((await copiedSession.get("/api/admin/auth/me")).status, 401);
  });
});
