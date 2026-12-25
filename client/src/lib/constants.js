export const ORDER_STATUSES = ["pending", "confirmed", "processing", "shipped", "delivered", "manual_review", "cancelled"];
export const PAYMENT_STATUSES = ["pending", "authorized", "paid", "failed", "refund_pending", "refunded"];
export const PAYMENT_METHODS = ["cod", "upi", "card", "netbanking", "wallet"];

export const APPAREL_SIZES = ["XS", "S", "M", "L", "XL", "XXL", "3XL"];
export const WAIST_SIZES = ["28", "30", "32", "34", "36", "38", "40"];
export const FOOTWEAR_SIZES = ["UK 5", "UK 6", "UK 7", "UK 8", "UK 9", "UK 10", "UK 11", "UK 12"];
// The storefront's existing footwear uses plain numbers ("6"–"11"); both forms are accepted.
export const LEGACY_FOOTWEAR_SIZES = ["6", "7", "8", "9", "10", "11"];

export const MOVEMENT_LABELS = {
  initial: "Opening stock",
  adjustment: "Adjustment",
  sale: "Sale",
  cancellation: "Cancellation",
  "variant-removed": "Variant removed",
};
