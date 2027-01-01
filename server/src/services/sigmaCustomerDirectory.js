import { createHash } from "node:crypto";
import { readCustomerQuery } from "./sigmaCustomerSql.js";
import { localSqlDateTimeToUtc } from "./sigmaOfflineSales.js";
import { maskPhone, normalizeIndianPhone } from "../utils/phone.js";

const round2 = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
const n = (value) => Number(value ?? 0);
const MISSING_APPROVED_FIELDS = Object.freeze(["customerCode", "address"]);

export function discountPercentFor(subtotal, discountTotal) {
  const gross = Number(subtotal || 0);
  const disc = Number(discountTotal || 0);
  if (!(gross > 0) || !(disc > 0)) return 0;
  return round2((disc / gross) * 100);
}

/** Deterministic non-PII opaque URL key for an approved Sigma phone group. */
export function profileKeyForPhone(normPhone) {
  const p = String(normPhone || "").trim();
  if (!p) return "";
  return `sc-${createHash("sha256").update(`sigma-customer:${p}`).digest("hex").slice(0, 16)}`;
}

/** Deterministic non-PII opaque URL key for an exact bill number when unmatched. */
function customerTypeForMatch({ matchStatus, billCountForPhone = 0 }) {
  if (matchStatus === "walk_in") return "Walk-in Customer";
  if (matchStatus === "ambiguous") return "Manual Review (Shared Phone)";
  if (matchStatus === "high_frequency_review") return "Manual Review (10+ Bills)";
  return billCountForPhone >= 2 ? "Regular Customer" : "Shop Customer";
}

const PAYMENT_KEYS = [
  ["cash", "Cash"],
  ["card", "Card"],
  ["gpay", "GPay"],
  ["paytm", "Paytm"],
  ["phonepay", "PhonePe"],
  ["cheque", "Cheque"],
  ["swipe", "Swipe"],
  ["loan", "Loan"],
];

function extractPayments(row = {}) {
  const payments = {
    cash: round2(row.Cash),
    card: round2(row.Card),
    gpay: round2(row.GPay),
    paytm: round2(row.Paytm),
    phonepay: round2(row.PhonePay),
    cheque: round2(row.Cheque),
    swipe: round2(row.SwipeAmount),
    loan: round2(row.LoanAmount),
  };
  const methods = PAYMENT_KEYS
    .filter(([key]) => payments[key] > 0)
    .map(([key, label]) => ({ key, label, amount: payments[key] }));
  const total = round2(Object.values(payments).reduce((sum, v) => sum + v, 0));
  return { ...payments, total, methods };
}

/**
 * Exact approved 26-column read-only SELECT on AD_STYLES2026.dbo.Trans_Inventory_Finance.
 * Zero Remarks3..20, zero Account, zero Master_* tables, zero cost columns.
 */
export const SIGMA_CUSTOMER_BILLS_SQL = `
  SELECT ID, VNo, FormName, Type, Date, SaveDate, BillType,
         NetAmount, DiscountAmount1, DiscountAmount2, PointsDiscount,
         OtherCharge, ReturnNetAmount, NetInvoiceAmount, InvoiceAmount,
         RoundedOff, Cash, Card, GPay, Paytm, PhonePay,
         Cheque, SwipeAmount, LoanAmount,
         Remarks1, Remarks2
  FROM dbo.Trans_Inventory_Finance
  WHERE FormName = N'Sales' AND Type = N'Bill'
  ORDER BY Date DESC, ID DESC`;

export const HIGH_FREQUENCY_BILL_LIMIT = 10;

export function isBillLoyaltyEligible(bill) {
  return bill?.matchStatus === "auto_phone" && bill?.loyaltyEligible === true;
}

/**
 * Pure conservative classification matching the verified Phase 2C rules:
 *   - auto_phone:            valid 10-digit Indian mobile with <= 1 distinct trimmed/upper Remarks1 name AND < 10 bills
 *   - ambiguous:             valid 10-digit Indian mobile shared across >= 2 distinct names (manual review; NOT loyalty-eligible)
 *   - high_frequency_review: valid 10-digit Indian mobile with >= 10 bills (manual review; NEVER auto-linked or loyalty-eligible, even with <= 1 name)
 *   - walk_in:               blank, dummy, or invalid-format Remarks2 (preserved as Unknown / Walk-in Customer; NOT loyalty-eligible)
 */
