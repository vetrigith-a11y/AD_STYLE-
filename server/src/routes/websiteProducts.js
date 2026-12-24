/*
 * Admin API for ad-styles-website products, stored in SQL Server (AD_STYLE_WEBSITE): /api/admin/website-products
 *
 *   GET    /                          list (filters: website=any|visible|hidden, websiteCategory, search) + live Sigma stock
 *   GET    /:id                       one product
 *   POST   /from-sigma/:sigmaId       add the website product for one Sigma product (Sigma-first)
 *   PATCH  /:id                       edit website fields (partial)
 *   DELETE /:id                       delete; its photo folder and 3D model are moved to _deleted-files (not destroyed)
 *   GET    /files/:sigmaId            files in products/<SigmaID>/ and 3d-models/<SigmaID>.glb
 *   POST   /files/:sigmaId/photos     upload photos into products/<SigmaID>/
 *   PUT    /files/:sigmaId/model      upload / replace 3d-models/<SigmaID>.glb
 *   DELETE /files/:sigmaId/model      move the 3D model to _deleted-files
 *
 * Stock is never stored: it is read live from Sigma (read-only login) whenever it is shown.
 * Sigma itself is never written to.
 */
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as sigma from "../services/sigma.js";
import * as web from "../services/webDb.js";
import * as files from "../services/websiteFiles.js";
import { r2Configured, storageMode } from "../config/r2.js";
import { assertImageDiscoveryEnabled, productIdentity, searchGoogleWebDetection } from "../services/imageDiscovery.js";
import { asyncHandler, badRequest, HttpError, notFound } from "../utils/http.js";

const router = Router();

/** SQL connectivity problems -> 503 with a clear message; the rest of the admin keeps working. */
const route = (handler) => asyncHandler(async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (error) {
    if (web.isWebDbUnavailable(error)) {
      console.warn(`Website database unavailable (${error.code || error.name}): ${req.method} ${req.originalUrl}`);
      return res.status(503).json({ error: error.code === "WEB_SQL_NOT_CONFIGURED" ? error.message : "The website database (AD_STYLE_WEBSITE) is not reachable right now. Try again shortly." });
    }
    if (sigma.isSigmaUnavailable(error)) return res.status(503).json({ error: "Sigma database unavailable. Try again shortly." });
    if (error?.name === "RequestError" || error?.name === "TransactionError") {
      console.error(`Website SQL query failed: ${req.method} ${req.originalUrl}: ${error.message}`);
      return res.status(500).json({ error: "The website database query failed." });
    }
    throw error;
  }
});

