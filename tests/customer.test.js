import assert from "node:assert/strict";
import crypto from "node:crypto";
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

const { default: mongoose } = await import("mongoose");
const { default: jwt } = await import("jsonwebtoken");
const { default: app } = await import("../server/src/app.js");
const Customer = (await import("../server/src/models/Customer.js")).default;
const Order = (await import("../server/src/models/Order.js")).default;
app.locals.phaseOneCommerceDisabled = false;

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

async function makeOrder(customer, orderNumber, providerOrderId = "") {
  return Order.create({
    orderNumber,
    customer: customer._id,
    customerSnapshot: { name: customer.name, email: customer.email, phone: "9876543210" },
    items: [{
      productId: "web-customer-test",
      sigmaProductId: "test-sigma-id",
      name: "Test product",
      sku: "TEST-001",
      colorName: "Black",
      size: "M",
      quantity: 1,
      unitPrice: 10,
      lineTotal: 10,
    }],
    subtotal: 10,
    total: 10,
    payment: { method: "razorpay", status: "pending", provider: "razorpay", providerOrderId },
    shippingAddress: {
      fullName: customer.name,
      phone: "9876543210",
      line1: "1 Test Street",
      city: "Chennai",
      state: "Tamil Nadu",
      postalCode: "600001",
      country: "India",
    },
    statusHistory: [{ status: "pending", note: "test", by: "test" }],
  });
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
    assert.equal(cookie, "");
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

  it("protects checkout and only returns orders belonging to the signed-in customer", async () => {
    cookie = "";
    const unauthorized = await request("POST", "/api/public/customer/payments/orders", { items: [], shippingAddress: {} });
    assert.equal(unauthorized.response.status, 401);

    const login = await request("POST", "/api/public/customer/auth/login", {
      email: "customer@example.test",
      password,
    }, "");
    assert.equal(login.response.status, 200);
    const ownerCookie = cookie;
    const owner = await Customer.findById(customerId);
    const ownOrder = await makeOrder(owner, "ADS-CUSTOMER-1", "order_test_owner");
    const other = await Customer.create({ name: "Other", email: "other@example.test" });
    const otherOrder = await makeOrder(other, "ADS-CUSTOMER-2", "order_test_other");

    const list = await request("GET", "/api/public/customer/orders");
    assert.deepEqual(list.body.orders.map((order) => String(order._id)), [String(ownOrder._id)]);
    const hidden = await request("GET", `/api/public/customer/orders/${otherOrder._id}`);
    assert.equal(hidden.response.status, 404);

    const invalid = await request("POST", "/api/public/customer/payments/verify", {
      razorpay_order_id: "order_test_owner",
      razorpay_payment_id: "pay_test_invalid",
      razorpay_signature: "0".repeat(64),
    });
    assert.equal(invalid.response.status, 400);
    cookie = ownerCookie;
  });

  it("verifies webhook signatures and makes duplicate events idempotent", async () => {
    const owner = await Customer.findById(customerId);
    const order = await makeOrder(owner, "ADS-CUSTOMER-3", "order_test_webhook");
    const event = {
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_test_captured", order_id: "order_test_webhook", amount: 1000, currency: "INR" } } },
    };
    const raw = JSON.stringify(event);
    const signature = crypto.createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest("hex");
    const headers = { "Content-Type": "application/json", "x-razorpay-signature": signature, "x-razorpay-event-id": "evt_customer_test_1" };
    const invalid = await fetch(`${base}/api/public/customer/payments/webhook`, {
      method: "POST",
      headers: { ...headers, "x-razorpay-signature": "0".repeat(64) },
      body: raw,
    });
    assert.equal(invalid.status, 400);

    const sendWebhook = async () => {
      const response = await fetch(`${base}/api/public/customer/payments/webhook`, { method: "POST", headers, body: raw });
      return { status: response.status, body: await response.json() };
    };
    const applied = await sendWebhook();
    assert.equal(applied.status, 200);
    assert.equal((await Order.findById(order._id)).payment.status, "paid");
    const duplicate = await sendWebhook();
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.duplicate, true);
  });
});
