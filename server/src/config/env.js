import dotenv from "dotenv";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("../../", import.meta.url));
dotenv.config({ path: resolve(serverRoot, ".env"), quiet: true });

const list = (value) => (value || "").split(",").map((item) => item.trim()).filter(Boolean);
const defaultAdminClientOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "https://ad-style-studio.vercel.app",
  "https://ad-style-rho.vercel.app",
];

export const env = {
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI || "",
  jwtSecret: process.env.JWT_SECRET || "",
  sessionHours: Math.min(Math.max(Number(process.env.SESSION_HOURS) || 12, 1), 24 * 30),
  clientOrigins: list(process.env.CLIENT_ORIGIN),
  adminClientOrigins: [...new Set([...defaultAdminClientOrigins, ...list(process.env.ADMIN_CLIENT_ORIGINS)])],
  publicUrl: (process.env.PUBLIC_URL || "").replace(/\/+$/, ""),
  googleVisionApiKey: process.env.GOOGLE_VISION_API_KEY || "",
  googleVisionWebDetectionEnabled: process.env.GOOGLE_VISION_WEB_DETECTION_ENABLED === "true",
  uploadDir: (() => {
    const dir = process.env.UPLOAD_DIR || "uploads";
    return isAbsolute(dir) ? dir : resolve(serverRoot, dir);
  })(),
  cookieSecure: process.env.COOKIE_SECURE === "true",
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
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
  if (problems.length) {
    throw new Error(`Invalid server configuration (server/.env):\n  - ${problems.join("\n  - ")}`);
  }
}
