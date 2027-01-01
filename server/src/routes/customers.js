import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { can } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import Customer from "../models/Customer.js";
import Order from "../models/Order.js";
import { isCommerceSqlUnavailable, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { asyncHandler, conflict, escapeRegex, HttpError, notFound, pagination, pageResult, parseDate } from "../utils/http.js";
import { addressInput } from "./orders.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { customerCommerceSql } from "../services/customerCommerceSql.js";
import { fetchCloudFallbackOrderDocs } from "../services/onlineOrdersAggregator.js";
import {
  buildCustomer360,
  buildCustomerPhoneOwnershipMap,
  combineCustomerListRow,
  filterUniquelyOwnedPhones,
  mergeCustomerOnlineOrders,
} from "../services/customer360Service.js";
import { sigmaCustomer360Enabled } from "../config/sigmaCustomerSql.js";
import {
  findUnambiguousPhonesByBillSearch,
  getSigmaCustomerDirectorySummary,
  getSigmaCustomerProfile,
  loadSigmaCustomerIndex,
  searchSigmaCustomerProfiles,
  summarizeUnambiguousBillsForPhones,
} from "../services/sigmaCustomerDirectory.js";
import { normalizeIndianPhone } from "../utils/phone.js";
import { getCustomerProfitAnalytics } from "../services/sigmaProfitAnalytics.js";
import { isSigmaUnavailable } from "../services/sigma.js";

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

/**
 * Builds a normalized-phone -> Set<customerId> map across ALL MongoDB Customer accounts
 * (profile phone + cloud-fallback checkout phones + AD_STYLE_COMMERCE SQL order phones)
 * for the given candidate phones. Ensures a phone shared across >= 2 Customer accounts
 * (including blank-profile Google sign-ups) is never auto-linked to either account.
 * Fails closed (returns null) if Commerce SQL ownership lookup is unavailable.
 */
async function collectPhoneOwnershipMap(candidatePhones = []) {
  const normalized = [...new Set(candidatePhones.map(normalizeIndianPhone).filter(Boolean))];
  if (!normalized.length || mongoose.connection.readyState !== 1) return new Map();

  const phoneRegexes = normalized.map((p) => new RegExp(p.split("").join("\\D*")));
  const records = [];

  const matchedCustomers = await Customer.find(
    { phone: { $in: phoneRegexes } },
    { _id: 1, phone: 1 },
  ).lean();
  for (const c of matchedCustomers) {
    records.push({ _id: c._id, phone: c.phone || "", orderPhones: [] });
  }

  if (offlineCloudCheckoutEnabled()) {
    const cloudOrders = await Order.find(
      {
        source: "CLOUD_FALLBACK",
        $or: [
          { "customerSnapshot.phone": { $in: phoneRegexes } },
          { "shippingAddress.phone": { $in: phoneRegexes } },
        ],
      },
      { customer: 1, "customerSnapshot.phone": 1, "shippingAddress.phone": 1 },
    ).lean();
    for (const o of cloudOrders) {
      const cid = String(o.customer || "").trim().toLowerCase();
      if (!mongoose.isValidObjectId(cid)) continue;
      records.push({
        _id: cid,
        phone: "",
        orderPhones: [o.customerSnapshot?.phone, o.shippingAddress?.phone].filter(Boolean),
      });
    }
  }

  if (commerceSqlEnabled()) {
    try {
      const sqlRows = await customerCommerceSql.findOrderCustomerPhonesByNormalizedPhones(normalized);
      for (const row of sqlRows || []) {
        const cid = String(row.customerId || "").trim().toLowerCase();
        if (!mongoose.isValidObjectId(cid)) continue;
        records.push({
          _id: cid,
          phone: "",
          orderPhones: [row.customerPhone, row.shippingPhone].filter(Boolean),
        });
      }
    } catch (error) {
      // Fail closed: skip auto-linking rather than risk linking a shared SQL order phone during an outage.
      console.warn(`Customer 360 SQL phone ownership check unavailable (${error?.code || error?.name || "error"}).`);
      return null;
    }
  }

  return buildCustomerPhoneOwnershipMap(records);
}

/**
 * Finds customer IDs matching a search term across order numbers (ADS-*),
 * checkout phones (CustomerPhone / shippingAddress.phone), offline cloud orders,
 * and (when SIGMA_CUSTOMER_360_ENABLED=YES) unambiguous Sigma offline bill numbers (SIB-*).
 * Never exposes PII on unauthenticated endpoints (admin route behind requireAuth).
 */
async function findCustomerIdsMatchingOrders(search) {
  const ids = new Set();
  const trimmed = String(search || "").trim();
  if (!trimmed) return [];

  if (commerceSqlEnabled()) {
    try {
      const sqlResult = await customerCommerceSql.listAdminOrders({ search: trimmed, page: 1, limit: 50 });
      for (const order of sqlResult.items || []) {
        const cid = String(order.customer || "").trim().toLowerCase();
        if (mongoose.isValidObjectId(cid)) ids.add(cid);
      }
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
    }
  }

  if (offlineCloudCheckoutEnabled() && mongoose.connection.readyState === 1) {
    const regex = new RegExp(escapeRegex(trimmed), "i");
    const normPhone = normalizeIndianPhone(trimmed);
    const or = [
      { orderNumber: regex },
      { "customerSnapshot.name": regex },
      { "customerSnapshot.email": regex },
      { "customerSnapshot.phone": regex },
      { "shippingAddress.phone": regex },
    ];
    if (normPhone) {
      const phoneRegex = new RegExp(normPhone.split("").join("\\D*"));
      or.push({ "customerSnapshot.phone": phoneRegex }, { "shippingAddress.phone": phoneRegex });
    }
    const cloudMatches = await Order.find({ source: "CLOUD_FALLBACK", $or: or }, { customer: 1 }).limit(100).lean();
    for (const row of cloudMatches) {
      const cid = String(row.customer || "").trim().toLowerCase();
      if (mongoose.isValidObjectId(cid)) ids.add(cid);
    }
  }

  if (sigmaCustomer360Enabled()) {
    try {
      const sigmaPhones = await findUnambiguousPhonesByBillSearch(trimmed);
      if (sigmaPhones.length) {
        const ownership = await collectPhoneOwnershipMap(sigmaPhones);
        if (ownership) {
          for (const phone of sigmaPhones) {
            const owners = ownership.get(phone);
            // Gap 4: resolve bill-number search ONLY when exactly one MongoDB customer owns the phone.
            if (owners && owners.size === 1) {
              const [uniqueCustomerId] = owners;
              if (mongoose.isValidObjectId(uniqueCustomerId)) ids.add(uniqueCustomerId);
            }
          }
        }
      }
    } catch (error) {
      console.warn(`Sigma Customer 360 bill search unavailable (${error?.code || error?.name || "error"}).`);
    }
  }

  return [...ids];
}

async function cloudOrdersByCustomerIds(customerIds) {
  const map = new Map();
  if (!offlineCloudCheckoutEnabled() || mongoose.connection.readyState !== 1 || !customerIds.length) return map;
  const docs = await Order.find({
    source: "CLOUD_FALLBACK",
    customer: { $in: customerIds.filter((id) => mongoose.isValidObjectId(id)) },
    "offlineSync.status": { $ne: "synced_to_sql" },
  }).lean();
  for (const doc of docs) {
    const key = String(doc.customer || "").toLowerCase();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(doc);
  }
  return map;
}

async function listSqlBackedCustomers(filter, { page, limit, skip }, sort, segment) {
  const projection = { _id: 1, name: 1, email: 1, phone: 1, status: 1, createdAt: 1, updatedAt: 1 };
  const cursor = Customer.find(filter, projection).lean().cursor({ batchSize: 100 });
  const retained = [];
  const retainLimit = skip + limit;
  let total = 0;
  let batch = [];

  let sigmaIndex = null;
  if (sigmaCustomer360Enabled()) {
    try {
      sigmaIndex = await loadSigmaCustomerIndex();
    } catch (error) {
      console.warn(`Sigma Customer 360 directory unavailable (${error?.code || error?.name || "error"}).`);
    }
  }

  const flush = async () => {
    if (!batch.length) return;
    const ids = batch.map((customer) => String(customer._id));
    let summaryById = new Map();
    if (commerceSqlEnabled()) {
      try {
        const summaries = await customerCommerceSql.customerBusinessSummaries(ids);
        summaryById = new Map(summaries.map((summary) => [summary.customerId, summary]));
      } catch (error) {
        if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
      }
    }
    const cloudMap = await cloudOrdersByCustomerIds(ids);

    // Pre-collect candidate phones and cross-account ownership map once per batch when Sigma 360 is enabled.
    const candidatePhonesById = new Map();
    let phoneOwnership = null;
    if (sigmaIndex) {
      const allBatchPhones = [];
      for (const customer of batch) {
        const id = String(customer._id).toLowerCase();
        const cloudDocs = cloudMap.get(id) || [];
        const phones = [
          customer.phone,
          ...cloudDocs.map((d) => d?.customerSnapshot?.phone),
          ...cloudDocs.map((d) => d?.shippingAddress?.phone),
        ].filter(Boolean);
        candidatePhonesById.set(id, phones);
        allBatchPhones.push(...phones);
      }
      phoneOwnership = await collectPhoneOwnershipMap(allBatchPhones);
    }

    for (const customer of batch) {
      const id = String(customer._id).toLowerCase();
      const sqlSummary = summaryById.get(id);
      if (commerceSqlEnabled() && summaryById.size > 0 && !sqlSummary) {
        throw new HttpError(503, "SQL customer business aggregates are unavailable.");
      }
      const cloudDocs = cloudMap.get(id) || [];
      let sigmaSummary = null;
      if (sigmaIndex && phoneOwnership) {
        const { uniquePhones } = filterUniquelyOwnedPhones(id, candidatePhonesById.get(id) || [], phoneOwnership);
        sigmaSummary = summarizeUnambiguousBillsForPhones(sigmaIndex, uniquePhones);
      }

      const row = combineCustomerListRow({ customer, sqlSummary, cloudDocs, sigmaSummary });
      if (segment === "with-orders" && row.ordersCount === 0) continue;
      if (segment === "no-orders" && row.ordersCount > 0) continue;
      if (segment === "repeat" && row.ordersCount <= 1) continue;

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
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) {
    throw new HttpError(503, "Customer business reports are unavailable until SQL commerce is enabled.");
  }
  const { search, status, segment, from, to, sort } = req.q;
  const page = pagination(req.query);
  const filter = {};
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    const or = [{ name: regex }, { email: regex }, { phone: regex }];
    const normPhone = normalizeIndianPhone(search);
    if (normPhone) {
      or.push({ phone: new RegExp(normPhone.split("").join("\\D*")) });
    }
    const orderMatchedIds = await findCustomerIdsMatchingOrders(search);
    if (orderMatchedIds.length) {
      or.push({ _id: { $in: orderMatchedIds.map((id) => new mongoose.Types.ObjectId(id)) } });
    }
    filter.$or = or;
  }
  if (status) filter.status = status;
  const fromDate = parseDate(from);
  const toDate = parseDate(to, true);
  if (fromDate || toDate) filter.createdAt = { ...(fromDate ? { $gte: fromDate } : {}), ...(toDate ? { $lte: toDate } : {}) };
  res.json(await listSqlBackedCustomers(filter, page, sort, segment));
}));

