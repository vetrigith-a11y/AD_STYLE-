import crypto from "node:crypto";
import mongoose from "mongoose";
import CheckoutLock from "../models/CheckoutLock.js";
import CustomerCart from "../models/CustomerCart.js";
import Customer from "../models/Customer.js";
import Order from "../models/Order.js";
import { getSettings, nextSequence, Notification } from "../models/misc.js";
import { env } from "../config/env.js";
import { stockByIds } from "./sigma.js";
import { listVisibleProducts } from "./webDb.js";
import { badRequest, conflict, notFound, round2 } from "../utils/http.js";

const DEFAULT_SIZES = {
  shirts: ["S", "M", "L", "XL", "XXL"],
  tshirts: ["S", "M", "L", "XL", "XXL"],
  trousers: ["28", "30", "32", "34", "36", "38"],
  jeans: ["28", "30", "32", "34", "36", "38"],
  shoes: ["6", "7", "8", "9", "10", "11"],
};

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

async function normalizeCartItems(guestItems) {
  const products = await listVisibleProducts();
  const byId = new Map(products.map((product) => [product.id, product]));
  return guestItems.map((item) => {
    const product = byId.get(item.productId);
    if (!product) throw badRequest("A product in your bag is no longer available.");
    const sizes = product.sizes?.length ? product.sizes : DEFAULT_SIZES[product.websiteCategory] || [];
    if (!sizes.includes(item.size)) throw badRequest(`${product.displayName || product.name}: choose a valid size.`);
    const color = (product.colors || []).find((entry) => entry.name.toLowerCase() === item.color.toLowerCase());
    if (!color) throw badRequest(`${product.displayName || product.name}: choose a valid colour.`);
    return { productId: product.id, color: color.name, size: item.size, quantity: item.quantity };
  });
}

export async function mergeCustomerCart(customerId, guestItems) {
  const incoming = await normalizeCartItems(guestItems);
  const cart = await CustomerCart.findOneAndUpdate(
    { customer: customerId },
    { $setOnInsert: { customer: customerId, items: [] } },
    { returnDocument: "after", upsert: true },
  );
  cart.items = mergeCartItems(cart.items, incoming);
  await cart.save();
  return cart.items;
}

export async function replaceCustomerCart(customerId, items) {
  const normalized = await normalizeCartItems(items);
  const cart = await CustomerCart.findOneAndUpdate(
    { customer: customerId },
    { $set: { items: normalized }, $setOnInsert: { customer: customerId } },
    { returnDocument: "after", upsert: true, runValidators: true },
  );
  return cart.items;
}

async function acquireLock(sigmaId, owner) {
  const until = Date.now() + 30_000;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const lock = await CheckoutLock.findOneAndUpdate(
        { _id: sigmaId, $or: [{ lockedUntil: { $lte: new Date() } }, { owner }] },
        { $set: { owner, lockedUntil: new Date(until) } },
        { returnDocument: "after", upsert: true, setDefaultsOnInsert: true },
      );
      if (lock?.owner === owner) return;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw conflict("Checkout is busy for an item in your bag. Please try again.");
}

async function withStockLocks(sigmaIds, callback) {
  const owner = crypto.randomUUID();
  const acquired = [];
  try {
    for (const sigmaId of [...new Set(sigmaIds)].sort()) {
      await acquireLock(sigmaId, owner);
      acquired.push(sigmaId);
    }
    return await callback();
  } finally {
    if (acquired.length) await CheckoutLock.updateMany(
      { _id: { $in: acquired }, owner },
      { $set: { owner: "", lockedUntil: new Date(0) } },
    );
  }
}

