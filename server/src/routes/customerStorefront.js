import crypto from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { env } from "../config/env.js";
import {
  customerCommerceSqlEnabled,
  isCommerceSqlUnavailable,
  offlineCloudCheckoutEnabled,
} from "../config/customerCommerce.js";
import { cloudCheckoutService, toCloudOrderDto } from "../services/cloudCheckoutService.js";
import { sqlHealthBreakers } from "../services/sqlHealthBreaker.js";
import { clearCustomerSession, issueCustomerSession, requireCustomer, CUSTOMER_SESSION_COOKIE, customerCookieOptions } from "../middleware/customerAuth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import { asyncHandler, HttpError } from "../utils/http.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import {
  captureRazorpayPayment,
  createRazorpayOrder,
  extractSafePaymentDetails,
  fetchRazorpayPayment,
  getRazorpayConfig,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from "../services/razorpay.js";

const router = Router();
const sqlCommerceEnabled = customerCommerceSqlEnabled();
const googleClient = env.googleClientId ? new OAuth2Client(env.googleClientId) : null;
const GOOGLE_OAUTH_STATE_COOKIE = "ads_google_oauth_state";
const GOOGLE_OAUTH_CALLBACK_PATH = "/api/public/customer/auth/google/callback";
const GOOGLE_STATE_AUDIENCE = "ads_google_oauth";
const googleRedirectConfigured = () => Boolean(env.googleClientId && env.googleClientSecret);

function safeReturnPath(value) {
  const raw = String(value || "").trim();
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  if (raw.length > 300) return "/";
  return raw;
}

function appendQuery(path, params) {
  const base = safeReturnPath(path);
  const url = new URL(base, "https://adstyle.invalid");
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  });
  return `${url.pathname}${url.search}${url.hash}`;
}

function allowedOAuthOrigins() {
  return [...new Set([
    ...env.clientOrigins,
    "https://www.adstyles.in",
    "https://adstyles.in",
    "https://ad-style-client.vercel.app",
  ].map((u) => {
    try { return new URL(u).origin; } catch { return ""; }
  }).filter(Boolean))];
}

function resolveGoogleRedirectUri(req) {
  if (env.googleRedirectUri) return env.googleRedirectUri;
  const allow = allowedOAuthOrigins();
  // Prefer the allowlisted browser Referer origin so the callback matches the exact
  // storefront domain that holds the HttpOnly state cookie (even across Vercel rewrites).
  const rawReferer = String(req.get("referer") || "").trim();
  if (rawReferer) {
    try {
      const refOrigin = new URL(rawReferer).origin;
      if (allow.includes(refOrigin)) return `${refOrigin}${GOOGLE_OAUTH_CALLBACK_PATH}`;
    } catch {
      // ignore invalid Referer
    }
  }
  const rawFwdHost = String(req.get("x-forwarded-host") || "").split(",")[0].trim();
  const rawHost = rawFwdHost || String(req.get("host") || "").trim();
  const rawProto = String(req.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const proto = rawProto === "http" ? "http" : "https";
  if (rawHost) {
    try {
      const candidate = new URL(`${proto}://${rawHost}`).origin;
      if (allow.includes(candidate)) return `${candidate}${GOOGLE_OAUTH_CALLBACK_PATH}`;
    } catch {
      // fall through to primary configured origin
    }
  }
  const fallback = allow.includes("https://www.adstyles.in")
    ? "https://www.adstyles.in"
    : (env.clientOrigins[0] || "https://www.adstyles.in");
  return `${fallback}${GOOGLE_OAUTH_CALLBACK_PATH}`;
}

function oauthStateCookieOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: "lax",
    path: "/api/public/customer/auth/google",
    maxAge: 10 * 60 * 1000,
  };
}

function createGoogleOAuthClient(redirectUri) {
  return new OAuth2Client(env.googleClientId, env.googleClientSecret, redirectUri);
}

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function findOrCreateGoogleCustomer(payload) {
  if (!payload?.email || payload.email_verified !== true || !["accounts.google.com", "https://accounts.google.com"].includes(payload.iss)) {
    return { error: "Use a Google account with a verified email address." };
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
  if (customer && customer.status !== "active") {
    return { error: "Google could not verify this sign-in. Please try again." };
  }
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
  return { customer };
}
const dummyPasswordHash = bcrypt.hashSync("invalid customer password", 12);
const publicCustomer = (customer) => ({ id: String(customer._id), name: customer.name, email: customer.email, phone: customer.phone || "" });
const customerRateLimit = (limit, windowMs = 15 * 60 * 1000) => rateLimit({
  windowMs,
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
  const result = await findOrCreateGoogleCustomer(payload);
  if (result.error || !result.customer) return res.status(401).json({ error: result.error || "Google could not verify this sign-in. Please try again." });
  issueCustomerSession(res, result.customer);
  res.json({ customer: publicCustomer(result.customer) });
}));