export function classifySigmaCustomerBills(rows = []) {
  const byPhone = new Map();
  const parsedBills = [];

  for (const r of rows) {
    const rawName = String(r.Remarks1 ?? "").trim();
    const nameKey = rawName.toUpperCase();
    const normPhone = normalizeIndianPhone(r.Remarks2);
    const payments = extractPayments(r);
    const discount1 = round2(r.DiscountAmount1);
    const discount2 = round2(r.DiscountAmount2);
    const pointsDiscount = round2(r.PointsDiscount);
    const totalDiscount = round2(discount1 + discount2 + pointsDiscount);
    const netInvoiced = round2(r.NetInvoiceAmount);
    const invoiceAmount = round2(r.InvoiceAmount);

    const bill = {
      id: `sigma-${r.VNo}`,
      billNo: r.VNo,
      billType: r.BillType || "Cash Bill",
      channel: "offline",
      orderType: "OFFLINE",
      salesChannel: "PHYSICAL_STORE",
      source: "SIGMA_READ_ONLY",
      date: localSqlDateTimeToUtc(r.SaveDate || r.Date),
      subtotal: round2(r.NetAmount),
      gross: round2(r.NetAmount),
      discounts: { discount1, discount2, pointsDiscount, total: totalDiscount },
      otherCharges: round2(r.OtherCharge),
      returns: round2(r.ReturnNetAmount),
      roundedOff: round2(r.RoundedOff),
      netInvoiced,
      invoiceAmount,
      roundingDelta: round2(netInvoiced - invoiceAmount),
      amount: netInvoiced,
      total: netInvoiced,
      paymentStatus: "paid",
      status: "billed",
      payments,
      items: [], // Line items loaded read-only via existing adstyle_web_ro offlineBillDetail()
      itemsCount: 0,
      customerNameRaw: rawName,
      customerNameKey: nameKey,
      normPhone,
      phoneMasked: maskPhone(normPhone),
    };
    parsedBills.push(bill);

    if (normPhone) {
      let group = byPhone.get(normPhone);
      if (!group) {
        group = { normPhone, names: new Set(), nameValues: [], bills: [] };
        byPhone.set(normPhone, group);
      }
      if (nameKey && !group.names.has(nameKey)) {
        group.names.add(nameKey);
        group.nameValues.push(rawName);
      }
      group.bills.push(bill);
    }
  }

  const autoPhoneBillsByPhone = new Map();
  const ambiguousGroups = [];
  const highFrequencyGroups = [];
  const walkInBills = [];
  const adminBillsByNo = new Map();
  const adminProfilesByKey = new Map();
  let autoPhoneBillsCount = 0;
  let ambiguousBillsCount = 0;
  let highFrequencyExcludedPhonesCount = 0;
  let highFrequencyExcludedBillsCount = 0;

  for (const bill of parsedBills) {
    if (!bill.normPhone) {
      bill.matchStatus = "walk_in";
      bill.matchType = "unlinked";
      bill.customerLabel = "Unknown / Walk-in Customer";
      bill.loyaltyEligible = false;
      walkInBills.push(bill);
      continue;
    }
    const group = byPhone.get(bill.normPhone);
    if (group.names.size >= 2) {
      bill.matchStatus = "ambiguous";
      bill.matchType = "ambiguous";
      bill.customerLabel = "Shared Phone — Manual Review";
      bill.loyaltyEligible = false;
      ambiguousBillsCount += 1;
    } else if (group.bills.length >= HIGH_FREQUENCY_BILL_LIMIT) {
      bill.matchStatus = "high_frequency_review";
      bill.matchType = "manual_review";
      bill.customerLabel = "High-Frequency Phone — Manual Review";
      bill.loyaltyEligible = false;
      highFrequencyExcludedBillsCount += 1;
    } else {
      bill.matchStatus = "auto_phone";
      bill.matchType = "auto_phone";
      bill.customerLabel = bill.customerNameRaw || "Shop Customer";
      bill.loyaltyEligible = true;
      autoPhoneBillsCount += 1;
      if (!autoPhoneBillsByPhone.has(bill.normPhone)) autoPhoneBillsByPhone.set(bill.normPhone, []);
      autoPhoneBillsByPhone.get(bill.normPhone).push(bill);
    }
  }

  for (const group of byPhone.values()) {
    const totalSpent = round2(group.bills.reduce((s, b) => s + b.netInvoiced, 0));
    const totalDiscounts = round2(group.bills.reduce((s, b) => s + (b.discounts?.total || 0), 0));
    const isHighFreq = group.bills.length >= HIGH_FREQUENCY_BILL_LIMIT;
    const matchStatus = group.names.size >= 2
      ? "ambiguous"
      : isHighFreq
        ? "high_frequency_review"
        : "auto_phone";
    const key = profileKeyForPhone(group.normPhone);
    const entry = {
      phoneMasked: maskPhone(group.normPhone),
      billCount: group.bills.length,
      distinctNamesCount: group.names.size,
      totalSpent,
      billNos: group.bills.map((b) => b.billNo).slice(0, 20),
      highFrequencyReview: isHighFreq,
      loyaltyEligible: false,
    };
    if (group.names.size >= 2) ambiguousGroups.push(entry);
    else if (isHighFreq) highFrequencyExcludedPhonesCount += 1;
    if (isHighFreq) highFrequencyGroups.push(entry);

    const sortedBills = [...group.bills].sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
    const distinctDates = [...new Set(sortedBills.map((b) => (b.date ? new Date(b.date).toISOString().slice(0, 10) : "")).filter(Boolean))];
    const displayName = matchStatus === "ambiguous"
      ? (group.nameValues.join(" / ") || "Shared Phone — Manual Review")
      : (group.nameValues[0] || "Shop Customer");
    const profileBills = sortedBills.map((b) => ({
      id: b.id,
      billNo: b.billNo,
      billType: b.billType,
      date: b.date,
      subtotal: b.subtotal,
      originalAmount: b.subtotal,
      discounts: b.discounts,
      discountPercent: discountPercentFor(b.subtotal, b.discounts?.total || 0),
      otherCharges: b.otherCharges,
      returns: b.returns,
      roundedOff: b.roundedOff,
      netInvoiced: b.netInvoiced,
      invoiceAmount: b.invoiceAmount,
      roundingDelta: b.roundingDelta,
      amount: b.netInvoiced,
      payments: b.payments,
      channel: "offline",
      matchStatus: b.matchStatus,
      customerName: b.customerNameRaw || "",
    }));
    const discountHistory = profileBills
      .filter((b) => (b.discounts?.total || 0) > 0)
      .map((b) => ({
        billNo: b.billNo,
        date: b.date,
        originalAmount: b.originalAmount,
        discount1: b.discounts.discount1,
        discount2: b.discounts.discount2,
        pointsDiscount: b.discounts.pointsDiscount,
        totalDiscount: b.discounts.total,
        discountPercent: b.discountPercent,
        finalAmount: b.netInvoiced,
      }));
    adminProfilesByKey.set(key, {
      key,
      name: displayName,
      phone: group.normPhone,
      phoneMasked: maskPhone(group.normPhone),
      customerCode: null,
      address: null,
      customerType: customerTypeForMatch({ matchStatus, billCountForPhone: group.bills.length }),
      matchStatus,
      loyaltyEligible: matchStatus === "auto_phone",
      totalBills: sortedBills.length,
      totalSpent,
      totalDiscounts,
      firstBillAt: sortedBills.length ? sortedBills[sortedBills.length - 1].date : null,
      lastBillAt: sortedBills.length ? sortedBills[0].date : null,
      purchaseDates: distinctDates,
      billNos: sortedBills.map((b) => b.billNo),
      discountHistory,
      bills: profileBills,
      source: "AD_STYLES2026 (adstyle_customer_ro, read-only)",
      missingApprovedFields: [...MISSING_APPROVED_FIELDS],
    });
  }

  for (const bill of parsedBills) {
    const group = bill.normPhone ? byPhone.get(bill.normPhone) : null;
    const billCountForPhone = group ? group.bills.length : 0;
    const isWalkIn = bill.matchStatus === "walk_in";
    adminBillsByNo.set(bill.billNo, {
      name: isWalkIn ? "Walk-in Customer" : (bill.customerNameRaw || "Shop Customer"),
      phone: isWalkIn ? "" : (bill.normPhone || ""),
      phoneMasked: isWalkIn ? "" : (bill.phoneMasked || ""),
      profileKey: isWalkIn ? null : profileKeyForPhone(bill.normPhone),
      customerCode: null,
      address: null,
      customerType: customerTypeForMatch({ matchStatus: bill.matchStatus, billCountForPhone }),
      matchStatus: bill.matchStatus,
      matchType: bill.matchType,
      linked: bill.matchStatus === "auto_phone",
      loyaltyEligible: isBillLoyaltyEligible(bill),
      billCountForPhone,
      source: "AD_STYLES2026 (adstyle_customer_ro, read-only)",
      missingApprovedFields: [...MISSING_APPROVED_FIELDS],
      note: isWalkIn
        ? "Walk-in bill — no valid customer mobile number recorded in Sigma Remarks2."
        : bill.matchStatus === "ambiguous"
          ? "Multiple names share this mobile number in Sigma; flagged for manual review."
          : bill.matchStatus === "high_frequency_review"
            ? "Mobile number appears on 10+ bills; excluded from automatic loyalty linking."
            : "Read-only match from approved Sigma Remarks1 (name) & Remarks2 (mobile).",
    });
  }

  // Strip raw phone/name internals before exposing public summary metadata.
  const toSafeBill = ({ customerNameKey: _k, customerNameRaw: _r, normPhone: _p, ...safe }) => ({
    ...safe,
    customerLinked: safe.matchStatus === "auto_phone",
    loyaltyEligible: isBillLoyaltyEligible(safe),
  });

  return {
    totalBills: parsedBills.length,
    uniqueValidPhones: byPhone.size,
    autoPhonePhones: autoPhoneBillsByPhone.size,
    autoPhoneBillsCount,
    ambiguousPhonesCount: ambiguousGroups.length,
    ambiguousBillsCount,
    highFrequencyExcludedPhonesCount,
    highFrequencyExcludedBillsCount,
    walkInBillsCount: walkInBills.length,
    highFrequencyPhonesCount: highFrequencyGroups.length,
    highFrequencyReview: highFrequencyGroups.sort((a, b) => b.billCount - a.billCount),
    ambiguousReviewQueue: ambiguousGroups.sort((a, b) => b.billCount - a.billCount),
    autoPhoneBillsByPhone,
    walkInBills: walkInBills.map(toSafeBill),
    billsByNo: new Map(parsedBills.map((b) => [b.billNo, toSafeBill(b)])),
    adminBillsByNo,
    adminProfilesByKey,
  };
}

