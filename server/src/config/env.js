import dotenv from "dotenv";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("../../", import.meta.url));
dotenv.config({ path: resolve(serverRoot, ".env"), quiet: true });

const list = (value) => (value || "").split(",").map((item) => item.trim()).filter(Boolean);

export const env = {
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI || "",
  jwtSecret: process.env.JWT_SECRET || "",
  sessionHours: Math.min(Math.max(Number(process.env.SESSION_HOURS) || 12, 1), 24 * 30),
  clientOrigins: list(process.env.CLIENT_ORIGIN),
  publicUrl: (process.env.PUBLIC_URL || "").replace(/\/+$/, ""),
  uploadDir: (() => {
    const dir = process.env.UPLOAD_DIR || "uploads";
    return isAbsolute(dir) ? dir : resolve(serverRoot, dir);
  })(),
  cookieSecure: process.env.COOKIE_SECURE === "true",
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