router.get("/auth/google/config", (_req, res) => {
  const redirectEnabled = googleRedirectConfigured();
  const idTokenEnabled = Boolean(env.googleClientId);
  res.json({
    enabled: redirectEnabled || idTokenEnabled,
    mode: redirectEnabled ? "redirect" : (idTokenEnabled ? "id_token" : "disabled"),
    redirectEnabled,
  });
});

router.get("/auth/google/start", customerRateLimit(20), (req, res) => {
  const returnTo = safeReturnPath(req.query.returnTo);
  if (!googleRedirectConfigured()) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "not_configured" }));
  }
  const redirectUri = resolveGoogleRedirectUri(req);
  const state = crypto.randomBytes(24).toString("base64url");
  const signedState = jwt.sign(
    { state, returnTo, redirectUri, aud: GOOGLE_STATE_AUDIENCE },
    env.jwtSecret,
    { expiresIn: "10m", algorithm: "HS256" },
  );
  res.cookie(GOOGLE_OAUTH_STATE_COOKIE, signedState, oauthStateCookieOptions());
  const oauthClient = createGoogleOAuthClient(redirectUri);
  const authUrl = oauthClient.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email", "profile"],
    state,
    prompt: "select_account",
  });
  return res.redirect(302, authUrl);
});

router.get("/auth/google/callback", customerRateLimit(20), asyncHandler(async (req, res) => {
  const clearOpts = oauthStateCookieOptions();
  delete clearOpts.maxAge;
  const rawStateCookie = req.cookies?.[GOOGLE_OAUTH_STATE_COOKIE];
  res.clearCookie(GOOGLE_OAUTH_STATE_COOKIE, clearOpts);

  let statePayload = null;
  if (rawStateCookie) {
    try {
      statePayload = jwt.verify(rawStateCookie, env.jwtSecret, { algorithms: ["HS256"], audience: GOOGLE_STATE_AUDIENCE });
    } catch {
      statePayload = null;
    }
  }
  const returnTo = safeReturnPath(statePayload?.returnTo);

  if (req.query.error) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "cancelled" }));
  }
  if (!googleRedirectConfigured()) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "not_configured" }));
  }
  const returnedState = String(req.query.state || "");
  const code = String(req.query.code || "");
  if (!statePayload?.state || !statePayload?.redirectUri || !timingSafeEqualString(statePayload.state, returnedState)) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "state_mismatch" }));
  }
  if (!code || code.length > 2048) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "missing_code" }));
  }

  let payload;
  try {
    const oauthClient = createGoogleOAuthClient(statePayload.redirectUri);
    const { tokens } = await oauthClient.getToken({ code, redirect_uri: statePayload.redirectUri });
    if (!tokens?.id_token) {
      return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "no_id_token" }));
    }
    const ticket = await oauthClient.verifyIdToken({ idToken: tokens.id_token, audience: env.googleClientId });
    payload = ticket.getPayload();
  } catch {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "exchange_failed" }));
  }

  const result = await findOrCreateGoogleCustomer(payload);
  if (result.error || !result.customer) {
    return res.redirect(302, appendQuery(returnTo, { googleAuth: "error", reason: "unverified_account" }));
  }
  issueCustomerSession(res, result.customer);
  return res.redirect(302, appendQuery(returnTo, { googleAuth: "ok" }));
}));

function handleAuthSession(req, res, next) {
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
}

router.get("/auth/session", handleAuthSession);
router.get("/me", handleAuthSession);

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

const canUseCloudFallback = () => offlineCloudCheckoutEnabled();

function runCommerceSql(op) {
  return canUseCloudFallback() ? sqlHealthBreakers.commerceSql.run(op) : op();
}

function mergeDeduplicatedOrders(sqlOrders = [], cloudOrders = []) {
  const byProviderOrder = new Set();
  const bySqlId = new Set();
  const out = [];
  for (const order of sqlOrders) {
    if (order?.payment?.providerOrderId) byProviderOrder.add(order.payment.providerOrderId);
    if (order?._id) bySqlId.add(String(order._id));
    out.push({
      ...order,
      orderType: order.orderType || "ONLINE",
      salesChannel: order.salesChannel || "WEBSITE",
      source: order.source === "CLOUD_FALLBACK" ? "CLOUD_FALLBACK" : "SQL_LIVE",
      syncStatus: order.syncStatus || "synced_to_sql",
    });
  }
  for (const order of cloudOrders) {
    const pid = order?.payment?.providerOrderId;
    const sqlId = order?.offlineSync?.sqlOrderId;
    if ((pid && byProviderOrder.has(pid)) || (sqlId && bySqlId.has(String(sqlId)))) continue;
    out.push(order);
  }
  out.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return out;
}

