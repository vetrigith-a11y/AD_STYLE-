import { Router } from "express";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import AdminUser from "../models/AdminUser.js";
import { getSettings, Notification, Setting } from "../models/misc.js";
import { asyncHandler, badRequest, conflict, notFound } from "../utils/http.js";
import { optionalEmail, passwordRule, usernameRule } from "./auth.js";

/* ================= Store settings ================= */
export const settings = Router();

settings.get("/", asyncHandler(async (_req, res) => {
  res.json({ settings: await getSettings() });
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
  const updated = await Setting.findOneAndUpdate({ key: "store" }, { $set: req.body }, { upsert: true, new: true, runValidators: true });
  res.json({ settings: updated });
}));

/* ================= Admin users (owner only) ================= */
export const users = Router();
users.use(can("users:manage"));

users.get("/", asyncHandler(async (_req, res) => {
  const list = await AdminUser.find().sort({ createdAt: 1 });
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
  if (username && (await AdminUser.exists({ username }))) throw conflict("That username is taken.");
  if (email && (await AdminUser.exists({ email }))) throw conflict("An admin with this email already exists.");
  const user = new AdminUser({ name: req.body.name, username, email, role: req.body.role });
  await user.setPassword(req.body.password);
  await user.save();
  res.status(201).json({ user: user.toSafeJSON() });
}));

users.patch("/:id", validate(z.object({
  role: z.enum(["owner", "manager", "staff"]).optional(),
  active: z.boolean().optional(),
})), asyncHandler(async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) throw notFound("Admin user");
  if (String(user._id) === String(req.user._id)) throw badRequest("You cannot change your own role or access.");
  const losingOwner = user.role === "owner" && ((req.body.role && req.body.role !== "owner") || req.body.active === false);
  if (losingOwner && (await AdminUser.countDocuments({ role: "owner", active: true })) <= 1) throw badRequest("The store needs at least one active owner.");
  if (req.body.role) user.role = req.body.role;
  if (req.body.active !== undefined) {
    user.active = req.body.active;
    if (!req.body.active) user.tokenVersion += 1; // ends their sessions
  }
  await user.save();
  res.json({ user: user.toSafeJSON() });
}));

/* ================= Notifications ================= */
export const notifications = Router();

const typesFor = (prefs) => [
  ...(prefs?.newOrders !== false ? ["order"] : []),
  ...(prefs?.lowStock !== false ? ["low-stock", "out-of-stock"] : []),
  ...(prefs?.reviews !== false ? ["review"] : []),
];

notifications.get("/", asyncHandler(async (req, res) => {
  const filter = { type: { $in: typesFor(req.user.notificationPrefs) } };
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(30).lean(),
    Notification.countDocuments({ ...filter, readBy: { $ne: req.user._id } }),
  ]);
  res.json({
    unread,
    items: items.map(({ readBy, ...item }) => ({ ...item, read: readBy.some((id) => String(id) === String(req.user._id)) })),
  });
}));

notifications.post("/read-all", asyncHandler(async (req, res) => {
  await Notification.updateMany({ readBy: { $ne: req.user._id } }, { $addToSet: { readBy: req.user._id } });
  res.json({ ok: true });
}));

notifications.post("/:id/read", asyncHandler(async (req, res) => {
  await Notification.updateOne({ _id: req.params.id }, { $addToSet: { readBy: req.user._id } });
  res.json({ ok: true });
}));
