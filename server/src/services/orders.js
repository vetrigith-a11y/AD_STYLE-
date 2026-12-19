import mongoose from "mongoose";
import Customer from "../models/Customer.js";
import Order, { STATUS_FLOW } from "../models/Order.js";
import Product from "../models/Product.js";
import { getSettings, nextSequence, Notification } from "../models/misc.js";
import { badRequest, conflict, notFound, round2 } from "../utils/http.js";
import { claimCoupon, evaluateCoupon, releaseCoupon } from "./coupons.js";
import { changeStock, logMovement } from "./inventory.js";

const sameAddress = (a, b) => ["line1", "line2", "city", "state", "postalCode"].every((key) => (a[key] || "").trim().toLowerCase() === (b[key] || "").trim().toLowerCase());

async function findProduct(ref) {
  if (mongoose.isValidObjectId(ref)) {
    const byObjectId = await Product.findById(ref);
    if (byObjectId) return byObjectId;
  }
  return Product.findOne({ id: ref });
}

/**
 * Places an order. Prices always come from the database (never the client), every variant
 * must be published and in stock, and stock is deducted atomically before the order is saved.
 * MongoDB here is a standalone server (no transactions), so failures are compensated manually.
 */
export async function placeOrder(input, { source, by = "" }) {
  // 1. Resolve and validate items.
  const merged = new Map();
  for (const item of input.items) {
    const key = `${item.productId}::${item.variantId}`;
    merged.set(key, { ...item, quantity: (merged.get(key)?.quantity || 0) + item.quantity });
  }
  const lines = [];
  for (const item of merged.values()) {
    const product = await findProduct(item.productId);
    if (!product) throw badRequest(`Product ${item.productId} does not exist.`);
    if (product.status !== "published") throw badRequest(`${product.name} is not available for sale.`);
    if (!product.inventoryTracked) throw badRequest(`${product.name} has no stock set up yet.`);
    const variant = mongoose.isValidObjectId(item.variantId) ? product.variants.id(item.variantId) : null;
    if (!variant) throw badRequest(`The selected size/colour of ${product.name} does not exist.`);
    if (variant.stock < item.quantity) {
      throw conflict(variant.stock === 0
        ? `${product.name} (${variant.colorName} / ${variant.size}) is out of stock.`
        : `Only ${variant.stock} of ${product.name} (${variant.colorName} / ${variant.size}) left in stock.`);
    }
    const color = product.colors.find((entry) => entry.name === variant.colorName) || product.colors[0];
    lines.push({
      product: product._id,
      productId: product.id,
      variantId: variant._id,
      name: product.name,
      sku: variant.sku,
      image: color?.images?.[0]?.src || "",
      colorName: variant.colorName,
      size: variant.size,
      quantity: item.quantity,
      unitPrice: product.price,
      lineTotal: round2(product.price * item.quantity),
      category: product.category,
    });
  }

  // 2. Totals.
  const subtotal = round2(lines.reduce((sum, line) => sum + line.lineTotal, 0));
  let discount = 0;
  let coupon = null;
  if (input.couponCode) ({ coupon, discount } = await evaluateCoupon(input.couponCode, subtotal));
  const settings = await getSettings();
  const shippingFee = settings.freeShippingThreshold > 0 && subtotal - discount >= settings.freeShippingThreshold ? 0 : settings.shippingFee;
  const total = round2(subtotal - discount + shippingFee);

  // 3. Reserve coupon use and stock, rolling back on any failure.
  const deducted = [];
  let couponClaimed = false;
  try {
    if (coupon) {
      await claimCoupon(coupon._id);
      couponClaimed = true;
    }
    for (const line of lines) {
      try {
        deducted.push({ line, result: await changeStock(line.product, line.variantId, -line.quantity) });
      } catch (error) {
        if (error.status === 409) throw conflict(`${line.name} (${line.colorName} / ${line.size}) no longer has enough stock.`);
        throw error;
      }
    }

    // 4. Customer (matched by email).
    const email = input.customer.email.toLowerCase();
    let customer = await Customer.findOne({ email });
    if (!customer) {
      customer = await Customer.create({ name: input.customer.name, email, phone: input.customer.phone || "", addresses: [input.shippingAddress] });
    } else {
      if (customer.status === "blocked") throw badRequest("This customer account is blocked.");
      if (!customer.addresses.some((address) => sameAddress(address, input.shippingAddress))) customer.addresses.push(input.shippingAddress);
      if (!customer.phone && input.customer.phone) customer.phone = input.customer.phone;
      await customer.save();
    }

    // 5. Order.
    const seq = await nextSequence("order");
    const paymentStatus = input.payment.status === "paid" ? "paid" : "pending";
    const order = await Order.create({
      orderNumber: `ADS-${String(seq).padStart(6, "0")}`,
      customer: customer._id,
      customerSnapshot: { name: input.customer.name, email, phone: input.customer.phone || "" },
      items: lines,
      subtotal,
      discount,
      couponCode: coupon ? coupon.code : "",
      shippingFee,
      total,
      payment: { method: input.payment.method, status: paymentStatus, transactionId: input.payment.transactionId || "", paidAt: paymentStatus === "paid" ? new Date() : undefined },
      shippingAddress: input.shippingAddress,
      status: "pending",
      statusHistory: [{ status: "pending", note: source === "admin" ? "Order created by admin." : "Order placed.", by }],
      inventoryCommitted: true,
      source,
      notes: input.notes || "",
    });

    await Promise.all(deducted.map(({ result }) => logMovement(result, { type: "sale", reason: "Order placed", order, by })));
    await Customer.updateOne({ _id: customer._id }, { $inc: { ordersCount: 1, totalSpent: total }, $set: { lastOrderAt: order.createdAt } });
    await Notification.create({
      type: "order",
      title: "New order",
      message: `${order.orderNumber} from ${order.customerSnapshot.name} · ₹${total.toLocaleString("en-IN")}`,
      link: `/orders/${order._id}`,
    });
    return order;
  } catch (error) {
    for (const { line } of deducted) {
      await changeStock(line.product, line.variantId, line.quantity).catch((rollbackError) => console.error("Stock rollback failed:", rollbackError));
    }
    if (couponClaimed) await releaseCoupon(coupon.code).catch(() => {});
    throw error;
  }
}

