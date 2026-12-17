import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { clearSession, issueSession, permissionsFor, requireAuth, SESSION_COOKIE } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import AdminUser from "../models/AdminUser.js";
import { asyncHandler, badRequest, HttpError } from "../utils/http.js";

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true, // only failed sign-ins count towards the limit
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again in 15 minutes." },
});

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

/*
 * PASSWORD_POLICY=strict (default): at least 10 characters with letters and a number.
 * PASSWORD_POLICY=basic: at least 4 characters (store owner's choice; weaker).
 */
export const BASIC_PASSWORDS = process.env.PASSWORD_POLICY === "basic";
export const passwordRule = BASIC_PASSWORDS
  ? z.string().min(4, "Use at least 4 characters.").max(128, "Use at most 128 characters.")
  : z.string()
    .min(10, "Use at least 10 characters.")
    .max(128, "Use at most 128 characters.")
    .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), "Use letters and at least one number.");
export const passwordHint = BASIC_PASSWORDS ? "At least 4 characters." : "At least 10 characters, with letters and a number.";

const me = (user) => ({ user: user.toSafeJSON(), permissions: permissionsFor(user.role), passwordHint });

router.post("/login", loginLimiter, validate(z.object({
  // Username or email. `email` is still accepted for older clients.
  login: z.string().trim().max(160).optional(),
  email: z.string().trim().max(160).optional(),
  password: z.string().min(1, "Enter your password.").max(128),
}).refine((body) => body.login || body.email, { path: ["login"], message: "Enter your username or email." })), asyncHandler(async (req, res) => {
  const id = (req.body.login || req.body.email).toLowerCase();
  const user = await AdminUser.findOne({ $or: [{ username: id }, { email: id }] });
  const invalid = new HttpError(401, "Incorrect username or password.");
  if (!user || !user.active) throw invalid;
  if (user.lockUntil && user.lockUntil > new Date()) {
    throw new HttpError(429, "This account is temporarily locked after repeated failed sign-ins. Try again later.");
  }
  if (!(await user.checkPassword(req.body.password))) {
    user.failedLogins += 1;
    if (user.failedLogins >= MAX_FAILED) {
      user.lockUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
      user.failedLogins = 0;
    }
    await user.save();
    throw invalid;
  }
  user.failedLogins = 0;
  user.lockUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();
  issueSession(res, user);
  res.json(me(user));
}));

/** Session probe for the app shell: 200 either way, so a signed-out visit logs no error. */
router.get("/session", (req, res, next) => {
  if (!req.cookies?.[SESSION_COOKIE]) return res.json({ signedIn: false });
  return requireAuth(req, res, (error) => {
    if (error) {
      clearSession(res);
      return res.json({ signedIn: false });
    }
    return res.json({ signedIn: true, ...me(req.user) });
  });
});

router.post("/logout", (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

router.use(requireAuth);

router.get("/me", (req, res) => res.json(me(req.user)));

export const usernameRule = z.string().trim().regex(/^[A-Za-z0-9._-]{3,40}$/, "Use 3–40 letters, numbers, dots, dashes or underscores.");
export const optionalEmail = z.string().trim().email("Enter a valid email address.").max(160).or(z.literal("")).default("");

router.put("/profile", validate(z.object({
  name: z.string().trim().min(2, "Enter your name.").max(80),
  username: usernameRule.or(z.literal("")).default(""),
  email: optionalEmail,
  avatar: z.string().trim().max(500).optional().default(""),
}).refine((body) => body.username || body.email, { path: ["username"], message: "Keep a username or an email to sign in with." })), asyncHandler(async (req, res) => {
  req.user.name = req.body.name;
  req.user.username = req.body.username ? req.body.username.toLowerCase() : undefined;
  req.user.email = req.body.email ? req.body.email.toLowerCase() : undefined;
  req.user.avatar = req.body.avatar;
  await req.user.save();
  res.json(me(req.user));
}));

router.put("/notification-prefs", validate(z.object({
  newOrders: z.boolean(),
  lowStock: z.boolean(),
  reviews: z.boolean(),
})), asyncHandler(async (req, res) => {
  req.user.notificationPrefs = req.body;
  await req.user.save();
  res.json(me(req.user));
}));

router.put("/password", validate(z.object({
  currentPassword: z.string().min(1, "Enter your current password.").max(128),
  newPassword: passwordRule,
})), asyncHandler(async (req, res) => {
  if (!(await req.user.checkPassword(req.body.currentPassword))) throw badRequest("Your current password is incorrect.", { currentPassword: "Incorrect password." });
  if (req.body.currentPassword === req.body.newPassword) throw badRequest("Choose a password different from your current one.", { newPassword: "Same as current password." });
  await req.user.setPassword(req.body.newPassword);
  req.user.tokenVersion += 1; // signs out every other session
  await req.user.save();
  issueSession(res, req.user);
  res.json({ ok: true });
}));

export default router;
