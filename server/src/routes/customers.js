import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import Order from "../models/Order.js";
import { asyncHandler, conflict, escapeRegex, notFound, pagination, pageResult, parseDate } from "../utils/http.js";
import { addressInput } from "./orders.js";

const router = Router();

const body = z.object({
  name: z.string().trim().min(2, "Enter the customer's name.").max(120),
  email: z.string().trim().email("Enter a valid email address.").max(160),
  phone: z.string().trim().max(20).default(""),
  notes: z.string().trim().max(1000).default(""),
  status: z.enum(["active", "blocked"]).default("active"),
  addresses: z.array(addressInput).max(10).optional(),
});

const listQuery = z.object({
  search: z.string().trim().max(80).optional(),
  status: z.enum(["active", "blocked"]).optional(),
  segment: z.enum(["with-orders", "no-orders", "repeat"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  sort: z.enum(["newest", "oldest", "spent-desc", "orders-desc", "name"]).default("newest"),
}).passthrough();

router.get("/", validate(listQuery, "query"), asyncHandler(async (req, res) => {
  const { search, status, segment, from, to, sort } = req.q;
  const page = pagination(req.query);
  const filter = {};
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
  }
  if (status) filter.status = status;
  if (segment === "with-orders") filter.ordersCount = { $gt: 0 };
  if (segment === "no-orders") filter.ordersCount = { $lte: 0 };
  if (segment === "repeat") filter.ordersCount = { $gt: 1 };
  const fromDate = parseDate(from);
  const toDate = parseDate(to, true);
  if (fromDate || toDate) filter.createdAt = { ...(fromDate ? { $gte: fromDate } : {}), ...(toDate ? { $lte: toDate } : {}) };
  const sorts = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, "spent-desc": { totalSpent: -1 }, "orders-desc": { ordersCount: -1 }, name: { name: 1 } };
  const [items, total] = await Promise.all([
    Customer.find(filter, { addresses: 0 }).sort(sorts[sort]).skip(page.skip).limit(page.limit).lean(),
    Customer.countDocuments(filter),
  ]);
  res.json(pageResult(items, total, page));
}));

router.get("/:id", asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Customer");
  const customer = await Customer.findById(req.params.id).lean();
  if (!customer) throw notFound("Customer");
  const [orders, stats] = await Promise.all([
    Order.find({ customer: customer._id }, { orderNumber: 1, createdAt: 1, total: 1, status: 1, "payment.status": 1, items: 1 }).sort({ createdAt: -1 }).limit(100).lean(),
    Order.aggregate([
      { $match: { customer: customer._id, status: { $ne: "cancelled" } } },
      { $group: { _id: null, avg: { $avg: "$total" }, first: { $min: "$createdAt" } } },
    ]),
  ]);
  res.json({
    customer,
    orders: orders.map((order) => ({ ...order, itemsCount: order.items.reduce((sum, item) => sum + item.quantity, 0), items: undefined })),
    averageOrderValue: stats[0]?.avg || 0,
    firstOrderAt: stats[0]?.first || null,
  });
}));

router.post("/", can("customers:write"), validate(body), asyncHandler(async (req, res) => {
  const email = req.body.email.toLowerCase();
  if (await Customer.exists({ email })) throw conflict("A customer with this email already exists.");
  const customer = await Customer.create({ ...req.body, email, addresses: req.body.addresses || [] });
  res.status(201).json({ customer });
}));

router.put("/:id", can("customers:write"), validate(body), asyncHandler(async (req, res) => {
  const customer = await Customer.findById(req.params.id);
  if (!customer) throw notFound("Customer");
  const email = req.body.email.toLowerCase();
  if (email !== customer.email && (await Customer.exists({ email }))) throw conflict("A customer with this email already exists.");
  Object.assign(customer, { name: req.body.name, email, phone: req.body.phone, notes: req.body.notes, status: req.body.status });
  if (req.body.addresses) customer.addresses = req.body.addresses;
  await customer.save();
  res.json({ customer });
}));

router.delete("/:id", can("customers:write"), asyncHandler(async (req, res) => {
  const customer = await Customer.findById(req.params.id);
  if (!customer) throw notFound("Customer");
  if (await Order.exists({ customer: customer._id })) throw conflict("This customer has orders, so the record must be kept. Block the customer instead.");
  await customer.deleteOne();
  res.json({ ok: true });
}));

export default router;
