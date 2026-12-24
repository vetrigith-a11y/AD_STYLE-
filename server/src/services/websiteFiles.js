import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { env } from "../config/env.js";
import { isAllowedR2Url, r2Config, r2PublicUrlForKey, storageMode } from "../config/r2.js";
import { createObjectStorage, createPresignedPutUrl, sha256Hex, SYNC_STATUS } from "./objectStorage.js";
import { badRequest, conflict } from "../utils/http.js";

/*
 * Product photos and 3D files, stored as files in the ad-styles-website folder (WEBSITE_DIR):
 *
 *   <site>/public/assets/products/<SigmaID>/<photo>.webp   every photo of one product, together in its own folder
 *   <site>/public/assets/3d-models/<SigmaID>.glb            3D models kept separately, one per product, named by Sigma ID
 *
 * The database stores only the web paths (/assets/products/..., /assets/3d-models/...), which the website serves as-is.
 * Nothing is ever destroyed: a removed or replaced file is MOVED to <site>/_deleted-files/<date>/... (outside public/,
 * so it is not published), where it can be restored by hand.
 */

const siteRoot = resolve(env.serverRoot, process.env.WEBSITE_DIR || "../ad-styles-website");
const isReactSite = existsSync(resolve(siteRoot, "public/assets"));
export const assetsDir = isReactSite ? resolve(siteRoot, "public/assets") : siteRoot;
// Always emit canonical /assets/* web paths so uploads pass Zod validation, previews, and storefront proxying
// even when WEBSITE_DIR points to a standalone storage volume without a public/assets subfolder (e.g. Railway).
const webPrefix = "/assets";
export const PRODUCTS_FOLDER = "products";
export const MODELS_FOLDER = "3d-models";
export const ALREADY_STORED_MESSAGE = "You already stored it.";
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_MODEL_BYTES = 100 * 1024 * 1024;
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const MIME_BY_EXT = Object.freeze({
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  glb: "model/gltf-binary",
});
const EXT_BY_IMAGE_MIME = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
});
const trashRoot = resolve(siteRoot, "_deleted-files");

