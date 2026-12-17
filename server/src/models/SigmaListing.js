import mongoose from "mongoose";

/*
 * Website listing for one Sigma product: the admin's review/publish decision plus customer-facing
 * extras that Sigma does not have (photos, display name, description). Keyed by the EXACT Sigma ID
 * (Master_Inventory_Product.ID). Stock, category and status always come live from Sigma; nothing here
 * is a copy of Sigma data, and nothing here changes Sigma or MongoDB stock.
 */
const sigmaListingSchema = new mongoose.Schema({
  sigmaId: { type: String, required: true, unique: true, maxlength: 16 },
  published: { type: Boolean, default: false, index: true },
  displayName: { type: String, default: "", trim: true, maxlength: 160 },
  brand: { type: String, default: "", trim: true, maxlength: 80 },
  categoryOverride: { type: String, default: "", trim: true, maxlength: 60 },
  subcategoryOverride: { type: String, default: "", trim: true, maxlength: 60 },
  description: { type: String, default: "", trim: true, maxlength: 2000 },
  images: { type: [String], default: [] },
  featured: { type: Boolean, default: false },
  publishedBy: { type: String, default: "" },
  publishedAt: { type: Date },
  updatedBy: { type: String, default: "" },
}, { timestamps: true, versionKey: false, collection: "sigma_listings" });

export default mongoose.models.SigmaListing || mongoose.model("SigmaListing", sigmaListingSchema);
