import { Router } from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { env } from "../config/env.js";
import { clearCustomerSession, issueCustomerSession, requireCustomer, CUSTOMER_SESSION_COOKIE, customerCookieOptions } from "../middleware/customerAuth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import CustomerCart from "../models/CustomerCart.js";
import Order from "../models/Order.js";
import PaymentWebhookEvent from "../models/PaymentWebhookEvent.js";
import { getSettings } from "../models/misc.js";
import { addressInput } from "./orders.js";
import { asyncHandler, conflict, notFound } from "../utils/http.js";
import { mergeCustomerCart, replaceCustomerCart, createCustomerOrder, getOwnedOrder } from "../services/customerCheckout.js";

const router = Router();
const googleClient = env.googleClientId ? new OAuth2Client(env.googleClientId) : null;
const dummyPasswordHash = bcrypt.hashSync("invalid customer password", 12);
const publicCustomer = (customer) => ({ id: String(customer._id), name: customer.name, email: customer.email, phone: customer.phone || "" });
const customerRateLimit = (limit) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait and try again." },
});
const emailInput = z.string().trim().email("Enter a valid email address.").max(160).transform((email) => email.toLowerCase());
const customerPassword = z.string().min(10, "Use at least 10 characters.").max(128)
  .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), "Use letters and at least one number.");
const guestCartInput = z.array(z.object({
  productId: z.string().trim().min(1).max(100),
  color: z.string().trim().max(80).default(""),
  size: z.string().trim().min(1).max(12),
  quantity: z.number().int().min(1).max(9),
})).max(50);

function requireStorefrontOrigin(req, res, next) {
  const origin = req.get("origin");
  if (origin && !env.clientOrigins.includes(origin)) return res.status(403).json({ error: "Request origin is not allowed." });
  next();
}

function safeHexEqual(actual, provided) {
  if (!/^[a-f0-9]{64}$/i.test(actual) || !/^[a-f0-9]{64}$/i.test(String(provided || ""))) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(String(provided), "hex"));
}

function paymentConfiguration() {
  if (!env.onlinePaymentsEnabled || !env.razorpayKeyId || !env.razorpayKeySecret || !env.razorpayWebhookSecret) {
    return { ready: false };
  }
  return { ready: true, testMode: env.razorpayKeyId.startsWith("rzp_test_") };
}

async function razorpayRequest(path, body) {
  const authorization = Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${authorization}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Razorpay API rejected an order request.", { status: response.status, code: payload.error?.code || "provider_error" });
    throw new Error("The payment provider could not start checkout.");
  }
  return payload;
}

async function finishVerifiedPayment(order, paymentId) {
  if (order.payment.status === "paid") return order.payment.transactionId === paymentId;
  if (order.payment.status !== "pending") return false;
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, customer: order.customer, "payment.status": "pending" },
    {
      $set: {
        "payment.status": "paid",
        "payment.transactionId": paymentId,
        "payment.paidAt": new Date(),
        reservationExpiresAt: null,
      },
      $push: { statusHistory: { status: order.status, note: "Payment verified by Razorpay.", by: "Razorpay", at: new Date() } },
    },
    { returnDocument: "after" },
  );
  return Boolean(updated);
}

router.use(requireStorefrontOrigin);

const commerceUnavailable = (req, res, next) => {
  if (req.app.locals.phaseOneCommerceDisabled === false) return next();
  return res.status(503).json({ error: "Customer commerce is disabled until the SQL migration is complete." });
};
router.use("/cart", commerceUnavailable);
router.use("/orders", commerceUnavailable);
router.use("/payments", commerceUnavailable);
router.use("/checkout", commerceUnavailable);