let cacheData = null;
let cacheAt = 0;
let inFlight = null;

export function clearSigmaCustomerCache() {
  cacheData = null;
  cacheAt = 0;
  inFlight = null;
}

export async function loadSigmaCustomerIndex({
  query = readCustomerQuery,
  freshMs = 60_000,
  staleMs = 5 * 60_000,
  force = false,
} = {}) {
  const age = cacheData ? Date.now() - cacheAt : Infinity;
  if (!force && cacheData && age < freshMs) return cacheData;

  const refresh = () => {
    if (!force && inFlight) return inFlight;
    const pending = query(SIGMA_CUSTOMER_BILLS_SQL)
      .then((rows) => {
        const indexed = classifySigmaCustomerBills(rows || []);
        cacheData = indexed;
        cacheAt = Date.now();
        return indexed;
      })
      .finally(() => {
        if (inFlight === pending) inFlight = null;
      });
    inFlight = pending;
    return pending;
  };

  // Serve stale cached index immediately while refreshing silently in the background (avoids blocking clicks).
  if (!force && cacheData && age < staleMs) {
    refresh().catch(() => {});
    return cacheData;
  }

  return refresh();
}

/**
 * Pure helper: summarizes unambiguous (auto_phone, non-high-frequency) Sigma bills from an already-loaded index.
 * Deduplicates by billNo when a customer has multiple verified phone numbers.
 */
