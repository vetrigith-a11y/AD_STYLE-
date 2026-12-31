import { buildDedupKeys } from "./onlineOrdersAggregator.js";
import { normalizeIndianPhone } from "../utils/phone.js";

const STORE_TIMEZONE = process.env.STORE_TIMEZONE || "Asia/Kolkata";
const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

function istDayKey(value, timeZone = STORE_TIMEZONE) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Conservative offline bill -> registered customer matching.
 * NEVER guesses by name alone. Auto-links ONLY when normalized 10-digit Indian mobile
 * matches EXACTLY ONE unique customer. Shared/ambiguous numbers are flagged for manual review.
 */
export function matchOfflineBillToCustomer({ billPhone, customers = [] } = {}) {
  const normalized = normalizeIndianPhone(billPhone);
  if (!normalized) {
    return {
      matchType: "unlinked",
      customerId: null,
      matchedPhoneNormalized: "",
      reason: "no_valid_phone",
      candidateIds: [],
    };
  }
  const seen = new Set();
  const matches = [];
  for (const c of customers) {
    const id = String(c?._id || c?.id || "").trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    const phones = new Set([
      normalizeIndianPhone(c?.phone),
      ...(Array.isArray(c?.orderPhones) ? c.orderPhones.map(normalizeIndianPhone) : []),
    ]);
    phones.delete("");
    if (phones.has(normalized)) {
      seen.add(id);
      matches.push(id);
    }
  }
  if (matches.length === 1) {
    return {
      matchType: "auto_phone",
      customerId: matches[0],
      matchedPhoneNormalized: normalized,
      reason: "unique_normalized_phone",
      candidateIds: matches,
    };
  }
  if (matches.length > 1) {
    return {
      matchType: "ambiguous",
      customerId: null,
      matchedPhoneNormalized: normalized,
      reason: "shared_phone_multiple_customers",
      candidateIds: matches,
    };
  }
  return {
    matchType: "unlinked",
    customerId: null,
    matchedPhoneNormalized: normalized,
    reason: "no_matching_customer",
    candidateIds: [],
  };
}

/**
 * Builds a normalized-phone -> Set<customerId> ownership map across MongoDB customer records
 * (profile phone + optional order snapshot/shipping phones). Used to block cross-account auto-linking.
 */
export function buildCustomerPhoneOwnershipMap(customers = []) {
  const ownership = new Map();
  for (const c of customers) {
    const id = String(c?._id || c?.id || "").trim().toLowerCase();
    if (!id) continue;
    const phones = new Set([
      normalizeIndianPhone(c?.phone),
      ...(Array.isArray(c?.orderPhones) ? c.orderPhones.map(normalizeIndianPhone) : []),
    ]);
    phones.delete("");
    for (const phone of phones) {
      let owners = ownership.get(phone);
      if (!owners) {
        owners = new Set();
        ownership.set(phone, owners);
      }
      owners.add(id);
    }
  }
  return ownership;
}

/**
 * Filters a customer's candidate phones down to those NOT shared with any other MongoDB Customer account.
 * Returns { uniquePhones, sharedPhones } without leaking any other customer's ID or PII.
 */
export function filterUniquelyOwnedPhones(targetCustomerId, candidatePhones = [], phoneOwnershipMap = new Map()) {
  const targetId = String(targetCustomerId || "").trim().toLowerCase();
  const normalized = [...new Set(candidatePhones.map(normalizeIndianPhone).filter(Boolean))];
  const uniquePhones = [];
  const sharedPhones = [];

  for (const phone of normalized) {
    const owners = phoneOwnershipMap?.get(phone);
    if (!owners || owners.size === 0 || (owners.size === 1 && targetId && owners.has(targetId))) {
      uniquePhones.push(phone);
    } else {
      sharedPhones.push(phone);
    }
  }
  return { uniquePhones, sharedPhones };
}

/**
 * Combines SQL business summaries, unsynced MongoDB cloud-fallback orders, and verified
 * unambiguous Sigma offline bill summaries into a single Customer list row without double-counting.
 */
