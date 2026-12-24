import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import {
  createRazorpayOrder,
  extractSafePaymentDetails,
  fetchRazorpayPayment,
  getRazorpayConfig,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from "../server/src/services/razorpay.js";
import { createCustomerCommerceSqlService } from "../server/src/services/customerCommerceSql.js";

describe("Razorpay service", () => {
  it("detects configuration and test/live mode without exposing secrets", () => {
    const disabled = getRazorpayConfig({ razorpayKeyId: "", razorpayKeySecret: "", onlinePaymentsEnabled: false });
    assert.equal(disabled.onlinePaymentsAvailable, false);
    assert.equal(disabled.testMode, null);
    assert.equal(Object.hasOwn(disabled, "keySecret"), false);

    const testCfg = getRazorpayConfig({
      razorpayKeyId: "rzp_test_ABC123",
      razorpayKeySecret: "secret_value",
      razorpayWebhookSecret: "whsec_value",
      onlinePaymentsEnabled: true,
    });
    assert.equal(testCfg.onlinePaymentsAvailable, true);
    assert.equal(testCfg.testMode, true);
    assert.equal(testCfg.webhookConfigured, true);
    assert.equal(Object.hasOwn(testCfg, "keySecret"), false);

    const liveCfg = getRazorpayConfig({
      razorpayKeyId: "rzp_live_XYZ999",
      razorpayKeySecret: "secret_value",
      onlinePaymentsEnabled: true,
    });
    assert.equal(liveCfg.onlinePaymentsAvailable, true);
    assert.equal(liveCfg.testMode, false);
  });

  it("verifies checkout HMAC signatures timing-safely", () => {
    const secret = "test_secret_123456";
    const valid = crypto.createHmac("sha256", secret).update("order_ABC|pay_XYZ").digest("hex");
    assert.equal(verifyRazorpayCheckoutSignature({ orderId: "order_ABC", paymentId: "pay_XYZ", signature: valid, secret }), true);
    assert.equal(verifyRazorpayCheckoutSignature({ orderId: "order_ABC", paymentId: "pay_TAMPER", signature: valid, secret }), false);
    assert.equal(verifyRazorpayCheckoutSignature({ orderId: "order_ABC", paymentId: "pay_XYZ", signature: "bad", secret }), false);
  });

  it("verifies webhook HMAC signatures against raw request bytes", () => {
    const secret = "webhook_secret_123";
    const rawBody = Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1" } } } }));
    const sig = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: sig, secret }), true);
    assert.equal(verifyRazorpayWebhookSignature({ rawBody: Buffer.from(`${rawBody.toString()} `), signature: sig, secret }), false);
  });

  it("extracts UPI, card, netbanking, and wallet metadata safely without secrets", () => {
    const upi = extractSafePaymentDetails({
      method: "upi",
      vpa: "customer@okaxis",
      acquirer_data: { upi_transaction_id: "435912345678", rrn: "435912345678" },
      fee: 2360,
      tax: 360,
      email: "buyer@example.com",
      contact: "+919876543210",
      captured: true,
    });
    assert.deepEqual(upi.method, "upi");
    assert.equal(upi.vpa, "customer@okaxis");
    assert.equal(upi.upiTransactionId, "435912345678");
    assert.equal(upi.fee, 23.6);
    assert.equal(upi.tax, 3.6);

    const card = extractSafePaymentDetails({
      method: "card",
      card: { network: "Visa", type: "debit", last4: "4242", issuer: "HDFC", number: "4111111111114242", cvv: "123" },
      acquirer_data: { auth_code: "AUTH01", rrn: "RRN01" },
    });
    assert.equal(card.method, "card");
    assert.equal(card.cardNetwork, "Visa");
    assert.equal(card.cardLast4, "4242");
    assert.equal(Object.hasOwn(card, "number"), false);
    assert.equal(Object.hasOwn(card, "cvv"), false);

    const net = extractSafePaymentDetails({ method: "netbanking", bank: "HDFC" });
    assert.equal(net.method, "netbanking");
    assert.equal(net.bank, "HDFC");

    const wallet = extractSafePaymentDetails({ method: "wallet", wallet: "phonepe" });
    assert.equal(wallet.method, "wallet");
    assert.equal(wallet.wallet, "phonepe");
  });

  it("calls Razorpay orders and payments API with mocked fetch", async () => {
    const seen = [];
    const mockFetch = async (url, init) => {
      seen.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body });
      return {
        ok: true,
        status: 200,
        json: async () => (url.endsWith("/orders")
          ? { id: "order_Rzp001", amount: 149900, currency: "INR" }
          : { id: "pay_Rzp001", order_id: "order_Rzp001", status: "captured", method: "upi", vpa: "sanjay@okicici", amount: 149900, currency: "INR" }),
      };
    };

    const order = await createRazorpayOrder({
      amountPaise: 149900,
      receipt: "ADS-000001",
      keyId: "rzp_test_1",
      keySecret: "sec_1",
      fetchImpl: mockFetch,
    });
    assert.equal(order.id, "order_Rzp001");
    assert.match(seen[0].auth, /^Basic /);
    assert.equal(JSON.parse(seen[0].body).payment_capture, 1);

    const payment = await fetchRazorpayPayment({
      paymentId: "pay_Rzp001",
      keyId: "rzp_test_1",
      keySecret: "sec_1",
      fetchImpl: mockFetch,
    });
    assert.equal(payment.vpa, "sanjay@okicici");
  });
});

