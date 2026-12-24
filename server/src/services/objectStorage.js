/*
 * Zero-dependency S3-compatible object storage adapter for Cloudflare R2.
 *
 * - Uses Node built-in `node:crypto` for AWS Signature Version 4 (region: "auto", service: "s3").
 * - Accepts an injectable `fetchImpl` so all unit tests run 100% offline with zero real network calls.
 * - Never logs or leaks credentials, access keys, or request signatures in errors or return values.
 * - Refuses conflicting overwrites (same key, different SHA-256) with HTTP 409.
 * - Treats identical uploads (same key, same SHA-256) as idempotent skips.
 * - Soft-trash via copyObject to `_deleted-files/`; no hard-delete method is exposed.
 */
import { createHash, createHmac } from "node:crypto";
import { r2Config, r2Configured, r2Endpoint, r2PublicUrlForKey } from "../config/r2.js";
import { badRequest, conflict, HttpError } from "../utils/http.js";

export const SYNC_STATUS = Object.freeze({
  PENDING_SHOP_PC: "pending_shop_pc",
  SYNCED: "synced",
  CONFLICT: "conflict",
});

export const ALLOWED_KEY_PREFIXES = Object.freeze([
  "assets/products/",
  "assets/3d-models/",
  "assets/images/",
  "assets/models/",
  "snapshots/",
  "manifests/",
  "_deleted-files/",
]);

const REGION = "auto";
const SERVICE = "s3";

export const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** Strict RFC 3986 encoding required by AWS SigV4. */
function rfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function encodeObjectKey(key) {
  return String(key || "").split("/").map(rfc3986).join("/");
}

/** Validates an R2 object key against traversal, control chars, and allowlisted prefixes. */
export function validateObjectKey(key) {
  const value = String(key ?? "");
  if (!value || value.length > 512) throw badRequest("Invalid storage object key.");
  if (value.startsWith("/") || value.endsWith("/") || value.includes("\\") || value.includes("//")) {
    throw badRequest("Invalid storage object key.");
  }
  if (value.includes("..") || value.includes("?") || value.includes("#") || /[\u0000-\u001f\u007f]/.test(value)) {
    throw badRequest("Invalid storage object key.");
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(value)) {
    throw badRequest("Invalid storage object key.");
  }
  if (!ALLOWED_KEY_PREFIXES.some((prefix) => value.startsWith(prefix))) {
    throw badRequest("Storage object key prefix is not allowed.");
  }
  return value;
}

