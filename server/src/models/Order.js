import mongoose from "mongoose";
import { addressSchema } from "./Customer.js";

export const ORDER_STATUSES = ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["pending", "paid", "failed", "refunded"];
export const PAYMENT_METHODS = ["cod", "upi", "card", "netbanking", "wallet", "razorpay"];

/** Allowed status transitions. Cancellation is only possible before shipping. */
export const STATUS_FLOW = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

const orderItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
  productId: { type: String, required: true },
  sigmaProductId: { type: String, default: "" },
  variantId: { type: mongoose.Schema.Types.ObjectId },
  name: { type: String, required: true },
  sku: { type: String, required: true },
  image: { type: String, default: "" },
  colorName: { type: String, required: true },
  size: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
  category: { type: String, default: "" },
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderNumber: { type: String, required: true, unique: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true, index: true },
  customerSnapshot: {
    name: { type: String, required: true },
    email: { type: String, required: true },
    phone: { type: String, default: "" },
  },
  items: { type: [orderItemSchema], validate: [(items) => items.length > 0, "An order needs at least one item."] },
  subtotal: { type: Number, required: true, min: 0 },
  discount: { type: Number, default: 0, min: 0 },
  couponCode: { type: String, default: "" },
  shippingFee: { type: Number, default: 0, min: 0 },
  total: { type: Number, required: true, min: 0 },
  currency: { type: String, default: "INR" },
  payment: {
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    status: { type: String, enum: PAYMENT_STATUSES, default: "pending" },
    transactionId: { type: String, default: "" },
    provider: { type: String, default: "" },
    providerOrderId: { type: String },
    paidAt: { type: Date },
  },
  shippingAddress: { type: addressSchema, required: true },
  status: { type: String, enum: ORDER_STATUSES, default: "pending", index: true },
  statusHistory: [{
    _id: false,
    status: { type: String, enum: ORDER_STATUSES },
    note: { type: String, default: "" },
    at: { type: Date, default: Date.now },
    by: { type: String, default: "" },
  }],
  shipping: {
    carrier: { type: String, default: "" },
    trackingNumber: { type: String, default: "" },
    trackingUrl: { type: String, default: "" },
    shippedAt: { type: Date },
    deliveredAt: { type: Date },
  },
  cancelReason: { type: String, default: "" },
  // True while this order's quantities are deducted from inventory.
  inventoryCommitted: { type: Boolean, default: false },
  reservationExpiresAt: { type: Date, default: null, index: true },
  testMode: { type: Boolean, default: false },
  source: { type: String, enum: ["storefront", "admin"], default: "storefront" },
  notes: { type: String, default: "" },
}, { timestamps: true, versionKey: false, collection: "orders" });

orderSchema.index({ createdAt: -1 });
orderSchema.index({ "customerSnapshot.name": 1 });
orderSchema.index({ "customerSnapshot.email": 1 });
orderSchema.index(
  { "payment.providerOrderId": 1 },
  { unique: true, partialFilterExpression: { "payment.providerOrderId": { $gt: "" } } },
);

export default mongoose.models.Order || mongoose.model("Order", orderSchema);
