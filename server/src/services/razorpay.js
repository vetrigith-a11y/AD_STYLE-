import crypto from "node:crypto";
import { env } from "../config/env.js";

const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";
const ALLOWED_PAYMENT_METHODS = new Set(["upi", "card", "netbanking", "wallet", "cod", "razorpay"]);
const SAFE_METHOD_MAP = new Map([
  ["upi", "upi"],
  ["card", "card"],
  ["netbanking", "netbanking"],
  ["wallet", "wallet"],
  ["emi", "card"],
  ["paylater", "wallet"],
]);

function timingSafeHexEqual(expectedHex, providedHex) {
  const expected = String(expectedHex || "").trim().toLowerCase();
  const provided = String(providedHex || "").trim().toLowerCase();
  if (!/^[a-f\d]{64}$/.test(expected) || !/^[a-f\d]{64}$/.test(provided)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(provided, "hex"));
}

function cleanText(value, max = 120) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export function getRazorpayConfig(source = env) {
  const keyId = String(source?.razorpayKeyId ?? process.env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = String(source?.razorpayKeySecret ?? process.env.RAZORPAY_KEY_SECRET ?? "").trim();
  const webhookSecret = String(source?.razorpayWebhookSecret ?? process.env.RAZORPAY_WEBHOOK_SECRET ?? "").trim();
  const enabledFlag = source?.onlinePaymentsEnabled === true || process.env.ONLINE_PAYMENTS_ENABLED === "true";
  const configured = Boolean(keyId && keySecret);
  const onlinePaymentsAvailable = enabledFlag && configured;
  const testMode = keyId ? keyId.startsWith("rzp_test_") : null;
  return {
    keyId,
    configured,
    webhookConfigured: Boolean(webhookSecret),
    onlinePaymentsAvailable,
    testMode,
  };
}

export function verifyRazorpayCheckoutSignature({ orderId, paymentId, signature, secret = env.razorpayKeySecret }) {
  const order = String(orderId || "").trim();
  const payment = String(paymentId || "").trim();
  const keySecret = String(secret || "").trim();
  if (!order || !payment || !keySecret) return false;
  const expected = crypto.createHmac("sha256", keySecret).update(`${order}|${payment}`).digest("hex");
  return timingSafeHexEqual(expected, signature);
}

export function verifyRazorpayWebhookSignature({ rawBody, signature, secret = env.razorpayWebhookSecret }) {
  const webhookSecret = String(secret || "").trim();
  if (!webhookSecret || !signature) return false;
  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ""), "utf8");
  if (!payload.length) return false;
  const expected = crypto.createHmac("sha256", webhookSecret).update(payload).digest("hex");
  return timingSafeHexEqual(expected, signature);
}

function normalizePaymentMethod(rawMethod) {
  const normalized = String(rawMethod || "").trim().toLowerCase();
  const mapped = SAFE_METHOD_MAP.get(normalized);
  if (mapped && ALLOWED_PAYMENT_METHODS.has(mapped)) return mapped;
  return "razorpay";
}

/**
 * Extracts strictly non-sensitive display metadata from an authoritative Razorpay payment object.
 * Never retains raw card numbers, CVV, tokens, signatures, or secret credentials.
 */
