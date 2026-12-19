import mongoose from "mongoose";

const opts = (collection) => ({ timestamps: true, versionKey: false, collection });

/* ---------- Coupons ---------- */
const couponSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 32 },
  description: { type: String, default: "", maxlength: 300 },
  type: { type: String, enum: ["percentage", "fixed"], required: true },
  value: { type: Number, required: true, min: 0 },
  minOrderAmount: { type: Number, default: 0, min: 0 },
  maxDiscount: { type: Number, default: 0, min: 0 }, // 0 = no cap
  startsAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  usageLimit: { type: Number, default: 0, min: 0 }, // 0 = unlimited
  usedCount: { type: Number, default: 0, min: 0 },
  active: { type: Boolean, default: true },
}, opts("coupons"));
export const Coupon = mongoose.models.Coupon || mongoose.model("Coupon", couponSchema);

/* ---------- Banners ---------- */
const bannerSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, default: "", maxlength: 400 },
  image: { type: String, required: true },
  buttonText: { type: String, default: "", maxlength: 40 },
  link: { type: String, default: "", maxlength: 500 },
  sortOrder: { type: Number, default: 0, index: true },
  active: { type: Boolean, default: false },
}, opts("banners"));
export const Banner = mongoose.models.Banner || mongoose.model("Banner", bannerSchema);

/* ---------- Reviews ---------- */
const reviewSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, index: true },
  customerName: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, default: "", lowercase: true, trim: true, maxlength: 160 },
  rating: { type: Number, required: true, min: 1, max: 5 },
  title: { type: String, default: "", maxlength: 120 },
  body: { type: String, required: true, maxlength: 2000 },
  status: { type: String, enum: ["pending", "approved", "hidden"], default: "pending", index: true },
  reply: { type: String, default: "", maxlength: 1000 },
}, opts("reviews"));
export const Review = mongoose.models.Review || mongoose.model("Review", reviewSchema);

/* ---------- Stock movements (inventory history) ---------- */
const stockMovementSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, index: true },
  productName: { type: String, required: true },
  variantId: { type: mongoose.Schema.Types.ObjectId, required: true },
  variantSku: { type: String, required: true },
  colorName: { type: String, required: true },
  size: { type: String, required: true },
  type: { type: String, enum: ["initial", "adjustment", "sale", "cancellation", "variant-removed"], required: true },
  delta: { type: Number, required: true },
  before: { type: Number, required: true },
  after: { type: Number, required: true },
  reason: { type: String, default: "" },
  order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
  orderNumber: { type: String, default: "" },
  by: { type: String, default: "" },
}, opts("stock_movements"));
stockMovementSchema.index({ createdAt: -1 });
export const StockMovement = mongoose.models.StockMovement || mongoose.model("StockMovement", stockMovementSchema);

/* ---------- Notifications ---------- */
const notificationSchema = new mongoose.Schema({
  type: { type: String, enum: ["order", "low-stock", "out-of-stock", "review"], required: true },
  title: { type: String, required: true },
  message: { type: String, default: "" },
  link: { type: String, default: "" },
  readBy: { type: [mongoose.Schema.Types.ObjectId], default: [] },
}, opts("admin_notifications"));
notificationSchema.index({ createdAt: -1 });
export const Notification = mongoose.models.Notification || mongoose.model("Notification", notificationSchema);

/* ---------- Store settings (single document) ---------- */
const settingSchema = new mongoose.Schema({
  key: { type: String, default: "store", unique: true },
  storeName: { type: String, default: "AD STYLE", maxlength: 80 },
  tagline: { type: String, default: "Men's Wear & Footwear", maxlength: 120 },
  logo: { type: String, default: "" },
  email: { type: String, default: "", maxlength: 160 },
  phone: { type: String, default: "", maxlength: 20 },
  whatsapp: { type: String, default: "", maxlength: 20 },
  address: { type: String, default: "", maxlength: 400 },
  gstin: { type: String, default: "", maxlength: 20 },
  shippingFee: { type: Number, default: 0, min: 0 },
  freeShippingThreshold: { type: Number, default: 0, min: 0 }, // 0 = always charge shippingFee
  defaultLowStockThreshold: { type: Number, default: 5, min: 0 },
  // Low-stock level applied to Sigma's Master_Inventory_Product.Stock (Sigma's own Reorder/Minimum are all 0).
  sigmaLowStockThreshold: { type: Number, default: 5, min: 0 },
  // Off until the owner has confirmed in Sigma that OtherInfo3 = MRP and OtherInfo5 = selling price.
  sigmaPricesEnabled: { type: Boolean, default: false },
  invoiceFooter: { type: String, default: "Thank you for shopping with AD STYLE.", maxlength: 300 },
  dashboardBackground: { type: String, default: "" },
}, opts("store_settings"));
export const Setting = mongoose.models.Setting || mongoose.model("Setting", settingSchema);

/** The store settings document (created once if missing). Reading never writes: timestamps are off for this call. */
export async function getSettings() {
  return Setting.findOneAndUpdate({ key: "store" }, { $setOnInsert: { key: "store" } }, { upsert: true, returnDocument: "after", timestamps: false });
}

/* ---------- Counters (order numbers) ---------- */
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false, collection: "counters" });
export const Counter = mongoose.models.Counter || mongoose.model("Counter", counterSchema);

export async function nextSequence(name) {
  const counter = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
  return counter.seq;
}
