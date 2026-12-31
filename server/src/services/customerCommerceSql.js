import mongoose from "mongoose";
import { offlineCatalogMirrorEnabled } from "../config/customerCommerce.js";
import { mirrorCheckoutSettingsToCloud } from "./cloudCatalogMirror.js";
import { createCommerceRepositories } from "./commerceRepositories.js";
import { env } from "../config/env.js";
import { stockByIds } from "./sigma.js";
import { ensureCheckoutLocks, ensureDefaultProductColour, ensureProductSizeWhenEmpty, ensureProductVariantInventory, getWebPool, isWebDbSameAsCommerceDb } from "./webDb.js";
import { badRequest, conflict, HttpError, notFound } from "../utils/http.js";

export function createCustomerCommerceSqlService({
  repositories = createCommerceRepositories(),
  normalizeItems = async (items) => items,
  readSigmaStock = stockByIds,
  ensureDefaultColour = ensureDefaultProductColour,
  ensureSizeWhenEmpty = ensureProductSizeWhenEmpty,
  ensureVariantInventory = ensureProductVariantInventory,
  ensureLocks = ensureCheckoutLocks,
  envSource = process.env,
  reservationMinutes = env.checkoutReservationMinutes,
  checkoutSettingsFreshMs = 60_000,
  checkoutSettingsStaleMs = 10 * 60_000,
} = {}) {
  let checkoutSettingsCache = null;
  let checkoutSettingsAt = 0;
  let checkoutSettingsInFlight = null;
  let checkoutSettingsVersion = 0;

  function clearCheckoutSettingsCache() {
    checkoutSettingsVersion += 1;
    checkoutSettingsCache = null;
    checkoutSettingsAt = 0;
    checkoutSettingsInFlight = null;
  }

  async function fetchCheckoutSettingsFresh() {
    if (checkoutSettingsInFlight) return checkoutSettingsInFlight;
    const reqVersion = checkoutSettingsVersion;
    const pending = (async () => {
      try {
        return await repositories.settings.getCheckout();
      } catch (error) {
        if (error?.code === "COMMERCE_SETTINGS_MISSING" && typeof repositories.settings.getStore === "function") {
          const store = await repositories.settings.getStore();
          return {
            shippingFee: Number(store?.shippingFee || 0),
            freeShippingThreshold: Number(store?.freeShippingThreshold || 0),
          };
        }
        throw error;
      }
    })()
      .then((settings) => {
        if (reqVersion === checkoutSettingsVersion) {
          checkoutSettingsCache = settings;
          checkoutSettingsAt = Date.now();
        }
        if (offlineCatalogMirrorEnabled() && mongoose.connection.readyState === 1) {
          mirrorCheckoutSettingsToCloud(settings).catch(() => {});
        }
        return settings;
      })
      .finally(() => {
        if (checkoutSettingsInFlight === pending) checkoutSettingsInFlight = null;
      });
    checkoutSettingsInFlight = pending;
    return pending;
  }
  async function normalizeAndPersist(customerId, items, operation) {
    const normalized = await normalizeItems(items);
    try {
      return await operation(customerId, normalized);
    } catch (error) {
      if (error?.code === "COMMERCE_VARIANT_UNAVAILABLE") {
        throw badRequest("A product in your bag is no longer available.");
      }
      throw error;
    }
  }

  function toCustomerOrder(order, { includeCustomer = true } = {}) {
    const result = {
      _id: order.orderId,
      orderNumber: order.orderNumber,
      items: order.items.map((item) => ({
        productId: item.websiteId,
        sigmaProductId: item.sigmaProductId || "",
        variantId: item.variantId,
        name: item.name,
        sku: item.sku,
        image: item.image,
        colorName: item.colourName,
        size: item.size,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        category: item.category || "",
      })),
      subtotal: order.subtotal,
      discount: order.discount,
      couponCode: order.couponCode || "",
      shippingFee: order.shippingFee,
      total: order.total,
      currency: order.currency,
      payment: {
        method: order.paymentMethod,
        status: order.paymentStatus,
        transactionId: order.providerPaymentId || "",
        provider: order.paymentProvider || "",
        providerOrderId: order.providerOrderId || "",
        details: order.paymentDetails || null,
        paidAt: order.paidAt,
      },
      shippingAddress: order.shippingAddress,
      status: order.status,
      statusHistory: order.statusHistory,
      shipping: order.shipping,
      cancelReason: order.cancelReason,
      inventoryCommitted: order.inventoryCommitted,
      reservationExpiresAt: order.reservationExpiresAt,
      testMode: order.testMode,
      source: order.source,
      notes: order.notes,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
    if (includeCustomer) {
      result.customer = order.customerId;
      result.customerSnapshot = order.customerSnapshot;
      return result;
    }
    return {
      _id: result._id,
      orderNumber: result.orderNumber,
      items: result.items,
      subtotal: result.subtotal,
      shippingFee: result.shippingFee,
      total: result.total,
      currency: result.currency,
      payment: result.payment,
      status: result.status,
      shippingAddress: result.shippingAddress,
      shipping: result.shipping,
      statusHistory: result.statusHistory,
      createdAt: result.createdAt,
      updatedAt: result.updatedAt,
    };
  }

  function toAdminOrder(order) {
    return {
      _id: order.orderId,
      orderNumber: order.orderNumber,
      customer: order.customerId,
      customerSnapshot: order.customerSnapshot,
      items: order.items.map((item) => ({
        product: item.productLegacyId || (item.productId == null ? "" : String(item.productId)),
        productId: item.websiteId,
        sigmaProductId: item.sigmaProductId || "",
        variantId: item.variantId,
        name: item.name,
        sku: item.sku,
        image: item.image,
        colorName: item.colourName,
        size: item.size,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        category: item.category || "",
      })),
      subtotal: order.subtotal,
      discount: order.discount,
      couponCode: order.couponCode || "",
      shippingFee: order.shippingFee,
      total: order.total,
      currency: order.currency,
      payment: {
        method: order.paymentMethod,
        status: order.paymentStatus,
        transactionId: order.providerPaymentId || "",
        provider: order.paymentProvider || "",
        providerOrderId: order.providerOrderId || "",
        details: order.paymentDetails || null,
        paidAt: order.paidAt,
      },
      shippingAddress: order.shippingAddress,
      status: order.status,
      statusHistory: order.statusHistory,
      shipping: order.shipping,
      cancelReason: order.cancelReason,
      inventoryCommitted: order.inventoryCommitted,
      reservationExpiresAt: order.reservationExpiresAt,
      testMode: order.testMode,
      source: order.source,
      notes: order.notes,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }

  function translateCheckoutError(error) {
    if (error?.code === "COMMERCE_PRODUCT_OPTION_UNAVAILABLE" || error?.code === "COMMERCE_VARIANT_UNAVAILABLE") {
      throw badRequest("A product in your bag is no longer available.");
    }
    if (error?.code === "COMMERCE_PRICE_UNCONFIRMED") throw badRequest(error.message);
    if (["COMMERCE_STOCK_INSUFFICIENT", "COMMERCE_SIGMA_STOCK_INSUFFICIENT", "COMMERCE_CATALOG_CHANGED"].includes(error?.code)) {
      throw conflict(error.message);
    }
    if (error?.code === "COMMERCE_SIGMA_STOCK_UNVERIFIED") throw conflict(error.message);
    if (["COMMERCE_SETTINGS_MISSING", "COMMERCE_CHECKOUT_LOCK_MISSING", "COMMERCE_ORDER_SEQUENCE_MISSING"].includes(error?.code)) {
      throw new HttpError(503, error.message);
    }
    throw error;
  }

  function translateAdminError(error) {
    const badRequestCodes = new Set([
      "COMMERCE_ORDER_ALREADY_STATUS",
      "COMMERCE_ORDER_INVALID_TRANSITION",
      "COMMERCE_ORDER_SHIPPING_REQUIRED",
      "COMMERCE_ORDER_CANCEL_REASON_REQUIRED",
      "COMMERCE_ORDER_CANCELLED",
      "COMMERCE_PAYMENT_REFUND_UNPAID",
      "COMMERCE_COUPON_CODE_IN_USE",
      "COMMERCE_COUPON_LIMIT_BELOW_USAGE",
    ]);
    const conflictCodes = new Set([
      "COMMERCE_COUPON_HAS_ORDERS",
      "COMMERCE_INVENTORY_NO_CHANGE",
      "COMMERCE_INVENTORY_INSUFFICIENT",
      "COMMERCE_INVENTORY_RESERVED",
      "COMMERCE_INVENTORY_CONCURRENT_CHANGE",
      "COMMERCE_INVENTORY_IDEMPOTENCY_CONFLICT",
      "COMMERCE_PAYMENT_IDEMPOTENCY_CONFLICT",
      "COMMERCE_PAYMENT_ATTEMPT_NOT_ALLOWED",
      "COMMERCE_PAYMENT_AMOUNT_MISMATCH",
      "COMMERCE_PAYMENT_PROVIDER_MISMATCH",
      "COMMERCE_PAYMENT_PROVIDER_ID_MISMATCH",
      "COMMERCE_PAYMENT_ATTEMPT_STALE",
      "COMMERCE_PAYMENT_RESULT_CONFLICT",
      "COMMERCE_STOCK_INSUFFICIENT",
      "COMMERCE_WEBHOOK_HASH_MISMATCH",
      "COMMERCE_WEBHOOK_STATE_CONFLICT",
    ]);
    if (badRequestCodes.has(error?.code)) throw badRequest(error.message);
    if (conflictCodes.has(error?.code)) throw conflict(error.message);
    if (["COMMERCE_ORDER_NOT_FOUND", "COMMERCE_PAYMENT_ATTEMPT_NOT_FOUND", "COMMERCE_WEBHOOK_NOT_FOUND"].includes(error?.code)) {
      throw notFound(error.code === "COMMERCE_ORDER_NOT_FOUND" ? "Order" : error.code === "COMMERCE_PAYMENT_ATTEMPT_NOT_FOUND" ? "Payment attempt" : "Webhook event");
    }
    if (["COMMERCE_CHECKOUT_LOCK_MISSING", "COMMERCE_ORDER_VARIANT_MISSING"].includes(error?.code)) {
      throw new HttpError(503, error.message);
    }
    throw error;
  }

  async function runAdminOperation(operation) {
    try {
      return await operation();
    } catch (error) {
      translateAdminError(error);
    }
  }

  return {
    async getCart(customerId) {
      return { items: await repositories.cart.listApiItems(customerId) };
    },

    replaceCart(customerId, items) {
      return normalizeAndPersist(customerId, items, (id, normalized) => (
        repositories.cart.replaceApiItems(id, normalized)
      ));
    },

    mergeCart(customerId, items) {
      return normalizeAndPersist(customerId, items, (id, normalized) => (
        repositories.cart.mergeApiItems(id, normalized)
      ));
    },

    async createCustomerOrder({ customer, items, shippingAddress, testMode = false, notes = "" }) {
      try {
        const reservationExpiresAt = new Date(Date.now() + reservationMinutes * 60_000);
        let fallbackSettings = null;
        try {
          const storeSettings = await repositories.settings.getStore();
          fallbackSettings = {
            shippingFee: Number(storeSettings?.shippingFee) || 0,
            freeShippingThreshold: Number(storeSettings?.freeShippingAbove ?? storeSettings?.freeShippingThreshold) || 0,
          };
        } catch {
          fallbackSettings = { shippingFee: 0, freeShippingThreshold: 0 };
        }
        const sameDb = isWebDbSameAsCommerceDb(envSource);
        return await repositories.checkout.createCustomerOrder({
          customer,
          items,
          shippingAddress,
          readLiveStock: readSigmaStock,
          ensureDefaultColour: sameDb ? ensureDefaultColour : () => Promise.resolve(null),
          ensureSizeWhenEmpty: sameDb ? ensureSizeWhenEmpty : () => Promise.resolve(null),
          ensureVariantInventory: sameDb ? ensureVariantInventory : () => Promise.resolve(null),
          ensureLocks: sameDb ? ensureLocks : () => Promise.resolve(undefined),
          fallbackSettings,
          reservationExpiresAt,
          testMode,
          notes,
        });
      } catch (error) {
        translateCheckoutError(error);
      }
    },

    async listCustomerOrders(customerId) {
      const orders = await repositories.orders.listForCustomer(customerId, { limit: 100 });
      return orders.map((order) => toCustomerOrder(order, { includeCustomer: false }));
    },

    async getOwnedOrder(customerId, orderId) {
      if (!/^[a-f\d]{24}$/i.test(String(orderId || ""))) throw notFound("Order");
      const order = await repositories.orders.getByIdForCustomer(orderId, customerId);
      if (!order) throw notFound("Order");
      return toCustomerOrder(order);
    },

    async listAdminOrders(options) {
      const result = await repositories.orders.listForAdmin(options);
      return {
        ...result,
        items: result.items.map(toAdminOrder),
      };
    },

    async getAdminOrder(orderId) {
      const order = await repositories.orders.getById(orderId);
      if (!order) return null;
      const mapped = toAdminOrder(order);
      if (typeof repositories.payments?.listForOrder === "function") {
        mapped.payment.attempts = await repositories.payments.listForOrder(orderId);
      }
      return mapped;
    },

    async updateAdminOrderStatus(orderId, input, actor) {
      return runAdminOperation(async () => {
        const order = await repositories.orders.updateStatus(orderId, input, { by: actor });
        return order ? toAdminOrder(order) : null;
      });
    },

    async updateAdminOrderPayment(orderId, input, actor) {
      return runAdminOperation(async () => {
        const order = await repositories.orders.updatePayment(orderId, input, { by: actor });
        return order ? toAdminOrder(order) : null;
      });
    },

    attachProviderOrder(input) {
      return runAdminOperation(() => repositories.payments.attachProviderOrder(input));
    },

    findPaymentByProviderOrderId(provider, providerOrderId) {
      return repositories.payments.findByProviderOrderId(provider, providerOrderId);
    },

    findPaymentByProviderPaymentId(provider, providerPaymentId) {
      return repositories.payments.findByProviderPaymentId(provider, providerPaymentId);
    },

    cancelPendingPayment(orderId, reason = "customer_cancelled") {
      return runAdminOperation(() => repositories.reservations.releaseForUnpaidOrder(orderId, reason));
    },

    applyProviderPaymentResult(input) {
      return runAdminOperation(() => repositories.payments.applyProviderResult(input));
    },

    acceptPaymentWebhook(input) {
      return runAdminOperation(() => repositories.webhooks.accept(input));
    },

    finishPaymentWebhook(input) {
      return runAdminOperation(() => repositories.webhooks.finish(input));
    },

    async updateAdminOrderShipping(orderId, shipping) {
      return runAdminOperation(async () => {
        const order = await repositories.orders.updateShipping(orderId, shipping);
        return order ? toAdminOrder(order) : null;
      });
    },

    findOrderCustomerPhonesByNormalizedPhones(phones = []) {
      return repositories.orders.findCustomerPhonesByNormalizedPhones(phones);
    },

    async updateAdminOrderNotes(orderId, notes) {
      return runAdminOperation(async () => {
        const order = await repositories.orders.updateNotes(orderId, notes);
        return order ? toAdminOrder(order) : null;
      });
    },

    async deleteAdminOrder(orderId) {
      return runAdminOperation(async () => {
        try {
          return await repositories.orders.deleteById(orderId);
        } catch (error) {
          if (error?.number === 229) {
            return repositories.orders.deleteById(orderId, { pool: await getWebPool() });
          }
          throw error;
        }
      });
    },

    async deleteAllAdminOrders() {
      return runAdminOperation(async () => {
        try {
          return await repositories.orders.deleteAll();
        } catch (error) {
          if (error?.number === 229) {
            return repositories.orders.deleteAll({ pool: await getWebPool() });
          }
          throw error;
        }
      });
    },

    listInventorySummary() {
      return repositories.inventory.summary();
    },

    listInventory(options) {
      return repositories.inventory.list(options);
    },

    adjustInventory(input) {
      return runAdminOperation(() => repositories.inventory.adjust(input));
    },

    listInventoryHistory(options) {
      return repositories.inventory.history(options);
    },

    listCoupons(options) {
      return repositories.coupons.list(options);
    },

    createCoupon(input) {
      return runAdminOperation(() => repositories.coupons.create(input)).catch((error) => {
        if ([2601, 2627].includes(error?.number)) throw conflict(`Coupon ${String(input.code).toUpperCase()} already exists.`);
        throw error;
      });
    },

    updateCoupon(id, input) {
      return runAdminOperation(() => repositories.coupons.update(id, input)).catch((error) => {
        if ([2601, 2627].includes(error?.number)) throw conflict(`Coupon ${String(input.code).toUpperCase()} already exists.`);
        throw error;
      });
    },

    setCouponActive(id, active) {
      return repositories.coupons.setActive(id, active);
    },

    deleteCoupon(id) {
      return runAdminOperation(() => repositories.coupons.delete(id));
    },

    async validateCoupon(code, subtotal) {
      try {
        const coupon = await repositories.coupons.quote(code, subtotal);
        return { code: coupon.code, type: coupon.type, value: coupon.value, discount: coupon.discount };
      } catch (error) {
        if (["COMMERCE_COUPON_NOT_FOUND", "COMMERCE_COUPON_INVALID", "COMMERCE_COUPON_MINIMUM"].includes(error?.code)) {
          throw badRequest(error.message);
        }
        throw error;
      }
    },

    async getCheckoutSettings() {
      const age = Date.now() - checkoutSettingsAt;
      if (checkoutSettingsCache && age < checkoutSettingsFreshMs) {
        return checkoutSettingsCache;
      }
      if (checkoutSettingsCache && age < checkoutSettingsStaleMs) {
        fetchCheckoutSettingsFresh().catch(() => {});
        return checkoutSettingsCache;
      }
      try {
        return await fetchCheckoutSettingsFresh();
      } catch (error) {
        if (checkoutSettingsCache && age < checkoutSettingsStaleMs) {
          return checkoutSettingsCache;
        }
        throw error;
      }
    },

    getStoreSettings() {
      return repositories.settings.getStore();
    },

    expireDueReservations(now = new Date()) {
      return repositories.reservations.expireDue(now);
    },

    async setStoreSettings(input) {
      const result = await repositories.settings.setStore(input);
      clearCheckoutSettingsCache();
      if (offlineCatalogMirrorEnabled() && mongoose.connection.readyState === 1) {
        mirrorCheckoutSettingsToCloud(result).catch(() => {});
      }
      return result;
    },

    createNotification(notification) {
      return repositories.notifications.create(notification);
    },

    listNotifications(adminId, types, options) {
      return repositories.notifications.listForAdmin(adminId, types, options);
    },

    markAllNotificationsRead(adminId) {
      return repositories.notifications.markAllRead(adminId);
    },

    markNotificationRead(adminId, notificationId) {
      return repositories.notifications.markRead(adminId, notificationId);
    },

    dashboardSummary(options) {
      return repositories.analytics.dashboardSummary(options);
    },

    salesByRanges(ranges) {
      return repositories.analytics.salesByRanges(ranges);
    },

    salesDailyReport(options) {
      return repositories.analytics.salesDailyReport(options);
    },

    categoryPerformance(options) {
      return repositories.analytics.categoryPerformance(options);
    },

    topProducts(options) {
      return repositories.analytics.topProducts(options);
    },

    productPerformance(options) {
      return repositories.analytics.productPerformance(options);
    },

    paymentBreakdown(options) {
      return repositories.analytics.paymentBreakdown(options);
    },

    customerBusinessSummaries(customerIds) {
      return repositories.customers.summaries(customerIds);
    },

    async getCustomerBusinessDetails(customerId) {
      const [summaries, orders] = await Promise.all([
        repositories.customers.summaries([customerId]),
        repositories.orders.listForCustomer(customerId, { limit: 100 }),
      ]);
      if (!summaries[0]) throw new HttpError(503, "SQL customer business aggregates are unavailable.");
      return {
        summary: summaries[0],
        orders: orders.map(toAdminOrder),
      };
    },
  };
}

export const customerCommerceSql = createCustomerCommerceSqlService();
