import { Coupon } from "../models/misc.js";
import { badRequest } from "../utils/http.js";
import { round2 } from "../utils/http.js";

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
  const coupon = await Coupon.findOne({ code: String(code).trim().toUpperCase() });
  if (!coupon) throw badRequest("This coupon code does not exist.");
  const state = couponState(coupon);
  const reasons = {
    inactive: "This coupon is not active.",
    scheduled: "This coupon is not valid yet.",
    expired: "This coupon has expired.",
    exhausted: "This coupon has reached its usage limit.",
  };
  if (state !== "live") throw badRequest(reasons[state]);
  if (subtotal < coupon.minOrderAmount) throw badRequest(`This coupon needs a minimum order of ₹${coupon.minOrderAmount}.`);
  return { coupon, discount: discountFor(coupon, subtotal) };
}

/** Atomically claims one use of a coupon (respecting its usage limit). */
export async function claimCoupon(couponId) {
  const claimed = await Coupon.findOneAndUpdate(
    { _id: couponId, $or: [{ usageLimit: 0 }, { $expr: { $lt: ["$usedCount", "$usageLimit"] } }] },
    { $inc: { usedCount: 1 } },
    { returnDocument: "after" },
  );
  if (!claimed) throw badRequest("This coupon has reached its usage limit.");
  return claimed;
}

export async function releaseCoupon(code) {
  if (!code) return;
  await Coupon.updateOne({ code, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
}
