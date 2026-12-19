import mongoose from "mongoose";

const schema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  event: { type: String, required: true },
  processedAt: { type: Date, default: Date.now },
}, { versionKey: false, collection: "payment_webhook_events" });

export default mongoose.models.PaymentWebhookEvent || mongoose.model("PaymentWebhookEvent", schema);