router.get("/cart", requireCustomer, customerRateLimit(60), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled) {
    if (canUseCloudFallback()) return res.json(await cloudCheckoutService.getCart(req.customer._id));
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  }
  try {
    return res.json(await runCommerceSql(() => customerCommerceSql.getCart(req.customer._id)));
  } catch (error) {
    if (canUseCloudFallback() && isCommerceSqlUnavailable(error)) {
      return res.json(await cloudCheckoutService.getCart(req.customer._id));
    }
    throw error;
  }
}));

router.put("/cart", requireCustomer, customerRateLimit(60), validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled) {
    if (canUseCloudFallback()) return res.json(await cloudCheckoutService.replaceCart(req.customer._id, req.body.items));
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  }
  try {
    const items = await runCommerceSql(() => customerCommerceSql.replaceCart(req.customer._id, req.body.items));
    return res.json({ items });
  } catch (error) {
    if (canUseCloudFallback() && isCommerceSqlUnavailable(error)) {
      return res.json(await cloudCheckoutService.replaceCart(req.customer._id, req.body.items));
    }
    throw error;
  }
}));

router.post("/cart/merge", requireCustomer, customerRateLimit(60), validate(z.object({ items: guestCartInput })), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled) {
    if (canUseCloudFallback()) return res.json(await cloudCheckoutService.mergeCart(req.customer._id, req.body.items));
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Customer cart storage is unavailable until SQL commerce is enabled.");
  }
  try {
    const items = await runCommerceSql(() => customerCommerceSql.mergeCart(req.customer._id, req.body.items));
    return res.json({ items });
  } catch (error) {
    if (canUseCloudFallback() && isCommerceSqlUnavailable(error)) {
      return res.json(await cloudCheckoutService.mergeCart(req.customer._id, req.body.items));
    }
    throw error;
  }
}));

const shippingAddressInput = z.object({
  fullName: z.string().trim().min(2, "Enter the recipient's name.").max(120),
  phone: z.string().trim().regex(/^[+\d][\d\s-]{6,18}$/, "Enter a valid phone number."),
  line1: z.string().trim().min(3, "Enter the delivery address.").max(200),
  line2: z.string().trim().max(200).optional().default(""),
  city: z.string().trim().min(2, "Enter the city.").max(80),
  state: z.string().trim().min(2, "Enter the state.").max(80),
  postalCode: z.string().trim().regex(/^[A-Za-z0-9 -]{3,10}$/, "Enter a valid PIN code."),
  country: z.string().trim().max(60).optional().default("India"),
});

function requireOnlinePayments(res) {
  if (!sqlCommerceEnabled && !canUseCloudFallback()) {
    sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
    return null;
  }
  const rzp = getRazorpayConfig();
  if (!rzp.onlinePaymentsAvailable) {
    sqlCommerceUnavailable(
      res,
      "ONLINE_PAYMENTS_DISABLED",
      "Online payments are not enabled yet. Configure Razorpay keys and ONLINE_PAYMENTS_ENABLED=true on the server.",
    );
    return null;
  }
  return rzp;
}

function toPaise(amountInr) {
  return Math.round((Number(amountInr) + Number.EPSILON) * 100);
}

function ensureSqlCommerceReady(_req, res, next) {
  if (!sqlCommerceEnabled) {
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
  }
  return next();
}

function ensureOnlinePaymentsReady(req, res, next) {
  const rzp = requireOnlinePayments(res);
  if (!rzp) return undefined;
  req.razorpayConfig = rzp;
  return next();
}