/* ---------- validation ---------- */
const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1a1a1a.");
// Photos/3D: files saved by this API (/assets/products/..., /assets/3d-models/...), the site's own img/ and models/ folders,
// its /assets/images|models folders, older /uploads/ files, or ONLY the exact configured R2_PUBLIC_BASE_URL HTTPS domain.
const webPath = z.string().trim().max(500).refine(
  (v) => files.isAllowedAssetPath(v),
  "Use an uploaded file, a file in the website's folders, or the configured R2 asset URL.",
);
const sku = z.string().trim().min(2, "Enter a SKU.").max(40).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes or underscores.");
const fields = {
  websiteCategory: z.enum(web.WEBSITE_CATEGORIES).optional(),
  displayName: z.string().trim().min(2, "Enter a website product name.").max(160).optional(),
  sku: sku.optional(),
  colour: z.string().trim().max(60).optional(),
  brand: z.string().trim().max(80).optional(),
  description: z.string().trim().max(2000).optional(),
  fabric: z.string().trim().max(120).optional(),
  fit: z.string().trim().max(60).optional(),
  badge: z.string().trim().max(40).optional(),
  details: z.array(z.object({ label: z.string().trim().min(1).max(40), value: z.string().trim().min(1).max(200) })).max(20).optional(),
  price: z.number().min(0).max(10_000_000).nullable().optional(),
  mrp: z.number().min(0).max(10_000_000).nullable().optional(),
  priceConfirmed: z.boolean().optional(),
  websiteSizes: z.array(z.object({ size: z.string().trim().min(1).max(12), stock: z.any().optional() })).max(30).optional(), // stock is ignored: Sigma only
  colours: z.array(z.object({
    name: z.string().trim().min(1, "Name every colour.").max(60),
    hex,
    rack: z.string().trim().max(80).regex(/^[\w-]*$/, "Rail photo keys use letters, numbers and dashes.").default(""),
    images: z.array(z.object({ src: webPath.refine((v) => v !== "", "Every photo needs a file."), label: z.string().trim().max(80).default(""), fit: z.boolean().default(false) })).max(12).default([]),
  })).max(20).optional(),
  images: z.object({ card: webPath.default(""), gallery: z.array(webPath).max(12).default([]), railCutout: webPath.default(""), detail: webPath.default("") }).optional(),
  model3d: z.object({ glbUrl: webPath, kind: z.enum(["tryon", "display"]).default("tryon"), validated: z.boolean().default(false) }).nullable().optional(),
  websiteVisible: z.boolean().optional(),
  featuredOnRail: z.boolean().optional(),
  railOrder: z.coerce.number().int().min(0).max(10000).optional(),
};
function refine(body, ctx) {
  if (body.websiteSizes) {
    const s = body.websiteSizes.map((x) => x.size.toLowerCase());
    if (new Set(s).size !== s.length) ctx.addIssue({ code: "custom", path: ["websiteSizes"], message: "Sizes must be unique." });
  }
  if (body.colours) {
    const n = body.colours.map((c) => c.name.toLowerCase());
    if (new Set(n).size !== n.length) ctx.addIssue({ code: "custom", path: ["colours"], message: "Colour names must be unique." });
  }
  if (body.price != null && body.mrp != null && body.mrp > 0 && body.price > 0 && body.mrp < body.price) {
    ctx.addIssue({ code: "custom", path: ["mrp"], message: "MRP must be at least the selling price." });
  }
}
const updateBody = z.object(fields).strict().superRefine(refine);
const createBody = z.object({ ...fields, sku, displayName: fields.displayName.unwrap(), websiteCategory: z.enum(web.WEBSITE_CATEGORIES, { error: "Choose a website category." }) })
  .strict().superRefine(refine);

const sigmaIdOf = (req) => {
  const id = String(req.params.sigmaId || "");
  if (!id || id.length > 16 || id !== id.trim()) throw notFound("Sigma product");
  return id;
};
/** The Sigma ID must exist in Sigma right now (exact match). */
async function requireSigmaProduct(id) {
  const rows = await sigma.stockByIds([id]);
  if (!rows.some((r) => r.id === id)) throw notFound("Sigma product");
}

/** Live stock for products (Map sigmaId -> stock); null when Sigma is offline. */
async function liveStock(products) {
  const ids = products.map((p) => p.sigmaId).filter(Boolean);
  if (!ids.length) return new Map();
  try {
    return new Map((await sigma.stockByIds(ids)).map((r) => [r.id, Number(r.stock)]));
  } catch (error) {
    if (sigma.isSigmaUnavailable(error)) return null;
    throw error;
  }
}

/** Every stored file path a product points at (used to move removed photos aside after a save). */
const pathsOf = (p) => new Set([
  ...(p.colors || []).flatMap((c) => (c.images || []).map((i) => i.src)),
  p.images?.card, p.images?.detail, p.images?.railCutout, ...(p.images?.gallery || []),
  p.model3d?.glbUrl,
].filter(Boolean));
async function trashRemoved(before, after) {
  const keep = pathsOf(after);
  for (const path of pathsOf(before)) {
    if (!keep.has(path)) await files.removeWebFile(path).catch((e) => console.warn(`Could not move ${path} aside: ${e.message}`));
  }
}

/* ---------- products ---------- */
router.get("/", validate(z.object({
  website: z.enum(["any", "visible", "hidden"]).default("any"),
  websiteCategory: z.enum(web.WEBSITE_CATEGORIES).optional(),
  search: z.string().max(100).default(""),
  limit: z.coerce.number().int().min(1).max(500).default(200),
}).passthrough(), "query"), route(async (req, res) => {
  const { website, websiteCategory, search, limit } = req.q;
  const products = await web.listProducts({ visible: website, category: websiteCategory || "", search, limit });
  const stock = await liveStock(products);
  res.json({
    stockLive: stock !== null,
    total: products.length,
    items: products.map((p) => ({
      ...p,
      liveStock: stock ? (stock.has(p.sigmaId) ? stock.get(p.sigmaId) : null) : undefined,
      sigmaFound: stock ? stock.has(p.sigmaId) : null,
      cardImage: p.images.card || p.colors[0]?.images[0]?.src || "",
    })),
  });
}));

