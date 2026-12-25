import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { offlineSnapshotMaxAgeHours } from "../config/customerCommerce.js";
import CloudCatalogItem from "../models/CloudCatalogItem.js";
import CloudCatalogSettings from "../models/CloudCatalogSettings.js";
import CloudCounter from "../models/CloudCounter.js";
import CloudVariantInventory from "../models/CloudVariantInventory.js";
import CustomerCart from "../models/CustomerCart.js";
import Order from "../models/Order.js";
import PaymentWebhookEvent from "../models/PaymentWebhookEvent.js";
import { badRequest, conflict, HttpError, notFound } from "../utils/http.js";
import { computeEffectiveAvailable, isSnapshotFresh, makeVariantKey, readCloudCheckoutSettings } from "./cloudCatalogMirror.js";

const DEFAULT_SIGMA_LOW_STOCK_THRESHOLD = 5;

export const SYNC_STATUS_LABELS = Object.freeze({
  pending_payment: "Pending Payment",
  paid_sql_sync_pending: "Paid – SQL Sync Pending",
  sql_sync_in_progress: "SQL Sync In Progress",
  synced_to_sql: "Synced to SQL",
  sql_sync_failed_retry: "SQL Sync Failed – Retry Pending",
  paid_stock_conflict_manual_review: "Paid – Stock Conflict – Manual Review",
  cancelled: "Cancelled",
});

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function publicAvailability(effectiveQty, fresh, threshold = DEFAULT_SIGMA_LOW_STOCK_THRESHOLD) {
  if (!fresh) return { status: "unknown", label: "Ask in store for stock", inStock: null, quantity: null };
  if (effectiveQty <= 0) return { status: "out_of_stock", label: "Out of stock", inStock: false, quantity: 0 };
  if (effectiveQty <= threshold) return { status: "low_stock", label: `Only ${effectiveQty} left`, inStock: true, quantity: effectiveQty };
  return { status: "in_stock", label: "In stock", inStock: true, quantity: null };
}