router.post("/payments/orders", requireCustomer, customerRateLimit(15), ensureOnlinePaymentsReady, validate(z.object({
  items: guestCartInput.min(1, "Your bag is empty."),
  shippingAddress: shippingAddressInput,
  notes: z.string().trim().max(1000).optional().default(""),
  idempotencyKey: z.string().trim().max(120).optional().default(""),
})), asyncHandler(async (req, res) => {
  const rzp = req.razorpayConfig;
  const customerInput = {
    id: String(req.customer._id),
    name: req.body.shippingAddress.fullName || req.customer.name,
    email: req.customer.email,
    phone: req.body.shippingAddress.phone,
  };

  let useCloud = !sqlCommerceEnabled && canUseCloudFallback();
  let order = null;
  let reservationExpiresAt = null;

  if (!useCloud) {
    try {
      const created = await runCommerceSql(() => customerCommerceSql.createCustomerOrder({
        customer: customerInput,
        items: req.body.items,
        shippingAddress: req.body.shippingAddress,
        testMode: rzp.testMode === true,
        notes: req.body.notes,
      }));
      order = created.order;
      reservationExpiresAt = created.reservationExpiresAt;
    } catch (error) {
      if (canUseCloudFallback() && isCommerceSqlUnavailable(error)) {
        useCloud = true;
      } else {
        throw error;
      }
    }
  }

  if (useCloud) {
    const cloudCreated = await cloudCheckoutService.createCloudOrder({
      customer: customerInput,
      items: req.body.items,
      shippingAddress: req.body.shippingAddress,
      testMode: rzp.testMode === true,
      notes: req.body.notes,
      idempotencyKey: req.get("idempotency-key") || req.body.idempotencyKey || "",
    });
    const cloudOrder = cloudCreated.order;
    if (cloudCreated.duplicate && cloudOrder.payment?.providerOrderId) {
      return res.status(200).json({
        orderId: String(cloudOrder._id),
        orderNumber: cloudOrder.orderNumber,
        orderType: "ONLINE",
        salesChannel: "WEBSITE",
        source: "CLOUD_FALLBACK",
        subtotal: cloudOrder.subtotal,
        shippingFee: cloudOrder.shippingFee,
        total: cloudOrder.total,
        amount: toPaise(cloudOrder.total),
        currency: cloudOrder.currency || "INR",
        keyId: rzp.keyId,
        providerOrderId: cloudOrder.payment.providerOrderId,
        testMode: rzp.testMode === true,
        reservationExpiresAt: cloudOrder.reservationExpiresAt,
        shippingAddress: cloudOrder.shippingAddress,
      });
    }
    let providerOrder;
    try {
      providerOrder = await createRazorpayOrder({
        amountPaise: toPaise(cloudOrder.total),
        currency: cloudOrder.currency || "INR",
        receipt: cloudOrder.orderNumber,
        notes: {
          orderId: String(cloudOrder._id),
          orderNumber: cloudOrder.orderNumber,
          source: "CLOUD_FALLBACK",
          orderType: "ONLINE",
          salesChannel: "WEBSITE",
          customerEmail: req.customer.email,
          city: req.body.shippingAddress.city,
        },
      });
    } catch (error) {
      await cloudCheckoutService.releaseUnpaidOrder(cloudOrder._id, "provider_order_failed").catch(() => {});
      throw new HttpError(502, error?.message || "Could not start payment with Razorpay. Please try again.");
    }
    await cloudCheckoutService.attachProviderOrder({ orderId: cloudOrder._id, providerOrderId: providerOrder.id });
    return res.status(201).json({
      orderId: String(cloudOrder._id),
      orderNumber: cloudOrder.orderNumber,
      orderType: "ONLINE",
      salesChannel: "WEBSITE",
      source: "CLOUD_FALLBACK",
      subtotal: cloudOrder.subtotal,
      shippingFee: cloudOrder.shippingFee,
      total: cloudOrder.total,
      amount: toPaise(cloudOrder.total),
      currency: cloudOrder.currency || "INR",
      keyId: rzp.keyId,
      providerOrderId: providerOrder.id,
      testMode: rzp.testMode === true,
      reservationExpiresAt: cloudCreated.reservationExpiresAt,
      shippingAddress: cloudOrder.shippingAddress,
    });
  }

  let providerOrder;
  try {
    providerOrder = await createRazorpayOrder({
      amountPaise: toPaise(order.total),
      currency: order.currency || "INR",
      receipt: order.orderNumber,
      notes: {
        orderId: order.orderId,
        orderNumber: order.orderNumber,
        customerEmail: req.customer.email,
        city: req.body.shippingAddress.city,
      },
    });
  } catch (error) {
    await customerCommerceSql.cancelPendingPayment(order.orderId, "provider_order_failed").catch(() => {});
    throw new HttpError(502, error?.message || "Could not start payment with Razorpay. Please try again.");
  }

  await customerCommerceSql.attachProviderOrder({
    orderId: order.orderId,
    paymentTransactionId: order.currentPaymentTransactionId,
    provider: "razorpay",
    providerOrderId: providerOrder.id,
  });

  return res.status(201).json({
    orderId: order.orderId,
    orderNumber: order.orderNumber,
    orderType: "ONLINE",
    salesChannel: "WEBSITE",
    source: "SQL_LIVE",
    subtotal: order.subtotal,
    shippingFee: order.shippingFee,
    total: order.total,
    amount: toPaise(order.total),
    currency: order.currency || "INR",
    keyId: rzp.keyId,
    providerOrderId: providerOrder.id,
    testMode: rzp.testMode === true,
    reservationExpiresAt,
    shippingAddress: order.shippingAddress,
  });
}));