export function combineCustomerListRow({
  customer,
  sqlSummary = null,
  cloudDocs = [],
  sigmaSummary = null,
} = {}) {
  const baseOrders = Number(sqlSummary?.ordersCount || 0);
  const baseSpent = Number(sqlSummary?.totalSpent || 0);
  const countedCloud = (cloudDocs || []).filter(
    (doc) => doc && doc.offlineSync?.status !== "synced_to_sql" && isCountedOnlineOrder(doc),
  );
  const cloudSpent = countedCloud.reduce((s, d) => s + Number(d.total || 0), 0);
  const onlineOrdersCount = baseOrders + countedCloud.length;
  const onlineSpent = round2(baseSpent + cloudSpent);

  const offlineBillsCount = Number(sigmaSummary?.billsCount || 0);
  const offlineSpent = round2(Number(sigmaSummary?.spent || 0));
  const ordersCount = onlineOrdersCount + offlineBillsCount;
  const totalSpent = round2(onlineSpent + offlineSpent);

  const toMs = (value) => {
    if (!value) return NaN;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : NaN;
  };
  const firstCandidates = [
    toMs(sqlSummary?.firstOrderAt),
    ...countedCloud.map((d) => toMs(d.createdAt)),
    toMs(sigmaSummary?.firstBillAt),
  ].filter(Number.isFinite);
  const lastCandidates = [
    toMs(sqlSummary?.lastOrderAt),
    ...countedCloud.map((d) => toMs(d.createdAt)),
    toMs(sigmaSummary?.lastBillAt),
  ].filter(Number.isFinite);

  return {
    ...customer,
    notes: sqlSummary?.notes || "",
    ordersCount,
    onlineOrdersCount,
    offlineBillsCount,
    totalSpent,
    onlineSpent,
    offlineSpent,
    averageOrderValue: ordersCount > 0 ? round2(totalSpent / ordersCount) : 0,
    firstOrderAt: firstCandidates.length ? new Date(Math.min(...firstCandidates)).toISOString() : null,
    lastOrderAt: lastCandidates.length ? new Date(Math.max(...lastCandidates)) : null,
    isRepeatCustomer: ordersCount >= 2,
  };
}

function normalizeOnlineHistoryEntry(order) {
  const isCloud = order.source === "CLOUD_FALLBACK";
  const items = Array.isArray(order.items) ? order.items : [];
  const itemsCount = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const createdAt = order.createdAt || null;
  return {
    id: String(order._id || order.id || ""),
    ref: order.orderNumber || "",
    channel: "online",
    orderType: "ONLINE",
    salesChannel: "WEBSITE",
    source: isCloud ? "CLOUD_FALLBACK" : (order.source || "SQL_LIVE"),
    date: createdAt,
    itemsCount,
    subtotal: round2(order.subtotal),
    discount: round2(order.discount),
    couponCode: order.couponCode || "",
    shippingFee: round2(order.shippingFee),
    amount: round2(order.total),
    paymentStatus: order.payment?.status || "pending",
    paymentMethod: order.payment?.method || "",
    status: order.status || "pending",
    syncStatus: order.syncStatus || (isCloud ? order.offlineSync?.status : "synced_to_sql"),
    syncStatusLabel: order.syncStatusLabel || "",
    raw: order,
  };
}

function normalizeOfflineHistoryEntry(bill) {
  return {
    id: bill.id || `sigma-${bill.billNo}`,
    ref: bill.billNo || "",
    channel: "offline",
    orderType: "OFFLINE",
    salesChannel: "PHYSICAL_STORE",
    source: "SIGMA_READ_ONLY",
    matchType: bill.matchType || "manual_admin",
    date: bill.date || null,
    itemsCount: Number(bill.itemsCount || 0),
    returnItemsCount: Number(bill.returnItemsCount || 0),
    subtotal: round2(bill.subtotal ?? bill.gross),
    discount: round2(typeof bill.discounts === "object" ? bill.discounts?.total : bill.discounts),
    couponCode: "",
    shippingFee: 0,
    amount: round2(bill.netInvoiced ?? bill.amount ?? bill.total),
    paymentStatus: "paid",
    paymentMethod: bill.payments?.methods?.[0]?.key || "cash",
    paymentMethods: bill.payments?.methods || [],
    status: "billed",
    raw: bill,
  };
}

function isCountedOnlineOrder(order) {
  if (!order || order.status === "cancelled") return false;
  return order.payment?.status === "paid" || order.payment?.status === "refunded";
}

/** Deduplicates SQL online orders and MongoDB cloud-fallback orders without double-counting. */
export function mergeCustomerOnlineOrders(sqlOrders = [], cloudOrders = []) {
  const seen = new Set();
  const merged = [];
  for (const order of sqlOrders) {
    merged.push(order);
    for (const key of buildDedupKeys(order)) seen.add(key);
  }
  for (const cloud of cloudOrders) {
    if (cloud?.offlineSync?.status === "synced_to_sql") continue;
    const keys = buildDedupKeys(cloud);
    if (keys.some((k) => seen.has(k))) continue;
    merged.push(cloud);
    for (const key of keys) seen.add(key);
  }
  return merged;
}

/**
 * Builds the complete Customer 360 profile summary, unified chronological history,
 * and activity timeline from verified real records only. Zero invented data.
 */
