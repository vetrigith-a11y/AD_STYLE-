import mongoose from "mongoose";

const categorySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  // Matches Product.category (the storefront filters products by this key).
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
  description: { type: String, default: "", maxlength: 500 },
  image: { type: String, default: "" },
  active: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
}, { timestamps: true, versionKey: false, collection: "categories" });

export default mongoose.models.Category || mongoose.model("Category", categorySchema);