router.post("/payments/verify", requireCustomer, customerRateLimit(25), ensureOnlinePaymentsReady, validate(z.object({
  razorpay_order_id: z.string().trim().min(5).max(100),
  razorpay_payment_id: z.string().trim().min(5).max(100),
  razorpay_signature: z.string().trim().min(10).max(200),
})), asyncHandler(async (req, res) => {
  const { razorpay_order_id: providerOrderId, razorpay_payment_id: providerPaymentId, razorpay_signature: signature } = req.body;

  // Always check SQL first (when enabled/reachable), then fall back to MongoDB cloud order by providerOrderId.
  let attempt = null;
  let cloudOrder = null;
  if (sqlCommerceEnabled) {
    try {
      attempt = await customerCommerceSql.findPaymentByProviderOrderId("razorpay", providerOrderId);
    } catch (error) {
      if (!isCommerceSqlUnavailable(error)) throw error;
    }
  }
  if (!attempt) {
    cloudOrder = await cloudCheckoutService.findOrderByProviderOrderId(providerOrderId);
  }
  if (attempt && attempt.customerId !== String(req.customer._id)) {
    return res.status(404).json({ error: "Payment order was not found." });
  }
  if (!attempt && (!cloudOrder || String(cloudOrder.customer) !== String(req.customer._id))) {
    return res.status(404).json({ error: "Payment order was not found." });
  }

  if (!verifyRazorpayCheckoutSignature({ orderId: providerOrderId, paymentId: providerPaymentId, signature })) {
    return res.status(400).json({ error: "Payment signature verification failed." });
  }

  let providerPayment = await fetchRazorpayPayment({ paymentId: providerPaymentId });
  const expectedTotal = attempt ? attempt.total : cloudOrder.total;
  const expectedCurrency = String(attempt ? attempt.currency : (cloudOrder.currency || "INR")).toUpperCase();
  const expectedPaise = toPaise(expectedTotal);
  if (providerPayment.order_id && providerPayment.order_id !== providerOrderId) {
    return res.status(409).json({ error: "Payment does not belong to this order." });
  }
  if (Number(providerPayment.amount) !== expectedPaise || String(providerPayment.currency || "").toUpperCase() !== expectedCurrency) {
    return res.status(409).json({ error: "Paid amount or currency does not match the order total." });
  }
  if (providerPayment.status === "authorized") {
    providerPayment = await captureRazorpayPayment({
      paymentId: providerPaymentId,
      amountPaise: expectedPaise,
      currency: expectedCurrency,
    });
  }
  if (providerPayment.status !== "captured") {
    return res.status(409).json({ error: `Payment status is ${providerPayment.status || "unconfirmed"}. Please wait for confirmation.` });
  }

  const paymentDetails = extractSafePaymentDetails(providerPayment);

  if (cloudOrder) {
    const applied = await cloudCheckoutService.applyPaymentResult({
      orderId: cloudOrder._id,
      providerOrderId,
      providerPaymentId,
      status: "paid",
      amount: cloudOrder.total,
      currency: expectedCurrency,
      paymentMethod: paymentDetails.method,
      paymentDetails,
    });
    if (paymentDetails.contact && !req.customer.phone) {
      req.customer.phone = String(paymentDetails.contact).slice(0, 20);
      await req.customer.save().catch(() => {});
    }
    return res.json({
      ok: true,
      duplicate: applied.duplicate,
      requiresManualRefund: applied.requiresManualRefund,
      order: toCloudOrderDto(applied.order),
    });
  }

  const applied = await customerCommerceSql.applyProviderPaymentResult({
    orderId: attempt.orderId,
    paymentTransactionId: attempt.paymentTransactionId,
    provider: "razorpay",
    providerOrderId,
    providerPaymentId,
    status: "paid",
    amount: attempt.total,
    currency: attempt.currency,
    paymentMethod: paymentDetails.method,
    paymentDetails,
  });

  if (paymentDetails.contact && !req.customer.phone) {
    req.customer.phone = String(paymentDetails.contact).slice(0, 20);
    await req.customer.save().catch(() => {});
  }

  const customerOrder = await customerCommerceSql.getOwnedOrder(req.customer._id, attempt.orderId);
  return res.json({
    ok: true,
    duplicate: applied.duplicate,
    requiresManualRefund: applied.requiresManualRefund,
    order: customerOrder,
  });
}));

