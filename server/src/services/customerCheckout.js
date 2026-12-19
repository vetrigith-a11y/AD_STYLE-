import { HttpError } from "../utils/http.js";

const normalizedItemKey = (item) => `${item.productId}\u0000${item.color.toLowerCase()}\u0000${item.size.toLowerCase()}`;

export function mergeCartItems(savedItems = [], guestItems = []) {
  const merged = new Map();
  for (const item of [...savedItems, ...guestItems]) {
    const key = normalizedItemKey(item);
    const previous = merged.get(key);
    merged.set(key, { ...item, quantity: Math.min(9, Math.max(previous?.quantity || 0, item.quantity)) });
  }
  return [...merged.values()];
}

function legacyMongoCommerceDisabled() {
  throw new HttpError(503, "MongoDB commerce storage is disabled; use the SQL commerce repository.");
}

export async function normalizeCartItems() {
  return legacyMongoCommerceDisabled();
}

export async function mergeCustomerCart() {
  return legacyMongoCommerceDisabled();
}

export async function replaceCustomerCart() {
  return legacyMongoCommerceDisabled();
}

export async function createCustomerOrder() {
  return legacyMongoCommerceDisabled();
}

export async function getOwnedOrder() {
  return legacyMongoCommerceDisabled();
}
