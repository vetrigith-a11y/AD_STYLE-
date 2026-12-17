import mongoose from "mongoose";

const schema = new mongoose.Schema({
  _id: { type: String },
  owner: { type: String, default: "" },
  lockedUntil: { type: Date, default: new Date(0) },
}, { versionKey: false, collection: "checkout_locks" });

export default mongoose.models.CheckoutLock || mongoose.model("CheckoutLock", schema);