router.post("/auth/register", customerRateLimit(10), validate(z.object({
  name: z.string().trim().min(2, "Enter your name.").max(120),
  email: emailInput,
  password: customerPassword,
})), asyncHandler(async (req, res) => {
  const customer = new Customer({ name: req.body.name, email: req.body.email, emailVerified: false, authProvider: "password" });
  await customer.setPassword(req.body.password);
  if (!(await Customer.exists({ email: req.body.email }))) {
    try {
      await customer.save();
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  res.status(202).json({ message: "If an account was created, you can now sign in with that email and password." });
}));

router.post("/auth/login", customerRateLimit(20), validate(z.object({
  email: emailInput,
  password: z.string().min(1).max(128),
})), asyncHandler(async (req, res) => {
  const customer = await Customer.findOne({ email: req.body.email }).select("+passwordHash +failedLogins +lockUntil");
  const invalidMessage = "Email or password is incorrect.";
  const locked = Boolean(customer?.lockUntil && customer.lockUntil > new Date());
  const passwordMatches = await bcrypt.compare(req.body.password, customer?.passwordHash || dummyPasswordHash);
  if (!customer || customer.status !== "active" || locked || !passwordMatches) {
    if (customer?.status === "active" && !locked && !passwordMatches) {
      customer.failedLogins += 1;
      if (customer.failedLogins >= 5) {
        customer.failedLogins = 0;
        customer.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
      await customer.save();
    }
    return res.status(401).json({ error: invalidMessage });
  }
  customer.failedLogins = 0;
  customer.lockUntil = undefined;
  await customer.save();
  issueCustomerSession(res, customer);
  res.json({ customer: publicCustomer(customer) });
}));

router.post("/auth/google", customerRateLimit(20), validate(z.object({
  credential: z.string().min(20).max(10_000),
})), asyncHandler(async (req, res) => {
  if (!googleClient || !env.googleClientId) return res.status(503).json({ error: "Google Sign-In is not configured." });
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: req.body.credential, audience: env.googleClientId });
    payload = ticket.getPayload();
  } catch {
    return res.status(401).json({ error: "Google could not verify this sign-in. Please try again." });
  }
  if (!payload?.email || payload.email_verified !== true || !["accounts.google.com", "https://accounts.google.com"].includes(payload.iss)) {
    return res.status(401).json({ error: "Use a Google account with a verified email address." });
  }
  const email = payload.email.toLowerCase();
  let customer = await Customer.findOne({ email });
  if (customer && customer.status !== "active") return res.status(401).json({ error: "Google could not verify this sign-in. Please try again." });
  if (!customer) {
    try {
      customer = await Customer.create({
        name: String(payload.name || email.split("@")[0]).slice(0, 120),
        email,
        authProvider: "google",
        emailVerified: true,
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      customer = await Customer.findOne({ email });
    }
  } else if (!customer.emailVerified) {
    customer.emailVerified = true;
    await customer.save();
  }
  issueCustomerSession(res, customer);
  res.json({ customer: publicCustomer(customer) });
}));

router.get("/auth/session", (req, res, next) => {
  if (!req.cookies?.[CUSTOMER_SESSION_COOKIE]) return res.json({ signedIn: false });
  return requireCustomer(req, res, (error) => {
    if (error) {
      if (error.status === 401) {
        clearCustomerSession(res);
        return res.json({ signedIn: false });
      }
      return next(error);
    }
    return res.json({ signedIn: true, customer: publicCustomer(req.customer) });
  });
});

router.post("/auth/logout", asyncHandler(async (req, res) => {
  const token = req.cookies?.[CUSTOMER_SESSION_COOKIE];
  if (token) {
    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"], audience: "ads_customer" });
    } catch (error) {
      if (!["TokenExpiredError", "JsonWebTokenError"].includes(error.name)) throw error;
    }
    if (payload?.sub && Number.isInteger(payload.v)) {
      await Customer.updateOne({ _id: payload.sub, tokenVersion: payload.v }, { $inc: { tokenVersion: 1 } });
    }
  }
  clearCustomerSession(res);
  res.json({ ok: true });
}));

router.post("/auth/password/forgot", customerRateLimit(5), (_req, res) => {
  res.status(503).json({ error: "Password recovery email is not configured. Please contact the store." });
});

router.get("/cart", requireCustomer, asyncHandler(async (req, res) => {
  const cart = await CustomerCart.findOne({ customer: req.customer._id }).lean();
  res.json({ items: cart?.items || [] });
}));

router.put("/cart", requireCustomer, validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  const items = await replaceCustomerCart(req.customer._id, req.body.items);
  res.json({ items });
}));

router.post("/cart/merge", requireCustomer, validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  const items = await mergeCustomerCart(req.customer._id, req.body.items);
  res.json({ items });
}));

router.post("/payments/orders", requireCustomer, customerRateLimit(10), validate(z.object({
  items: guestCartInput.min(1, "Your bag is empty."),
  shippingAddress: addressInput,
})), asyncHandler(async (req, res) => {
  const config = paymentConfiguration();
  if (!config.ready) return res.status(503).json({
    error: "Online payment is not configured. Set the Razorpay key ID, key secret, webhook secret, and enable online payments on the server.",
    code: "PAYMENTS_NOT_CONFIGURED",
  });
  const order = await createCustomerOrder({
    customer: req.customer,
    items: req.body.items,
    shippingAddress: req.body.shippingAddress,
  });
  try {
    const providerOrder = await razorpayRequest("orders", {
      amount: Math.round(order.total * 100),
      currency: "INR",
      receipt: order.orderNumber,
      notes: { customerId: String(req.customer._id), orderNumber: order.orderNumber },
    });
    order.payment.providerOrderId = providerOrder.id;
    await order.save();
    res.status(201).json({
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      providerOrderId: providerOrder.id,
      keyId: env.razorpayKeyId,
      amount: providerOrder.amount,
      currency: providerOrder.currency,
      total: order.total,
      testMode: config.testMode,
      reservationExpiresAt: order.reservationExpiresAt,
    });
  } catch (error) {
    const failedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,
        "payment.status": "pending",
        "payment.providerOrderId": { $in: [null, ""] },
      },
      {
        $set: { "payment.status": "failed", status: "cancelled", reservationExpiresAt: null },
        $push: { statusHistory: { status: "cancelled", note: "Payment provider could not start checkout.", by: "System", at: new Date() } },
      },
      { returnDocument: "after" },
    );
    if (failedOrder) {
      await Customer.updateOne(
        { _id: req.customer._id },
        { $inc: { ordersCount: -1, totalSpent: -failedOrder.total } },
      );
    }
    if (error.status) throw error;
    return res.status(502).json({ error: error.message || "The payment provider could not start checkout." });
  }
}));

