import mongoose from "mongoose";
import bcrypt from "bcryptjs";

export const addressSchema = new mongoose.Schema({
  fullName: { type: String, required: true, trim: true },
  phone: { type: String, required: true, trim: true },
  line1: { type: String, required: true, trim: true },
  line2: { type: String, default: "", trim: true },
  city: { type: String, required: true, trim: true },
  state: { type: String, required: true, trim: true },
  postalCode: { type: String, required: true, trim: true },
  country: { type: String, default: "India", trim: true },
}, { _id: false });

const customerSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 160 },
  phone: { type: String, default: "", trim: true, maxlength: 20 },
  addresses: { type: [addressSchema], default: [] },
  notes: { type: String, default: "", maxlength: 1000 },
  status: { type: String, enum: ["active", "blocked"], default: "active" },
  passwordHash: { type: String, select: false },
  authProvider: { type: String, enum: ["password", "google"], default: "password" },
  emailVerified: { type: Boolean, default: false },
  tokenVersion: { type: Number, default: 0 },
  failedLogins: { type: Number, default: 0, select: false },
  lockUntil: { type: Date, select: false },
  // Denormalised from orders (updated when orders are placed or cancelled) for fast sorting.
  ordersCount: { type: Number, default: 0 },
  totalSpent: { type: Number, default: 0 },
  lastOrderAt: { type: Date },
}, { timestamps: true, versionKey: false, collection: "customers" });

customerSchema.index({ name: "text", email: "text", phone: "text" });
customerSchema.methods.setPassword = async function setPassword(password) {
  this.passwordHash = await bcrypt.hash(password, 12);
  this.authProvider = "password";
};
customerSchema.methods.checkPassword = function checkPassword(password) {
  return this.passwordHash ? bcrypt.compare(password, this.passwordHash) : false;
};

export default mongoose.models.Customer || mongoose.model("Customer", customerSchema);
