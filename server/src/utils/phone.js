/**
 * Strict Indian mobile number normalizer for conservative Customer 360 matching.
 * Returns a 10-digit canonical mobile string (starting 6–9) or "" if invalid / dummy / ambiguous.
 */
const DUMMY_PHONES = new Set([
  "0000000000",
  "1111111111",
  "2222222222",
  "3333333333",
  "4444444444",
  "5555555555",
  "6666666666",
  "7777777777",
  "8888888888",
  "9999999999",
  "1234567890",
  "9876543210",
]);

export function normalizeIndianPhone(value) {
  const digits = String(value ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  let core = digits;
  if (core.length === 12 && core.startsWith("91")) core = core.slice(2);
  else if (core.length === 11 && core.startsWith("0")) core = core.slice(1);
  if (core.length !== 10) return "";
  if (!/^[6-9]\d{9}$/.test(core)) return "";
  if (DUMMY_PHONES.has(core)) return "";
  return core;
}

/** Masks a phone number for safe logs/reports: 98XXXXXX10. */
export function maskPhone(value) {
  const norm = normalizeIndianPhone(value);
  if (!norm) return "";
  return `${norm.slice(0, 2)}XXXXXX${norm.slice(8)}`;
}