/** Moves an order along STATUS_FLOW. Cancelling restores stock (once) and the coupon use. */
export async function updateOrderStatus(orderId, { status, note = "", carrier, trackingNumber, trackingUrl, cancelReason }, { by }) {
  const order = await Order.findById(orderId);
  if (!order) throw notFound("Order");
  if (order.status === status) throw badRequest(`The order is already ${status}.`);
  if (!STATUS_FLOW[order.status].includes(status)) {
    if (status === "cancelled") throw badRequest(`A ${order.status} order cannot be cancelled.`);
    throw badRequest(`An order cannot move from ${order.status} to ${status}.`);
  }

  const set = { status };
  const historyNote = [note];
  if (status === "shipped") {
    const nextCarrier = carrier ?? order.shipping.carrier;
    const nextTracking = trackingNumber ?? order.shipping.trackingNumber;
    if (!nextCarrier || !nextTracking) throw badRequest("Add the courier and tracking number before marking the order as shipped.");
    Object.assign(set, {
      "shipping.carrier": nextCarrier,
      "shipping.trackingNumber": nextTracking,
      "shipping.trackingUrl": trackingUrl ?? order.shipping.trackingUrl,
      "shipping.shippedAt": new Date(),
    });
  }
  if (status === "delivered") {
    set["shipping.deliveredAt"] = new Date();
    if (order.payment.method === "cod" && order.payment.status === "pending") {
      Object.assign(set, { "payment.status": "paid", "payment.paidAt": new Date() });
      historyNote.push("Cash on delivery collected.");
    }
  }
  if (status === "cancelled") {
    if (!cancelReason?.trim()) throw badRequest("Give a reason for cancelling this order.");
    set.cancelReason = cancelReason.trim();
    set.inventoryCommitted = false;
    if (order.payment.status === "paid") historyNote.push("Payment was received: issue a refund and mark the payment as refunded.");
  }

  // Conditional on the current status so two concurrent updates cannot both apply (e.g. double stock restore).
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status },
    { $set: set, $push: { statusHistory: { status, note: historyNote.filter(Boolean).join(" "), by, at: new Date() } } },
    { returnDocument: "after" },
  );
  if (!updated) throw conflict("This order was changed by someone else. Reload and try again.");

  if (status === "cancelled") {
    if (order.inventoryCommitted) {
      for (const item of order.items) {
        try {
          const result = await changeStock(item.product, item.variantId, item.quantity);
          await logMovement(result, { type: "cancellation", reason: `Order cancelled: ${set.cancelReason}`, order, by });
        } catch (error) {
          // The variant may have been deleted since the order was placed; record it on the order.
          console.warn(`Could not restore stock for ${item.sku} on ${order.orderNumber}:`, error.message);
          await Order.updateOne({ _id: order._id }, { $push: { statusHistory: { status: "cancelled", note: `Stock for ${item.sku} could not be restored (variant no longer exists).`, by, at: new Date() } } });
        }
      }
    }
    await releaseCoupon(order.couponCode);
    await Customer.updateOne({ _id: order.customer }, { $inc: { ordersCount: -1, totalSpent: -order.total } });
  }
  return Order.findById(order._id);
}