function amzTimestamps(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function signingKey(secretAccessKey, dateStamp, region = REGION, service = SERVICE) {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

function canonicalQuery(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${rfc3986(k)}=${rfc3986(String(v))}`)
    .join("&");
}

function normalizeHeaderEntries(headers) {
  return Object.entries(headers)
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== "")
    .map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function buildSignedHeaders({
  method,
  host,
  canonicalUri,
  query = {},
  headers = {},
  payloadHash = "UNSIGNED-PAYLOAD",
  accessKeyId,
  secretAccessKey,
  now = new Date(),
}) {
  const { amzDate, dateStamp } = amzTimestamps(now);
  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const entries = normalizeHeaderEntries({
    ...headers,
    host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
  });
  const canonicalHeaders = entries.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = entries.map(([k]) => k).join(";");
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery(query),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(secretAccessKey, dateStamp))
    .update(stringToSign)
    .digest("hex");
  const out = Object.fromEntries(entries);
  out.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

/**
 * Creates a short-lived SigV4 presigned PUT URL for browser-direct upload to R2.
 * Never embeds the secret access key in the returned URL or headers.
 */
export function createPresignedPutUrl({
  key,
  contentType,
  sha256,
  cacheControl = "public, max-age=31536000, immutable",
  expiresIn = 300,
  config = r2Config(),
  now = new Date(),
}) {
  if (!r2Configured(config)) {
    throw new HttpError(503, "Cloudflare R2 storage is not configured.");
  }
  const safeKey = validateObjectKey(key);
  const ttl = Math.min(Math.max(Math.trunc(Number(expiresIn) || 300), 60), 900);
  const endpoint = new URL(r2Endpoint(config));
  const canonicalUri = `/${rfc3986(config.bucket)}/${encodeObjectKey(safeKey)}`;
  const { amzDate, dateStamp } = amzTimestamps(now);
  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;

  const uploadHeaders = {
    "content-type": contentType,
    "cache-control": cacheControl,
  };
  if (sha256) {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) throw badRequest("SHA-256 must be a 64-character hex digest.");
    uploadHeaders["x-amz-meta-sha256"] = sha256.toLowerCase();
  }

  const signEntries = normalizeHeaderEntries({ host: endpoint.host, ...uploadHeaders });
  const signedHeaders = signEntries.map(([k]) => k).join(";");
  const canonicalHeaders = signEntries.map(([k, v]) => `${k}:${v}\n`).join("");

  const query = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(ttl),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQuery(query),
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(config.secretAccessKey, dateStamp))
    .update(stringToSign)
    .digest("hex");

  const finalQuery = canonicalQuery({ ...query, "X-Amz-Signature": signature });
  return {
    uploadUrl: `${endpoint.origin}${canonicalUri}?${finalQuery}`,
    method: "PUT",
    headers: uploadHeaders,
    key: safeKey,
    expiresIn: ttl,
    expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
  };
}

function xmlDecode(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseListObjectsXml(xml) {
  const contents = [];
  const blockRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match;
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[1];
    const tag = (name) => {
      const m = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(block);
      return m ? xmlDecode(m[1].trim()) : "";
    };
    const key = tag("Key");
    if (!key) continue;
    contents.push({
      key,
      size: Number(tag("Size")) || 0,
      etag: tag("ETag").replace(/^"|"$/g, ""),
      lastModified: tag("LastModified") || null,
    });
  }
  const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  return {
    objects: contents,
    isTruncated: truncated,
    nextContinuationToken: tokenMatch ? xmlDecode(tokenMatch[1].trim()) : null,
  };
}

function safeError(message, status = 502) {
  return new HttpError(status, message);
}

async function safeS3Code(res) {
  try {
    const text = await res.text();
    const match = /<Code>([A-Za-z0-9._-]{1,64})<\/Code>/.exec(text);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

/**
 * Factory creating an S3-compatible R2 storage client.
 * Pass `fetchImpl` in tests to mock all HTTP interactions without network access.
 */
export function createObjectStorage({ config = r2Config(), fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  const assertReady = () => {
    if (!r2Configured(config)) {
      throw new HttpError(503, "Cloudflare R2 storage is not configured.");
    }
  };

  async function request({ method, key = "", query = {}, headers = {}, body = undefined, payloadHash = "UNSIGNED-PAYLOAD" }) {
    assertReady();
    const endpoint = new URL(r2Endpoint(config));
    const canonicalUri = key
      ? `/${rfc3986(config.bucket)}/${encodeObjectKey(validateObjectKey(key))}`
      : `/${rfc3986(config.bucket)}`;
    const qs = canonicalQuery(query);
    const url = `${endpoint.origin}${canonicalUri}${qs ? `?${qs}` : ""}`;
    const signed = buildSignedHeaders({
      method,
      host: endpoint.host,
      canonicalUri,
      query,
      headers,
      payloadHash,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    });
    // Strip Host before passing to fetch (fetch derives Host from URL and forbids manual Host in undici).
    const { host: _host, ...fetchHeaders } = signed;
    void _host;
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: fetchHeaders,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw safeError("Cloudflare R2 request failed.", 503);
    }
    return response;
  }

  async function headObject(key) {
    const safeKey = validateObjectKey(key);
    const res = await request({ method: "HEAD", key: safeKey, payloadHash: sha256Hex("") });
    if (res.status === 404) return { exists: false, key: safeKey };
    if (!res.ok) throw safeError(`R2 HEAD failed (HTTP ${res.status}).`, res.status === 403 ? 502 : 503);
    const rawLength = res.headers.get("content-length");
    return {
      exists: true,
      key: safeKey,
      size: rawLength && /^\d+$/.test(rawLength) ? Number(rawLength) : null,
      sha256: (res.headers.get("x-amz-meta-sha256") || "").toLowerCase() || null,
      contentType: res.headers.get("content-type") || null,
      cacheControl: res.headers.get("cache-control") || null,
      etag: (res.headers.get("etag") || "").replace(/^"|"$/g, "") || null,
      syncStatus: res.headers.get("x-amz-meta-sync-status") || SYNC_STATUS.PENDING_SHOP_PC,
      url: r2PublicUrlForKey(safeKey, config) || null,
    };
  }

  async function putObject(key, data, {
    contentType = "application/octet-stream",
    cacheControl = "public, max-age=31536000, immutable",
    sha256 = null,
    metadata = {},
    allowOverwrite = false,
  } = {}) {
    const safeKey = validateObjectKey(key);
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const digest = (sha256 || sha256Hex(buffer)).toLowerCase();
    if (digest !== sha256Hex(buffer)) {
      throw badRequest("Uploaded file checksum does not match expected SHA-256.");
    }

    const existing = await headObject(safeKey);
    if (existing.exists) {
      const sameHash = existing.sha256 && existing.sha256 === digest;
      const sameSize = existing.size === null || existing.size === buffer.length;
      if (sameHash && sameSize) {
        return {
          skipped: true,
          duplicate: true,
          verified: true,
          key: safeKey,
          size: buffer.length,
          sha256: digest,
          contentType: existing.contentType || contentType,
          cacheControl: existing.cacheControl || cacheControl,
          url: r2PublicUrlForKey(safeKey, config) || null,
          syncStatus: existing.syncStatus || SYNC_STATUS.PENDING_SHOP_PC,
        };
      }
      if (!allowOverwrite) {
        throw conflict(`Refusing to overwrite conflicting object "${safeKey}" (existing content differs).`);
      }
    }

    const extraMeta = {};
    for (const [k, v] of Object.entries(metadata || {})) {
      if (!/^[a-z0-9-]+$/i.test(k) || v === undefined || v === null) continue;
      extraMeta[`x-amz-meta-${k.toLowerCase()}`] = String(v);
    }
    // Omit content-length from SigV4 SignedHeaders because Fetch/undici manages it internally.
    const headers = {
      "content-type": contentType,
      "cache-control": cacheControl,
      ...extraMeta,
      "x-amz-meta-sha256": digest,
      "x-amz-meta-sync-status": SYNC_STATUS.PENDING_SHOP_PC,
    };

    const res = await request({
      method: "PUT",
      key: safeKey,
      headers,
      body: buffer,
      payloadHash: digest,
    });
    if (!res.ok) {
      const code = await safeS3Code(res);
      throw safeError(`R2 PUT failed (HTTP ${res.status}${code ? `: ${code}` : ""}).`, 502);
    }

    const verified = await headObject(safeKey);
    if (!verified.exists) {
      throw safeError("R2 upload verification failed: object not found after upload.", 502);
    }
    if (verified.size !== null && verified.size !== buffer.length) {
      throw safeError("R2 upload verification failed: byte size mismatch.", 502);
    }
    if (verified.sha256 && verified.sha256 !== digest) {
      throw safeError("R2 upload verification failed: SHA-256 mismatch.", 502);
    }
    return {
      skipped: false,
      duplicate: false,
      verified: true,
      key: safeKey,
      size: buffer.length,
      sha256: digest,
      contentType,
      cacheControl,
      url: r2PublicUrlForKey(safeKey, config) || null,
      syncStatus: SYNC_STATUS.PENDING_SHOP_PC,
    };
  }

  async function getObject(key) {
    const safeKey = validateObjectKey(key);
    const res = await request({ method: "GET", key: safeKey, payloadHash: sha256Hex("") });
    if (res.status === 404) return { exists: false, key: safeKey, buffer: null };
    if (!res.ok) throw safeError(`R2 GET failed (HTTP ${res.status}).`, 502);
    const buffer = Buffer.from(await res.arrayBuffer());
    return {
      exists: true,
      key: safeKey,
      buffer,
      size: buffer.length,
      sha256: (res.headers.get("x-amz-meta-sha256") || "").toLowerCase() || sha256Hex(buffer),
      contentType: res.headers.get("content-type") || "application/octet-stream",
      cacheControl: res.headers.get("cache-control") || null,
      etag: (res.headers.get("etag") || "").replace(/^"|"$/g, "") || null,
      syncStatus: res.headers.get("x-amz-meta-sync-status") || SYNC_STATUS.PENDING_SHOP_PC,
    };
  }

  async function copyObject(sourceKey, destKey, { metadata = null } = {}) {
    const src = validateObjectKey(sourceKey);
    const dst = validateObjectKey(destKey);
    const headers = {
      "x-amz-copy-source": `/${rfc3986(config.bucket)}/${encodeObjectKey(src)}`,
    };
    if (metadata) {
      headers["x-amz-metadata-directive"] = "REPLACE";
      for (const [k, v] of Object.entries(metadata)) {
        if (/^[a-z0-9-]+$/i.test(k) && v !== undefined && v !== null) {
          headers[`x-amz-meta-${k.toLowerCase()}`] = String(v);
        }
      }
    }
    const res = await request({ method: "PUT", key: dst, headers, payloadHash: sha256Hex("") });
    if (!res.ok) throw safeError(`R2 COPY failed (HTTP ${res.status}).`, 502);
    return { copied: true, sourceKey: src, destKey: dst };
  }

  async function listObjectsV2({ prefix = "", continuationToken = undefined, maxKeys = 1000 } = {}) {
    const query = {
      "list-type": "2",
      "max-keys": String(Math.min(Math.max(Number(maxKeys) || 1000, 1), 1000)),
      ...(prefix ? { prefix } : {}),
      ...(continuationToken ? { "continuation-token": continuationToken } : {}),
    };
    const res = await request({ method: "GET", query, payloadHash: sha256Hex("") });
    if (!res.ok) throw safeError(`R2 LIST failed (HTTP ${res.status}).`, 502);
    const xml = await res.text();
    return parseListObjectsXml(xml);
  }

  /**
   * Verifies a browser-uploaded object exists in R2 with expected size, SHA-256, and optional magic-byte check.
   */
  async function verifyUploadedObject(key, { expectedSize, expectedSha256, magicCheck = null } = {}) {
    const safeKey = validateObjectKey(key);
    const normalizedSha = String(expectedSha256 || "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(normalizedSha)) {
      throw badRequest("Expected SHA-256 must be a 64-character hex digest.");
    }
    const head = await headObject(safeKey);
    if (!head.exists) {
      throw new HttpError(404, "Uploaded object was not found in R2 storage.");
    }
    if (expectedSize != null && head.size !== null && head.size !== Number(expectedSize)) {
      throw badRequest("Uploaded object byte size does not match expected size.");
    }
    if (head.sha256 && head.sha256 !== normalizedSha) {
      throw conflict("Uploaded object SHA-256 metadata does not match expected checksum.");
    }
    let verifiedSize = head.size;
    let verifiedType = head.contentType;
    if (magicCheck || !head.sha256) {
      const obj = await getObject(safeKey);
      if (!obj.exists || !obj.buffer) {
        throw new HttpError(404, "Uploaded object could not be read for verification.");
      }
      if (expectedSize != null && obj.size !== Number(expectedSize)) {
        throw badRequest("Uploaded object byte size does not match expected size.");
      }
      const actualSha = sha256Hex(obj.buffer);
      if (actualSha !== normalizedSha) {
        throw conflict("Uploaded object content checksum does not match expected SHA-256.");
      }
      if (magicCheck) magicCheck(obj.buffer);
      verifiedSize = obj.size;
      verifiedType = obj.contentType;
    }
    return {
      verified: true,
      key: safeKey,
      size: verifiedSize,
      sha256: normalizedSha,
      contentType: verifiedType,
      url: r2PublicUrlForKey(safeKey, config) || null,
      syncStatus: SYNC_STATUS.PENDING_SHOP_PC,
    };
  }

  return {
    config,
    headObject,
    putObject,
    getObject,
    copyObject,
    listObjectsV2,
    verifyUploadedObject,
    createPresignedPutUrl: (opts) => createPresignedPutUrl({ ...opts, config }),
  };
}

export const defaultObjectStorage = createObjectStorage();
