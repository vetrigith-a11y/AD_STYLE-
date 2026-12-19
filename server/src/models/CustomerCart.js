import mongoose from "mongoose";

const itemSchema = new mongoose.Schema({
  productId: { type: String, required: true },
  color: { type: String, default: "" },
  size: { type: String, required: true },
  quantity: { type: Number, min: 1, max: 9, required: true },
}, { _id: false });

const schema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true, unique: true },
  items: { type: [itemSchema], default: [] },
}, { timestamps: true, versionKey: false, collection: "customer_carts" });

export default mongoose.models.CustomerCart || mongoose.model("CustomerCart", schema);