async function loadCustomer360(customerId) {
  if (!mongoose.isValidObjectId(customerId)) throw notFound("Customer");
  const customer = await Customer.findById(customerId, {
    _id: 1,
    name: 1,
    email: 1,
    phone: 1,
    status: 1,
    addresses: 1,
    authProvider: 1,
    emailVerified: 1,
    createdAt: 1,
    updatedAt: 1,
  }).lean();
  if (!customer) throw notFound("Customer");

  let sqlOrders = [];
  let sqlAvailable = true;
  if (commerceSqlEnabled()) {
    try {
      const details = await customerCommerceSql.getCustomerBusinessDetails(String(customer._id));
      sqlOrders = details.orders || [];
      customer.notes = details.summary?.notes || "";
    } catch (error) {
      if (!offlineCloudCheckoutEnabled() || !isCommerceSqlUnavailable(error)) throw error;
      sqlAvailable = false;
    }
  } else {
    sqlAvailable = false;
  }

  const cloudDocs = offlineCloudCheckoutEnabled() && mongoose.connection.readyState === 1
    ? await fetchCloudFallbackOrderDocs({ customer: customer._id })
    : [];

  // Phase 2B/2C: only read unambiguous (auto_phone, < 10 bills) Sigma bills through [adstyle_customer_ro]
  // when SIGMA_CUSTOMER_360_ENABLED=YES, AND block any phone shared across >= 2 MongoDB Customer accounts.
  let linkedOfflineBills = [];
  let offlineLinkingAvailable = false;
  let sharedCustomerPhoneBlocked = false;
  let sharedCustomerPhonesCount = 0;
  if (sigmaCustomer360Enabled()) {
    try {
      const mergedForPhones = mergeCustomerOnlineOrders(sqlOrders, cloudDocs);
      const candidatePhones = [
        customer.phone,
        ...mergedForPhones.map((o) => o?.customerSnapshot?.phone),
        ...mergedForPhones.map((o) => o?.shippingAddress?.phone),
      ].filter(Boolean);
      const phoneOwnership = await collectPhoneOwnershipMap(candidatePhones);
      if (phoneOwnership) {
        const { uniquePhones, sharedPhones } = filterUniquelyOwnedPhones(
          String(customer._id),
          candidatePhones,
          phoneOwnership,
        );
        sharedCustomerPhoneBlocked = sharedPhones.length > 0;
        sharedCustomerPhonesCount = sharedPhones.length;
        const sigmaIndex = await loadSigmaCustomerIndex();
        linkedOfflineBills = summarizeUnambiguousBillsForPhones(sigmaIndex, uniquePhones).bills;
        offlineLinkingAvailable = true;
      }
    } catch (error) {
      console.warn(`Sigma Customer 360 unavailable (${error?.code || error?.name || "error"}).`);
    }
  }

  const data = buildCustomer360({ customer, sqlOrders, cloudOrders: cloudDocs, linkedOfflineBills });
  const mergedOnline = mergeCustomerOnlineOrders(sqlOrders, cloudDocs);
  return {
    ...data,
    sqlAvailable,
    offlineLinkingAvailable,
    sharedCustomerPhoneBlocked,
    sharedCustomerPhonesCount,
    onlineOrdersCount: mergedOnline.length,
  };
}

