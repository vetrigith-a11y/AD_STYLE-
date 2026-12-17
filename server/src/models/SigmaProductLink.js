import mongoose from "mongoose";

/*
 * Links a website product (MongoDB) to an original Sigma product number (Master_Inventory_Product.ID).
 * sigmaId is stored exactly as Sigma has it (string, no trimming or case changes) and is only saved
 * after the backend has confirmed that exact ID exists in Sigma. Nothing here touches MongoDB stock.
 */
const sigmaProductLinkSchema = new mongoose.Schema({
  websiteProduct: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, unique: true },
  sigmaId: { type: String, required: true, maxlength: 16 },
  linkedBy: { type: String, default: "" },
}, { timestamps: true, versionKey: false, collection: "sigma_product_links" });

sigmaProductLinkSchema.index({ sigmaId: 1 }, { unique: true, name: "sigmaId_unique" });

export default mongoose.models.SigmaProductLink || mongoose.model("SigmaProductLink", sigmaProductLinkSchema);