export function extractSafePaymentDetails(payment) {
  if (!payment || typeof payment !== "object") {
    return { method: "razorpay", rawMethod: "" };
  }
  const rawMethod = cleanText(payment.method, 32).toLowerCase();
  const method = normalizePaymentMethod(rawMethod);
  const acquirer = payment.acquirer_data && typeof payment.acquirer_data === "object" ? payment.acquirer_data : {};
  const card = payment.card && typeof payment.card === "object" ? payment.card : {};
  const upi = payment.upi && typeof payment.upi === "object" ? payment.upi : {};

  const details = {
    method,
    rawMethod,
  };
  const vpa = cleanText(payment.vpa || upi.vpa || "", 120);
  if (vpa) details.vpa = vpa;
  const bank = cleanText(payment.bank || "", 60);
  if (bank) details.bank = bank;
  const wallet = cleanText(payment.wallet || "", 60);
  if (wallet) details.wallet = wallet;
  const cardNetwork = cleanText(card.network || "", 40);
  if (cardNetwork) details.cardNetwork = cardNetwork;
  const cardLast4 = /^\d{4}$/.test(String(card.last4 || "")) ? String(card.last4) : "";
  if (cardLast4) details.cardLast4 = cardLast4;
  const cardType = cleanText(card.type || "", 30);
  if (cardType) details.cardType = cardType;
  const cardIssuer = cleanText(card.issuer || "", 40);
  if (cardIssuer) details.cardIssuer = cardIssuer;
  const rrn = cleanText(acquirer.rrn || "", 80);
  if (rrn) details.rrn = rrn;
  const upiTransactionId = cleanText(acquirer.upi_transaction_id || "", 80);
  if (upiTransactionId) details.upiTransactionId = upiTransactionId;
  const authCode = cleanText(acquirer.auth_code || "", 40);
  if (authCode) details.authCode = authCode;
  if (typeof payment.fee === "number" && Number.isFinite(payment.fee) && payment.fee >= 0) {
    details.fee = Math.round(payment.fee) / 100;
  }
  if (typeof payment.tax === "number" && Number.isFinite(payment.tax) && payment.tax >= 0) {
    details.tax = Math.round(payment.tax) / 100;
  }
  const email = cleanText(payment.email || "", 160);
  if (email) details.email = email;
  const contact = cleanText(payment.contact || "", 24);
  if (contact) details.contact = contact;
  if (typeof payment.captured === "boolean") details.captured = payment.captured;
  if (typeof payment.international === "boolean") details.international = payment.international;
  const errorDescription = cleanText(payment.error_description || "", 240);
  if (errorDescription) details.errorDescription = errorDescription;
  if (typeof payment.created_at === "number" && Number.isFinite(payment.created_at)) {
    details.providerCreatedAt = new Date(payment.created_at * 1000).toISOString();
  }
  return details;
}

function razorpayAuthHeader(keyId, keySecret) {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
}

async function razorpayFetch(path, { method = "GET", body, keyId = env.razorpayKeyId, keySecret = env.razorpayKeySecret, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const id = String(keyId || "").trim();
  const secret = String(keySecret || "").trim();
  if (!id || !secret) {
    const error = new Error("Razorpay API credentials are not configured.");
    error.code = "RAZORPAY_NOT_CONFIGURED";
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${RAZORPAY_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: razorpayAuthHeader(id, secret),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const description = cleanText(payload?.error?.description || "", 200);
      const code = cleanText(payload?.error?.code || "", 60);
      const error = new Error(description || `Razorpay request failed (HTTP ${response.status}).`);
      error.code = code || "RAZORPAY_API_ERROR";
      error.httpStatus = response.status;
      throw error;
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

export function createRazorpayOrder({ amountPaise, currency = "INR", receipt, notes = {}, keyId, keySecret, fetchImpl }) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new TypeError("Razorpay order amount must be a positive integer in paise.");
  }
  return razorpayFetch("/orders", {
    method: "POST",
    body: {
      amount: amountPaise,
      currency,
      receipt: cleanText(receipt, 40),
      payment_capture: 1,
      notes,
    },
    keyId,
    keySecret,
    fetchImpl,
  });
}

export function fetchRazorpayPayment({ paymentId, keyId, keySecret, fetchImpl }) {
  const id = cleanText(paymentId, 100);
  if (!/^pay_[A-Za-z0-9]+$/.test(id)) {
    throw new TypeError("Invalid Razorpay payment ID.");
  }
  return razorpayFetch(`/payments/${encodeURIComponent(id)}`, {
    method: "GET",
    keyId,
    keySecret,
    fetchImpl,
  });
}

export function captureRazorpayPayment({ paymentId, amountPaise, currency = "INR", keyId, keySecret, fetchImpl }) {
  const id = cleanText(paymentId, 100);
  if (!/^pay_[A-Za-z0-9]+$/.test(id)) {
    throw new TypeError("Invalid Razorpay payment ID.");
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new TypeError("Razorpay capture amount must be a positive integer in paise.");
  }
  return razorpayFetch(`/payments/${encodeURIComponent(id)}/capture`, {
    method: "POST",
    body: { amount: amountPaise, currency },
    keyId,
    keySecret,
    fetchImpl,
  });
}
