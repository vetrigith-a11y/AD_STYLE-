import { HttpError } from "../utils/http.js";

function legacyMongoInventoryDisabled() {
  throw new HttpError(503, "MongoDB inventory storage is disabled; use the SQL commerce repository.");
}

export async function syncAvailability() {
  return legacyMongoInventoryDisabled();
}

export async function changeStock() {
  return legacyMongoInventoryDisabled();
}

export function logMovement() {
  return legacyMongoInventoryDisabled();
}

export async function adjustStock() {
  return legacyMongoInventoryDisabled();
}