router.get("/files/:sigmaId", route(async (req, res) => {
  res.json(await files.listProductFiles(sigmaIdOf(req)));
}));

router.get("/:id", route(async (req, res) => {
  const product = await web.getProduct(req.params.id);
  if (!product) throw notFound("Product");
  res.json({ product });
}));

router.post("/:id/image-discovery", can("catalog:write"), validate(z.object({
  referenceImageSrc: z.string().trim().max(500).optional(),
}).strict()), route(async (req, res) => {
  const product = await web.getProduct(req.params.id);
  if (!product) throw notFound("Product");
  if (!product.sigmaId) throw badRequest("This product has no Sigma ID for its image storage.");
  assertImageDiscoveryEnabled();

  const referenceImageSrc = req.body.referenceImageSrc || product.images.card
    || product.colors.flatMap((colour) => colour.images).map((image) => image.src)[0]
    || product.images.detail || product.images.gallery[0] || "";
  if (!referenceImageSrc) throw badRequest("Upload a reference photo using the existing product photo upload before searching.");

  const savedImages = new Set([
    product.images.card, product.images.detail, product.images.railCutout, ...product.images.gallery,
    ...product.colors.flatMap((colour) => colour.images.map((image) => image.src)),
  ].filter(Boolean));
  if (!savedImages.has(referenceImageSrc) && !files.isProductPhotoPath(product.sigmaId, referenceImageSrc)) {
    throw badRequest("Use an existing product image or an uploaded reference photo in this product's folder.");
  }

  let searchProduct = product;
  const identity = productIdentity(product);
  if (!identity.brand || !identity.model) {
    const { product: sigmaProduct } = await sigma.getProduct(product.sigmaId);
    searchProduct = {
      ...searchProduct,
      brand: identity.brand || sigmaProduct.company,
      model: identity.model || sigmaProduct.model,
      name: identity.name || sigmaProduct.shortName || sigmaProduct.name,
    };
  }
  if (!identity.colour && product.colors.length === 0) {
    const { batches } = await sigma.getBatches(product.sigmaId);
    const sigmaColours = [...new Set(batches.map((batch) => String(batch.colour || "").trim()).filter(Boolean))];
    if (sigmaColours.length === 1) searchProduct = { ...searchProduct, colour: sigmaColours[0] };
  }

  const result = await searchGoogleWebDetection({
    product: searchProduct,
    referenceImageSrc,
    reserveUsage: () => web.reserveImageDiscoveryUnit({ productId: product._id, by: req.user?.name }),
  });
  res.json(result);
}));

router.post("/from-sigma/:sigmaId", can("catalog:write"), validate(createBody), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  await requireSigmaProduct(sigmaId);
  const product = await web.createProduct({ sigmaId, body: req.body, by: req.user?.name });
  res.status(201).json({ product });
}));

router.patch("/:id", can("catalog:write"), validate(updateBody), route(async (req, res) => {
  const before = await web.getProduct(req.params.id);
  if (!before) throw notFound("Product");
  const product = await web.updateProduct({ id: before._id, body: req.body, by: req.user?.name });
  await trashRemoved(before, product);
  res.json({ product });
}));

router.delete("/:id", can("catalog:delete"), route(async (req, res) => {
  const deleted = await web.deleteProduct({ id: req.params.id, by: req.user?.name });
  const moved = deleted.sigmaId ? await files.removeProductFiles(deleted.sigmaId).catch((e) => ({ error: e.message })) : null;
  res.json({ ok: true, filesMovedTo: moved });
}));

/* ---------- files ---------- */
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 12 } });
const modelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 1 } });
const runUpload = (mw, tooBig) => (req, res, next) => mw(req, res, (error) => {
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? tooBig : `Upload failed: ${error.message}` });
  return next(error);
});