/** Folder/file-safe form of a Sigma ID (IDs are like "BA-3598"). */
export function safeKey(sigmaId) {
  const key = String(sigmaId || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  if (!key || key.length > 40) throw badRequest("This product has no usable Sigma ID for its folder name.");
  return key;
}

const webPathOf = (absolute) => `${webPrefix}/${relative(assetsDir, absolute).split(sep).join("/")}`;

/** Web path -> absolute file path, only for files inside products/ or 3d-models/ (anything else is refused). */
export function fileOfWebPath(webPath) {
  const p = String(webPath || "");
  if (!/^\/assets\/(products|3d-models)\/[A-Za-z0-9._/-]+$/.test(p) || p.includes("..")) return null;
  const rel = p.slice(webPrefix.length + 1);
  if (!rel || rel.startsWith("/")) return null;
  const absolute = resolve(assetsDir, rel);
  return absolute.startsWith(assetsDir + sep) ? absolute : null;
}

/** True only for a photo path inside this Sigma product's existing upload folder. */
export function isProductPhotoPath(sigmaId, webPath) {
  const key = safeKey(sigmaId);
  const prefix = `${webPrefix}/${PRODUCTS_FOLDER}/${key}/`;
  return String(webPath || "").startsWith(prefix) && Boolean(fileOfWebPath(webPath));
}

function inside(root, relativePath) {
  if (!relativePath || relativePath.includes("..")) return null;
  const base = resolve(root);
  const absolute = resolve(base, relativePath);
  return absolute.startsWith(base + sep) ? absolute : null;
}

/**
 * Resolves an existing product image for reference analysis without accepting arbitrary local paths.
 * Public HTTPS images are passed to Google by URL; local images are read only from known image folders.
 */
export async function readReferenceImage(sigmaId, webPath) {
  const value = String(webPath || "").trim();
  if (!value || value.length > 500) throw badRequest("Choose an existing product photo or upload a reference image.");

  let localPath = value;
  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw badRequest("The reference image URL is invalid.");
    }
    if (env.publicUrl && url.origin === new URL(env.publicUrl).origin && url.pathname.startsWith("/uploads/")) {
      localPath = url.pathname;
    } else if (isAllowedR2Url(value)) {
      return { imageUri: url.href };
    } else {
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")
        || isIP(url.hostname.replace(/^\[|\]$/g, ""))
        || /(^|\.)((localhost)|(local)|(internal))$/i.test(url.hostname)) {
        throw badRequest("Reference image URLs must be public HTTPS images.");
      }
      return { imageUri: url.href };
    }
  }

  let absolute;
  if (isProductPhotoPath(sigmaId, localPath)) {
    absolute = fileOfWebPath(localPath);
  } else if (localPath.startsWith("/assets/images/")) {
    absolute = inside(assetsDir, localPath.slice("/assets/".length));
  } else if (localPath.startsWith("img/")) {
    absolute = inside(isReactSite ? resolve(assetsDir, "images") : resolve(siteRoot, "img"), localPath.slice(4));
  } else if (/^\/uploads\/[\w.-]+$/.test(localPath)) {
    absolute = inside(env.uploadDir, localPath.slice("/uploads/".length));
  }
  if (!absolute) throw badRequest("Use a saved product image or upload a reference photo to this product.");

  let buffer;
  try {
    buffer = await readFile(absolute);
  } catch (error) {
    if (error.code === "ENOENT") throw badRequest("The reference image file could not be found.");
    throw error;
  }
  if (buffer.length > 10 * 1024 * 1024) throw badRequest("The reference image must be 10 MB or smaller.");
  if (!detectImage(buffer)) throw badRequest("The reference file is not a supported JPG, PNG, WebP or AVIF image.");
  return { content: buffer.toString("base64") };
}

/** Real image type from the first bytes (the browser's MIME type is not trusted). */
export function detectImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buffer.toString("ascii", 4, 8) === "ftyp" && /^(avif|avis)$/.test(buffer.toString("ascii", 8, 12))) return "avif";
  return null;
}

