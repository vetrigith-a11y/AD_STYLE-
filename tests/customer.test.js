import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const uploadDir = await mkdtemp(join(tmpdir(), "ad-style-customer-test-"));
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/ad_style_admin_customer_test";
process.env.JWT_SECRET = "customer-test-secret-".padEnd(64, "x");
process.env.CLIENT_ORIGIN = "http://127.0.0.1:5173";
process.env.UPLOAD_DIR = uploadDir;
process.env.GOOGLE_CLIENT_ID = "";
process.env.ONLINE_PAYMENTS_ENABLED = "true";
process.env.RAZORPAY_KEY_ID = "rzp_test_customer";
process.env.RAZORPAY_KEY_SECRET = "customer-test-razorpay-secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "customer-test-webhook-secret";
process.env.COMMERCE_SQL_ENABLED = "NO";
process.env.CUSTOMER_COMMERCE_SQL_ENABLED = "NO";
const { assertLocalTestMongoUri } = await import("./helpers/assertLocalTestMongoUri.js");
assertLocalTestMongoUri(process.env.MONGODB_URI);

const { default: mongoose } = await import("mongoose");
const { default: jwt } = await import("jsonwebtoken");
const { default: app } = await import("../server/src/app.js");
const Customer = (await import("../server/src/models/Customer.js")).default;

let server;
let base;
let cookie = "";
let customerId;
const password = "Customer-test-pass-1";

async function request(method, path, body, sessionCookie = cookie, extraHeaders = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  return { response, body: await response.json().catch(() => ({})) };
}

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((model) => model.syncIndexes()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await rm(uploadDir, { recursive: true, force: true });
});

describe("customer account and order safeguards", () => {
  it("reports Google sign-in as unavailable until the server client ID is configured", async () => {
    const result = await request("POST", "/api/public/customer/auth/google", { credential: "not-a-real-google-token-value" }, "");
    assert.equal(result.response.status, 503);
    assert.match(result.body.error, /not configured/i);
  });

  it("registration is duplicate-safe without exposing whether an email already exists", async () => {
    const form = { name: "Test Customer", email: "customer@example.test", password };
    const first = await request("POST", "/api/public/customer/auth/register", form, "");
    customerId = String((await Customer.findOne({ email: form.email }))._id);
    const duplicate = await request("POST", "/api/public/customer/auth/register", form, "");
    assert.equal(first.response.status, 202);
    assert.deepEqual(duplicate.body, first.body);
    assert.equal(duplicate.response.status, first.response.status);
    assert.equal(await Customer.countDocuments({ email: form.email }), 1);
    assert.ok(Customer.schema.path("addresses"));
    for (const field of ["notes", "ordersCount", "totalSpent", "lastOrderAt"]) {
      assert.equal(Customer.schema.path(field), undefined);
    }
    assert.equal(cookie, "");
  });

  it("preserves customer delivery-address storage", async () => {
    const customer = await Customer.findById(customerId);
    customer.addresses = [{
      fullName: "Test Customer",
      phone: "9876543210",
      line1: "1 Test Street",
      city: "Chennai",
      state: "Tamil Nadu",
      postalCode: "600001",
      country: "India",
    }];
    await customer.save();
    assert.equal((await Customer.findById(customerId)).addresses[0].line1, "1 Test Street");
  });

  it("uses a server cookie session, rejects bad credentials, expires, and logs out", async () => {
    const invalid = await request("POST", "/api/public/customer/auth/login", {
      email: "customer@example.test",
      password: "incorrect",
    }, "");
    assert.equal(invalid.response.status, 401);
    assert.equal(invalid.body.error, "Email or password is incorrect.");
    const unknown = await request("POST", "/api/public/customer/auth/login", {
      email: "missing@example.test",
      password,
    }, "");
    assert.equal(unknown.response.status, invalid.response.status);
    assert.equal(unknown.body.error, invalid.body.error);

    const login = await request("POST", "/api/public/customer/auth/login", {
      email: "customer@example.test",
      password,
    }, "");
    assert.equal(login.response.status, 200);
    assert.match(login.response.headers.get("set-cookie"), /HttpOnly/);
    assert.match(login.response.headers.get("set-cookie"), /SameSite=Strict/i);
    assert.ok(cookie.startsWith("ads_customer_session="));
    assert.equal((await request("GET", "/api/public/customer/auth/session")).body.signedIn, true);

    const expiredToken = jwt.sign({ sub: customerId, v: 0, aud: "ads_customer" }, process.env.JWT_SECRET, { expiresIn: -1 });
    const expired = await request("GET", "/api/public/customer/auth/session", undefined, `ads_customer_session=${expiredToken}`);
    assert.equal(expired.body.signedIn, false);

    const activeCookie = cookie;
    const logout = await request("POST", "/api/public/customer/auth/logout", {});
    assert.equal(logout.body.ok, true);
    assert.equal((await request("GET", "/api/public/customer/auth/session")).body.signedIn, false);
    assert.equal((await request("GET", "/api/public/customer/auth/session", undefined, activeCookie)).body.signedIn, false);
  });

  it("keeps customer login available while carts and order history fail closed", async () => {
    cookie = "";
    const login = await request("POST", "/api/public/customer/auth/login", {
      email: "customer@example.test",
      password,
    }, "");
    assert.equal(login.response.status, 200);
    for (const [method, path, body] of [
      ["GET", "/api/public/customer/cart"],
      ["PUT", "/api/public/customer/cart", { items: [] }],
      ["GET", "/api/public/customer/orders"],
      ["POST", "/api/public/customer/payments/orders", { items: [], shippingAddress: {} }],
      ["POST", "/api/public/customer/payments/verify", {}],
      ["POST", "/api/public/customer/payments/cancel", {}],
    ]) {
      const result = await request(method, path, body);
      assert.equal(result.response.status, 503, `${method} ${path}`);
    }
  });

  it("does not enable checkout or payment when provider variables exist", async () => {
    const config = await request("GET", "/api/public/customer/checkout/config", undefined);
    assert.equal(config.response.status, 503);
    const webhook = await request("POST", "/api/public/customer/payments/webhook", { event: "payment.captured" }, "");
    assert.equal(webhook.response.status, 503);
    assert.equal(await Customer.countDocuments(), 1);
  });
});
