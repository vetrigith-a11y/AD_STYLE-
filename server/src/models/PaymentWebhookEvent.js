import mongoose from "mongoose";

const schema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  event: { type: String, required: true },
  provider: { type: String, default: "razorpay" },
  payloadSha256: { type: String, default: "" },
  state: { type: String, enum: ["processing", "processed", "retryable", "ignored", "rejected"], default: "processing" },
  failureCode: { type: String, default: "" },
  processedAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "payment_webhook_events" });

export default mongoose.models.PaymentWebhookEvent || mongoose.model("PaymentWebhookEvent", schema);
