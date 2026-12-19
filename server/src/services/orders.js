import { HttpError } from "../utils/http.js";

function legacyMongoCommerceDisabled() {
  throw new HttpError(503, "MongoDB order storage is disabled; use the SQL commerce repository.");
}

export async function placeOrder() {
  return legacyMongoCommerceDisabled();
}

export async function updateOrderStatus() {
  return legacyMongoCommerceDisabled();
}
