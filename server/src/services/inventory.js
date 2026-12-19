import Product from "../models/Product.js";
import { Notification, StockMovement } from "../models/misc.js";
import { conflict, notFound } from "../utils/http.js";

/** Recomputes the storefront's `unavailableSizes` from current variant stock. */
export async function syncAvailability(productId) {
  const product = await Product.findById(productId);
  if (!product || !product.inventoryTracked) return product;
  const before = product.unavailableSizes.join("|");
  product.syncAvailability();
  if (product.unavailableSizes.join("|") !== before) {
    await Product.updateOne({ _id: product._id }, { $set: { unavailableSizes: product.unavailableSizes } });
  }
  return product;
}

async function notifyThresholds(product, variant, before, after) {
  const threshold = product.lowStockThreshold ?? 5;
  const label = `${product.name} (${variant.colorName} / ${variant.size})`;
  if (after === 0 && before > 0) {
    await Notification.create({ type: "out-of-stock", title: "Out of stock", message: `${label} is out of stock.`, link: "/inventory?stock=out" });
  } else if (after > 0 && after <= threshold && before > threshold) {
    await Notification.create({ type: "low-stock", title: "Low stock", message: `${label} has ${after} left.`, link: "/inventory?stock=low" });
  }
}

/**
 * Atomically changes one variant's stock by `delta`. A decrease only succeeds when enough
 * stock exists, so inventory can never go negative even with concurrent orders.
 * Returns { product, variant, before, after } without writing history (see logMovement).
 */
export async function changeStock(productId, variantId, delta) {
  const filter = { _id: productId, variants: { $elemMatch: { _id: variantId, ...(delta < 0 ? { stock: { $gte: -delta } } : {}) } } };
  const product = await Product.findOneAndUpdate(filter, { $inc: { "variants.$.stock": delta } }, { returnDocument: "after" });
  if (!product) {
    const exists = await Product.exists({ _id: productId, "variants._id": variantId });
    if (!exists) throw notFound("Product variant");
    throw conflict("Not enough stock for this change.");
  }
  const variant = product.variants.id(variantId);
  const after = variant.stock;
  const before = after - delta;
  await syncAvailability(product._id);
  await notifyThresholds(product, variant, before, after);
  return { product, variant, before, after };
}

export function logMovement({ product, variant, before, after }, { type, reason = "", order, by = "" }) {
  return StockMovement.create({
    product: product._id,
    productName: product.name,
    variantId: variant._id,
    variantSku: variant.sku,
    colorName: variant.colorName,
    size: variant.size,
    type,
    delta: after - before,
    before,
    after,
    reason,
    order: order?._id,
    orderNumber: order?.orderNumber || "",
    by,
  });
}

/** Admin stock adjustment: mode add | remove | set. */
export async function adjustStock({ productId, variantId, mode, quantity, reason, by }) {
  let delta;
  if (mode === "add") delta = quantity;
  else if (mode === "remove") delta = -quantity;
  else {
    const product = await Product.findOne({ _id: productId, "variants._id": variantId }, { "variants.$": 1 });
    if (!product) throw notFound("Product variant");
    delta = quantity - product.variants[0].stock;
  }
  if (delta === 0) throw conflict("The stock is already at that quantity.");
  const result = await changeStock(productId, variantId, delta);
  await logMovement(result, { type: "adjustment", reason, by });
  return result;
}
