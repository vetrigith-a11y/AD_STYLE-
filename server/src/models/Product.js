import mongoose from "mongoose";

/*
 * Shares the storefront's `products` collection (AD-STYLE-2/server/src/models/Product.js).
 * Every storefront field is kept with the same shape so the storefront keeps working:
 *   price          = the selling price shown to customers (sale price when on sale)
 *   compareAtPrice = the regular price (MRP), shown struck-through; 0 when not on sale
 *   colors[].images, sizes, unavailableSizes, model (3D try-on config)
 * Admin-only additions: brand, status, featured, newArrival, variants (stock per colour/size),
 * inventoryTracked and lowStockThreshold.
 *
 * Website fields (ad-styles-website), all optional so existing records keep working:
 *   websiteCategory, displayName, colour, details, priceConfirmed, websiteSizes, images,
 *   model3d, websiteVisible, featuredOnRail, railOrder.
 * Reused rather than duplicated: price = selling price, compareAtPrice = MRP, plus brand,
 * description, fabric and fit. `sizes` stays a plain list because the AD-STYLE-2 storefront reads it.
 * The link to Sigma stays in sigma_product_links (exact Sigma ID); live stock and status come from
 * Sigma through that link. Nothing here writes to Sigma.
 */

export const WEBSITE_CATEGORIES = ["shirts", "tshirts", "trousers", "jeans", "shoes"];

const imageSchema = new mongoose.Schema({
  label: { type: String, default: "" },
  src: { type: String, required: true },
  fit: { type: Boolean, default: false },
}, { _id: false });

const colorSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  hex: { type: String, required: true },
  images: { type: [imageSchema], default: [] },
  rackImage: { type: String, default: "" },
  garmentModelUrl: { type: String, default: "" },
}, { _id: false });

const detailSchema = new mongoose.Schema({
  label: { type: String, required: true, trim: true, maxlength: 40 },
  value: { type: String, required: true, trim: true, maxlength: 200 },
}, { _id: false });

// Stock per size is entered in the admin: Sigma has only a total per product (no per-size table is shared).
const websiteSizeSchema = new mongoose.Schema({
  size: { type: String, required: true, trim: true, maxlength: 12 },
  stock: { type: Number, min: 0 }, // empty = not tracked for this size
}, { _id: false });

const websiteImagesSchema = new mongoose.Schema({
  card: { type: String, default: "", trim: true },        // grid card photo
  gallery: { type: [String], default: [] },               // extra photos in the product viewer
  railCutout: { type: String, default: "", trim: true },  // transparent cut-out for the hanger rail
  detail: { type: String, default: "", trim: true },      // close-up / detail photo
}, { _id: false });

const model3dSchema = new mongoose.Schema({
  glbUrl: { type: String, default: "", trim: true },
  kind: { type: String, enum: ["tryon", "display"], default: "display" },
  validated: { type: Boolean, default: false }, // set true only after the .glb passes the asset spec
}, { _id: false });

const variantSchema = new mongoose.Schema({
  colorName: { type: String, required: true },
  size: { type: String, required: true },
  sku: { type: String, required: true, trim: true },
  stock: { type: Number, required: true, min: 0, default: 0 },
});

const productSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true, index: true },
  sku: { type: String, required: true, unique: true, trim: true },
  category: { type: String, required: true, index: true },
  kind: { type: String, default: "" },
  type: { type: String, default: "" },
  subcategory: { type: String, default: "" },
  name: { type: String, required: true, trim: true },
  description: { type: String, required: true },
  price: { type: Number, required: true, min: 0 },
  compareAtPrice: { type: Number, min: 0, default: 0 },
  currency: { type: String, default: "INR" },
  fabric: { type: String, default: "" },
  fit: { type: String, default: "" },
  badge: { type: String, default: "" },
  sizes: { type: [String], default: [] },
  unavailableSizes: { type: [String], default: [] },
  colors: { type: [colorSchema], default: [] },
  // 3D try-on configuration is owned by the storefront; preserved untouched.
  model: { type: mongoose.Schema.Types.Mixed },

  brand: { type: String, default: "AD STYLE", trim: true },
  status: { type: String, enum: ["published", "draft"], default: "published", index: true },
  featured: { type: Boolean, default: false },
  newArrival: { type: Boolean, default: false },
  inventoryTracked: { type: Boolean, default: false },
  lowStockThreshold: { type: Number, min: 0, default: 5 },
  variants: { type: [variantSchema], default: [] },

  // ----- Website (ad-styles-website) -----
  websiteCategory: { type: String, enum: WEBSITE_CATEGORIES, index: true }, // optional
  displayName: { type: String, default: "", trim: true, maxlength: 160 },
  colour: { type: String, default: "", trim: true, maxlength: 60 },
  details: { type: [detailSchema], default: [] },
  priceConfirmed: { type: Boolean, default: false }, // the website shows a price only when true
  websiteSizes: { type: [websiteSizeSchema], default: [] },
  images: { type: websiteImagesSchema, default: () => ({}) },
  model3d: { type: model3dSchema }, // optional
  websiteVisible: { type: Boolean, default: false, index: true },
  featuredOnRail: { type: Boolean, default: false },
  railOrder: { type: Number, default: 0 },
}, { timestamps: true, versionKey: false, collection: "products", minimize: false });

productSchema.index({ name: "text", sku: "text", fabric: "text", category: "text" });
productSchema.index({ "variants.sku": 1 });

/** Sizes with no stock in any colour, for the storefront's `unavailableSizes`. */
productSchema.methods.syncAvailability = function syncAvailability() {
  if (!this.inventoryTracked) return;
  this.unavailableSizes = this.sizes.filter((size) => !this.variants.some((variant) => variant.size === size && variant.stock > 0));
};

export const totalStock = (product) => (product.variants || []).reduce((sum, variant) => sum + (variant.stock || 0), 0);

export default mongoose.models.Product || mongoose.model("Product", productSchema);
