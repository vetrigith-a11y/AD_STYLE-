import bcrypt from "bcryptjs";
import mongoose from "mongoose";

const adminUserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  // Sign-in id: a username, an email, or both. Stored lowercase, so sign-in is case-insensitive.
  username: { type: String, unique: true, sparse: true, lowercase: true, trim: true, maxlength: 40 },
  email: { type: String, unique: true, sparse: true, lowercase: true, trim: true, maxlength: 160 },
  passwordHash: { type: String, required: true, select: true },
  role: { type: String, enum: ["owner", "manager", "staff"], default: "staff" },
  active: { type: Boolean, default: true },
  avatar: { type: String, default: "" },
  // Incremented on password change / forced logout to invalidate existing sessions.
  tokenVersion: { type: Number, default: 0 },
  notificationPrefs: {
    newOrders: { type: Boolean, default: true },
    lowStock: { type: Boolean, default: true },
    reviews: { type: Boolean, default: true },
  },
  lastLoginAt: { type: Date },
  failedLogins: { type: Number, default: 0 },
  lockUntil: { type: Date },
}, { timestamps: true, versionKey: false, collection: "admin_users" });

adminUserSchema.pre("validate", function requireSignInId(next) {
  if (!this.username && !this.email) this.invalidate("username", "An admin needs a username or an email to sign in with.");
  next();
});

adminUserSchema.methods.setPassword = async function setPassword(password) {
  this.passwordHash = await bcrypt.hash(password, 12);
};

adminUserSchema.methods.checkPassword = function checkPassword(password) {
  return bcrypt.compare(password, this.passwordHash);
};

adminUserSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: String(this._id),
    name: this.name,
    username: this.username || "",
    email: this.email || "",
    role: this.role,
    active: this.active,
    avatar: this.avatar,
    notificationPrefs: this.notificationPrefs,
    lastLoginAt: this.lastLoginAt,
    createdAt: this.createdAt,
  };
};

export default mongoose.models.AdminUser || mongoose.model("AdminUser", adminUserSchema);