router.get("/sigma-directory", asyncHandler(async (_req, res) => {
  if (!sigmaCustomer360Enabled()) {
    return res.status(503).json({
      error: "Sigma Customer 360 read-only integration is disabled (SIGMA_CUSTOMER_360_ENABLED=NO).",
      enabled: false,
    });
  }
  const summary = await getSigmaCustomerDirectorySummary();
  return res.json({ enabled: true, ...summary });
}));

const sigmaProfilesQuery = z.object({
  search: z.string().trim().max(80).optional().default(""),
  sort: z.enum(["recent", "spent-desc", "bills-desc", "name"]).optional().default("recent"),
  filter: z.enum(["all", "regular", "auto", "review"]).optional().default("all"),
  page: z.coerce.number().int().min(1).max(100000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(15),
}).passthrough();

router.get("/sigma-profiles", validate(sigmaProfilesQuery, "query"), asyncHandler(async (req, res) => {
  if (!sigmaCustomer360Enabled()) {
    return res.status(503).json({
      error: "Sigma Customer 360 read-only integration is disabled (SIGMA_CUSTOMER_360_ENABLED=NO).",
      enabled: false,
    });
  }
  const result = await searchSigmaCustomerProfiles(req.q);
  return res.json({ enabled: true, ...result });
}));

const sigmaProfileBillsQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(15),
}).passthrough();

