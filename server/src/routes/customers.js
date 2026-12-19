import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import { asyncHandler, conflict, escapeRegex, HttpError, notFound, pagination, pageResult, parseDate } from "../utils/http.js";
import { addressInput } from "./orders.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";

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

function compareCustomerRows(left, right, sort) {
  let compared = 0;
  if (sort === "newest") compared = new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
  else if (sort === "oldest") compared = new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  else if (sort === "spent-desc") compared = right.totalSpent - left.totalSpent;
  else if (sort === "orders-desc") compared = right.ordersCount - left.ordersCount;
  else compared = left.name.localeCompare(right.name);
  return compared || String(left._id).localeCompare(String(right._id));
}

function customerIdentity(customer) {
  return {
    _id: String(customer._id),
    name: customer.name,
    email: customer.email,
    phone: customer.phone || "",
    status: customer.status,
    addresses: customer.addresses || [],
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
  };
}

async function listSqlBackedCustomers(filter, { page, limit, skip }, sort, segment) {
  const projection = { _id: 1, name: 1, email: 1, phone: 1, status: 1, createdAt: 1, updatedAt: 1 };
  const cursor = Customer.find(filter, projection).lean().cursor({ batchSize: 100 });
  const retained = [];
  const retainLimit = skip + limit;
  let total = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const summaries = await customerCommerceSql.customerBusinessSummaries(batch.map((customer) => String(customer._id)));
    const summaryById = new Map(summaries.map((summary) => [summary.customerId, summary]));
    for (const customer of batch) {
      const summary = summaryById.get(String(customer._id).toLowerCase());
      if (!summary) throw new HttpError(503, "SQL customer business aggregates are unavailable.");
      if (segment === "with-orders" && summary.ordersCount === 0) continue;
      if (segment === "no-orders" && summary.ordersCount > 0) continue;
      if (segment === "repeat" && summary.ordersCount <= 1) continue;
      const row = { ...customer, ...summary };
      total += 1;
      let low = 0;
      let high = retained.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (compareCustomerRows(row, retained[middle], sort) < 0) high = middle;
        else low = middle + 1;
      }
      if (low < retainLimit) {
        retained.splice(low, 0, row);
        if (retained.length > retainLimit) retained.pop();
      }
    }
    batch = [];
  };

  try {
    for await (const customer of cursor) {
      batch.push(customer);
      if (batch.length === 100) await flush();
    }
    await flush();
  } finally {
    await cursor.close();
  }
  return pageResult(retained.slice(skip, skip + limit), total, { page, limit });
}

router.get("/", validate(listQuery, "query"), asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "Customer business reports are unavailable until SQL commerce is enabled.");
  const { search, status, segment, from, to, sort } = req.q;
  const page = pagination(req.query);
  const filter = {};
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
  }
  if (status) filter.status = status;
  const fromDate = parseDate(from);
  const toDate = parseDate(to, true);
  if (fromDate || toDate) filter.createdAt = { ...(fromDate ? { $gte: fromDate } : {}), ...(toDate ? { $lte: toDate } : {}) };
  res.json(await listSqlBackedCustomers(filter, page, sort, segment));
}));

router.get("/:id", asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled()) throw new HttpError(503, "Customer business details are unavailable until SQL commerce is enabled.");
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Customer");
  const customer = await Customer.findById(req.params.id, {
    _id: 1,
    name: 1,
    email: 1,
    phone: 1,
    status: 1,
    addresses: 1,
    createdAt: 1,
    updatedAt: 1,
  }).lean();
  if (!customer) throw notFound("Customer");
  const { summary, orders } = await customerCommerceSql.getCustomerBusinessDetails(String(customer._id));
  res.json({
    customer: { ...customer, ...summary },
    orders: orders.map((order) => ({ ...order, itemsCount: order.items.reduce((sum, item) => sum + item.quantity, 0), items: undefined })),
    averageOrderValue: summary.averageOrderValue,
    firstOrderAt: summary.firstOrderAt,
  });
}));

router.post("/", can("customers:write"), validate(body), asyncHandler(async (req, res) => {
  if (req.body.notes) throw new HttpError(503, "Customer notes are business data and cannot be written to MongoDB.");
  const email = req.body.email.toLowerCase();
  if (await Customer.exists({ email })) throw conflict("A customer with this email already exists.");
  const customer = await Customer.create({
    name: req.body.name,
    email,
    phone: req.body.phone,
    status: req.body.status,
    addresses: req.body.addresses || [],
  });
  res.status(201).json({ customer: customerIdentity(customer) });
}));

router.put("/:id", can("customers:write"), validate(body), asyncHandler(async (req, res) => {
  if (req.body.notes) throw new HttpError(503, "Customer notes are business data and cannot be written to MongoDB.");
  const customer = await Customer.findById(req.params.id, {
    _id: 1,
    name: 1,
    email: 1,
    phone: 1,
    status: 1,
    addresses: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  if (!customer) throw notFound("Customer");
  const email = req.body.email.toLowerCase();
  if (email !== customer.email && (await Customer.exists({ email }))) throw conflict("A customer with this email already exists.");
  Object.assign(customer, { name: req.body.name, email, phone: req.body.phone, status: req.body.status });
  if (req.body.addresses) customer.addresses = req.body.addresses;
  await customer.save();
  res.json({ customer: customerIdentity(customer) });
}));

router.delete("/:id", can("customers:write"), asyncHandler(async (req, res) => {
  throw new HttpError(503, "Customer deletion requires an SQL order-reference check; no deletion was performed.");
}));

export default router;
