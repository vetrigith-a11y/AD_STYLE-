const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inrPrecise = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("en-IN");
const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const money = (value) => inr.format(Number(value) || 0);
export const moneyExact = (value) => inrPrecise.format(Number(value) || 0);
export const num = (value) => number.format(Number(value) || 0);
export const compact = (value) => compactNumber.format(Number(value) || 0);
/** ₹ in Indian short units: 950 → ₹950, 14,000 → ₹14k, 2,50,000 → ₹2.5L, 1,20,00,000 → ₹1.2Cr. */
export const compactMoney = (value) => {
  const n = Number(value) || 0;
  const trim = (x) => String(Math.round(x * 10) / 10);
  if (Math.abs(n) >= 1e7) return `₹${trim(n / 1e7)}Cr`;
  if (Math.abs(n) >= 1e5) return `₹${trim(n / 1e5)}L`;
  if (Math.abs(n) >= 1e3) return `₹${trim(n / 1e3)}k`;
  return `₹${Math.round(n)}`;
};

export const date = (value) => (value ? new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
export const dateTime = (value) => (value ? new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
export const isoDay = (value) => (value ? new Date(value).toISOString().slice(0, 10) : "");

/** yyyy-mm-dd for an <input type="date"> in local time. */
export const localDay = (value = new Date()) => {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function timeAgo(value) {
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [unit, size] of units) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "";
}

export const greeting = (hour = new Date().getHours()) => (hour < 12 ? "Good Morning" : hour < 17 ? "Good Afternoon" : "Good Evening");

export const titleCase = (value) => String(value || "").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const PAYMENT_METHOD_LABELS = { cod: "Cash on delivery", upi: "UPI", card: "Card", netbanking: "Net banking", wallet: "Wallet", razorpay: "Razorpay (Online)" };
