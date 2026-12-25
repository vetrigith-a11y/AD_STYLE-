import mongoose from "mongoose";

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, default: 0 },
}, { timestamps: true, versionKey: false, collection: "cloud_counters" });

export default mongoose.models.CloudCounter || mongoose.model("CloudCounter", schema);
