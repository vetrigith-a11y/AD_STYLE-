/*
 * Browser-direct Cloudflare R2 upload helper (presigned PUT -> backend SHA-256 verification).
 *
 * Security guarantees:
 *   - Never holds or reads R2 credentials/secrets (only uses short-lived presigned PUT URLs from the API).
 *   - Sends `credentials: "omit"` on the direct R2 PUT so admin session cookies never leave our origin.
 *   - Computes real SHA-256 client-side via Web Crypto before requesting upload-url.
 *   - Falls back to the existing multipart proxy route ONLY when upload-url returns HTTP 503
 *     (i.e. STORAGE_MODE=local or R2 not enabled yet). Auth/validation/conflict/PUT/verify errors fail loudly.
 */

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_MODEL_BYTES = 100 * 1024 * 1024;

const EXT_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  glb: "model/gltf-binary",
};

export function normalizeUploadContentType(file, kind) {
  if (kind === "model") return "model/gltf-binary";
  const rawType = String(file?.type || "").toLowerCase().trim();
  if (rawType === "image/jpg") return "image/jpeg";
  if (["image/jpeg", "image/png", "image/webp", "image/avif"].includes(rawType)) return rawType;
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
  return EXT_MIME[ext] || "";
}

export async function sha256File(file) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("This browser does not support SHA-256 checksum calculation.");
  const buffer = await file.arrayBuffer();
  const digest = await subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Uploads one photo or .glb directly from the owner's browser to R2 via:
 *   1. POST /website-products/files/:sigmaId/upload-url
 *   2. PUT  <presignedUrl>  (credentials: "omit", no cookies)
 *   3. POST /website-products/files/:sigmaId/verify
 */
function putFileWithProgress(url, { method = "PUT", headers, file, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = false; // never send admin cookies to R2
    if (headers && typeof headers === "object") {
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === "host" || k.toLowerCase() === "content-length") continue;
        xhr.setRequestHeader(k, String(v));
      }
    }
    xhr.upload.onprogress = (event) => {
      if (typeof onProgress === "function" && event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Direct upload to Cloudflare R2 failed. Check network/CORS settings and try again."));
    xhr.onload = () => {
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status });
    };
    xhr.send(file);
  });
}

export async function uploadAssetDirect({
  sigmaId,
  kind,
  file,
  apiClient,
  fetchImpl = fetch,
  onProgress,
}) {
  if (!sigmaId) throw new Error("Missing Sigma product ID.");
  if (!file) throw new Error("Choose a file to upload.");
  const maxBytes = kind === "model" ? MAX_MODEL_BYTES : MAX_PHOTO_BYTES;
  if (file.size <= 0) throw new Error("The selected file is empty.");
  if (file.size > maxBytes) {
    throw new Error(kind === "model" ? "The 3D model must be 100 MB or smaller." : "Each photo must be 5 MB or smaller.");
  }
  const contentType = normalizeUploadContentType(file, kind);
  if (!contentType || (kind === "photo" && !contentType.startsWith("image/"))) {
    throw new Error(kind === "model" ? "Choose a .glb file." : "Only JPG, PNG, WebP or AVIF images are allowed.");
  }

  onProgress?.(4);
  const sha256 = await sha256File(file);
  onProgress?.(10);
  const basePath = `/website-products/files/${encodeURIComponent(sigmaId)}`;
  const target = await apiClient.post(`${basePath}/upload-url`, {
    kind,
    originalname: file.name || (kind === "model" ? "model.glb" : "photo"),
    contentType,
    size: file.size,
    sha256,
  });

  if (target?.alreadyStored && target?.file?.url) {
    onProgress?.(100);
    return {
      verified: true,
      duplicate: true,
      alreadyStored: true,
      message: target.message || "You already stored it.",
      safeToDeleteLocalTemp: true,
      file: target.file,
      product: null,
      mode: "already_stored",
    };
  }

  if (!target?.uploadUrl || !target?.key) {
    throw new Error("The server did not return a valid R2 upload target.");
  }

  let putRes;
  try {
    if (typeof onProgress === "function" && fetchImpl === fetch && typeof XMLHttpRequest !== "undefined") {
      putRes = await putFileWithProgress(target.uploadUrl, {
        method: target.method || "PUT",
        headers: target.headers || { "content-type": contentType },
        file,
        onProgress: (uploadPct) => onProgress(12 + Math.round(uploadPct * 0.78)),
      });
    } else {
      putRes = await fetchImpl(target.uploadUrl, {
        method: target.method || "PUT",
        headers: target.headers || { "content-type": contentType },
        body: file,
        credentials: "omit", // never send admin cookies to R2
      });
    }
  } catch {
    throw new Error("Direct upload to Cloudflare R2 failed. Check network/CORS settings and try again.");
  }
  if (!putRes.ok) {
    throw new Error(`Direct upload to Cloudflare R2 failed (HTTP ${putRes.status}).`);
  }

  onProgress?.(92);
  const verified = await apiClient.post(`${basePath}/verify`, {
    kind,
    key: target.key,
    size: file.size,
    sha256,
  });
  if (!verified?.verified || !verified?.file?.url) {
    throw new Error("Upload verification failed. Do NOT delete your local file yet.");
  }
  onProgress?.(100);
  return {
    ...verified,
    mode: "direct_r2",
  };
}

/**
 * Attempts direct browser-to-R2 upload when enabled, falling back to `fallbackUpload()`
 * ONLY when `upload-url` returns HTTP 503 (local storage mode / R2 not yet enabled).
 */
export async function uploadAssetWithFallback({
  sigmaId,
  kind,
  file,
  apiClient,
  fetchImpl = fetch,
  fallbackUpload,
  onProgress,
}) {
  if (sigmaId) {
    try {
      return await uploadAssetDirect({ sigmaId, kind, file, apiClient, fetchImpl, onProgress });
    } catch (err) {
      if (err?.status === 503 && typeof fallbackUpload === "function") {
        const res = await fallbackUpload(onProgress);
        return { ...res, mode: "proxy_fallback" };
      }
      throw err;
    }
  }
  const res = await fallbackUpload(onProgress);
  return { ...res, mode: "proxy_fallback" };
}