describe("customerCommerceSql payment metadata & checkout settings fallback", () => {
  it("falls back to store settings when CommerceSettings checkout row is missing", async () => {
    const service = createCustomerCommerceSqlService({
      repositories: {
        settings: {
          getCheckout: async () => {
            const err = new Error("missing");
            err.code = "COMMERCE_SETTINGS_MISSING";
            throw err;
          },
          getStore: async () => ({ shippingFee: 99, freeShippingThreshold: 1999 }),
        },
      },
    });
    assert.deepEqual(await service.getCheckoutSettings(), {
      shippingFee: 99,
      freeShippingThreshold: 1999,
    });
  });

  it("exposes sanitized payment details and attempt history on admin order detail", async () => {
    const sqlOrder = {
      orderId: "dddddddddddddddddddddddd",
      orderNumber: "ADS-000009",
      customerId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      customerSnapshot: { name: "Arun", email: "arun@example.com", phone: "9876543210" },
      items: [],
      subtotal: 999,
      discount: 0,
      couponCode: "",
      shippingFee: 0,
      total: 999,
      currency: "INR",
      paymentMethod: "upi",
      paymentStatus: "paid",
      currentPaymentTransactionId: 55,
      paymentProvider: "razorpay",
      providerOrderId: "order_TEST1",
      providerPaymentId: "pay_TEST1",
      paymentDetails: { method: "upi", vpa: "arun@okhdfcbank", upiTransactionId: "123456789012" },
      paidAt: new Date("2026-12-24T15:00:00Z"),
      shippingAddress: { fullName: "Arun", phone: "9876543210", line1: "12 Main Rd", city: "Trichy", state: "TN", postalCode: "620017", country: "India" },
      status: "pending",
      statusHistory: [],
      shipping: {},
      cancelReason: "",
      inventoryCommitted: true,
      reservationExpiresAt: null,
      testMode: true,
      source: "storefront",
      notes: "",
      createdAt: new Date("2026-12-24T14:58:00Z"),
      updatedAt: new Date("2026-12-24T15:00:00Z"),
    };
    const service = createCustomerCommerceSqlService({
      repositories: {
        orders: { getById: async () => sqlOrder },
        payments: {
          listForOrder: async () => [{ paymentTransactionId: "55", attemptNo: 1, provider: "razorpay", status: "paid", providerPaymentId: "pay_TEST1" }],
        },
      },
    });
    const order = await service.getAdminOrder(sqlOrder.orderId);
    assert.equal(order.payment.method, "upi");
    assert.equal(order.payment.details.vpa, "arun@okhdfcbank");
    assert.equal(order.payment.attempts.length, 1);
    assert.equal(order.shippingAddress.city, "Trichy");
  });
});
