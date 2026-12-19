import { HttpError, round2 } from "../utils/http.js";

export function couponState(coupon, now = new Date()) {
  if (!coupon.active) return "inactive";
  if (coupon.startsAt > now) return "scheduled";
  if (coupon.expiresAt < now) return "expired";
  if (coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) return "exhausted";
  return "live";
}

export function discountFor(coupon, subtotal) {
  let discount = coupon.type === "percentage" ? (subtotal * coupon.value) / 100 : coupon.value;
  if (coupon.type === "percentage" && coupon.maxDiscount > 0) discount = Math.min(discount, coupon.maxDiscount);
  return round2(Math.max(0, Math.min(discount, subtotal)));
}

/** Validates a coupon for a subtotal and returns { coupon, discount }; throws a 400 explaining why not. */
export async function evaluateCoupon(code, subtotal) {
  throw new HttpError(503, "MongoDB coupon storage is disabled; use the SQL commerce repository.");
}

/** Atomically claims one use of a coupon (respecting its usage limit). */
export async function claimCoupon(couponId) {
  throw new HttpError(503, "MongoDB coupon storage is disabled; use the SQL commerce repository.");
}

export async function releaseCoupon(code) {
  throw new HttpError(503, "MongoDB coupon storage is disabled; use the SQL commerce repository.");
}
