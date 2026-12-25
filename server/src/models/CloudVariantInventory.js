import mongoose from "mongoose";

/**
 * Private, server-only variant-level inventory mirror for Shop PC OFF cloud fallback.
 * Keyed strictly by websiteId + normalized colour + normalized size.
 * NEVER expose exact snapshotQty or sigmaProductId through public catalogue APIs.
 */
const schema = new mongoose.Schema({
  variantKey: { type: String, required: true, unique: true },
  websiteId: { type: String, required: true, index: true },
  sigmaProductId: { type: String, default: "", select: false },
  colourName: { type: String, default: "" },
  size: { type: String, default: "" },
  sku: { type: String, default: "" },
  // Last live Sigma stock observed when Shop PC was ON (>= 0).
  snapshotQty: { type: Number, required: true, default: 0, min: 0 },
  // Conservative safety buffer held back against unseen physical shop sales while Shop PC is OFF.
  bufferQty: { type: Number, required: true, default: 1, min: 0 },
  // Units held by pending (unpaid) offline cloud checkouts.
  reservedQty: { type: Number, required: true, default: 0, min: 0 },
  // Units paid via cloud fallback NOT yet committed into AD_STYLE_COMMERCE SQL.
  committedOfflineQty: { type: Number, required: true, default: 0, min: 0 },
  active: { type: Boolean, default: true },
  stockAsOf: { type: Date, default: null },
  snapshotVersion: { type: Number, default: 1 },
}, { timestamps: true, versionKey: false, collection: "cloud_variant_inventory" });

schema.index({ websiteId: 1, active: 1 });
schema.index({ stockAsOf: -1 });

export default mongoose.models.CloudVariantInventory || mongoose.model("CloudVariantInventory", schema);
