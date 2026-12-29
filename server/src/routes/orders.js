import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Order, { ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES, STATUS_FLOW } from "../models/Order.js";
import { isCommerceSqlUnavailable, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { SYNC_STATUS_LABELS, toCloudOrderDto } from "../services/cloudCheckoutService.js";
import {
  fetchCloudFallbackOrderDocs,
  listMergedAdminOrders,
} from "../services/onlineOrdersAggregator.js";
import { placeOrder, updateOrderStatus } from "../services/orders.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { asyncHandler, badRequest, escapeRegex, forbidden, HttpError, notFound, pagination, pageResult, parseDate } from "../utils/http.js";
import { clearDashboardCache } from "./dashboard.js";
import { requireCommerceSqlOrOfflineCloud } from "../middleware/requireCommerceSql.js";

const router = Router();
router.use(requireCommerceSqlOrOfflineCloud);

export const addressInput = z.object({
  fullName: z.string().trim().min(2, "Enter the recipient's name.").max(120),
  phone: z.string().trim().regex(/^[+\d][\d\s-]{6,18}$/, "Enter a valid phone number."),
  line1: z.string().trim().min(3, "Enter the address.").max(200),
  line2: z.string().trim().max(200).default(""),
  city: z.string().trim().min(2, "Enter the city.").max(80),
  state: z.string().trim().min(2, "Enter the state.").max(80),
  postalCode: z.string().trim().regex(/^[A-Za-z0-9 -]{3,10}$/, "Enter a valid PIN code."),
  country: z.string().trim().max(60).default("India"),
});

export const orderInput = z.object({
  customer: z.object({
    name: z.string().trim().min(2, "Enter the customer's name.").max(120),
    email: z.string().trim().email("Enter a valid email address.").max(160),
    phone: z.string().trim().max(20).default(""),
  }),
  items: z.array(z.object({
    productId: z.string().trim().min(1),
    variantId: z.string().trim().min(1, "Choose a size and colour."),
    quantity: z.number().int().min(1, "Quantity must be at least 1.").max(50, "At most 50 per item."),
  })).min(1, "Add at least one product.").max(50),
  shippingAddress: addressInput,
  payment: z.object({
    method: z.enum(PAYMENT_METHODS),
    status: z.enum(["pending", "paid"]).default("pending"),
    transactionId: z.string().trim().max(120).default(""),
  }),
  couponCode: z.string().trim().max(32).optional().default(""),
  notes: z.string().trim().max(1000).default(""),
});

const listQuery = z.object({
  search: z.string().trim().max(80).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  customer: z.string().optional(),
  sort: z.enum(["newest", "oldest", "total-desc", "total-asc"]).default("newest"),
}).passthrough();

router.get("/", validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const { search, status, paymentStatus, from, to, customer, sort } = req.q;
  const page = pagination(req.query);
  const fromDate = parseDate(from);
  const toDate = parseDate(to, true);
  if (commerceSqlEnabled()) {
    let sqlResult = null;
    let sqlReachable = true;
    try {
      sqlResult = await customerCommerceSql.listAdminOrders({
        search,
        status,
        paymentStatus,
        from: fromDate,
        to: toDate,
        customer,
        sort,
        page: page.page,
        limit: page.limit,
      });
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
      sqlReachable = false;
    }

    if (!offlineCloudCheckoutEnabled() && sqlResult) {
      return res.json({
        items: sqlResult.items.map((item) => ({
          ...item,
          orderType: item.orderType || "ONLINE",
          salesChannel: item.salesChannel || "WEBSITE",
          source: item.source || "SQL_LIVE",
          syncStatus: item.syncStatus || "synced_to_sql",
          syncStatusLabel: item.syncStatusLabel || SYNC_STATUS_LABELS.synced_to_sql,
        })),
        total: sqlResult.total,
        page: sqlResult.page,
        limit: sqlResult.limit,
        pages: sqlResult.pages,
        statusCounts: sqlResult.statusCounts,
        sqlAvailable: true,
      });
    }

    const cloudDocs = await fetchCloudFallbackOrderDocs({
      search,
      status,
      paymentStatus,
      from: fromDate,
      to: toDate,
      customer: customer && mongoose.isValidObjectId(customer) ? customer : undefined,
    });
    const hasUnsyncedCloud = cloudDocs.some((doc) => doc.offlineSync?.status !== "synced_to_sql");
    let sqlAllRows = null;
    if (sqlResult && sqlReachable && hasUnsyncedCloud && page.page > 1) {
      try {
        const windowLimit = Math.min(page.page * page.limit, 1000);
        const windowed = await customerCommerceSql.listAdminOrders({
          search,
          status,
          paymentStatus,
          from: fromDate,
          to: toDate,
          customer,
          sort,
          page: 1,
          limit: windowLimit,
        });
        sqlAllRows = windowed.items;
      } catch (error) {
        if (!isCommerceSqlUnavailable(error)) throw error;
      }
    }
    const merged = await listMergedAdminOrders({
      sqlResult,
      sqlAllRows,
      cloudDocs,
      sort,
      page: page.page,
      limit: page.limit,
    });
    return res.json({ ...merged, sqlAvailable: sqlReachable });
  }

  if (offlineCloudCheckoutEnabled()) {
    const cloudDocs = await fetchCloudFallbackOrderDocs({
      search,
      status,
      paymentStatus,
      from: fromDate,
      to: toDate,
      customer: customer && mongoose.isValidObjectId(customer) ? customer : undefined,
    });
    const merged = await listMergedAdminOrders({
      sqlResult: null,
      cloudDocs,
      sort,
      page: page.page,
      limit: page.limit,
    });
    return res.json({ ...merged, sqlAvailable: false });
  }
  const filter = {};
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ orderNumber: regex }, { "customerSnapshot.name": regex }, { "customerSnapshot.email": regex }, { "customerSnapshot.phone": regex }];
  }
  if (status) filter.status = status;
  if (paymentStatus) filter["payment.status"] = paymentStatus;
  if (customer && mongoose.isValidObjectId(customer)) filter.customer = customer;
  if (fromDate || toDate) filter.createdAt = { ...(fromDate ? { $gte: fromDate } : {}), ...(toDate ? { $lte: toDate } : {}) };
  const sorts = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, "total-desc": { total: -1 }, "total-asc": { total: 1 } };
  const [items, total, statusCounts] = await Promise.all([
    Order.find(filter, { statusHistory: 0, shippingAddress: 0 }).sort(sorts[sort]).skip(page.skip).limit(page.limit).lean(),
    Order.countDocuments(filter),
    Order.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  res.json({ ...pageResult(items, total, page), statusCounts: Object.fromEntries(statusCounts.map((entry) => [entry._id, entry.n])) });
}));

