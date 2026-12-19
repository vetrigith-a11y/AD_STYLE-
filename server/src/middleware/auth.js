import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { adminAuthRepository } from "../services/adminAuthRepository.js";
import { HttpError, forbidden } from "../utils/http.js";

export const SESSION_COOKIE = "ads_admin_session";

export const ROLES = ["owner", "manager", "staff"];

/**
 * Permission map. Every admin route declares the permission it needs; the client
 * receives the user's permission list from /auth/me and hides actions it cannot take.
 */
export const PERMISSIONS = {
  "catalog:write": ["owner", "manager"],
  "catalog:delete": ["owner", "manager"],
  "orders:write": ["owner", "manager", "staff"],
  "customers:write": ["owner", "manager"],
  "inventory:write": ["owner", "manager", "staff"],
  "marketing:write": ["owner", "manager"],
  "reviews:write": ["owner", "manager", "staff"],
  "reports:read": ["owner", "manager"],
  "settings:write": ["owner"],
  "users:manage": ["owner"],
};

export const permissionsFor = (user) => Array.isArray(user?.permissions) ? user.permissions : [];

const cookieOptions = () => ({ httpOnly: true, sameSite: "strict", secure: env.cookieSecure, path: "/api" });

export function issueSession(res, user) {
  const token = jwt.sign({ sub: String(user._id), v: user.tokenVersion }, env.jwtSecret, {
    expiresIn: `${env.sessionHours}h`,
    algorithm: "HS256",
  });
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: env.sessionHours * 3600 * 1000 });
}

export function clearSession(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

export async function requireAuth(req, _res, next) {
  try {
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new HttpError(401, "Please sign in.");
    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] });
    } catch {
      throw new HttpError(401, "Your session has expired. Please sign in again.");
    }
    const repository = req.app.locals.adminAuthRepository || adminAuthRepository;
    const user = await repository.findById(payload.sub);
    if (!user || !user.active || user.tokenVersion !== payload.v) {
      throw new HttpError(401, "Your session is no longer valid. Please sign in again.");
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

export const can = (permission) => {
  if (!PERMISSIONS[permission]) throw new Error(`Unknown permission ${permission}`);
  return (req, _res, next) => {
    if (!req.user || !req.user.permissions.includes(permission)) return next(forbidden());
    return next();
  };
};