router.post("/payments/cancel", requireCustomer, customerRateLimit(20), (_req, res, next) => {
  if (!sqlCommerceEnabled && !canUseCloudFallback()) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
  return next();
}, validate(z.object({
  providerOrderId: z.string().trim().min(5).max(100),
  reason: z.string().trim().max(40).optional().default("customer_cancelled"),
})), asyncHandler(async (req, res) => {
  const safeReason = String(req.body.reason || "customer_cancelled").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "customer_cancelled";
  let attempt = null;
  if (sqlCommerceEnabled) {
    try {
      attempt = await customerCommerceSql.findPaymentByProviderOrderId("razorpay", req.body.providerOrderId);
    } catch (error) {
      if (!isCommerceSqlUnavailable(error)) throw error;
    }
  }
  if (attempt) {
    if (attempt.customerId !== String(req.customer._id)) return res.status(404).json({ error: "Payment order was not found." });
    if (attempt.paymentStatus !== "pending" || attempt.orderStatus !== "pending") {
      return res.json({ ok: true, released: 0, status: attempt.paymentStatus });
    }
    const released = await customerCommerceSql.cancelPendingPayment(attempt.orderId, safeReason);
    return res.json({ ok: true, released });
  }
  const cloudOrder = await cloudCheckoutService.findOrderByProviderOrderId(req.body.providerOrderId);
  if (cloudOrder) {
    if (String(cloudOrder.customer) !== String(req.customer._id)) return res.status(404).json({ error: "Payment order was not found." });
    if (cloudOrder.payment?.status !== "pending" || cloudOrder.status !== "pending") {
      return res.json({ ok: true, released: 0, status: cloudOrder.payment?.status || "unknown" });
    }
    const released = await cloudCheckoutService.releaseUnpaidOrder(cloudOrder._id, safeReason);
    return res.json({ ok: true, released });
  }
  if (!sqlCommerceEnabled) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
  return res.status(404).json({ error: "Payment order was not found." });
}));

function isAuthoritativePaymentMatch(payment, { expectedOrderId, expectedTotal, expectedCurrency }) {
  if (!payment || typeof payment !== "object") return { ok: false, code: "missing_payment_entity" };
  const expectedPaise = toPaise(expectedTotal);
  const currency = String(expectedCurrency || "INR").toUpperCase();
  if (expectedOrderId && payment.order_id && payment.order_id !== expectedOrderId) {
    return { ok: false, code: "order_id_mismatch" };
  }
  if (payment.amount !== undefined && payment.amount !== null && Number(payment.amount) !== expectedPaise) {
    return { ok: false, code: "amount_mismatch" };
  }
  if (payment.currency && String(payment.currency).toUpperCase() !== currency) {
    return { ok: false, code: "currency_mismatch" };
  }
  return { ok: true };
}