router.get("/:id", asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    let order = null;
    try {
      order = await customerCommerceSql.getAdminOrder(req.params.id);
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
    }
    if (order) {
      return res.json({
        order: {
          ...order,
          orderType: order.orderType || "ONLINE",
          salesChannel: order.salesChannel || "WEBSITE",
          source: order.source || "SQL_LIVE",
          syncStatus: order.syncStatus || "synced_to_sql",
          syncStatusLabel: order.syncStatusLabel || SYNC_STATUS_LABELS.synced_to_sql,
        },
        nextStatuses: STATUS_FLOW[order.status] || [],
      });
    }
  }
  const cloudOrder = await Order.findOne({ _id: req.params.id, ...(commerceSqlEnabled() ? { source: "CLOUD_FALLBACK" } : {}) }).lean();
  if (!cloudOrder) throw notFound("Order");
  const dto = cloudOrder.source === "CLOUD_FALLBACK" ? toCloudOrderDto(cloudOrder) : cloudOrder;
  res.json({ order: dto, nextStatuses: STATUS_FLOW[dto.status] || [] });
}));

router.post("/", can("orders:write"), validate(orderInput), asyncHandler(async (req, res) => {
  if (commerceSqlEnabled()) {
    throw new HttpError(503, "SQL-backed Admin order creation is blocked until product identity mapping and inventory policy are approved.");
  }
  const order = await placeOrder(req.body, { source: "admin", by: req.user.name });
  res.status(201).json({ order });
}));

