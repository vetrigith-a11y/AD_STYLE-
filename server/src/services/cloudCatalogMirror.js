import CloudCatalogItem from "../models/CloudCatalogItem.js";
import CloudCatalogSettings from "../models/CloudCatalogSettings.js";
import CloudVariantInventory from "../models/CloudVariantInventory.js";
import { offlineStockBufferQty } from "../config/customerCommerce.js";

export function normalizeVariantPart(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function makeVariantKey(websiteId, colourName = "", size = "") {
  return `${String(websiteId || "").trim()}|${normalizeVariantPart(colourName)}|${normalizeVariantPart(size)}`;
}

export function computeEffectiveAvailable({ snapshotQty = 0, bufferQty = 1, reservedQty = 0, committedOfflineQty = 0 } = {}) {
  return Math.max(0, Number(snapshotQty || 0) - Number(bufferQty || 0) - Number(reservedQty || 0) - Number(committedOfflineQty || 0));
}

export function isSnapshotFresh(stockAsOf, maxAgeHours = 48, now = Date.now()) {
  if (!stockAsOf) return false;
  const ts = stockAsOf instanceof Date ? stockAsOf.getTime() : Date.parse(String(stockAsOf));
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return (now - ts) <= Math.max(1, Number(maxAgeHours) || 48) * 3600_000;
}

/**
 * Mirrors live SQL + Sigma catalogue into private MongoDB Atlas collections.
 * Preserves existing reservedQty and committedOfflineQty so un-synced paid cloud orders
 * are never overwritten or double-sold during reconnect catch-up.
 */
export async function mirrorLiveCatalogToCloud({
  products = [],
  stockRowsBySigmaId = new Map(),
  stockAsOf = new Date(),
  bufferQty = offlineStockBufferQty(),
  catalogModel = CloudCatalogItem,
  variantModel = CloudVariantInventory,
} = {}) {
  const safeBuffer = Math.max(0, Math.trunc(Number(bufferQty) || 0));
  const asOfDate = stockAsOf instanceof Date ? stockAsOf : new Date(stockAsOf || Date.now());
  let itemCount = 0;
  let variantCount = 0;

  for (const product of products) {
    if (!product || !product.id || !/^web-[A-Za-z0-9]+$/.test(String(product.id))) continue;
    const sigmaId = String(product.sigmaId || "").trim();
    if (!sigmaId) continue;
    const sigmaRow = stockRowsBySigmaId.get(sigmaId);
    if (!sigmaRow) continue;

    const liveStock = Math.max(0, Math.trunc(Number(sigmaRow.stock) || 0));
    const confirmed = product.priceConfirmed === true && Number(product.price) > 0;
    const sizes = ((product.websiteSizes || []).map((s) => String(s?.size || "").trim()).filter(Boolean));
    const finalSizes = sizes.length ? sizes : (Array.isArray(product.sizes) ? product.sizes.map((s) => String(s || "").trim()).filter(Boolean) : [""]);
    const colours = Array.isArray(product.colors) && product.colors.length
      ? product.colors.map((c) => ({
        name: String(c?.name || "").trim(),
        hex: /^#[0-9a-fA-F]{6}$/.test(String(c?.hex || "")) ? c.hex : "#cccccc",
        rack: String(c?.rackImage || "").trim(),
        images: Array.isArray(c?.images)
          ? c.images.filter((im) => im?.src).map((im) => ({
            label: String(im.label || ""),
            src: String(im.src || "").trim(),
            fit: Boolean(im.fit),
          }))
          : [],
      }))
      : [{
        name: String(product.colour || "").trim(),
        hex: "#cccccc",
        rack: "",
        images: product.images?.card ? [{ label: "Front", src: String(product.images.card).trim(), fit: false }] : [],
      }];

    await catalogModel.findOneAndUpdate(
      { websiteId: product.id },
      {
        $set: {
          sigmaProductId: sigmaId,
          name: String(product.displayName || product.name || "").slice(0, 160),
          category: String(product.websiteCategory || "").slice(0, 20),
          kind: String(product.kind || "").slice(0, 60),
          type: String(product.type || "").slice(0, 60),
          sub: String(product.subcategory || "").slice(0, 60),
          brand: String(product.brand || "").slice(0, 80),
          badge: String(product.badge || "").slice(0, 40),
          description: String(product.description || "").slice(0, 2000),
          fabric: String(product.fabric || "").slice(0, 120),
          fit: String(product.fit || "").slice(0, 60),
          details: (product.details || []).slice(0, 20).map((d) => ({
            label: String(d?.label || "").slice(0, 40),
            value: String(d?.value || "").slice(0, 200),
          })),
          images: {
            card: String(product.images?.card || "").trim(),
            gallery: Array.isArray(product.images?.gallery) ? product.images.gallery.map((s) => String(s || "").trim()).filter(Boolean) : [],
            railCutout: String(product.images?.railCutout || "").trim(),
            detail: String(product.images?.detail || "").trim(),
          },
          model3d: product.model3d?.validated && product.model3d?.glbUrl ? { glbUrl: product.model3d.glbUrl, kind: product.model3d.kind || "tryon" } : null,
          featuredOnRail: Boolean(product.featuredOnRail),
          railOrder: Number(product.railOrder) || 0,
          priceConfirmed: confirmed,
          price: confirmed ? Number(product.price) : null,
          mrp: confirmed && Number(product.compareAtPrice) > Number(product.price) ? Number(product.compareAtPrice) : null,
          active: product.websiteVisible !== false,
          colours,
          sizes: finalSizes.filter(Boolean),
          stockAsOf: asOfDate,
        },
        $inc: { snapshotVersion: 1 },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    itemCount += 1;

    const activeKeys = [];
    for (const col of colours) {
      for (const size of finalSizes) {
        const variantKey = makeVariantKey(product.id, col.name, size);
        activeKeys.push(variantKey);
        const sku = `${product.id}-${normalizeVariantPart(col.name || "default")}-${normalizeVariantPart(size || "os")}`.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 60);
        await variantModel.findOneAndUpdate(
          { variantKey },
          {
            $set: {
              websiteId: product.id,
              sigmaProductId: sigmaId,
              colourName: col.name,
              size,
              sku,
              snapshotQty: liveStock,
              bufferQty: safeBuffer,
              active: product.websiteVisible !== false,
              stockAsOf: asOfDate,
            },
            $setOnInsert: {
              reservedQty: 0,
              committedOfflineQty: 0,
            },
            $inc: { snapshotVersion: 1 },
          },
          { upsert: true, setDefaultsOnInsert: true },
        );
        variantCount += 1;
      }
    }

    // Deactivate variants removed from live product configuration without losing pending counters.
    await variantModel.updateMany(
      { websiteId: product.id, variantKey: { $nin: activeKeys } },
      { $set: { active: false, stockAsOf: asOfDate } },
    );
  }

  return { itemCount, variantCount, stockAsOf: asOfDate };
}

export async function mirrorCheckoutSettingsToCloud(settings, { settingsModel = CloudCatalogSettings } = {}) {
  if (!settings || typeof settings !== "object") return null;
  return settingsModel.findOneAndUpdate(
    { _id: "checkout" },
    {
      $set: {
        shippingFee: Math.max(0, Number(settings.shippingFee) || 0),
        freeShippingThreshold: Math.max(0, Number(settings.freeShippingThreshold) || 0),
        syncedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" },
  );
}

export async function readCloudCheckoutSettings({ settingsModel = CloudCatalogSettings } = {}) {
  const doc = await settingsModel.findById("checkout").lean();
  if (!doc) return { shippingFee: 0, freeShippingThreshold: 0, syncedAt: null, fromCloudCache: true };
  return {
    shippingFee: Math.max(0, Number(doc.shippingFee) || 0),
    freeShippingThreshold: Math.max(0, Number(doc.freeShippingThreshold) || 0),
    syncedAt: doc.syncedAt || null,
    fromCloudCache: true,
  };
}