export async function createCustomerOrder({ customer, items: inputItems, shippingAddress }) {
  const visible = await listVisibleProducts();
  const byId = new Map(visible.map((product) => [product.id, product]));
  const merged = new Map();
  for (const item of inputItems) {
    const key = normalizedItemKey(item);
    const existing = merged.get(key);
    const quantity = (existing?.quantity || 0) + item.quantity;
    if (quantity > 9) throw badRequest("Choose a quantity of 9 or less for each product option.");
    merged.set(key, { ...item, quantity });
  }

  const lines = [...merged.values()].map((item) => {
    const product = byId.get(item.productId);
    if (!product || !product.websiteVisible || !product.sigmaId) throw badRequest("A product in your bag is no longer available.");
    if (!product.priceConfirmed || !(Number(product.price) > 0)) throw badRequest(`${product.displayName || product.name} has no confirmed online price.`);
    const sizes = product.sizes?.length ? product.sizes : DEFAULT_SIZES[product.websiteCategory] || [];
    if (!sizes.includes(item.size)) throw badRequest(`${product.displayName || product.name}: choose a valid size.`);
    const color = (product.colors || []).find((entry) => entry.name.toLowerCase() === item.color.toLowerCase());
    if (!color) throw badRequest(`${product.displayName || product.name}: choose a valid colour.`);
    return {
      productId: product.id,
      sigmaProductId: product.sigmaId,
      sku: product.sku,
      name: product.displayName || product.name,
      category: product.websiteCategory,
      colorName: color.name,
      image: color.images?.[0]?.src || product.images?.card || "",
      size: item.size,
      quantity: item.quantity,
      unitPrice: Number(product.price),
      lineTotal: round2(Number(product.price) * item.quantity),
    };
  });

  const order = await withStockLocks(lines.map((line) => line.sigmaProductId), async () => {
    const stockRows = await stockByIds(lines.map((line) => line.sigmaProductId));
    const liveStock = new Map(stockRows.map((row) => [row.id, Number(row.stock)]));
    const reservedRows = await Order.aggregate([
      {
        $match: {
          status: { $ne: "cancelled" },
          inventoryCommitted: false,
          $or: [
            { "payment.status": "paid" },
            { "payment.status": "pending", reservationExpiresAt: { $gt: new Date() } },
          ],
        },
      },
      { $unwind: "$items" },
      { $match: { "items.sigmaProductId": { $in: [...new Set(lines.map((line) => line.sigmaProductId))] } } },
      { $group: { _id: "$items.sigmaProductId", reserved: { $sum: "$items.quantity" } } },
    ]);
    const reserved = new Map(reservedRows.map((row) => [row._id, row.reserved]));
    const requested = new Map();
    for (const line of lines) requested.set(line.sigmaProductId, (requested.get(line.sigmaProductId) || 0) + line.quantity);
    for (const [sigmaId, quantity] of requested) {
      const current = liveStock.get(sigmaId);
      if (!Number.isFinite(current)) throw conflict("Live stock could not be confirmed. Please try again.");
      if (current - (reserved.get(sigmaId) || 0) < quantity) throw conflict("There is not enough live stock to complete this checkout.");
    }

    const subtotal = round2(lines.reduce((sum, line) => sum + line.lineTotal, 0));
    const settings = await getSettings();
    const shippingFee = settings.freeShippingThreshold > 0 && subtotal >= settings.freeShippingThreshold ? 0 : settings.shippingFee;
    const total = round2(subtotal + shippingFee);
    const seq = await nextSequence("order");
    const now = new Date();
    return Order.create({
      orderNumber: `ADS-${String(seq).padStart(6, "0")}`,
      customer: customer._id,
      customerSnapshot: { name: customer.name, email: customer.email, phone: shippingAddress.phone },
      items: lines,
      subtotal,
      discount: 0,
      shippingFee,
      total,
      currency: "INR",
      payment: { method: "razorpay", status: "pending", provider: "razorpay" },
      shippingAddress,
      status: "pending",
      statusHistory: [{ status: "pending", note: "Checkout started; waiting for payment.", by: "Customer", at: now }],
      inventoryCommitted: false,
      reservationExpiresAt: new Date(now.getTime() + env.checkoutReservationMinutes * 60_000),
      source: "storefront",
    });
  });
  await Customer.updateOne(
    { _id: customer._id },
    { $inc: { ordersCount: 1, totalSpent: order.total }, $set: { lastOrderAt: order.createdAt } },
  );
  await Notification.create({
    type: "order",
    title: "New online order",
    message: `${order.orderNumber} from ${customer.name} · ₹${order.total.toLocaleString("en-IN")}`,
    link: `/orders/${order._id}`,
  });
  return order;
}

export async function getOwnedOrder(customerId, orderId) {
  if (!mongoose.isValidObjectId(orderId)) throw notFound("Order");
  const order = await Order.findOne({ _id: orderId, customer: customerId }).lean();
  if (!order) throw notFound("Order");
  return order;
}
