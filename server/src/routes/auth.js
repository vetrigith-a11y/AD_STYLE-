import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { clearSession, issueSession, permissionsFor, requireAuth, SESSION_COOKIE } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { validate } from "../middleware/validate.js";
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

const me = (user) => ({ user: user.toSafeJSON(), permissions: permissionsFor(user), passwordHint });
const dummyPasswordHash = bcrypt.hashSync("invalid admin password", 12);

router.post("/login", loginLimiter, validate(z.object({
  // Username or email. `email` is still accepted for older clients.
  login: z.string().trim().max(160).optional(),
  email: z.string().trim().max(160).optional(),
  password: z.string().min(1, "Enter your password.").max(128),
}).refine((body) => body.login || body.email, { path: ["login"], message: "Enter your username or email." })), asyncHandler(async (req, res) => {
  const id = (req.body.login || req.body.email).toLowerCase();
  const repository = req.app.locals.adminAuthRepository;
  const user = await repository.findByLogin(id);
  const invalid = new HttpError(401, "Incorrect username or password.");
  if (!user || !user.active) {
    await bcrypt.compare(req.body.password, dummyPasswordHash);
    throw invalid;
  }
  if (user.lockUntil && user.lockUntil > new Date()) {
    await bcrypt.compare(req.body.password, dummyPasswordHash);
    throw invalid;
  }
  if (!(await bcrypt.compare(req.body.password, user.passwordHash || dummyPasswordHash))) {
    await repository.recordFailedLogin(user._id);
    throw invalid;
  }
  if (!(await repository.recordSuccessfulLogin(user._id))) throw invalid;
  const updatedUser = await repository.findById(user._id);
  if (!updatedUser) throw invalid;
  issueSession(res, updatedUser);
  res.json(me(updatedUser));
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

router.post("/logout", asyncHandler(async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  clearSession(res);
  if (token) {
    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] });
    } catch (error) {
      if (!(error instanceof jwt.JsonWebTokenError)) throw error;
    }
    if (payload && typeof payload === "object" && typeof payload.sub === "string" && Number.isInteger(payload.v)) {
      await req.app.locals.adminAuthRepository.revokeSessions(payload.sub, payload.v);
    }
  }
  res.json({ ok: true });
}));

router.use(requireAuth);

router.get("/me", (req, res) => res.json(me(req.user)));

export const usernameRule = z.string().trim().regex(/^[A-Za-z0-9._-]{3,40}$/, "Use 3–40 letters, numbers, dots, dashes or underscores.");
export const optionalEmail = z.string().trim().email("Enter a valid email address.").max(160).or(z.literal("")).default("");

export const safeAvatarRule = z.string().trim().max(500).optional().default("").refine((value) => {
  if (!value) return true;
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}, "Use an uploaded path or an https:// image link.");

router.put("/profile", validate(z.object({
  name: z.string().trim().min(2, "Enter your name.").max(80),
  username: usernameRule.or(z.literal("")).default(""),
  email: optionalEmail,
  avatar: safeAvatarRule,
}).refine((body) => body.username || body.email, { path: ["username"], message: "Keep a username or an email to sign in with." })), asyncHandler(async (req, res) => {
  const user = await req.app.locals.adminAuthRepository.updateProfile(req.user._id, {
    ...req.body,
    username: req.body.username.toLowerCase(),
    email: req.body.email.toLowerCase(),
  });
  if (!user) throw new HttpError(401, "Your session is no longer valid. Please sign in again.");
  res.json(me(user));
}));

router.put("/notification-prefs", validate(z.object({
  newOrders: z.boolean(),
  lowStock: z.boolean(),
  reviews: z.boolean(),
})), asyncHandler(async (req, res) => {
  const user = await req.app.locals.adminAuthRepository.updateNotificationPrefs(req.user._id, req.body);
  if (!user) throw new HttpError(401, "Your session is no longer valid. Please sign in again.");
  res.json(me(user));
}));

router.put("/password", validate(z.object({
  currentPassword: z.string().min(1, "Enter your current password.").max(128),
  newPassword: passwordRule,
})), asyncHandler(async (req, res) => {
  if (!(await bcrypt.compare(req.body.currentPassword, req.user.passwordHash || dummyPasswordHash))) throw badRequest("Your current password is incorrect.", { currentPassword: "Incorrect password." });
  if (req.body.currentPassword === req.body.newPassword) throw badRequest("Choose a password different from your current one.", { newPassword: "Same as current password." });
  const passwordHash = await bcrypt.hash(req.body.newPassword, 12);
  const user = await req.app.locals.adminAuthRepository.updatePassword(req.user._id, passwordHash);
  if (!user) throw new HttpError(401, "Your session is no longer valid. Please sign in again.");
  issueSession(res, user);
  res.json({ ok: true });
}));

export default router;
