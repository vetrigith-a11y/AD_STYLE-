import { Readable } from "node:stream";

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

export function safeAssetUrl(webPath) {
  const path = String(webPath || "");
  if (!SAFE_ASSET_PATH_RE.test(path) || path.includes("..")) return null;
  return `${getAssetOrigin()}${path}`;
}

export async function fetchRemoteAsset(candidates, { fetchImpl = fetch, timeoutMs = 25000 } = {}) {
  const seen = new Set();
  for (const candidate of candidates) {
    const url = safeAssetUrl(candidate);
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
  res.set("Content-Type", resolvedType);
  if (length && /^\d+$/.test(length)) res.set("Content-Length", length);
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