router.post("/payments/webhook", customerRateLimit(120, 60 * 1000), asyncHandler(async (req, res) => {
  if (!sqlCommerceEnabled && !canUseCloudFallback()) return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "SQL commerce is disabled.");
  const signature = req.get("x-razorpay-signature") || "";
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}), "utf8");
  if (!verifyRazorpayWebhookSignature({ rawBody, signature })) {
    return res.status(400).json({ error: "Invalid webhook signature." });
  }

  let eventPayload;
  try {
    eventPayload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid webhook JSON payload." });
  }

  const eventType = String(eventPayload?.event || "").trim().slice(0, 100);
  const paymentEntity = eventPayload?.payload?.payment?.entity || null;
  const orderEntity = eventPayload?.payload?.order?.entity || null;
  const eventId = String(
    req.get("x-razorpay-event-id")
      || `${eventType}:${paymentEntity?.id || orderEntity?.id || crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24)}`,
  ).slice(0, 150);
  const payloadSha256 = crypto.createHash("sha256").update(rawBody).digest("hex");

  const providerOrderId = String(paymentEntity?.order_id || orderEntity?.id || "").trim();
  const providerPaymentId = String(paymentEntity?.id || "").trim();

  let attempt = null;
  let sqlReachable = sqlCommerceEnabled;
  if (sqlCommerceEnabled) {
    try {
      if (providerOrderId) attempt = await customerCommerceSql.findPaymentByProviderOrderId("razorpay", providerOrderId);
      if (!attempt && providerPaymentId) attempt = await customerCommerceSql.findPaymentByProviderPaymentId("razorpay", providerPaymentId);
    } catch (error) {
      if (isCommerceSqlUnavailable(error)) sqlReachable = false;
      else throw error;
    }
  }

  // If not found in SQL (or SQL is offline), handle cloud fallback order idempotently in MongoDB.
  if (!attempt) {
    let cloudOrder = null;
    if (providerOrderId) cloudOrder = await cloudCheckoutService.findOrderByProviderOrderId(providerOrderId);
    if (!cloudOrder && providerPaymentId) cloudOrder = await cloudCheckoutService.findOrderByProviderPaymentId(providerPaymentId);
    if (cloudOrder || !sqlReachable) {
      const acceptedCloud = await cloudCheckoutService.acceptWebhook({ eventId, eventType, payloadSha256 });
      if (acceptedCloud.duplicate) return res.json({ ok: true, duplicate: true });
      try {
        if (!cloudOrder) {
          await cloudCheckoutService.finishWebhook({ eventId, state: "ignored", failureCode: "order_not_found" });
          return res.json({ ok: true, ignored: true });
        }
        if (eventType === "payment.captured" || eventType === "order.paid") {
          let authoritativePayment = paymentEntity;
          if (!authoritativePayment && providerPaymentId) {
            authoritativePayment = await fetchRazorpayPayment({ paymentId: providerPaymentId });
          }
          const match = isAuthoritativePaymentMatch(authoritativePayment, {
            expectedOrderId: cloudOrder.payment?.providerOrderId || providerOrderId,
            expectedTotal: cloudOrder.total,
            expectedCurrency: cloudOrder.currency || "INR",
          });
          if (!match.ok) {
            await cloudCheckoutService.finishWebhook({ eventId, state: "rejected", failureCode: match.code });
            return res.status(409).json({ error: "Payment details did not match the order." });
          }
          const details = extractSafePaymentDetails(authoritativePayment);
          await cloudCheckoutService.applyPaymentResult({
            orderId: cloudOrder._id,
            providerOrderId: providerOrderId || cloudOrder.payment?.providerOrderId || "",
            providerPaymentId: providerPaymentId || authoritativePayment?.id || "",
            status: "paid",
            amount: cloudOrder.total,
            currency: cloudOrder.currency || "INR",
            paymentMethod: details.method,
            paymentDetails: details,
          });
        } else if (eventType === "payment.authorized") {
          const details = extractSafePaymentDetails(paymentEntity);
          await cloudCheckoutService.applyPaymentResult({
            orderId: cloudOrder._id,
            providerOrderId: providerOrderId || cloudOrder.payment?.providerOrderId || "",
            providerPaymentId: providerPaymentId || paymentEntity?.id || "",
            status: "authorized",
            amount: cloudOrder.total,
            currency: cloudOrder.currency || "INR",
            paymentMethod: details.method,
            paymentDetails: details,
          });
        } else if (eventType === "payment.failed") {
          const details = extractSafePaymentDetails(paymentEntity);
          const failureCode = String(paymentEntity?.error_code || "provider_failed").slice(0, 80);
          await cloudCheckoutService.applyPaymentResult({
            orderId: cloudOrder._id,
            providerOrderId: providerOrderId || cloudOrder.payment?.providerOrderId || "",
            providerPaymentId: providerPaymentId || "",
            status: "failed",
            amount: cloudOrder.total,
            currency: cloudOrder.currency || "INR",
            failureCode,
            paymentMethod: details.method,
            paymentDetails: details,
          });
        }
        await cloudCheckoutService.finishWebhook({ eventId, state: "processed" });
        return res.json({ ok: true });
      } catch (error) {
        await cloudCheckoutService.finishWebhook({ eventId, state: "retryable", failureCode: String(error?.code || "processing_error").slice(0, 80) }).catch(() => {});
        throw error;
      }
    }
  }

  const accepted = await customerCommerceSql.acceptPaymentWebhook({
    provider: "razorpay",
    eventId,
    eventType,
    payloadSha256,
    orderId: attempt?.orderId || null,
    paymentTransactionId: attempt?.paymentTransactionId || null,
  });
  if (accepted.duplicate) return res.json({ ok: true, duplicate: true });

  try {
    if (!attempt) {
      await customerCommerceSql.finishPaymentWebhook({
        provider: "razorpay",
        eventId,
        payloadSha256,
        state: "rejected",
        failureCode: "order_not_found",
      });
      return res.json({ ok: true, ignored: true });
    }

    if (eventType === "payment.captured" || eventType === "order.paid") {
      let authoritativePayment = paymentEntity;
      if (!authoritativePayment && providerPaymentId) {
        authoritativePayment = await fetchRazorpayPayment({ paymentId: providerPaymentId });
      }
      const match = isAuthoritativePaymentMatch(authoritativePayment, {
        expectedOrderId: attempt.providerOrderId || providerOrderId,
        expectedTotal: attempt.total,
        expectedCurrency: attempt.currency || "INR",
      });
      if (!match.ok) {
        await customerCommerceSql.finishPaymentWebhook({
          provider: "razorpay",
          eventId,
          payloadSha256,
          state: "rejected",
          failureCode: match.code,
        });
        return res.status(409).json({ error: "Payment details did not match the order." });
      }
      const details = extractSafePaymentDetails(authoritativePayment);
      await customerCommerceSql.applyProviderPaymentResult({
        orderId: attempt.orderId,
        paymentTransactionId: attempt.paymentTransactionId,
        provider: "razorpay",
        providerOrderId: providerOrderId || attempt.providerOrderId || null,
        providerPaymentId: providerPaymentId || authoritativePayment?.id || null,
        status: "paid",
        amount: attempt.total,
        currency: attempt.currency,
        paymentMethod: details.method,
        paymentDetails: details,
      });
    } else if (eventType === "payment.failed") {
      const details = extractSafePaymentDetails(paymentEntity);
      const failureCode = String(paymentEntity?.error_code || "provider_failed").slice(0, 80);
      await customerCommerceSql.applyProviderPaymentResult({
        orderId: attempt.orderId,
        paymentTransactionId: attempt.paymentTransactionId,
        provider: "razorpay",
        providerOrderId: providerOrderId || attempt.providerOrderId || null,
        providerPaymentId: providerPaymentId || null,
        status: "failed",
        amount: attempt.total,
        currency: attempt.currency,
        failureCode,
        paymentMethod: details.method,
        paymentDetails: details,
      });
    }

    await customerCommerceSql.finishPaymentWebhook({
      provider: "razorpay",
      eventId,
      payloadSha256,
      state: "processed",
    });
    return res.json({ ok: true });
  } catch (error) {
    await customerCommerceSql.finishPaymentWebhook({
      provider: "razorpay",
      eventId,
      payloadSha256,
      state: "retryable",
      failureCode: String(error?.code || "processing_error").slice(0, 80),
      retryAt: new Date(Date.now() + 5 * 60_000),
    }).catch(() => {});
    throw error;
  }
}));