router.patch("/:id/status", can("orders:write"), validate(z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(500).optional(),
  carrier: z.string().trim().max(80).optional(),
  trackingNumber: z.string().trim().max(80).optional(),
  trackingUrl: z.string().trim().url("Enter a full tracking URL (https://…).").max(500).optional().or(z.literal("")),
  cancelReason: z.string().trim().max(500).optional(),
})), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    const order = await customerCommerceSql.updateAdminOrderStatus(req.params.id, req.body, req.user.name);
    if (!order) throw notFound("Order");
    clearDashboardCache();
    return res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
  }
  const order = await updateOrderStatus(req.params.id, req.body, { by: req.user.name });
  clearDashboardCache();
  res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
}));

router.patch("/:id/payment", can("orders:write"), validate(z.object({
  status: z.enum(PAYMENT_STATUSES),
  transactionId: z.string().trim().max(120).optional(),
})), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    const order = await customerCommerceSql.updateAdminOrderPayment(req.params.id, req.body, req.user.name);
    if (!order) throw notFound("Order");
    clearDashboardCache();
    return res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
  }
  const order = await Order.findById(req.params.id);
  if (!order) throw notFound("Order");
  if (req.body.status === "refunded" && order.payment.status !== "paid") throw badRequest("Only a paid order can be marked as refunded.");
  const previous = order.payment.status;
  order.payment.status = req.body.status;
  if (req.body.transactionId !== undefined) order.payment.transactionId = req.body.transactionId;
  if (req.body.status === "paid" && !order.payment.paidAt) order.payment.paidAt = new Date();
  order.statusHistory.push({ status: order.status, note: `Payment ${previous} → ${req.body.status}.`, by: req.user.name });
  await order.save();
  clearDashboardCache();
  res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
}));

router.patch("/:id/shipping", can("orders:write"), validate(z.object({
  carrier: z.string().trim().max(80),
  trackingNumber: z.string().trim().max(80),
  trackingUrl: z.string().trim().url("Enter a full tracking URL (https://…).").max(500).or(z.literal("")),
})), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    const order = await customerCommerceSql.updateAdminOrderShipping(req.params.id, req.body);
    if (!order) throw notFound("Order");
    return res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
  }
  const order = await Order.findById(req.params.id);
  if (!order) throw notFound("Order");
  if (order.status === "cancelled") throw badRequest("A cancelled order has no shipment.");
  Object.assign(order.shipping, req.body);
  await order.save();
  res.json({ order, nextStatuses: STATUS_FLOW[order.status] });
}));

router.patch("/:id/notes", can("orders:write"), validate(z.object({ notes: z.string().trim().max(1000) })), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    let order = null;
    try {
      order = await customerCommerceSql.updateAdminOrderNotes(req.params.id, req.body.notes);
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
    }
    if (order) return res.json({ order, nextStatuses: STATUS_FLOW[order.status] || [] });
  }
  const order = await Order.findByIdAndUpdate(req.params.id, { $set: { notes: req.body.notes } }, { returnDocument: "after" }).lean();
  if (!order) throw notFound("Order");
  const dto = order.source === "CLOUD_FALLBACK" ? toCloudOrderDto(order) : order;
  res.json({ order: dto, nextStatuses: STATUS_FLOW[dto.status] || [] });
}));

router.delete("/:id", can("orders:write"), asyncHandler(async (req, res) => {
  if (!["owner", "manager"].includes(req.user?.role)) throw forbidden("Only owners and managers can delete orders.");
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Order");
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.deleteAdminOrder(req.params.id);
    if (!result?.deleted) throw notFound("Order");
    clearDashboardCache();
    return res.json({ deleted: true, deletedCount: result.deletedCount });
  }
  const deleted = await Order.findByIdAndDelete(req.params.id).lean();
  if (!deleted) throw notFound("Order");
  clearDashboardCache();
  return res.json({ deleted: true, deletedCount: 1 });
}));

router.delete("/", can("settings:write"), asyncHandler(async (_req, res) => {
  if (commerceSqlEnabled()) {
    const result = await customerCommerceSql.deleteAllAdminOrders();
    clearDashboardCache();
    return res.json({ deleted: true, deletedCount: Number(result?.deletedCount || 0) });
  }
  const result = await Order.deleteMany({});
  clearDashboardCache();
  return res.json({ deleted: true, deletedCount: Number(result?.deletedCount || 0) });
}));

export default router;
