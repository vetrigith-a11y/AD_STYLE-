import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { env } from "../config/env.js";
import { customerCommerceSqlEnabled } from "../config/customerCommerce.js";
import { clearCustomerSession, issueCustomerSession, requireCustomer, CUSTOMER_SESSION_COOKIE, customerCookieOptions } from "../middleware/customerAuth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import { asyncHandler } from "../utils/http.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";

const router = Router();
const sqlCommerceEnabled = customerCommerceSqlEnabled();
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

function sqlCommerceUnavailable(res, code, message) {
  return res.status(503).json({ error: message, code });
}

router.use(requireStorefrontOrigin);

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
  const customer = await Customer.findOne({ email: req.body.email }, {
    _id: 1,
    name: 1,
    email: 1,
    phone: 1,
    status: 1,
    passwordHash: 1,
    failedLogins: 1,
    lockUntil: 1,
    tokenVersion: 1,
  }).select("+passwordHash +failedLogins +lockUntil");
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
  let customer = await Customer.findOne({ email }, {
    _id: 1,
    name: 1,
    email: 1,
    phone: 1,
    status: 1,
    authProvider: 1,
    emailVerified: 1,
    tokenVersion: 1,
  });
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
      customer = await Customer.findOne({ email }, {
        _id: 1,
        name: 1,
        email: 1,
        phone: 1,
        status: 1,
        authProvider: 1,
        emailVerified: 1,
        tokenVersion: 1,
      });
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
  if (!sqlCommerceEnabled) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  return res.json(await customerCommerceSql.getCart(req.customer._id));
}));

router.put("/cart", requireCustomer, validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  const items = await customerCommerceSql.replaceCart(req.customer._id, req.body.items);
  res.json({ items });
}));

router.post("/cart/merge", requireCustomer, validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  const items = await customerCommerceSql.mergeCart(req.customer._id, req.body.items);
  res.json({ items });
}));

router.post("/payments/orders", requireCustomer, customerRateLimit(10), (_req, res) => {
  const enabled = sqlCommerceEnabled;
  return sqlCommerceUnavailable(
    res,
    enabled ? "SQL_CHECKOUT_NOT_READY" : "COMMERCE_SQL_DISABLED",
    enabled
      ? "SQL order creation is prepared, but the payment-provider handoff is not integrated."
      : "Checkout is unavailable until SQL commerce is enabled.",
  );
});

router.post("/payments/verify", requireCustomer, (_req, res) => {
  return sqlCommerceUnavailable(res, "SQL_PAYMENT_NOT_READY", "SQL payment verification is not ready.");
});

router.post("/payments/cancel", requireCustomer, (_req, res) => {
  return sqlCommerceUnavailable(res, "SQL_PAYMENT_NOT_READY", "SQL payment cancellation is not ready.");
});

router.post("/payments/webhook", (_req, res) => {
  return sqlCommerceUnavailable(res, "SQL_PAYMENT_NOT_READY", "SQL payment webhooks are not ready.");
});

router.get("/orders", requireCustomer, asyncHandler(async (req, res) => {
  if (sqlCommerceEnabled) {
    const orders = await customerCommerceSql.listCustomerOrders(req.customer._id);
    return res.json({ orders });
  }
  return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Order history is unavailable until SQL commerce is enabled.");
}));

router.get("/orders/:id", requireCustomer, asyncHandler(async (req, res) => {
  if (sqlCommerceEnabled) {
    return res.json({ order: await customerCommerceSql.getOwnedOrder(req.customer._id, req.params.id) });
  }
  return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Order history is unavailable until SQL commerce is enabled.");
}));

router.post("/auth/profile", requireCustomer, validate(z.object({
  phone: z.string().trim().max(20).default(""),
})), asyncHandler(async (req, res) => {
  req.customer.phone = req.body.phone;
  await req.customer.save();
  res.json({ customer: publicCustomer(req.customer) });
}));

router.get("/checkout/config", asyncHandler(async (_req, res) => {
  if (!sqlCommerceEnabled) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
  const settings = await customerCommerceSql.getCheckoutSettings();
  res.json({
    onlinePaymentsAvailable: false,
    testMode: null,
    shippingFee: settings.shippingFee,
    freeShippingThreshold: settings.freeShippingThreshold,
  });
}));

export default router;