router.post("/files/:sigmaId/photos", can("catalog:write"), runUpload(photoUpload.array("images", 12), "Each photo must be 5 MB or smaller."), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  if (!req.files?.length) throw badRequest("Choose at least one photo to upload.");
  await requireSigmaProduct(sigmaId);
  const saved = await files.saveProductImages(sigmaId, req.files);
  const duplicates = saved.filter((f) => f.duplicate || f.alreadyStored).length;
  res.status(201).json({
    files: saved,
    ...(duplicates > 0 ? { duplicates, alreadyStored: true, message: files.ALREADY_STORED_MESSAGE } : {}),
  });
}));

router.put("/files/:sigmaId/model", can("catalog:write"), runUpload(modelUpload.single("model"), "The 3D model must be 100 MB or smaller."), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  if (!req.file) throw badRequest("Choose a .glb file to upload.");
  await requireSigmaProduct(sigmaId);
  const saved = await files.saveProductModel(sigmaId, req.file.buffer);
  // If the product already exists, point it at the file (keeping its 3D type; a new file must be checked again).
  const [existing] = [...(await web.productsBySigmaIds([sigmaId])).values()];
  let product = null;
  if (existing) {
    const current = await web.getProduct(existing.productId);
    product = await web.setModel3d({ id: existing.productId, model: { glbUrl: saved.url, kind: current.model3d?.kind || "tryon", validated: false }, by: req.user?.name });
  }
  res.status(saved.duplicate ? 200 : 201).json({
    file: saved,
    product,
    ...(saved.duplicate ? { duplicate: true, alreadyStored: true, message: files.ALREADY_STORED_MESSAGE } : {}),
  });
}));

const directUploadUrlBody = z.object({
  kind: z.enum(["photo", "model"]),
  originalname: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(1).max(100),
  size: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-fA-F0-9]{64}$/, "Provide a 64-character SHA-256 hex checksum."),
}).strict();

const verifyDirectUploadBody = z.object({
  kind: z.enum(["photo", "model"]),
  key: z.string().trim().min(1).max(512),
  size: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-fA-F0-9]{64}$/, "Provide a 64-character SHA-256 hex checksum."),
}).strict();

router.post("/files/:sigmaId/upload-url", can("catalog:write"), validate(directUploadUrlBody), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  if (storageMode() === "local" || !r2Configured()) {
    throw new HttpError(503, "Direct R2 uploads are not enabled right now.");
  }
  await requireSigmaProduct(sigmaId);
  const existing = await files.findExistingDuplicate({ sigmaId, ...req.body }).catch(() => null);
  if (existing?.alreadyStored) {
    return res.status(200).json(existing);
  }
  const target = files.createDirectUploadTarget({ sigmaId, ...req.body });
  res.status(201).json(target);
}));

router.post("/files/:sigmaId/verify", can("catalog:write"), validate(verifyDirectUploadBody), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  if (storageMode() === "local" || !r2Configured()) {
    throw new HttpError(503, "Direct R2 uploads are not enabled right now.");
  }
  await requireSigmaProduct(sigmaId);
  const verified = await files.verifyDirectUpload({ sigmaId, ...req.body });
  let product = null;
  if (req.body.kind === "model") {
    const [existing] = [...(await web.productsBySigmaIds([sigmaId])).values()];
    if (existing) {
      const current = await web.getProduct(existing.productId);
      product = await web.setModel3d({
        id: existing.productId,
        model: { glbUrl: verified.url, kind: current.model3d?.kind || "tryon", validated: false },
        by: req.user?.name,
      });
    }
  }
  res.status(200).json({ verified: true, file: verified, product, safeToDeleteLocalTemp: true });
}));

router.delete("/files/:sigmaId/model", can("catalog:write"), route(async (req, res) => {
  const sigmaId = sigmaIdOf(req);
  const key = files.safeKey(sigmaId);
  const movedTo = await files.removeWebFile(`${files.websiteSite.webPrefix}/${files.MODELS_FOLDER}/${key}.glb`);
  const [existing] = [...(await web.productsBySigmaIds([sigmaId])).values()];
  let product = null;
  if (existing) product = await web.setModel3d({ id: existing.productId, model: null, by: req.user?.name });
  res.json({ ok: true, movedTo: movedTo ? "moved to _deleted-files" : null, product });
}));

export default router;