export function summarizeUnambiguousBillsForPhones(index, phones = []) {
  const empty = { billsCount: 0, spent: 0, firstBillAt: null, lastBillAt: null, bills: [] };
  if (!index?.autoPhoneBillsByPhone) return empty;
  const normalized = [...new Set(phones.map(normalizeIndianPhone).filter(Boolean))];
  if (!normalized.length) return empty;

  const seen = new Set();
  const matched = [];
  let spent = 0;
  let firstMs = Infinity;
  let lastMs = -Infinity;

  for (const phone of normalized) {
    const bills = index.autoPhoneBillsByPhone.get(phone) || [];
    for (const bill of bills) {
      if (seen.has(bill.billNo)) continue;
      if (!isBillLoyaltyEligible(bill)) continue;
      seen.add(bill.billNo);
      const { customerNameKey: _k, customerNameRaw: _r, normPhone: _p, ...safe } = bill;
      matched.push({ ...safe, customerLinked: true, loyaltyEligible: true });
      spent = round2(spent + Number(bill.netInvoiced ?? bill.amount ?? 0));
      if (bill.date) {
        const ms = new Date(bill.date).getTime();
        if (Number.isFinite(ms)) {
          if (ms < firstMs) firstMs = ms;
          if (ms > lastMs) lastMs = ms;
        }
      }
    }
  }

  matched.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
  return {
    billsCount: matched.length,
    spent,
    firstBillAt: Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : null,
    lastBillAt: Number.isFinite(lastMs) ? new Date(lastMs).toISOString() : null,
    bills: matched,
  };
}