function publicImageHash(websiteId, src) {
  const value = String(src || "").trim();
  if (!value) return "";
  if (/^https:\/\//i.test(value)) return value;
  if (!/^\/assets\/products\//.test(value)) return value;
  const hash = crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
  return `/api/public/website/images/${encodeURIComponent(websiteId)}/${hash}`;
}

/**
 * Returns the public sanitized catalogue from the private MongoDB cloud mirror.
 * NEVER leaks sigmaProductId or exact stock counts above the low-stock threshold.
 */
export async function readSanitizedCloudCatalog({
  maxAgeHours = offlineSnapshotMaxAgeHours(),
  now = Date.now(),
  catalogModel = CloudCatalogItem,
  variantModel = CloudVariantInventory,
} = {}) {
  const items = await catalogModel.find({ active: true }).lean();
  if (!items.length) return null;
  const variants = await variantModel.find({ websiteId: { $in: items.map((i) => i.websiteId) }, active: true }).lean();
  const variantsByProduct = new Map();
  for (const v of variants) {
    if (!variantsByProduct.has(v.websiteId)) variantsByProduct.set(v.websiteId, []);
    variantsByProduct.get(v.websiteId).push(v);
  }

  let newestAsOf = null;
  const products = items.map((item) => {
    const productVariants = variantsByProduct.get(item.websiteId) || [];
    const fresh = isSnapshotFresh(item.stockAsOf, maxAgeHours, now);
    if (item.stockAsOf && (!newestAsOf || item.stockAsOf > newestAsOf)) newestAsOf = item.stockAsOf;
    const maxAvail = productVariants.reduce((best, v) => Math.max(best, computeEffectiveAvailable(v)), 0);
    const confirmed = item.priceConfirmed === true && Number(item.price) > 0;
    const avail = publicAvailability(maxAvail, fresh);
    const canBuy = confirmed && fresh && maxAvail > 0;
    const stockSource = fresh ? "snapshot-cached" : "snapshot-stale";
    return {
      id: item.websiteId,
      code: item.websiteId,
      category: item.category || "",
      kind: item.kind || "",
      type: item.type || "",
      sub: item.sub || "",
      name: item.name || "",
      colour: (item.colours && item.colours[0] && item.colours[0].name) || "",
      brand: item.brand || "",
      badge: item.badge || "",
      description: item.description || "",
      fabric: item.fabric || "",
      fit: item.fit || "",
      details: item.details || [],
      sizes: item.sizes || [],
      colours: (item.colours || []).map((c) => ({
        name: c.name || "",
        hex: c.hex || "#cccccc",
        rack: publicImageHash(item.websiteId, c.rack),
        images: (c.images || []).map((im) => ({ label: im.label || "", src: publicImageHash(item.websiteId, im.src), fit: Boolean(im.fit) })),
      })),
      images: {
        card: publicImageHash(item.websiteId, item.images?.card),
        gallery: (item.images?.gallery || []).map((s) => publicImageHash(item.websiteId, s)).filter(Boolean),
        railCutout: publicImageHash(item.websiteId, item.images?.railCutout),
        detail: publicImageHash(item.websiteId, item.images?.detail),
      },
      model3d: item.model3d?.glbUrl ? { glbUrl: item.model3d.glbUrl, kind: item.model3d.kind || "tryon" } : null,
      featuredOnRail: Boolean(item.featuredOnRail),
      railOrder: Number(item.railOrder) || 0,
      priceConfirmed: confirmed,
      price: confirmed ? Number(item.price) : null,
      mrp: confirmed && Number(item.mrp) > Number(item.price) ? Number(item.mrp) : null,
      priceLabel: confirmed ? null : "Ask for price on WhatsApp",
      availability: avail,
      stockSource,
      purchasable: canBuy,
    };
  });

  const asOfIso = newestAsOf ? new Date(newestAsOf).toISOString() : null;
  const anyFresh = products.some((p) => p.stockSource === "snapshot-cached");
  return {
    version: 1,
    generatedAt: asOfIso || new Date(now).toISOString(),
    stockLive: false,
    stockStale: !anyFresh,
    stockMode: anyFresh ? "cloud_fallback" : "snapshot_stale",
    stockAsOf: asOfIso,
    store: { name: "AD STYLE", whatsapp: "", phone: "" },
    total: products.length,
    products,
  };
}

/**
 * Formats a MongoDB Order doc into the exact API shape shared by storefront and Admin Dashboard.
 */
export function toCloudOrderDto(order, { includeCustomer = true } = {}) {
  const syncStatus = order.offlineSync?.status || (order.payment?.status === "paid" ? "paid_sql_sync_pending" : "pending_payment");
  const dto = {
    _id: String(order._id),
    orderNumber: order.orderNumber,
    orderType: order.orderType || "ONLINE",
    salesChannel: order.salesChannel || "WEBSITE",
    source: order.source || "CLOUD_FALLBACK",
    syncStatus,
    syncStatusLabel: SYNC_STATUS_LABELS[syncStatus] || syncStatus,
    offlineSync: {
      status: syncStatus,
      label: SYNC_STATUS_LABELS[syncStatus] || syncStatus,
      attempts: Number(order.offlineSync?.attempts || 0),
      lastError: order.offlineSync?.lastError || "",
      sqlOrderId: order.offlineSync?.sqlOrderId || "",
      sqlOrderNumber: order.offlineSync?.sqlOrderNumber || "",
      conflictCode: order.offlineSync?.conflictCode || "",
      syncedAt: order.offlineSync?.syncedAt || null,
    },
    items: (order.items || []).map((item) => ({
      productId: item.productId,
      variantKey: item.variantKey || "",
      name: item.name,
      sku: item.sku,
      image: item.image || "",
      colorName: item.colorName || "",
      size: item.size || "",
      quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice),
      lineTotal: Number(item.lineTotal),
      category: item.category || "",
    })),
    subtotal: Number(order.subtotal || 0),
    discount: Number(order.discount || 0),
    couponCode: order.couponCode || "",
    shippingFee: Number(order.shippingFee || 0),
    total: Number(order.total || 0),
    currency: order.currency || "INR",
    payment: {
      method: order.payment?.method || "razorpay",
      status: order.payment?.status || "pending",
      transactionId: order.payment?.providerPaymentId || order.payment?.transactionId || "",
      provider: order.payment?.provider || "razorpay",
      providerOrderId: order.payment?.providerOrderId || "",
      details: order.payment?.details || null,
      paidAt: order.payment?.paidAt || null,
    },
    shippingAddress: order.shippingAddress,
    status: order.status,
    statusHistory: order.statusHistory || [],
    shipping: order.shipping || {},
    cancelReason: order.cancelReason || "",
    inventoryCommitted: Boolean(order.inventoryCommitted),
    reservationExpiresAt: order.reservationExpiresAt || null,
    testMode: Boolean(order.testMode),
    notes: order.notes || "",
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
  if (includeCustomer) {
    dto.customer = String(order.customer);
    dto.customerSnapshot = order.customerSnapshot;
  }
  return dto;
}

/**
 * Validates raw cart items against the private MongoDB cloud mirror, gracefully pruning
 * stale or unavailable variants instead of crashing the customer session restore with HTTP 400.
 */
async function sanitizeCartItemsAgainstCloud(rawItems = [], {
  maxAgeHours = offlineSnapshotMaxAgeHours(),
  catalogModel = CloudCatalogItem,
  variantModel = CloudVariantInventory,
} = {}) {
  const valid = [];
  const removedUnavailable = [];
  const seen = new Map();

  for (const row of rawItems) {
    const productId = String(row?.productId || "").trim();
    const color = String(row?.color || "").trim();
    const size = String(row?.size || "").trim();
    const qty = Math.max(1, Math.min(9, Math.trunc(Number(row?.quantity) || 1)));
    if (!productId || !size) {
      removedUnavailable.push({ productId, color, size, reason: "invalid_item" });
      continue;
    }
    const item = await catalogModel.findOne({ websiteId: productId, active: true }).lean();
    if (!item || !item.priceConfirmed || !(Number(item.price) > 0)) {
      removedUnavailable.push({ productId, color, size, reason: "unavailable" });
      continue;
    }
    const variantKey = makeVariantKey(productId, color, size);
    const variant = await variantModel.findOne({ variantKey, active: true }).lean();
    if (!variant) {
      removedUnavailable.push({ productId, color, size, reason: "variant_unavailable" });
      continue;
    }
    if (!isSnapshotFresh(variant.stockAsOf || item.stockAsOf, maxAgeHours)) {
      removedUnavailable.push({ productId, color, size, reason: "snapshot_stale" });
      continue;
    }
    const avail = computeEffectiveAvailable(variant);
    if (avail <= 0) {
      removedUnavailable.push({ productId, color, size, reason: "out_of_stock" });
      continue;
    }
    const capped = Math.min(qty, avail);
    const existing = seen.get(variantKey);
    if (existing) {
      existing.quantity = Math.min(avail, Math.max(existing.quantity, capped));
    } else {
      const entry = { productId, color: variant.colourName, size: variant.size, quantity: capped };
      seen.set(variantKey, entry);
      valid.push(entry);
    }
  }
  return { items: valid, removedUnavailable };
}

export function createCloudCheckoutService({
  catalogModel = CloudCatalogItem,
  variantModel = CloudVariantInventory,
  counterModel = CloudCounter,
  settingsModel = CloudCatalogSettings,
  cartModel = CustomerCart,
  orderModel = Order,
  webhookModel = PaymentWebhookEvent,
  mongooseRef = mongoose,
  reservationMinutes = env.checkoutReservationMinutes || 15,
  maxAgeHours = offlineSnapshotMaxAgeHours,
} = {}) {
  async function runInTransaction(work) {
    let session = null;
    try {
      session = await mongooseRef.startSession();
    } catch {
      throw new HttpError(503, "Cloud checkout requires a transactional MongoDB replica set and is temporarily unavailable.");
    }
    try {
      let output;
      await session.withTransaction(async () => {
        output = await work(session);
      });
      return output;
    } catch (error) {
      // Fail closed — never silently fall back to unsafe non-transactional partial reservations.
      if (
        error?.code === 20
        || /Transaction numbers are only allowed on a replica set/i.test(String(error?.message || ""))
      ) {
        throw new HttpError(503, "Cloud checkout requires a transactional MongoDB replica set.");
      }
      throw error;
    } finally {
      await session?.endSession?.().catch(() => {});
    }
  }

  async function allocateCloudOrderNumber(session) {
    const doc = await counterModel.findOneAndUpdate(
      { _id: "offline_order_number" },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: "after", session },
    );
    return `ADS-C-${String(doc.seq).padStart(6, "0")}`;
  }

  return {
    async getCart(customerId) {
      const doc = await cartModel.findOne({ customer: customerId }).lean();
      return sanitizeCartItemsAgainstCloud(doc?.items || [], {
        maxAgeHours: maxAgeHours(),
        catalogModel,
        variantModel,
      });
    },

    async replaceCart(customerId, rawItems) {
      const sanitized = await sanitizeCartItemsAgainstCloud(rawItems, {
        maxAgeHours: maxAgeHours(),
        catalogModel,
        variantModel,
      });
      await cartModel.findOneAndUpdate(
        { customer: customerId },
        { $set: { items: sanitized.items } },
        { upsert: true, returnDocument: "after" },
      );
      return sanitized;
    },

    async mergeCart(customerId, incomingItems) {
      const existingDoc = await cartModel.findOne({ customer: customerId }).lean();
      const combined = [...(existingDoc?.items || []), ...(incomingItems || [])];
      const sanitized = await sanitizeCartItemsAgainstCloud(combined, {
        maxAgeHours: maxAgeHours(),
        catalogModel,
        variantModel,
      });
      await cartModel.findOneAndUpdate(
        { customer: customerId },
        { $set: { items: sanitized.items } },
        { upsert: true, returnDocument: "after" },
      );
      return sanitized;
    },

    async getCheckoutSettings() {
      return readCloudCheckoutSettings({ settingsModel });
    },

    async createCloudOrder({
      customer,
      items,
      shippingAddress,
      testMode = false,
      notes = "",
      idempotencyKey = "",
      now = new Date(),
    }) {
      if (!Array.isArray(items) || !items.length) throw badRequest("Your bag is empty.");
      const safeIdemp = String(idempotencyKey || "").trim().slice(0, 120);
      if (safeIdemp) {
        const existing = await orderModel.findOne({ "offlineSync.idempotencyKey": safeIdemp }).lean();
        if (existing) return { order: existing, reservationExpiresAt: existing.reservationExpiresAt, duplicate: true };
      }

      const maxAge = maxAgeHours();
      const reservationExpiresAt = new Date(now.getTime() + Math.max(5, Number(reservationMinutes) || 15) * 60_000);
      const settings = await readCloudCheckoutSettings({ settingsModel });

      // Aggregate requested lines by variantKey and reject tampered/invalid quantities.
      const lineMap = new Map();
      for (const raw of items) {
        const productId = String(raw?.productId || "").trim();
        const color = String(raw?.color || "").trim();
        const size = String(raw?.size || "").trim();
        const qty = Number(raw?.quantity);
        if (!productId || !size || !Number.isInteger(qty) || qty < 1 || qty > 9) {
          throw badRequest("One or more bag items have invalid product or quantity details.");
        }
        const variantKey = makeVariantKey(productId, color, size);
        const existing = lineMap.get(variantKey);
        if (existing) {
          existing.quantity = Math.min(9, existing.quantity + qty);
        } else {
          lineMap.set(variantKey, { productId, color, size, quantity: qty, variantKey });
        }
      }

      // Sort by variantKey to eliminate cross-document lock ordering deadlocks.
      const sortedLines = [...lineMap.values()].sort((a, b) => a.variantKey.localeCompare(b.variantKey));

      return runInTransaction(async (session) => {
        const orderItems = [];
        let subtotal = 0;

        for (const reqLine of sortedLines) {
          const itemDoc = await catalogModel.findOne({ websiteId: reqLine.productId, active: true }).select("+sigmaProductId").session(session).lean();
          if (!itemDoc || !itemDoc.priceConfirmed || !(Number(itemDoc.price) > 0)) {
            throw badRequest("A product in your bag is no longer available.");
          }
          if (!isSnapshotFresh(itemDoc.stockAsOf, maxAge, now.getTime())) {
            throw conflict(`Stock information for ${itemDoc.name} is temporarily stale. Please try again later or ask on WhatsApp.`);
          }

          // Atomic conditional reservation — prevents concurrent overselling of the last unit.
          const reserved = await variantModel.findOneAndUpdate(
            {
              variantKey: reqLine.variantKey,
              active: true,
              $expr: {
                $gte: [
                  {
                    $subtract: [
                      { $subtract: [{ $subtract: ["$snapshotQty", "$bufferQty"] }, "$reservedQty"] },
                      "$committedOfflineQty",
                    ],
                  },
                  reqLine.quantity,
                ],
              },
            },
            { $inc: { reservedQty: reqLine.quantity } },
            { session, returnDocument: "after" },
          ).select("+sigmaProductId");

          if (!reserved) {
            throw conflict(`Insufficient stock for ${itemDoc.name} (${reqLine.color || "Standard"} / ${reqLine.size}).`);
          }

          const unitPrice = roundMoney(itemDoc.price);
          const lineTotal = roundMoney(unitPrice * reqLine.quantity);
          subtotal = roundMoney(subtotal + lineTotal);
          orderItems.push({
            productId: itemDoc.websiteId,
            sigmaProductId: reserved.sigmaProductId || itemDoc.sigmaProductId || "",
            variantKey: reserved.variantKey,
            name: itemDoc.name,
            sku: reserved.sku || `${itemDoc.websiteId}-${reqLine.size}`.slice(0, 60),
            image: itemDoc.images?.card || "",
            colorName: reserved.colourName || reqLine.color,
            size: reserved.size || reqLine.size,
            quantity: reqLine.quantity,
            unitPrice,
            lineTotal,
            category: itemDoc.category || "",
          });
        }

        const shippingFee = settings.freeShippingThreshold > 0 && subtotal >= settings.freeShippingThreshold
          ? 0
          : roundMoney(settings.shippingFee || 0);
        const total = roundMoney(subtotal + shippingFee);
        const orderNumber = await allocateCloudOrderNumber(session);

        const [created] = await orderModel.create([{
          orderNumber,
          customer: customer.id,
          customerSnapshot: {
            name: String(customer.name || "").trim(),
            email: String(customer.email || "").trim().toLowerCase(),
            phone: String(customer.phone || "").trim(),
          },
          items: orderItems,
          subtotal,
          discount: 0,
          couponCode: "",
          shippingFee,
          total,
          currency: "INR",
          orderType: "ONLINE",
          salesChannel: "WEBSITE",
          source: "CLOUD_FALLBACK",
          payment: {
            method: "razorpay",
            status: "pending",
            provider: "razorpay",
            providerOrderId: "",
            providerPaymentId: "",
          },
          shippingAddress,
          status: "pending",
          statusHistory: [{ status: "pending", note: "Online order created via 24/7 cloud fallback (pending payment).", at: now, by: "storefront" }],
          inventoryCommitted: true,
          reservationExpiresAt,
          testMode: Boolean(testMode),
          offlineSync: {
            status: "pending_payment",
            attempts: 0,
            idempotencyKey: safeIdemp,
          },
          notes: String(notes || "").slice(0, 1000),
        }], { session });

        return { order: created.toObject(), reservationExpiresAt, duplicate: false };
      });
    },

    async attachProviderOrder({ orderId, providerOrderId }) {
      const updated = await orderModel.findOneAndUpdate(
        { _id: orderId, source: "CLOUD_FALLBACK" },
        { $set: { "payment.provider": "razorpay", "payment.providerOrderId": String(providerOrderId || "").trim() } },
        { returnDocument: "after" },
      ).lean();
      if (!updated) throw notFound("Order");
      return updated;
    },

    async findOrderByProviderOrderId(providerOrderId) {
      const id = String(providerOrderId || "").trim();
      if (!id) return null;
      return orderModel.findOne({ "payment.providerOrderId": id, source: "CLOUD_FALLBACK" }).lean();
    },

    async findOrderByProviderPaymentId(providerPaymentId) {
      const id = String(providerPaymentId || "").trim();
      if (!id) return null;
      return orderModel.findOne({ "payment.providerPaymentId": id, source: "CLOUD_FALLBACK" }).lean();
    },

    async releaseUnpaidOrder(orderId, reason = "customer_cancelled", now = new Date()) {
      return runInTransaction(async (session) => {
        // Ensure authorized orders never expire unpaid reservations.
        const order = await orderModel.findOneAndUpdate(
          {
            _id: orderId,
            source: "CLOUD_FALLBACK",
            "payment.status": { $in: ["pending", "failed"] },
            inventoryCommitted: true,
          },
          {
            $set: {
              status: "cancelled",
              "payment.status": "failed",
              inventoryCommitted: false,
              cancelReason: String(reason || "customer_cancelled").slice(0, 80),
              "offlineSync.status": "cancelled",
            },
            $push: {
              statusHistory: { status: "cancelled", note: `Cloud reservation released (${reason}).`, at: now, by: "system" },
            },
          },
          { session, returnDocument: "after" },
        );
        if (!order) return 0;

        for (const item of order.items || []) {
          if (!item.variantKey) continue;
          await variantModel.updateOne(
            { variantKey: item.variantKey, reservedQty: { $gte: item.quantity } },
            { $inc: { reservedQty: -item.quantity } },
            { session },
          );
        }
        return 1;
      });
    },

    async applyPaymentResult({
      orderId,
      providerOrderId,
      providerPaymentId,
      status,
      amount,
      currency = "INR",
      paymentMethod = "razorpay",
      paymentDetails = null,
      failureCode = "",
      now = new Date(),
    }) {
      return runInTransaction(async (session) => {
        const order = await orderModel.findOne({ _id: orderId, source: "CLOUD_FALLBACK" }).session(session);
        if (!order) throw notFound("Order");

        if (order.payment?.providerOrderId && providerOrderId && order.payment.providerOrderId !== providerOrderId) {
          throw conflict("Payment order ID does not match this order.");
        }
        if (roundMoney(order.total) !== roundMoney(amount) || String(order.currency || "INR").toUpperCase() !== String(currency || "INR").toUpperCase()) {
          throw conflict("Paid amount or currency does not match the order total.");
        }

        // Idempotent duplicate check for already-paid orders.
        if (order.payment?.status === "paid") {
          if (order.payment.providerPaymentId && providerPaymentId && order.payment.providerPaymentId !== providerPaymentId) {
            order.status = "manual_review";
            order.offlineSync.status = "paid_stock_conflict_manual_review";
            order.offlineSync.conflictCode = "duplicate_different_payment_id";
            order.statusHistory.push({
              status: "manual_review",
              note: `Second distinct payment ID detected (${providerPaymentId}). Flagged for manual review.`,
              at: now,
              by: "system",
            });
            await order.save({ session });
            throw conflict("A different payment has already been recorded for this order.");
          }
          return { duplicate: true, requiresManualRefund: false, order: order.toObject() };
        }

        if (status === "authorized") {
          // Hold reservation safely while waiting for capture webhook/verify — never release or double-decrement.
          if (order.payment?.status === "pending") {
            order.payment.status = "authorized";
            order.payment.method = paymentMethod || "razorpay";
            order.payment.provider = "razorpay";
            order.payment.providerOrderId = providerOrderId || order.payment.providerOrderId;
            order.payment.providerPaymentId = providerPaymentId || order.payment.providerPaymentId || "";
            if (paymentDetails) order.payment.details = paymentDetails;
            order.statusHistory.push({
              status: order.status,
              note: `Payment authorized (${providerPaymentId || "pending capture"}); reservation held.`,
              at: now,
              by: "Payment provider",
            });
            await order.save({ session });
          }
          return { duplicate: false, requiresManualRefund: false, order: order.toObject() };
        }

        if (status === "failed") {
          if (order.payment?.status === "pending" && order.inventoryCommitted) {
            for (const item of order.items || []) {
              if (!item.variantKey) continue;
              await variantModel.updateOne(
                { variantKey: item.variantKey, reservedQty: { $gte: item.quantity } },
                { $inc: { reservedQty: -item.quantity } },
                { session },
              );
            }
            order.inventoryCommitted = false;
            order.status = "cancelled";
            order.offlineSync.status = "cancelled";
          }
          order.payment.status = "failed";
          order.payment.providerPaymentId = providerPaymentId || order.payment.providerPaymentId || "";
          if (paymentDetails) order.payment.details = paymentDetails;
          order.cancelReason = failureCode || "payment_failed";
          order.statusHistory.push({ status: order.status, note: `Payment failed (${failureCode || "provider_failed"}).`, at: now, by: "Payment provider" });
          await order.save({ session });
          return { duplicate: false, requiresManualRefund: false, order: order.toObject() };
        }

        // Payment succeeded ("paid") — atomic move reservedQty -> committedOfflineQty.
        let requiresManualRefund = false;
        if (order.inventoryCommitted) {
          for (const item of order.items || []) {
            if (!item.variantKey) continue;
            const dec = await variantModel.findOneAndUpdate(
              { variantKey: item.variantKey, reservedQty: { $gte: item.quantity } },
              { $inc: { reservedQty: -item.quantity, committedOfflineQty: item.quantity } },
              { session, returnDocument: "after" },
            );
            if (!dec) {
              requiresManualRefund = true;
            }
          }
        } else {
          // Late payment after unpaid reservation expired: keep paid order for manual review!
          requiresManualRefund = true;
        }

        order.payment.status = "paid";
        order.payment.method = paymentMethod || "razorpay";
        order.payment.provider = "razorpay";
        order.payment.providerOrderId = providerOrderId || order.payment.providerOrderId;
        order.payment.providerPaymentId = providerPaymentId || "";
        order.payment.transactionId = providerPaymentId || "";
        order.payment.details = paymentDetails;
        order.payment.paidAt = now;
        order.inventoryCommitted = true;

        if (requiresManualRefund) {
          order.status = "manual_review";
          order.offlineSync.status = "paid_stock_conflict_manual_review";
          order.offlineSync.conflictCode = "late_payment_after_expiry";
          order.statusHistory.push({
            status: "manual_review",
            note: "Payment confirmed after reservation expiry; flagged for manual stock review.",
            at: now,
            by: "Payment provider",
          });
        } else {
          order.status = "confirmed";
          order.offlineSync.status = "paid_sql_sync_pending";
          order.statusHistory.push({
            status: "confirmed",
            note: "Payment verified via Razorpay; queued for SQL online-order sync.",
            at: now,
            by: "Payment provider",
          });
        }

        await order.save({ session });
        return { duplicate: false, requiresManualRefund, order: order.toObject() };
      });
    },

    async expireDueReservations(now = new Date()) {
      const due = await orderModel.find({
        source: "CLOUD_FALLBACK",
        "payment.status": "pending",
        inventoryCommitted: true,
        reservationExpiresAt: { $lte: now },
      }).select("_id").limit(50).lean();

      let expired = 0;
      for (const row of due) {
        expired += await this.releaseUnpaidOrder(row._id, "reservation_expired", now);
      }
      return expired;
    },

    async acceptWebhook({ eventId, eventType, payloadSha256, provider = "razorpay" }) {
      try {
        await webhookModel.create({
          eventId,
          event: eventType,
          provider,
          payloadSha256,
          state: "processing",
          processedAt: new Date(),
        });
        return { duplicate: false };
      } catch (error) {
        if (error?.code === 11000) return { duplicate: true };
        throw error;
      }
    },

    async finishWebhook({ eventId, state = "processed", failureCode = "" }) {
      await webhookModel.updateOne(
        { eventId },
        { $set: { state, failureCode: String(failureCode || "").slice(0, 80), processedAt: new Date() } },
      );
    },

    async listCustomerOrders(customerId) {
      const rows = await orderModel.find({ customer: customerId, source: "CLOUD_FALLBACK" })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      return rows.map((row) => toCloudOrderDto(row, { includeCustomer: false }));
    },

    async getOwnedOrder(customerId, orderId) {
      if (!mongooseRef.isValidObjectId(orderId)) return null;
      const row = await orderModel.findOne({ _id: orderId, customer: customerId, source: "CLOUD_FALLBACK" }).lean();
      return row ? toCloudOrderDto(row) : null;
    },
  };
}

export const cloudCheckoutService = createCloudCheckoutService();
