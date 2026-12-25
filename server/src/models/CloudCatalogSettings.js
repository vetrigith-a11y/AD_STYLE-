import mongoose from "mongoose";

/**
 * Canonical private cloud mirror of trusted checkout settings (shippingFee, freeShippingThreshold).
 */
const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  shippingFee: { type: Number, required: true, default: 0, min: 0 },
  freeShippingThreshold: { type: Number, required: true, default: 0, min: 0 },
  syncedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false, collection: "cloud_catalog_settings" });

export default mongoose.models.CloudCatalogSettings || mongoose.model("CloudCatalogSettings", schema);
