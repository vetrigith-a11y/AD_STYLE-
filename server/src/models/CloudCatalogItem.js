import mongoose from "mongoose";

const colourSchema = new mongoose.Schema({
  name: { type: String, default: "" },
  hex: { type: String, default: "#cccccc" },
  rack: { type: String, default: "" },
  images: {
    type: [{
      _id: false,
      label: { type: String, default: "" },
      src: { type: String, default: "" },
      fit: { type: Boolean, default: false },
    }],
    default: [],
  },
}, { _id: false });

const schema = new mongoose.Schema({
  websiteId: { type: String, required: true, unique: true },
  // Private server-side Sigma linkage — NEVER expose through any public API.
  sigmaProductId: { type: String, default: "", select: false },
  name: { type: String, required: true },
  category: { type: String, default: "" },
  kind: { type: String, default: "" },
  type: { type: String, default: "" },
  sub: { type: String, default: "" },
  brand: { type: String, default: "" },
  badge: { type: String, default: "" },
  description: { type: String, default: "" },
  fabric: { type: String, default: "" },
  fit: { type: String, default: "" },
  details: {
    type: [{ _id: false, label: { type: String, default: "" }, value: { type: String, default: "" } }],
    default: [],
  },
  images: {
    card: { type: String, default: "" },
    gallery: { type: [String], default: [] },
    railCutout: { type: String, default: "" },
    detail: { type: String, default: "" },
  },
  model3d: { type: mongoose.Schema.Types.Mixed, default: null },
  featuredOnRail: { type: Boolean, default: false },
  railOrder: { type: Number, default: 0 },
  priceConfirmed: { type: Boolean, default: false },
  price: { type: Number, default: null, min: 0 },
  mrp: { type: Number, default: null, min: 0 },
  active: { type: Boolean, default: false },
  colours: { type: [colourSchema], default: [] },
  sizes: { type: [String], default: [] },
  stockAsOf: { type: Date, default: null },
  snapshotVersion: { type: Number, default: 1 },
}, { timestamps: true, versionKey: false, collection: "cloud_catalog_items" });

schema.index({ active: 1, category: 1 });
schema.index({ stockAsOf: -1 });

export default mongoose.models.CloudCatalogItem || mongoose.model("CloudCatalogItem", schema);