/** A binary glTF 2.0 file: "glTF" magic, version 2, declared length = file size, first chunk JSON. */
export function checkGlb(buffer) {
  if (!buffer || buffer.length < 20) return "The file is too small to be a .glb model.";
  if (buffer.toString("ascii", 0, 4) !== "glTF") return "This is not a .glb (binary glTF) file.";
  if (buffer.readUInt32LE(4) !== 2) return "Only glTF 2.0 .glb files are supported.";
  if (buffer.readUInt32LE(8) !== buffer.length) return "The .glb file is damaged (its size does not match).";
  if (buffer.toString("ascii", 16, 20) !== "JSON") return "The .glb file is damaged (no JSON chunk).";
  return null;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** Moves a file or folder into _deleted-files/<date>/<same relative path>. Returns the new location (or null if missing). */
export async function moveToTrash(absolute) {
  if (!absolute || !absolute.startsWith(assetsDir + sep) || !existsSync(absolute)) return null;
  let target = join(trashRoot, stamp(), relative(assetsDir, absolute));
  if (existsSync(target)) target += `-${randomBytes(3).toString("hex")}`;
  await mkdir(dirname(target), { recursive: true });
  await rename(absolute, target);
  return target;
}

const niceName = (original) => String(original || "photo").replace(/\.[^.]+$/, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "photo";

/** Builds an immutable SHA-256 object key for a newly uploaded product photo. */
export function immutablePhotoKey(sigmaId, originalname, sha256, ext) {
  const key = safeKey(sigmaId);
  const sha8 = String(sha256 || "").toLowerCase().slice(0, 8);
  if (!/^[a-f0-9]{8}$/.test(sha8)) throw badRequest("Invalid photo checksum.");
  const normalizedExt = ext === "jpeg" ? "jpg" : ext;
  if (!["jpg", "png", "webp", "avif"].includes(normalizedExt)) throw badRequest("Unsupported image format.");
  return `assets/${PRODUCTS_FOLDER}/${key}/${niceName(originalname)}-${sha8}.${normalizedExt}`;
}

/** Builds an immutable SHA-256 object key for a newly uploaded 3D GLB model. */
export function immutableModelKey(sigmaId, sha256) {
  const key = safeKey(sigmaId);
  const sha8 = String(sha256 || "").toLowerCase().slice(0, 8);
  if (!/^[a-f0-9]{8}$/.test(sha8)) throw badRequest("Invalid 3D model checksum.");
  return `assets/${MODELS_FOLDER}/${key}-${sha8}.glb`;
}

/**
 * Allows canonical local asset paths, legacy website paths, and ONLY the exact configured R2 domain.
 * Rejects foreign https:// hosts when R2_PUBLIC_BASE_URL is configured (or when enforcing R2 allowlist).
 */
export function isAllowedAssetPath(value, { cfg = r2Config() } = {}) {
  const v = String(value ?? "").trim();
  if (v === "") return true;
  if (v.length > 500 || v.includes("..") || v.includes("\\")) return false;
  if (/^\/assets\/(products|3d-models|images|models)\/[\w./-]+$/.test(v)) return true;
  if (/^\/uploads\/[\w.-]+$/.test(v)) return true;
  if (/^(img|models)\/[\w./-]+$/.test(v)) return true;
  if (/^https:\/\//i.test(v)) return isAllowedR2Url(v, cfg);
  return false;
}

async function writeImmutableLocalFile(absolute, buffer, digest) {
  await mkdir(dirname(absolute), { recursive: true });
  if (existsSync(absolute)) {
    const existingBuf = await readFile(absolute);
    if (sha256Hex(existingBuf) === digest) return { duplicate: true };
    throw conflict("Refusing to overwrite a different local file at the same immutable path.");
  }
  await writeFile(absolute, buffer, { flag: "wx" });
  return { duplicate: false };
}

/**
 * Saves photos according to STORAGE_MODE (local | dual | r2).
 * - local (default): saves to <assetsDir>/products/<SigmaID>/<name>-<rand6>.<ext> (unchanged behavior).
 * - dual: saves immutable <name>-<sha8>.<ext> locally AND uploads + verifies on R2.
 * - r2: uploads + verifies immutable <name>-<sha8>.<ext> on R2 only (no local write).
 */
export async function saveProductImages(sigmaId, files, { storage = null, mode = storageMode() } = {}) {
  const key = safeKey(sigmaId);
  const folder = resolve(assetsDir, PRODUCTS_FOLDER, key);
  const prepared = files.map((file) => {
    const ext = detectImage(file.buffer);
    if (!ext) throw badRequest(`${file.originalname} is not a JPG, PNG, WebP or AVIF image.`);
    const digest = sha256Hex(file.buffer);
    const localName = mode === "local"
      ? `${niceName(file.originalname)}-${randomBytes(3).toString("hex")}.${ext}`
      : `${niceName(file.originalname)}-${digest.slice(0, 8)}.${ext}`;
    const storageKey = mode === "local" ? null : immutablePhotoKey(key, file.originalname, digest, ext);
    return { file, ext, digest, localName, storageKey, contentType: MIME_BY_EXT[ext] };
  });

  const out = [];
  if (mode === "local") {
    await mkdir(folder, { recursive: true });
    for (const { file, digest, localName } of prepared) {
      const absolute = join(folder, localName);
      await writeFile(absolute, file.buffer, { flag: "wx" }); // never overwrite
      out.push({ url: webPathOf(absolute), name: file.originalname, size: file.size, sha256: digest, storage: "local" });
    }
    return out;
  }

  const r2 = storage || createObjectStorage();
  for (const item of prepared) {
    const canonicalUrl = `/${item.storageKey}`;
    if (mode === "dual") {
      const absolute = join(folder, item.localName);
      await writeImmutableLocalFile(absolute, item.file.buffer, item.digest);
    }
    const uploaded = await r2.putObject(item.storageKey, item.file.buffer, {
      contentType: item.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      sha256: item.digest,
      metadata: { sigmaId: key, kind: "photo" },
    });
    out.push({
      url: uploaded.url || canonicalUrl,
      canonicalUrl,
      storageKey: item.storageKey,
      name: item.file.originalname,
      size: item.file.buffer.length,
      sha256: item.digest,
      duplicate: Boolean(uploaded.duplicate),
      alreadyStored: Boolean(uploaded.duplicate),
      ...(uploaded.duplicate ? { message: ALREADY_STORED_MESSAGE } : {}),
      verified: Boolean(uploaded.verified),
      storage: mode,
      syncStatus: uploaded.syncStatus || SYNC_STATUS.PENDING_SHOP_PC,
    });
  }
  return out;
}

/**
 * Saves the 3D model according to STORAGE_MODE (local | dual | r2).
 * - local (default): moves previous <SigmaID>.glb to _deleted-files and saves new file.
 * - dual / r2: uses immutable <SigmaID>-<sha8>.glb, uploads + verifies on R2 (and local in dual mode).
 */
export async function saveProductModel(sigmaId, buffer, { storage = null, mode = storageMode() } = {}) {
  const problem = checkGlb(buffer);
  if (problem) throw badRequest(problem);
  const key = safeKey(sigmaId);
  const digest = sha256Hex(buffer);
  const folder = resolve(assetsDir, MODELS_FOLDER);

  if (mode === "local") {
    const absolute = join(folder, `${key}.glb`);
    await mkdir(folder, { recursive: true });
    const previous = await moveToTrash(absolute);
    await writeFile(absolute, buffer, { flag: "wx" });
    return { url: webPathOf(absolute), size: buffer.length, replaced: Boolean(previous), sha256: digest, storage: "local" };
  }

  const storageKey = immutableModelKey(key, digest);
  const canonicalUrl = `/${storageKey}`;
  let replaced = false;
  if (mode === "dual") {
    const absolute = join(folder, `${key}-${digest.slice(0, 8)}.glb`);
    const localResult = await writeImmutableLocalFile(absolute, buffer, digest);
    replaced = !localResult.duplicate && existsSync(join(folder, `${key}.glb`));
  }
  const r2 = storage || createObjectStorage();
  const uploaded = await r2.putObject(storageKey, buffer, {
    contentType: MIME_BY_EXT.glb,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    sha256: digest,
    metadata: { sigmaId: key, kind: "model" },
  });
  return {
    url: uploaded.url || canonicalUrl,
    canonicalUrl,
    storageKey,
    size: buffer.length,
    sha256: digest,
    replaced,
    duplicate: Boolean(uploaded.duplicate),
    alreadyStored: Boolean(uploaded.duplicate),
    ...(uploaded.duplicate ? { message: ALREADY_STORED_MESSAGE } : {}),
    verified: Boolean(uploaded.verified),
    storage: mode,
    syncStatus: uploaded.syncStatus || SYNC_STATUS.PENDING_SHOP_PC,
  };
}

/**
 * Checks whether the exact same file (by SHA-256) is ALREADY stored in R2 for this Sigma product
 * (even if renamed!). Never deletes or overwrites the existing stored file.
 */
export async function findExistingDuplicate({ sigmaId, kind, originalname, contentType, sha256, storage = null }) {
  const key = safeKey(sigmaId);
  const normalizedSha = String(sha256 || "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedSha)) return null;
  const sha8 = normalizedSha.slice(0, 8);
  const r2 = storage || createObjectStorage();
  const cfg = r2.config || r2Config();

  let exactKey = null;
  if (kind === "photo") {
    const ext = EXT_BY_IMAGE_MIME[String(contentType || "").toLowerCase()];
    if (ext) exactKey = immutablePhotoKey(key, originalname || "photo", normalizedSha, ext);
  } else if (kind === "model") {
    exactKey = immutableModelKey(key, normalizedSha);
  }

  const buildHit = (matchedKey, head) => ({
    alreadyStored: true,
    duplicate: true,
    message: ALREADY_STORED_MESSAGE,
    file: {
      url: head?.url || r2PublicUrlForKey(matchedKey, cfg) || `/${matchedKey}`,
      canonicalUrl: `/${matchedKey}`,
      storageKey: matchedKey,
      size: head?.size ?? null,
      sha256: normalizedSha,
      contentType: head?.contentType || contentType || null,
      duplicate: true,
      alreadyStored: true,
      verified: true,
      syncStatus: head?.syncStatus || SYNC_STATUS.PENDING_SHOP_PC,
    },
  });

  if (exactKey) {
    const head = await r2.headObject(exactKey);
    if (head.exists && (!head.sha256 || head.sha256 === normalizedSha)) {
      return buildHit(exactKey, head);
    }
  }

  // Also detect renamed duplicates inside this product's folder (matching -<sha8>. or metadata sha256).
  const prefix = kind === "photo" ? `assets/${PRODUCTS_FOLDER}/${key}/` : `assets/${MODELS_FOLDER}/${key}-`;
  try {
    const listed = await r2.listObjectsV2({ prefix, maxKeys: 100 });
    const candidate = (listed.objects || []).find((o) => o.key.includes(`-${sha8}.`));
    if (candidate) {
      const head = await r2.headObject(candidate.key);
      if (head.exists && (!head.sha256 || head.sha256 === normalizedSha)) {
        return buildHit(candidate.key, head);
      }
    }
  } catch {
    // Non-fatal: fall through to normal upload-url flow.
  }
  return null;
}

/**
 * Generates a short-lived presigned PUT upload target for direct browser-to-R2 uploads
 * from the owner's PC (SANJAY) with strict size, type, and SHA-256 validation.
 */
export function createDirectUploadTarget({
  sigmaId,
  kind,
  originalname,
  contentType,
  size,
  sha256,
  expiresIn = 300,
  storageConfig = r2Config(),
}) {
  const key = safeKey(sigmaId);
  const normalizedSha = String(sha256 || "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedSha)) {
    throw badRequest("Provide the file's 64-character SHA-256 checksum.");
  }
  const byteSize = Number(size);
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    throw badRequest("File size must be a positive number of bytes.");
  }

  let objectKey;
  let normalizedType;
  let maxBytes;
  if (kind === "photo") {
    maxBytes = MAX_PHOTO_BYTES;
    if (byteSize > maxBytes) throw badRequest("Each photo must be 5 MB or smaller.");
    const ext = EXT_BY_IMAGE_MIME[String(contentType || "").toLowerCase()];
    if (!ext) throw badRequest("Only JPG, PNG, WebP or AVIF images are allowed.");
    normalizedType = MIME_BY_EXT[ext];
    objectKey = immutablePhotoKey(key, originalname || "photo", normalizedSha, ext);
  } else if (kind === "model") {
    maxBytes = MAX_MODEL_BYTES;
    if (byteSize > maxBytes) throw badRequest("The 3D model must be 100 MB or smaller.");
    if (originalname && !/\.glb$/i.test(String(originalname))) {
      throw badRequest("Only .glb 3D model files are allowed.");
    }
    normalizedType = MIME_BY_EXT.glb;
    objectKey = immutableModelKey(key, normalizedSha);
  } else {
    throw badRequest("Upload kind must be 'photo' or 'model'.");
  }

  const presigned = createPresignedPutUrl({
    key: objectKey,
    contentType: normalizedType,
    sha256: normalizedSha,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    expiresIn,
    config: storageConfig,
  });
  const canonicalUrl = `/${objectKey}`;
  return {
    ...presigned,
    canonicalUrl,
    publicUrl: r2PublicUrlForKey(objectKey, storageConfig) || canonicalUrl,
    size: byteSize,
    maxBytes,
    sha256: normalizedSha,
    kind,
    syncStatus: SYNC_STATUS.PENDING_SHOP_PC,
  };
}

/**
 * Verifies a browser-direct R2 upload (ownership to Sigma ID, existence, byte size, SHA-256, magic bytes).
 * Only after this returns `verified: true` is it safe to remove a temporary file on SANJAY PC.
 */
export async function verifyDirectUpload({
  sigmaId,
  kind,
  key: objectKey,
  size,
  sha256,
  storage = null,
}) {
  const safeSigma = safeKey(sigmaId);
  const rawKey = String(objectKey || "");
  if (kind === "photo") {
    if (!rawKey.startsWith(`assets/${PRODUCTS_FOLDER}/${safeSigma}/`)) {
      throw badRequest("Uploaded photo key does not belong to this Sigma product.");
    }
  } else if (kind === "model") {
    if (!new RegExp(`^assets/${MODELS_FOLDER}/${safeSigma.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[a-f0-9]{8}\\.glb$`).test(rawKey)) {
      throw badRequest("Uploaded 3D model key does not belong to this Sigma product.");
    }
  } else {
    throw badRequest("Upload kind must be 'photo' or 'model'.");
  }

  const maxBytes = kind === "photo" ? MAX_PHOTO_BYTES : MAX_MODEL_BYTES;
  const expectedSize = Number(size);
  if (!Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > maxBytes) {
    throw badRequest(kind === "photo" ? "Each photo must be 5 MB or smaller." : "The 3D model must be 100 MB or smaller.");
  }

  const magicCheck = (buf) => {
    if (kind === "photo") {
      if (!detectImage(buf)) throw badRequest("Uploaded file is not a valid JPG, PNG, WebP or AVIF image.");
    } else {
      const problem = checkGlb(buf);
      if (problem) throw badRequest(problem);
    }
  };

  const r2 = storage || createObjectStorage();
  const result = await r2.verifyUploadedObject(rawKey, { expectedSize, expectedSha256: sha256, magicCheck });
  const canonicalUrl = `/${rawKey}`;
  return {
    verified: true,
    url: result.url || canonicalUrl,
    canonicalUrl,
    storageKey: rawKey,
    size: result.size,
    sha256: result.sha256,
    contentType: result.contentType,
    syncStatus: SYNC_STATUS.PENDING_SHOP_PC,
    safeToDeleteLocalTemp: true,
  };
}

/** Moves one stored photo/model (by its web path) aside. Paths outside products/ and 3d-models/ are ignored. */
export async function removeWebFile(webPath) {
  const absolute = fileOfWebPath(webPath);
  return absolute ? moveToTrash(absolute) : null;
}

/** Moves a product's whole photo folder and its 3D model aside (used when the product is deleted). */
export async function removeProductFiles(sigmaId) {
  const key = safeKey(sigmaId);
  return {
    photos: await moveToTrash(resolve(assetsDir, PRODUCTS_FOLDER, key)),
    model: await moveToTrash(resolve(assetsDir, MODELS_FOLDER, `${key}.glb`)),
  };
}

/** Files currently in a product's folder (for the admin's file list). */
export async function listProductFiles(sigmaId) {
  const key = safeKey(sigmaId);
  const folder = resolve(assetsDir, PRODUCTS_FOLDER, key);
  const photos = existsSync(folder)
    ? await Promise.all((await readdir(folder)).map(async (name) => ({ url: webPathOf(join(folder, name)), name, size: (await stat(join(folder, name))).size })))
    : [];
  const model = resolve(assetsDir, MODELS_FOLDER, `${key}.glb`);
  return { photos, model: existsSync(model) ? { url: webPathOf(model), size: (await stat(model)).size } : null };
}

export const websiteSite = { siteRoot, assetsDir, webPrefix, trashRoot };
