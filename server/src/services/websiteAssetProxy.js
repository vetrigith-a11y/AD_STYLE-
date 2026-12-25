import { Readable } from "node:stream";
import { isAllowedR2Url, r2Config, r2PublicBaseUrl, r2PublicOrigin, r2PublicUrlForKey, storageMode } from "../config/r2.js";

const DEFAULT_ASSET_ORIGIN = "https://ad-style-client.vercel.app";
const SAFE_ASSET_PATH_RE = /^\/assets\/(products|3d-models)\/[A-Za-z0-9._/-]+$/;

function getAssetOrigin() {
  const raw = String(process.env.STOREFRONT_ASSET_ORIGIN || DEFAULT_ASSET_ORIGIN).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return DEFAULT_ASSET_ORIGIN;
    return parsed.origin;
  } catch {
    return DEFAULT_ASSET_ORIGIN;
  }
}

export function getAllowedAssetOrigins(cfg = r2Config()) {
  const origins = [getAssetOrigin()];
  const r2Origin = r2PublicOrigin(cfg);
  if (r2Origin && !origins.includes(r2Origin)) origins.push(r2Origin);
  return origins;
}

export function safeAssetUrl(webPath, { cfg = r2Config() } = {}) {
  const path = String(webPath || "");
  if (!path || path.includes("..")) return null;
  if (/^https:\/\//i.test(path)) {
    if (isAllowedR2Url(path, cfg)) return path;
    try {
      const parsed = new URL(path);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
      if (parsed.origin === getAssetOrigin() && SAFE_ASSET_PATH_RE.test(parsed.pathname)) return parsed.href;
    } catch {
      return null;
    }
    return null;
  }
  if (!SAFE_ASSET_PATH_RE.test(path)) return null;
  return `${getAssetOrigin()}${path}`;
}

/**
 * Returns allowlisted candidate URLs for a canonical asset path or exact R2 URL.
 * When R2 is configured and STORAGE_MODE != local, R2 is tried before the storefront origin.
 */
export function assetCandidateUrls(webPath, { cfg = r2Config() } = {}) {
  const value = String(webPath || "").trim();
  if (!value || value.includes("..")) return [];
  if (/^https:\/\//i.test(value)) {
    return isAllowedR2Url(value, cfg) ? [value] : [];
  }
  if (!SAFE_ASSET_PATH_RE.test(value)) return [];
  const out = [];
  if (storageMode() !== "local" && r2PublicBaseUrl(cfg)) {
    const r2Url = r2PublicUrlForKey(value.slice(1), cfg);
    if (r2Url) out.push(r2Url);
  }
  out.push(`${getAssetOrigin()}${value}`);
  return out;
}

export async function fetchRemoteAsset(candidates, { fetchImpl = fetch, timeoutMs = 25000, cfg = r2Config() } = {}) {
  const seen = new Set();
  for (const candidate of candidates) {
    const url = safeAssetUrl(candidate, { cfg });
    if (!url || seen.has(url)) continue;
    seen.add(url);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok && response.body) return response;
      response.body?.cancel?.().catch(() => {});
    } catch {
      // Try next candidate or fall through to 404.
    }
  }
  return null;
}

export async function streamRemoteAsset(res, candidates, { contentType, cacheControl = "public, max-age=3600", fetchImpl = fetch, timeoutMs = 25000 } = {}) {
  const response = await fetchRemoteAsset(candidates, { fetchImpl, timeoutMs });
  if (!response) return false;
  const resolvedType = contentType || response.headers.get("content-type") || "application/octet-stream";
  const length = response.headers.get("content-length");
  const etag = response.headers.get("etag");
  const lastModified = response.headers.get("last-modified");
  res.set("Content-Type", resolvedType);
  if (length && /^\d+$/.test(length)) res.set("Content-Length", length);
  if (etag) res.set("ETag", etag);
  if (lastModified) res.set("Last-Modified", lastModified);
  res.set("Cache-Control", cacheControl);
  res.set("X-Content-Type-Options", "nosniff");
  const nodeStream = Readable.fromWeb(response.body);
  await new Promise((resolve, reject) => {
    nodeStream.on("error", reject);
    res.on("close", resolve);
    res.on("finish", resolve);
    nodeStream.pipe(res);
  });
  return true;
}