export function buildCustomer360({
  customer,
  sqlOrders = [],
  cloudOrders = [],
  linkedOfflineBills = [],
  timeZone = STORE_TIMEZONE,
} = {}) {
  const mergedOnline = mergeCustomerOnlineOrders(sqlOrders, cloudOrders);
  const onlineEntries = mergedOnline.map(normalizeOnlineHistoryEntry);
  const offlineEntries = (linkedOfflineBills || []).map(normalizeOfflineHistoryEntry);

  const history = [...onlineEntries, ...offlineEntries].sort(
    (a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime(),
  );

  let onlineOrdersCount = 0;
  let onlineSpent = 0;
  let onlineDiscounts = 0;
  const countedDates = [];
  const visitDaysSet = new Set();

  for (const order of mergedOnline) {
    if (!isCountedOnlineOrder(order)) continue;
    onlineOrdersCount += 1;
    onlineSpent = round2(onlineSpent + Number(order.total || 0));
    onlineDiscounts = round2(onlineDiscounts + Number(order.discount || 0));
    if (order.createdAt) {
      countedDates.push(new Date(order.createdAt).getTime());
      const day = istDayKey(order.createdAt, timeZone);
      if (day) visitDaysSet.add(day);
    }
  }

  let offlineBillsCount = 0;
  let offlineSpent = 0;
  let offlineDiscounts = 0;
  for (const bill of offlineEntries) {
    offlineBillsCount += 1;
    offlineSpent = round2(offlineSpent + Number(bill.amount || 0));
    offlineDiscounts = round2(offlineDiscounts + Number(bill.discount || 0));
    if (bill.date) {
      countedDates.push(new Date(bill.date).getTime());
      const day = istDayKey(bill.date, timeZone);
      if (day) visitDaysSet.add(day);
    }
  }

  const totalOrdersCount = onlineOrdersCount + offlineBillsCount;
  const totalSpent = round2(onlineSpent + offlineSpent);
  const totalDiscounts = round2(onlineDiscounts + offlineDiscounts);
  const averageOrderValue = totalOrdersCount > 0 ? round2(totalSpent / totalOrdersCount) : 0;

  const validDates = countedDates.filter((ms) => Number.isFinite(ms));
  const firstOrderAt = validDates.length ? new Date(Math.min(...validDates)).toISOString() : null;
  const lastOrderAt = validDates.length ? new Date(Math.max(...validDates)).toISOString() : null;

  // Fallback mobile/address display when Google sign-up left profile fields empty (read-only; never mutates DB).
  const latestOrderWithPhone = mergedOnline
    .filter((o) => o?.customerSnapshot?.phone || o?.shippingAddress?.phone)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
  const fallbackPhone = latestOrderWithPhone?.customerSnapshot?.phone || latestOrderWithPhone?.shippingAddress?.phone || "";
  const effectivePhone = customer?.phone || fallbackPhone || "";
  const phoneSource = customer?.phone ? "profile" : fallbackPhone ? `order:${latestOrderWithPhone.orderNumber}` : "none";

  // Deduplicate saved profile addresses + historical order addresses cleanly.
  const addrMap = new Map();
  const addAddress = (addr, source) => {
    if (!addr?.line1 || !addr?.city) return;
    const key = [addr.line1, addr.city, addr.postalCode].map((v) => String(v || "").trim().toLowerCase()).join("|");
    if (!addrMap.has(key)) addrMap.set(key, { ...addr, source });
  };
  for (const addr of customer?.addresses || []) addAddress(addr, "profile");
  for (const order of mergedOnline) addAddress(order?.shippingAddress, `order:${order.orderNumber}`);

  const timeline = [
    ...history.map((h) => ({
      id: `tx-${h.channel}-${h.ref}`,
      type: h.channel === "online" ? "online_order" : "offline_bill",
      channel: h.channel,
      ref: h.ref,
      title: h.channel === "online" ? `Online order placed — ${h.ref}` : `Shop bill recorded — ${h.ref}`,
      amount: h.amount,
      date: h.date,
    })),
    ...(customer?.createdAt ? [{
      id: "joined",
      type: "joined",
      channel: "account",
      ref: "",
      title: "Joined as Customer",
      amount: null,
      date: customer.createdAt,
    }] : []),
  ].sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

  const summary = {
    ordersCount: totalOrdersCount,
    onlineOrdersCount,
    offlineBillsCount,
    onlineSpent,
    offlineSpent,
    totalSpent,
    totalDiscounts,
    averageOrderValue,
    visitsCount: visitDaysSet.size,
    firstOrderAt,
    lastOrderAt,
    isRepeatCustomer: totalOrdersCount >= 2,
    purchaseFrequency: totalOrdersCount >= 5 ? "Frequent" : totalOrdersCount >= 2 ? "Regular" : totalOrdersCount === 1 ? "First-time" : "No purchases",
    phoneSource,
  };

  return {
    customer: {
      ...customer,
      phone: effectivePhone,
      accountPhone: customer?.phone || "",
      phoneSource,
      addresses: [...addrMap.values()],
      ...summary,
    },
    summary,
    history,
    timeline,
    orders: onlineEntries.map((entry) => ({ ...entry.raw, itemsCount: entry.itemsCount, channel: "online" })),
    offlineBills: offlineEntries.map((entry) => entry.raw),
    averageOrderValue,
    firstOrderAt,
  };
}
