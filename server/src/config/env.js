import dotenv from "dotenv";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("../../", import.meta.url));
const runningTests = process.env.NODE_ENV === "test"
  || process.env.AD_STYLE_TEST_MODE === "1"
  || Boolean(process.env.NODE_TEST_CONTEXT);
if (!runningTests) dotenv.config({ path: resolve(serverRoot, ".env"), quiet: true });

const list = (value) => (value || "").split(",").map((item) => item.trim()).filter(Boolean);
const normalizeOrigin = (value) => {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed;
  }
};
const originList = (value) => [...new Set(list(value).map(normalizeOrigin).filter(Boolean))];
const parseTrustProxy = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "loopback";
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
};
const defaultClientOrigins = [
  "https://www.adstyles.in",
  "https://adstyles.in",
  "https://ad-style-client.vercel.app",
];
const defaultAdminClientOrigins = [
  ...(process.env.NODE_ENV === "production" ? [] : [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
  ]),
  "https://www.adstyletrichy.com",
  "https://adstyletrichy.com",
  "https://ad-style-studio.vercel.app",
  "https://ad-style-rho.vercel.app",
];

export const env = {
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI || "",
  jwtSecret: process.env.JWT_SECRET || "",
  sessionHours: Math.min(Math.max(Number(process.env.SESSION_HOURS) || 12, 1), 24 * 30),
  clientOrigins: [...new Set([...defaultClientOrigins, ...originList(process.env.CLIENT_ORIGIN)])],
  adminClientOrigins: [...new Set([...defaultAdminClientOrigins, ...originList(process.env.ADMIN_CLIENT_ORIGINS)])],
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  publicUrl: (process.env.PUBLIC_URL || "").replace(/\/+$/, ""),
  googleVisionApiKey: process.env.GOOGLE_VISION_API_KEY || "",
  googleVisionWebDetectionEnabled: process.env.GOOGLE_VISION_WEB_DETECTION_ENABLED === "true",
  uploadDir: (() => {
    const dir = process.env.UPLOAD_DIR || "uploads";
    return isAbsolute(dir) ? dir : resolve(serverRoot, dir);
  })(),
  cookieSecure: process.env.COOKIE_SECURE === "true",
  customerCookieSameSite: ["lax", "none", "strict"].includes(String(process.env.CUSTOMER_COOKIE_SAMESITE || "").toLowerCase())
    ? String(process.env.CUSTOMER_COOKIE_SAMESITE).toLowerCase()
    : "strict",
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI || "").trim().replace(/\/+$/, ""),
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || "",
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || "",
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || "",
  checkoutReservationMinutes: Math.min(Math.max(Number(process.env.CHECKOUT_RESERVATION_MINUTES) || 15, 5), 30),
  onlinePaymentsEnabled: process.env.ONLINE_PAYMENTS_ENABLED === "true",
  serverRoot,
};

export function assertRuntimeConfig() {
  const problems = [];
  if (!env.mongoUri) problems.push("MONGODB_URI is not set.");
  if (env.jwtSecret.length < 32) problems.push("JWT_SECRET must be a random string of at least 32 characters.");
  if (env.customerCookieSameSite === "none" && !env.cookieSecure) {
    problems.push("CUSTOMER_COOKIE_SAMESITE=none requires COOKIE_SECURE=true.");
  }
  if (problems.length) {
    throw new Error(`Invalid server configuration (server/.env):\n  - ${problems.join("\n  - ")}`);
  }
}

export { normalizeOrigin, originList, parseTrustProxy };
