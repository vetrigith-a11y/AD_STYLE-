import mongoose from "mongoose";
import multer from "multer";
import { HttpError } from "../utils/http.js";

export function notFoundHandler(_req, res) {
  res.status(404).json({ error: "API route not found." });
}

// Express recognises error middleware by its four parameters.
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, _req, res, _next) {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message, ...(error.details ? { fields: error.details } : {}) });
  }
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE" ? "Each image must be 5 MB or smaller." : `Upload failed: ${error.message}`;
    return res.status(400).json({ error: message });
  }
  if (error instanceof mongoose.Error.ValidationError) {
    const fields = Object.fromEntries(Object.entries(error.errors).map(([key, value]) => [key, value.message]));
    return res.status(400).json({ error: Object.values(fields)[0] || "Invalid data.", fields });
  }
  if (error instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: `Invalid ${error.path}.` });
  }
  if (error?.code === 11000) {
    const field = Object.keys(error.keyPattern || error.keyValue || {})[0] || "value";
    return res.status(409).json({ error: `That ${field} is already in use.`, fields: { [field]: "Already in use." } });
  }
  if (error?.type === "entity.parse.failed") return res.status(400).json({ error: "Malformed JSON body." });
  if (error?.type === "entity.too.large") return res.status(413).json({ error: "Request body is too large." });
  console.error("Admin API error:", error);
  return res.status(500).json({ error: "The server could not complete this request." });
}
