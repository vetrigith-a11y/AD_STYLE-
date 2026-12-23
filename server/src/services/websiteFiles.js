import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { env } from "../config/env.js";
import { badRequest } from "../utils/http.js";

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

/** Saves photos into products/<SigmaID>/ and returns their web paths. */
export async function saveProductImages(sigmaId, files) {
  const folder = resolve(assetsDir, PRODUCTS_FOLDER, safeKey(sigmaId));
  const prepared = files.map((file) => {
    const ext = detectImage(file.buffer);
    if (!ext) throw badRequest(`${file.originalname} is not a JPG, PNG, WebP or AVIF image.`);
    return { file, name: `${niceName(file.originalname)}-${randomBytes(3).toString("hex")}.${ext}` };
  });
  await mkdir(folder, { recursive: true });
  const out = [];
  for (const { file, name } of prepared) {
    const absolute = join(folder, name);
    await writeFile(absolute, file.buffer, { flag: "wx" }); // never overwrite
    out.push({ url: webPathOf(absolute), name: file.originalname, size: file.size });
  }
  return out;
}

/** Saves the 3D model as 3d-models/<SigmaID>.glb; an existing model is moved to _deleted-files first. */
export async function saveProductModel(sigmaId, buffer) {
  const problem = checkGlb(buffer);
  if (problem) throw badRequest(problem);
  const folder = resolve(assetsDir, MODELS_FOLDER);
  const absolute = join(folder, `${safeKey(sigmaId)}.glb`);
  await mkdir(folder, { recursive: true });
  const previous = await moveToTrash(absolute);
  await writeFile(absolute, buffer, { flag: "wx" });
  return { url: webPathOf(absolute), size: buffer.length, replaced: Boolean(previous) };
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