router.get("/sigma-profiles/:key", validate(sigmaProfileBillsQuery, "query"), asyncHandler(async (req, res) => {
  if (!sigmaCustomer360Enabled()) {
    return res.status(503).json({
      error: "Sigma Customer 360 read-only integration is disabled (SIGMA_CUSTOMER_360_ENABLED=NO).",
      enabled: false,
    });
  }
  const profile = await getSigmaCustomerProfile(req.params.key, req.q);
  if (!profile) throw notFound("Shop customer");
  return res.json({ enabled: true, ...profile });
}));

router.get("/sigma-profiles/:key/profit", can("reports:read"), asyncHandler(async (req, res) => {
  if (!sigmaCustomer360Enabled()) {
    return res.status(503).json({
      error: "Sigma Customer 360 read-only integration is disabled (SIGMA_CUSTOMER_360_ENABLED=NO).",
      enabled: false,
    });
  }
  const profile = await getSigmaCustomerProfile(req.params.key, { page: 1, limit: 100 });
  if (!profile) throw notFound("Shop customer");
  // Fetch ALL bill numbers for this customer (up to 500) from the verified 26-column directory index.
  const index = await loadSigmaCustomerIndex();
  const fullProfile = index.adminProfilesByKey?.get(String(req.params.key || "").trim().toLowerCase());
  const billNos = (fullProfile?.bills || profile.bills.items).map((b) => b.billNo).filter(Boolean);
  try {
    const analytics = await getCustomerProfitAnalytics(billNos);
    return res.json({ enabled: true, customerKey: profile.customer.key, ...analytics });
  } catch (error) {
    if (isSigmaUnavailable(error)) {
      return res.status(503).json({ error: "Sigma profit analytics unavailable. Try again shortly.", sigma: "unavailable" });
    }
    throw error;
  }
}));

router.get("/:id", asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) {
    throw new HttpError(503, "Customer business details are unavailable until SQL commerce is enabled.");
  }
  const result = await loadCustomer360(req.params.id);
  res.json(result);
}));

router.get("/:id/history", asyncHandler(async (req, res) => {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) {
    throw new HttpError(503, "Customer history is unavailable until SQL commerce is enabled.");
  }
  const result = await loadCustomer360(req.params.id);
  res.json({
    customerId: String(result.customer._id),
    summary: result.summary,
    history: result.history,
    timeline: result.timeline,
    offlineLinkingAvailable: result.offlineLinkingAvailable,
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

router.delete("/:id", can("customers:write"), asyncHandler(async (_req, res) => {
  throw new HttpError(503, "Customer deletion requires an SQL order-reference check; no deletion was performed.");
}));

export default router;