/**
 * Returns unambiguous (auto_phone, < 10 bills) Sigma offline bills matching any of the customer's verified phones.
 * Shared/ambiguous phones, high-frequency phones (>= 10 bills), and dummy/invalid values are NEVER auto-linked.
 */
export async function getUnambiguousBillsForPhones(phones = [], options = {}) {
  const normalized = [...new Set(phones.map(normalizeIndianPhone).filter(Boolean))];
  if (!normalized.length) return [];
  const index = await loadSigmaCustomerIndex(options);
  return summarizeUnambiguousBillsForPhones(index, normalized).bills;
}

/**
 * Internal server-side helper for Customer search by offline bill number (e.g. SIB-965).
 * Returns normalized phones ONLY for matching auto_phone (< 10 bills) bills.
 * Ambiguous, high-frequency (>= 10 bills), and walk-in bills NEVER resolve to a customer phone.
 */
export function findUnambiguousPhonesByBillSearchFromIndex(index, search = "", { limit = 100 } = {}) {
  const needle = String(search || "").trim().toUpperCase();
  if (!needle || needle.length < 2 || !index?.autoPhoneBillsByPhone) return [];
  const matchedPhones = new Set();
  for (const [normPhone, bills] of index.autoPhoneBillsByPhone.entries()) {
    for (const bill of bills) {
      if (!isBillLoyaltyEligible(bill)) continue;
      if (String(bill.billNo || "").toUpperCase().includes(needle)) {
        matchedPhones.add(normPhone);
        break;
      }
    }
    if (matchedPhones.size >= limit) break;
  }
  return [...matchedPhones];
}

export async function findUnambiguousPhonesByBillSearch(search = "", options = {}) {
  const needle = String(search || "").trim();
  if (needle.length < 2) return [];
  const index = await loadSigmaCustomerIndex(options);
  return findUnambiguousPhonesByBillSearchFromIndex(index, needle, { limit: options.limit ?? 100 });
}

/** Masked directory counts & review queue (zero raw phone numbers or names exposed). */
export async function getSigmaCustomerDirectorySummary(options = {}) {
  const index = await loadSigmaCustomerIndex(options);
  return {
    source: "AD_STYLES2026 (adstyle_customer_ro, read-only)",
    totalBills: index.totalBills,
    uniqueValidPhones: index.uniqueValidPhones,
    autoPhone: {
      uniquePhones: index.autoPhonePhones,
      bills: index.autoPhoneBillsCount,
    },
    ambiguous: {
      uniquePhones: index.ambiguousPhonesCount,
      bills: index.ambiguousBillsCount,
      reviewQueue: index.ambiguousReviewQueue,
    },
    highFrequencyExcluded: {
      threshold: HIGH_FREQUENCY_BILL_LIMIT,
      uniquePhones: index.highFrequencyExcludedPhonesCount,
      bills: index.highFrequencyExcludedBillsCount,
    },
    walkIn: {
      bills: index.walkInBillsCount,
      label: "Unknown / Walk-in Customer",
    },
    highFrequencyReview: index.highFrequencyReview,
  };
}

/** Admin-only lookup of approved Sigma customer info for one exact bill (never exposed unauthenticated). */
export async function getAdminCustomerForBill(billNo, options = {}) {
  const exact = String(billNo || "").trim();
  if (!exact) return null;
  const index = await loadSigmaCustomerIndex(options);
  return index.adminBillsByNo?.get(exact) || null;
}