router.get("/orders", requireCustomer, customerRateLimit(60), asyncHandler(async (req, res) => {
  if (sqlCommerceEnabled) {
    if (!canUseCloudFallback()) {
      // Keep Shop PC ON path pure (zero unconditional MongoDB read when cloud fallback is OFF).
      const sqlOrders = await customerCommerceSql.listCustomerOrders(req.customer._id);
      return res.json({ orders: mergeDeduplicatedOrders(sqlOrders, []) });
    }
    const cloudOrders = await cloudCheckoutService.listCustomerOrders(req.customer._id).catch(() => []);
    try {
      const sqlOrders = await runCommerceSql(() => customerCommerceSql.listCustomerOrders(req.customer._id));
      return res.json({ orders: mergeDeduplicatedOrders(sqlOrders, cloudOrders) });
    } catch (error) {
      if (isCommerceSqlUnavailable(error)) {
        return res.json({ orders: cloudOrders });
      }
      throw error;
    }
  }
  if (canUseCloudFallback()) {
    const cloudOrders = await cloudCheckoutService.listCustomerOrders(req.customer._id).catch(() => []);
    return res.json({ orders: cloudOrders });
  }
  return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Order history is unavailable until SQL commerce is enabled.");
}));

router.get("/orders/:id", requireCustomer, customerRateLimit(60), asyncHandler(async (req, res) => {
  if (sqlCommerceEnabled) {
    try {
      const order = await customerCommerceSql.getOwnedOrder(req.customer._id, req.params.id);
      return res.json({ order });
    } catch (error) {
      if (error?.status !== 404 && !(canUseCloudFallback() && isCommerceSqlUnavailable(error))) {
        throw error;
      }
    }
  }
  const cloudOrder = await cloudCheckoutService.getOwnedOrder(req.customer._id, req.params.id);
  if (cloudOrder) return res.json({ order: cloudOrder });
  if (!sqlCommerceEnabled && !canUseCloudFallback()) {
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Order history is unavailable until SQL commerce is enabled.");
  }
  return res.status(404).json({ error: "Order not found." });
}));

router.post("/auth/profile", requireCustomer, customerRateLimit(30), validate(z.object({
  phone: z.string().trim().max(20).regex(/^$|^[+\d][\d\s-]{6,18}$/, "Enter a valid phone number.").default(""),
})), asyncHandler(async (req, res) => {
  req.customer.phone = req.body.phone;
  await req.customer.save();
  res.json({ customer: publicCustomer(req.customer) });
}));

router.get("/checkout/config", asyncHandler(async (_req, res) => {
  const rzp = getRazorpayConfig();
  let settings = null;
  let source = "SQL_LIVE";
  if (sqlCommerceEnabled) {
    try {
      settings = await runCommerceSql(() => customerCommerceSql.getCheckoutSettings());
    } catch (error) {
      if (canUseCloudFallback() && isCommerceSqlUnavailable(error)) {
        settings = await cloudCheckoutService.getCheckoutSettings();
        source = "CLOUD_FALLBACK";
      } else {
        throw error;
      }
    }
  } else if (canUseCloudFallback()) {
    settings = await cloudCheckoutService.getCheckoutSettings();
    source = "CLOUD_FALLBACK";
  } else {
    return sqlCommerceUnavailable(res, "COMMERCE_SQL_DISABLED", "Checkout is unavailable until SQL commerce is enabled.");
  }
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
  res.json({
    onlinePaymentsAvailable: rzp.onlinePaymentsAvailable,
    testMode: rzp.testMode,
    provider: "razorpay",
    currency: "INR",
    methods: ["upi", "card", "netbanking", "wallet"],
    shippingFee: settings.shippingFee,
    freeShippingThreshold: settings.freeShippingThreshold,
    source,
    cloudFallbackEnabled: canUseCloudFallback(),
  });
}));

export default router;
