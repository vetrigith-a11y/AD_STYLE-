/*
 * Server-only Cloudflare R2 configuration.
 *
 * Environment variables (never exposed to browser code or API responses):
 *   R2_ACCOUNT_ID        Cloudflare account ID (used to build the S3-compatible endpoint)
 *   R2_BUCKET            Target R2 bucket name
 *   R2_ACCESS_KEY_ID     R2 S3 API access key ID
 *   R2_SECRET_ACCESS_KEY R2 S3 API secret access key
 *   R2_PUBLIC_BASE_URL   Public HTTPS delivery URL / custom domain (e.g. https://assets.example.com)
 *   STORAGE_MODE         local | dual | r2  (default: local)
 */
import { isIP } from "node:net";

export const STORAGE_MODES = Object.freeze(["local", "dual", "r2"]);

function clean(value) {
  return String(value ?? "").trim();
}

export function storageMode() {
  const raw = clean(process.env.STORAGE_MODE || "local").toLowerCase();
  return STORAGE_MODES.includes(raw) ? raw : "local";
}

export function normalizePublicBaseUrl(rawValue = process.env.R2_PUBLIC_BASE_URL) {
  const raw = clean(rawValue).replace(/\/+$/, "");
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:") return "";
  if (parsed.username || parsed.password) return "";
  if (parsed.search || parsed.hash) return "";
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host.includes(".") || isIP(host)) return "";
  if (/(^|\.)(localhost|local|internal)$/i.test(host)) return "";
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${path === "/" ? "" : path}`;
}

export function r2Config() {
  const accountId = clean(process.env.R2_ACCOUNT_ID);
  const bucket = clean(process.env.R2_BUCKET);
  const accessKeyId = clean(process.env.R2_ACCESS_KEY_ID);
  const secretAccessKey = clean(process.env.R2_SECRET_ACCESS_KEY);
  const publicBaseUrl = normalizePublicBaseUrl(process.env.R2_PUBLIC_BASE_URL);
  const mode = storageMode();
  return { accountId, bucket, accessKeyId, secretAccessKey, publicBaseUrl, mode };
}

export function r2Configured(cfg = r2Config()) {
  const safeAccount = /^[A-Za-z0-9_-]{8,64}$/.test(cfg.accountId);
  const safeBucket = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket);
  return Boolean(safeAccount && safeBucket && cfg.accessKeyId && cfg.secretAccessKey);
}

export function r2Endpoint(cfg = r2Config()) {
  if (!cfg.accountId || !/^[A-Za-z0-9_-]{8,64}$/.test(cfg.accountId)) return "";
  return `https://${cfg.accountId}.r2.cloudflarestorage.com`;
}

export function r2PublicBaseUrl(cfg = r2Config()) {
  return normalizePublicBaseUrl(cfg.publicBaseUrl);
}

export function r2PublicOrigin(cfg = r2Config()) {
  const base = r2PublicBaseUrl(cfg);
  if (!base) return "";
  try {
    return new URL(base).origin;
  } catch {
    return "";
  }
}

export function r2PublicUrlForKey(key, cfg = r2Config()) {
  const base = r2PublicBaseUrl(cfg);
  const cleanKey = String(key || "").replace(/^\/+/, "");
  if (!base || !cleanKey) return "";
  return `${base}/${cleanKey.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * True only when `value` is an HTTPS URL matching the exact configured R2_PUBLIC_BASE_URL
 * origin (and base path prefix, if any), with no traversal or embedded credentials.
 */
export function isAllowedR2Url(value, cfg = r2Config()) {
  const base = r2PublicBaseUrl(cfg);
  if (!base || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\")) return false;
  let parsed;
  let baseParsed;
  try {
    parsed = new URL(trimmed);
    baseParsed = new URL(base);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  if (parsed.search || parsed.hash) return false;
  if (parsed.origin !== baseParsed.origin) return false;
  const prefix = baseParsed.pathname === "/" ? "/" : `${baseParsed.pathname.replace(/\/+$/, "")}/`;
  return parsed.pathname.startsWith(prefix);
}

/** Extracts the object key from an exact configured R2 public URL, or null. */
export function r2KeyFromPublicUrl(value, cfg = r2Config()) {
  if (!isAllowedR2Url(value, cfg)) return null;
  const base = new URL(r2PublicBaseUrl(cfg));
  const parsed = new URL(String(value).trim());
  const prefix = base.pathname === "/" ? "/" : `${base.pathname.replace(/\/+$/, "")}/`;
  const raw = parsed.pathname.slice(prefix.length);
  try {
    return raw.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
}

/** Non-secret diagnostics only (safe for logs/admin health). Never exposes keys or secrets. */
export function safeR2Diagnostics(cfg = r2Config()) {
  return {
    storageMode: cfg.mode,
    configured: r2Configured(cfg),
    hasAccountId: Boolean(cfg.accountId),
    hasBucket: Boolean(cfg.bucket),
    hasAccessKeyId: Boolean(cfg.accessKeyId),
    hasSecretAccessKey: Boolean(cfg.secretAccessKey),
    hasPublicBaseUrl: Boolean(r2PublicBaseUrl(cfg)),
    publicOrigin: r2PublicOrigin(cfg) || null,
    bucket: cfg.bucket || null,
  };
}