/** Admin-only paginated search over approved Sigma Remarks1/Remarks2/VNo profiles. */
export async function searchSigmaCustomerProfiles(
  { search = "", sort = "recent", filter = "all", page = 1, limit = 15 } = {},
  options = {},
) {
  const index = await loadSigmaCustomerIndex(options);
  const needle = String(search || "").trim().toLowerCase();
  const normSearchPhone = normalizeIndianPhone(search);
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 15), 1), 100);
  const safePage = Math.max(Math.trunc(Number(page) || 1), 1);

  let rows = [...(index.adminProfilesByKey?.values() || [])];
  if (filter === "regular") rows = rows.filter((p) => p.matchStatus === "auto_phone" && p.totalBills >= 2);
  else if (filter === "review") rows = rows.filter((p) => p.matchStatus !== "auto_phone");
  else if (filter === "auto") rows = rows.filter((p) => p.matchStatus === "auto_phone");

  if (needle) {
    rows = rows.filter((p) => {
      if (String(p.name || "").toLowerCase().includes(needle)) return true;
      if (normSearchPhone && p.phone === normSearchPhone) return true;
      if (String(p.phone || "").includes(needle.replace(/\D/g, "")) && needle.replace(/\D/g, "").length >= 4) return true;
      if (p.billNos.some((no) => String(no || "").toLowerCase().includes(needle))) return true;
      return false;
    });
  }

  rows.sort((a, b) => {
    if (sort === "spent-desc") return b.totalSpent - a.totalSpent || b.totalBills - a.totalBills;
    if (sort === "bills-desc") return b.totalBills - a.totalBills || b.totalSpent - a.totalSpent;
    if (sort === "name") return String(a.name).localeCompare(String(b.name));
    return new Date(b.lastBillAt || 0).getTime() - new Date(a.lastBillAt || 0).getTime();
  });

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / safeLimit));
  const clampedPage = Math.min(safePage, pages);
  const start = (clampedPage - 1) * safeLimit;
  const items = rows.slice(start, start + safeLimit).map((p) => ({
    key: p.key,
    name: p.name,
    phone: p.phone,
    phoneMasked: p.phoneMasked,
    customerCode: null,
    address: null,
    customerType: p.customerType,
    matchStatus: p.matchStatus,
    loyaltyEligible: p.loyaltyEligible,
    totalBills: p.totalBills,
    totalSpent: p.totalSpent,
    totalDiscounts: p.totalDiscounts,
    firstBillAt: p.firstBillAt,
    lastBillAt: p.lastBillAt,
    latestBillNo: p.billNos[0] || "",
  }));

  return {
    items,
    total,
    page: clampedPage,
    limit: safeLimit,
    pages,
    totalBillsIndexed: index.totalBills,
    walkInBillsCount: index.walkInBillsCount,
    source: "AD_STYLES2026 (adstyle_customer_ro, read-only)",
    missingApprovedFields: [...MISSING_APPROVED_FIELDS],
  };
}

/** Admin-only full Sigma customer profile with paginated chronological bills. */
export async function getSigmaCustomerProfile(
  profileKey,
  { page = 1, limit = 15 } = {},
  options = {},
) {
  const key = String(profileKey || "").trim();
  if (!/^sc-[a-f0-9]{16}$/i.test(key)) return null;
  const index = await loadSigmaCustomerIndex(options);
  const profile = index.adminProfilesByKey?.get(key.toLowerCase());
  if (!profile) return null;

  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 15), 1), 100);
  const safePage = Math.max(Math.trunc(Number(page) || 1), 1);
  const total = profile.bills.length;
  const pages = Math.max(1, Math.ceil(total / safeLimit));
  const clampedPage = Math.min(safePage, pages);
  const start = (clampedPage - 1) * safeLimit;

  return {
    customer: {
      key: profile.key,
      name: profile.name,
      phone: profile.phone,
      phoneMasked: profile.phoneMasked,
      customerCode: null,
      address: null,
      customerType: profile.customerType,
      matchStatus: profile.matchStatus,
      loyaltyEligible: profile.loyaltyEligible,
      source: profile.source,
      missingApprovedFields: profile.missingApprovedFields,
    },
    summary: {
      totalBills: profile.totalBills,
      totalSpent: profile.totalSpent,
      totalDiscounts: profile.totalDiscounts,
      averageBillValue: profile.totalBills ? round2(profile.totalSpent / profile.totalBills) : 0,
      firstBillAt: profile.firstBillAt,
      lastBillAt: profile.lastBillAt,
      distinctPurchaseDatesCount: profile.purchaseDates.length,
      purchaseDates: profile.purchaseDates,
      discountedBillsCount: profile.discountHistory.length,
    },
    discountHistory: profile.discountHistory.slice(0, 50),
    bills: {
      items: profile.bills.slice(start, start + safeLimit),
      total,
      page: clampedPage,
      limit: safeLimit,
      pages,
    },
  };
}

export { n as toNumber };