router.post("/payments/verify", requireCustomer, validate(z.object({
  razorpay_order_id: z.string().min(1).max(100),
  razorpay_payment_id: z.string().min(1).max(100),
  razorpay_signature: z.string().length(64),
})), asyncHandler(async (req, res) => {
  const config = paymentConfiguration();
  if (!config.ready) return res.status(503).json({ error: "Payment verification is not configured." });
  const { razorpay_order_id: providerOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  const expected = crypto.createHmac("sha256", env.razorpayKeySecret).update(`${providerOrderId}|${paymentId}`).digest("hex");
  if (!safeHexEqual(expected, signature)) return res.status(400).json({ error: "Payment signature verification failed." });
  const order = await Order.findOne({ customer: req.customer._id, "payment.providerOrderId": providerOrderId });
  if (!order) throw notFound("Order");
  if (!(await finishVerifiedPayment(order, paymentId))) throw conflict("This order is no longer awaiting payment.");
  res.json({ ok: true, orderNumber: order.orderNumber, paymentStatus: "paid" });
}));

router.post("/payments/cancel", requireCustomer, validate(z.object({ orderId: z.string().min(1).max(100) })), asyncHandler(async (req, res) => {
  const order = await Order.findOneAndUpdate(
    {
      _id: req.body.orderId,
      customer: req.customer._id,
      "payment.status": "pending",
      "payment.providerOrderId": { $in: [null, ""] },
    },
    {
      $set: { "payment.status": "failed", status: "cancelled", reservationExpiresAt: null },
      $push: { statusHistory: { status: "cancelled", note: "Customer cancelled before payment checkout started.", by: "Customer", at: new Date() } },
    },
    { returnDocument: "after" },
  );
  if (!order) throw conflict("The payment provider must confirm cancellation before the order can be released.");
  await Customer.updateOne({ _id: req.customer._id }, { $inc: { ordersCount: -1, totalSpent: -order.total } });
  res.json({ ok: true });
}));

router.post("/payments/webhook", asyncHandler(async (req, res) => {
  const signature = req.get("x-razorpay-signature");
  if (!env.razorpayWebhookSecret || !Buffer.isBuffer(req.body) || !signature) return res.status(503).json({ error: "Payment webhook is not configured." });
  const expected = crypto.createHmac("sha256", env.razorpayWebhookSecret).update(req.body).digest("hex");
  if (!safeHexEqual(expected, signature)) return res.status(400).json({ error: "Invalid payment webhook signature." });
  let event;
  try { event = JSON.parse(req.body.toString("utf8")); } catch { return res.status(400).json({ error: "Invalid webhook payload." }); }
  const eventId = req.get("x-razorpay-event-id");
  if (!eventId || eventId.length > 150) return res.status(400).json({ error: "Missing webhook event ID." });

  const payment = event.payload?.payment?.entity;
  const providerOrderId = payment?.order_id || event.payload?.order?.entity?.id;
  if (providerOrderId && ["payment.captured", "order.paid"].includes(event.event)) {
    const order = await Order.findOne({ "payment.providerOrderId": providerOrderId });
    if (order) {
      if (Number(payment?.amount ?? order.total * 100) !== Math.round(order.total * 100) || (payment?.currency && payment.currency !== "INR")) {
        return res.status(400).json({ error: "Webhook amount does not match the order." });
      }
      const applied = await finishVerifiedPayment(order, payment?.id || "");
      if (!applied) return res.status(409).json({ error: "Payment event does not match a pending order." });
    }
  }
  try {
    await PaymentWebhookEvent.create({ eventId, event: String(event.event || "unknown") });
  } catch (error) {
    if (error.code === 11000) return res.json({ received: true, duplicate: true });
    throw error;
  }
  res.json({ received: true });
}));

router.get("/orders", requireCustomer, asyncHandler(async (req, res) => {
  const orders = await Order.find({ customer: req.customer._id })
    .select("orderNumber items subtotal shippingFee total currency payment status shippingAddress shipping statusHistory createdAt updatedAt")
    .sort({ createdAt: -1 }).limit(100).lean();
  res.json({ orders });
}));

router.get("/orders/:id", requireCustomer, asyncHandler(async (req, res) => {
  res.json({ order: await getOwnedOrder(req.customer._id, req.params.id) });
}));

router.post("/auth/profile", requireCustomer, validate(z.object({
  phone: z.string().trim().max(20).default(""),
})), asyncHandler(async (req, res) => {
  req.customer.phone = req.body.phone;
  await req.customer.save();
  res.json({ customer: publicCustomer(req.customer) });
}));

router.get("/checkout/config", asyncHandler(async (_req, res) => {
  const config = paymentConfiguration();
  const settings = await getSettings();
  res.json({
    onlinePaymentsAvailable: config.ready,
    testMode: config.ready ? config.testMode : null,
    shippingFee: settings.shippingFee,
    freeShippingThreshold: settings.freeShippingThreshold,
  });
}));

export default router;
