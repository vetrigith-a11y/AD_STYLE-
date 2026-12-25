import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { requireCommerceSql, requireCommerceSqlOrOfflineCloud } from "../middleware/requireCommerceSql.js";
import { isCommerceSqlUnavailable, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { listCloudConflictAlerts } from "../services/onlineOrdersAggregator.js";
import { asyncHandler, badRequest, conflict, notFound } from "../utils/http.js";
import { optionalEmail, passwordRule, usernameRule } from "./auth.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";

/* ================= Store settings ================= */
export const settings = Router();
settings.use(requireCommerceSql);

settings.get("/", asyncHandler(async (_req, res) => {
  res.json({ settings: await customerCommerceSql.getStoreSettings() });
}));

settings.put("/", can("settings:write"), validate(z.object({
  storeName: z.string().trim().min(2, "Enter the store name.").max(80),
  tagline: z.string().trim().max(120).default(""),
  logo: z.string().trim().max(500).default(""),
  email: z.string().trim().email("Enter a valid email address.").max(160).or(z.literal("")),
  phone: z.string().trim().max(20).default(""),
  whatsapp: z.string().trim().max(20).default(""),
  address: z.string().trim().max(400).default(""),
  gstin: z.string().trim().toUpperCase().regex(/^$|^[0-9A-Z]{15}$/, "A GSTIN has 15 letters and digits.").default(""),
  shippingFee: z.number().min(0).max(100000),
  freeShippingThreshold: z.number().min(0).max(10_000_000),
  defaultLowStockThreshold: z.number().int().min(0).max(100000),
  sigmaLowStockThreshold: z.number().int().min(0).max(100000).default(5),
  sigmaPricesEnabled: z.boolean().default(false),
  invoiceFooter: z.string().trim().max(300).default(""),
  dashboardBackground: z.string().trim().max(500).default(""),
})), asyncHandler(async (req, res) => {
  res.json({ settings: await customerCommerceSql.setStoreSettings(req.body) });
}));

/* ================= Admin users (owner only) ================= */
export const users = Router();
users.use(can("users:manage"));

users.get("/", asyncHandler(async (req, res) => {
  const list = await req.app.locals.adminAuthRepository.findUsers();
  res.json({ users: list.map((user) => user.toSafeJSON()) });
}));

users.post("/", validate(z.object({
  name: z.string().trim().min(2, "Enter a name.").max(80),
  username: usernameRule.or(z.literal("")).default(""),
  email: optionalEmail,
  role: z.enum(["owner", "manager", "staff"]),
  password: passwordRule,
}).refine((body) => body.username || body.email, { path: ["username"], message: "Give a username or an email to sign in with." })), asyncHandler(async (req, res) => {
  const username = req.body.username.toLowerCase() || undefined;
  const email = req.body.email.toLowerCase() || undefined;
  const repository = req.app.locals.adminAuthRepository;
  if (username && (await repository.existsByUsername(username))) throw conflict("That username is taken.");
  if (email && (await repository.existsByEmail(email))) throw conflict("An admin with this email already exists.");
  const user = await repository.createUser({
    name: req.body.name,
    username,
    email,
    role: req.body.role,
    passwordHash: await bcrypt.hash(req.body.password, 12),
  });
  res.status(201).json({ user: user.toSafeJSON() });
}));

users.patch("/:id", validate(z.object({
  role: z.enum(["owner", "manager", "staff"]).optional(),
  active: z.boolean().optional(),
})), asyncHandler(async (req, res) => {
  const outcome = await req.app.locals.adminAuthRepository.updateAccess({
    id: req.params.id,
    actorId: req.user._id,
    role: req.body.role,
    active: req.body.active,
    invalidateSessions: req.body.active === false,
  });
  if (outcome.error === "missing") throw notFound("Admin user");
  if (outcome.error === "self") throw badRequest("You cannot change your own role or access.");
  if (outcome.error === "lastOwner") throw badRequest("The store needs at least one active owner.");
  if (!outcome.user) throw notFound("Admin user");
  res.json({ user: outcome.user.toSafeJSON() });
}));

/* ================= Notifications ================= */
export const notifications = Router();
notifications.use(requireCommerceSqlOrOfflineCloud);

const typesFor = (prefs) => [
  ...(prefs?.newOrders !== false ? ["order"] : []),
  ...(prefs?.lowStock !== false ? ["low-stock", "out-of-stock"] : []),
  ...(prefs?.reviews !== false ? ["review"] : []),
];
notifications.get("/", asyncHandler(async (req, res) => {
  let base = { items: [], unread: 0 };
  try {
    base = await customerCommerceSql.listNotifications(req.user._id, typesFor(req.user.notificationPrefs));
  } catch (error) {
    if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
  }
  const cloudAlerts = await listCloudConflictAlerts();
  if (!cloudAlerts.length) return res.json(base);
  const items = [...cloudAlerts, ...(base.items || [])].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return res.json({ items, unread: Number(base.unread || 0) + cloudAlerts.length });
}));

notifications.post("/read-all", asyncHandler(async (req, res) => {
  await customerCommerceSql.markAllNotificationsRead(req.user._id);
  res.json({ ok: true });
}));

notifications.post("/:id/read", asyncHandler(async (req, res) => {
  await customerCommerceSql.markNotificationRead(req.user._id, req.params.id);
  res.json({ ok: true });
}));
