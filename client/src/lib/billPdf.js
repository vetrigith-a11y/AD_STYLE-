import { AD_STYLES_PATH } from "./adStylesPath.js";

/**
 * AD Styles branded pure-JS PDF 1.4 bill generator matching the live OfflineInvoice design 1:1:
 * - Renders the official AD Styles vector SVG wordmark natively as crisp PDF vector paths.
 * - Rounded cards, obsidian header banner, signature crimson -> orange stripe, rounded white bill pill.
 * - Displays REAL Sigma GST / CGST / SGST / IGST / HSN / Taxable Value breakup verbatim when present.
 * - Falls back honestly to "GST included in price; detailed tax breakup unavailable" when absent.
 */

const PAGE_W = 595.28; // A4 pt
const PAGE_H = 841.89;
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;

const PLACEHOLDER_NAMES = new Set(["na", "n/a", "-", "--", "nil", "none", "null", "walkin", "walk in", "walk-in"]);

export function cleanCustomerName(raw, fallback = "Walk-in Customer") {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  if (PLACEHOLDER_NAMES.has(s.toLowerCase())) return fallback;
  return s;
}

function pdfEscape(input) {
  return String(input ?? "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function measureText(str, size, font = "F1") {
  const text = String(str ?? "");
  if (font === "F3") return text.length * size * 0.6;
  const boldFactor = font === "F2" ? 1.07 : 1.0;
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ("ilIj!|.,:; '`".includes(ch)) units += 0.27;
    else if ("frt()-/[]{}".includes(ch)) units += 0.34;
    else if ("mwMW@%".includes(ch)) units += 0.86;
    else if (ch >= "A" && ch <= "Z") units += 0.68;
    else if (ch >= "0" && ch <= "9") units += 0.56;
    else units += 0.52;
  }
  return units * size * boldFactor;
}

function fmtRs(value) {
  const n = Number(value || 0);
  const abs = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "-" : ""}Rs. ${abs}`;
}

function fmtPct(value) {
  const n = Number(value || 0);
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

function fmtDate(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).replace(/[^\x20-\x7E]/g, " ");
}

function truncateText(text, maxChars) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 3))}...`;
}

function wrapLines(text, maxChars, maxLines = 2) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const out = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) cur = next;
    else {
      if (cur) out.push(cur);
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 2)}..` : w;
      if (out.length >= maxLines - 1) break;
    }
  }
  if (cur && out.length < maxLines) out.push(cur);
  return out;
}

/** Converts an SVG path using M/L/C/Z commands into crisp PDF vector operators (even-odd fill). */
let cachedLogoPdfOps = null;
function getLogoPdfOps() {
  if (cachedLogoPdfOps !== null) return cachedLogoPdfOps;
  const tokens = AD_STYLES_PATH.match(/[MLCZmlcz]|-?\d*\.?\d+/g) || [];
  const out = [];
  let cmd = "";
  let i = 0;
  const num = () => Number(tokens[i++]).toFixed(2);
  while (i < tokens.length) {
    if (/^[MLCZmlcz]$/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === "M") {
      out.push(`${num()} ${num()} m`);
      cmd = "L";
    } else if (cmd === "L") {
      out.push(`${num()} ${num()} l`);
    } else if (cmd === "C") {
      out.push(`${num()} ${num()} ${num()} ${num()} ${num()} ${num()} c`);
    } else if (cmd === "Z" || cmd === "z") {
      out.push("h");
      cmd = "";
    } else {
      i += 1;
    }
  }
  cachedLogoPdfOps = out.join(" ");
  return cachedLogoPdfOps;
}

/** Builds a PDF rounded rectangle path (`mode`: 'f' fill, 'S' stroke, 'B' fill+stroke). */
function roundRectPath(x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  const k = rad * 0.5522847498;
  return [
    `${(x + rad).toFixed(2)} ${y.toFixed(2)} m`,
    `${(x + w - rad).toFixed(2)} ${y.toFixed(2)} l`,
    `${(x + w - rad + k).toFixed(2)} ${y.toFixed(2)} ${(x + w).toFixed(2)} ${(y + rad - k).toFixed(2)} ${(x + w).toFixed(2)} ${(y + rad).toFixed(2)} c`,
    `${(x + w).toFixed(2)} ${(y + h - rad).toFixed(2)} l`,
    `${(x + w).toFixed(2)} ${(y + h - rad + k).toFixed(2)} ${(x + w - rad + k).toFixed(2)} ${(y + h).toFixed(2)} ${(x + w - rad).toFixed(2)} ${(y + h).toFixed(2)} c`,
    `${(x + rad).toFixed(2)} ${(y + h).toFixed(2)} l`,
    `${(x + rad - k).toFixed(2)} ${(y + h).toFixed(2)} ${x.toFixed(2)} ${(y + h - rad + k).toFixed(2)} ${x.toFixed(2)} ${(y + h - rad).toFixed(2)} c`,
    `${x.toFixed(2)} ${(y + rad).toFixed(2)} l`,
    `${x.toFixed(2)} ${(y + rad - k).toFixed(2)} ${(x + rad - k).toFixed(2)} ${y.toFixed(2)} ${(x + rad).toFixed(2)} ${y.toFixed(2)} c`,
    "h",
  ].join(" ");
}

export function buildBillPdfBytes(bill, store = null) {
  const isOffline = bill?.channel === "offline";
  const refNo = String((isOffline ? bill?.billNo : bill?.orderNumber) || "BILL");
  const dateText = fmtDate(isOffline ? bill?.date : bill?.createdAt);
  const items = Array.isArray(bill?.items) ? bill.items : [];
  const subtotal = Number(bill?.subtotal || 0);
  const disc1 = isOffline ? Number(bill?.discounts?.discount1 || 0) : 0;
  const disc2 = isOffline ? Number(bill?.discounts?.discount2 || 0) : 0;
  const pointsDisc = isOffline ? Number(bill?.discounts?.pointsDiscount || 0) : 0;
  const lineDiscTotal = isOffline ? Number(bill?.discounts?.lineLevelIncGst || 0) : 0;
  const billDiscTotal = isOffline ? Number(bill?.discounts?.billLevelTotal ?? (disc1 + disc2 + pointsDisc)) : Number(bill?.discount || 0);
  const discountTotal = isOffline ? Number(bill?.discounts?.total || 0) : Number(bill?.discount || 0);
  const originalAmount = isOffline && lineDiscTotal > 0
    ? Number(bill?.discounts?.originalMrpSubtotal || (subtotal + lineDiscTotal))
    : subtotal;
  const discountPercent = originalAmount > 0 && discountTotal > 0
    ? Number(bill?.discountPercent || Math.round((discountTotal / originalAmount) * 10000) / 100)
    : 0;
  const returnsAmt = isOffline ? Number(bill?.returns || 0) : 0;
  const otherCharges = isOffline ? Number(bill?.otherCharges || 0) : 0;
  const roundedOff = isOffline ? Number(bill?.roundedOff || 0) : 0;
  const shippingFee = isOffline ? 0 : Number(bill?.shippingFee || 0);
  const grandTotal = isOffline ? Number(bill?.netInvoiced ?? bill?.total ?? 0) : Number(bill?.total || 0);
  const invoiceAmt = isOffline ? Number(bill?.invoiceAmount ?? grandTotal) : grandTotal;
  const roundingDelta = isOffline ? Number(bill?.roundingDelta || 0) : 0;

  const gst = isOffline && bill?.gst?.available ? bill.gst : null;
  const gstSlabs = Array.isArray(gst?.slabs) ? gst.slabs : [];

  const storeName = String(store?.storeName || "AD STYLE").toUpperCase();
  const storeTagline = String(store?.tagline || "Men's Wear & Footwear");
  const storeGstin = String(store?.gstin || "").trim();
  const storeContact = [store?.phone, store?.email].filter(Boolean).join("  |  ");
  const storeAddress = String(store?.address || "").replace(/\s+/g, " ").trim();

  const rawCustName = isOffline
    ? (bill?.customer?.name || bill?.customerLabel || "Walk-in Customer")
    : (bill?.customerSnapshot?.name || "Customer");
  const customerName = cleanCustomerName(rawCustName, isOffline ? "Walk-in Customer" : "Customer");
  const customerPhone = isOffline ? (bill?.customer?.phone || "") : (bill?.customerSnapshot?.phone || "");
  const customerType = isOffline
    ? (bill?.customer?.customerType || (bill?.customer?.linked ? "Shop Customer" : "Walk-in Customer"))
    : "Online Customer";
  const customerCode = isOffline ? (bill?.customer?.customerCode || "") : "";
  const paymentMethods = isOffline
    ? (bill?.payments?.methods || [])
    : (bill?.payment?.method ? [{ label: String(bill.payment.method).toUpperCase(), amount: grandTotal }] : []);
  const paymentSummary = paymentMethods.length
    ? paymentMethods.map((m) => (paymentMethods.length > 1 ? `${m.label}: ${fmtRs(m.amount)}` : `${m.label} (${fmtRs(m.amount)})`)).join(", ")
    : "Not recorded";

  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;

  const pushPage = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };

  const text = (str, x, posY, { font = "F1", size = 9, color = [0.09, 0.08, 0.07] } = {}) => {
    const [r, g, b] = color;
    ops.push(`${r} ${g} ${b} rg BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${posY.toFixed(2)} Tm (${pdfEscape(str)}) Tj ET`);
  };
  const textRight = (str, rightX, posY, opts = {}) => {
    const w = measureText(str, opts.size || 9, opts.font || "F1");
    text(str, Math.max(MARGIN, rightX - w), posY, opts);
  };
  const line = (x1, y1, x2, y2, [r, g, b] = [0.89, 0.86, 0.83], width = 0.6) => {
    ops.push(`${width} w ${r} ${g} ${b} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };
  const roundFill = (x, posY, w, h, r, [cr, cg, cb]) => {
    ops.push(`${cr} ${cg} ${cb} rg ${roundRectPath(x, posY, w, h, r)} f`);
  };
  const roundStroke = (x, posY, w, h, r, [cr, cg, cb], width = 0.65) => {
    ops.push(`${width} w ${cr} ${cg} ${cb} RG ${roundRectPath(x, posY, w, h, r)} S`);
  };
  const rectFill = (x, posY, w, h, r, g, b) => {
    ops.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${posY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };

  const ensureSpace = (needed) => {
    if (y - needed < MARGIN + 36) {
      pushPage();
      rectFill(MARGIN, y - 4, CONTENT_W, 3, 0.89, 0.23, 0.21);
      text(`${storeName}  -  ${refNo} (continued)`, MARGIN, y - 18, { font: "F2", size: 9.5, color: [0.22, 0.2, 0.18] });
      y -= 28;
      line(MARGIN, y, PAGE_W - MARGIN, y, [0.86, 0.83, 0.8], 0.6);
      y -= 14;
    }
  };

  // === OFFICIAL AD STYLES OBSIDIAN HEADER BANNER (matches OfflineInvoice.jsx 1:1) ===
  const hdrH = storeAddress || storeContact ? 92 : 76;
  const hdrY = y - hdrH;
  roundFill(MARGIN, hdrY, CONTENT_W, hdrH, 12, [0.075, 0.068, 0.06]);
  // Signature crimson -> fiery orange storefront stripe along bottom
  rectFill(MARGIN + 2, hdrY, (CONTENT_W - 4) * 0.45, 3.5, 0.89, 0.23, 0.21);
  rectFill(MARGIN + 2 + (CONTENT_W - 4) * 0.45, hdrY, (CONTENT_W - 4) * 0.35, 3.5, 1.0, 0.4, 0.08);
  rectFill(MARGIN + 2 + (CONTENT_W - 4) * 0.8, hdrY, (CONTENT_W - 4) * 0.2, 3.5, 1.0, 0.54, 0.16);

  // Frosted-glass badge with official AD Styles vector logo
  const badgeX = MARGIN + 18;
  const badgeW = 108;
  const badgeH = 40;
  const badgeY = y - 18 - badgeH;
  roundFill(badgeX, badgeY, badgeW, badgeH, 10, [0.15, 0.14, 0.13]);
  roundStroke(badgeX, badgeY, badgeW, badgeH, 10, [0.28, 0.26, 0.24], 0.8);
  // Transform SVG viewBox (0 -4 654 192) inside badge with Y flipped
  const logoScale = 0.14;
  const logoDrawW = 654 * logoScale;
  const logoDrawH = 192 * logoScale;
  const logoTx = badgeX + (badgeW - logoDrawW) / 2;
  const logoTy = badgeY + (badgeH + logoDrawH) / 2 - 1.2;
  ops.push(`q ${logoScale.toFixed(4)} 0 0 ${(-logoScale).toFixed(4)} ${logoTx.toFixed(2)} ${logoTy.toFixed(2)} cm 0.86 0.22 0.20 rg ${getLogoPdfOps()} f* Q`);

  // Wordmark + tagline beside the official logo badge
  const wordX = badgeX + badgeW + 14;
  text(storeName, wordX, y - 36, { font: "F2", size: 17, color: [1, 1, 1] });
  text(truncateText(storeTagline, 40), wordX, y - 50, { font: "F1", size: 8.5, color: [0.84, 0.81, 0.78] });
  if (storeAddress) text(truncateText(storeAddress, 62), badgeX, y - 70, { font: "F1", size: 7.4, color: [0.7, 0.67, 0.64] });
  if (storeContact) text(truncateText(storeContact, 62), badgeX, y - (storeAddress ? 81 : 70), { font: "F1", size: 7.4, color: [0.78, 0.75, 0.72] });

  // Rounded white SHOP BILL pill on the right
  const pillW = 112;
  const pillH = 42;
  const pillX = PAGE_W - MARGIN - pillW - 18;
  const pillY = y - 17 - pillH;
  roundFill(pillX, pillY, pillW, pillH, 9, [1, 1, 1]);
  rectFill(pillX + 1, pillY + 6, 3.5, pillH - 12, 1.0, 0.4, 0.08);
  textRight(isOffline ? "SHOP BILL" : "TAX INVOICE", pillX + pillW - 12, pillY + 26, { font: "F2", size: 8.5, color: [0.86, 0.22, 0.2] });
  textRight(refNo, pillX + pillW - 12, pillY + 11, { font: "F3", size: 10.5, color: [0.08, 0.07, 0.06] });
  if (storeGstin) textRight(`GSTIN: ${storeGstin}`, PAGE_W - MARGIN - 18, hdrY + 10, { font: "F2", size: 7.2, color: [0.92, 0.89, 0.85] });

  y = hdrY - 14;

  // === META BAR ===
  text("Bill No.: ", MARGIN, y, { font: "F2", size: 8.8, color: [0.1, 0.09, 0.08] });
  text(refNo, MARGIN + measureText("Bill No.: ", 8.8, "F2"), y, { font: "F3", size: 8.8, color: [0.1, 0.09, 0.08] });
  text(`Date: ${dateText}`, MARGIN + 128, y, { font: "F1", size: 8.5, color: [0.28, 0.25, 0.22] });
  const chipText = `${isOffline ? (bill?.billType || "Cash Bill") : "Online Order"}  |  ${isOffline ? "Physical Store" : "Website"}`;
  const chipW = measureText(chipText, 7.6, "F2") + 16;
  roundFill(PAGE_W - MARGIN - chipW, y - 4, chipW, 15, 7.5, [1.0, 0.945, 0.918]);
  text(chipText, PAGE_W - MARGIN - chipW + 8, y + 0.5, { font: "F2", size: 7.6, color: [0.76, 0.25, 0.05] });
  y -= 14;
  line(MARGIN, y, PAGE_W - MARGIN, y, [0.9, 0.88, 0.85], 0.7);
  y -= 14;

  // === ROUNDED CUSTOMER & PAYMENT CARDS ===
  const gap = 12;
  const halfW = (CONTENT_W - gap) / 2;
  const cardH = 62;
  roundFill(MARGIN, y - cardH, halfW, cardH, 9, [0.98, 0.974, 0.968]);
  roundStroke(MARGIN, y - cardH, halfW, cardH, 9, [0.9, 0.88, 0.85], 0.65);
  text("CUSTOMER DETAILS", MARGIN + 12, y - 14, { font: "F2", size: 7, color: [0.48, 0.44, 0.4] });
  text(truncateText(customerName, 34), MARGIN + 12, y - 29, { font: "F2", size: 11, color: [0.08, 0.07, 0.06] });
  text(`Type: ${customerType}`, MARGIN + 12, y - 42, { font: "F1", size: 7.8, color: [0.34, 0.31, 0.28] });
  text(
    customerPhone ? `Mobile: ${customerPhone}${customerCode ? `  |  Code: ${customerCode}` : ""}` : "Mobile: Not recorded",
    MARGIN + 12,
    y - 53,
    { font: "F1", size: 7.8, color: [0.34, 0.31, 0.28] },
  );

  const rCardX = MARGIN + halfW + gap;
  roundFill(rCardX, y - cardH, halfW, cardH, 9, [0.98, 0.974, 0.968]);
  roundStroke(rCardX, y - cardH, halfW, cardH, 9, [0.9, 0.88, 0.85], 0.65);
  text("PAYMENT & TAX INFO", rCardX + 12, y - 14, { font: "F2", size: 7, color: [0.48, 0.44, 0.4] });
  text(truncateText(paymentSummary, 38), rCardX + 12, y - 29, { font: "F2", size: 9.6, color: [0.08, 0.07, 0.06] });
  text(
    storeGstin ? `Store GSTIN: ${storeGstin}` : "Store GSTIN: Configure in Admin -> Settings",
    rCardX + 12,
    y - 42,
    { font: "F1", size: 7.6, color: [0.34, 0.31, 0.28] },
  );
  text(
    gst
      ? `Tax Type: ${gst.taxType}  |  Total GST: ${fmtRs(gst.gstAmount)}`
      : (isOffline ? "GST included in price; detailed tax breakup unavailable" : `Payment status: ${String(bill?.payment?.status || "paid").toUpperCase()}`),
    rCardX + 12,
    y - 53,
    { font: gst ? "F2" : "F1", size: gst ? 7.6 : 6.9, color: gst ? [0.1, 0.42, 0.2] : [0.46, 0.43, 0.4] },
  );

  y -= cardH + 15;

  // === ROUNDED DARK ITEMIZED TABLE ===
  const col = {
    idx: MARGIN + 9,
    product: MARGIN + 26,
    code: MARGIN + 258,
    taxR: MARGIN + 356,
    qtyR: MARGIN + 390,
    rateR: MARGIN + 452,
    totalR: PAGE_W - MARGIN - 10,
  };
  roundFill(MARGIN, y - 22, CONTENT_W, 24, 7, [0.105, 0.095, 0.088]);
  text("#", col.idx, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  text("PRODUCT DESCRIPTION", col.product, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  text("CODE / HSN", col.code, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  textRight("GST", col.taxR, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  textRight("QTY", col.qtyR, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  textRight("RATE", col.rateR, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  textRight("TOTAL", col.totalR, y - 13.5, { font: "F2", size: 7.4, color: [1, 1, 1] });
  y -= 30;

  if (!items.length) {
    text("No line items recorded on this bill.", MARGIN + 12, y - 4, { font: "F1", size: 9, color: [0.45, 0.42, 0.39] });
    y -= 24;
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const isReturn = item.type === "return";
      const attr = [
        item.size ? `Size ${item.size}` : "",
        item.colour || item.colorName || "",
        !isReturn && item.discount && Math.abs(item.discount.amountIncGst || 0) > 0
          ? `${Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0) > 0 ? `${fmtPct(Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0))} OFF ` : "Disc "}-${fmtRs(Math.abs(item.discount.amountIncGst))}`
          : "",
      ].filter(Boolean).join(" / ");
      const lines = wrapLines(`${item.name || "Item"}${isReturn ? " [RETURN]" : ""}`, 37, 2);
      const hsn = item.hsnCode || item.tax?.hsnCode || "";
      const rowH = Math.max(26, lines.length * 10.5 + (attr ? 9.5 : 4) + 6);
      ensureSpace(rowH + 6);

      if (i % 2 === 1) rectFill(MARGIN, y - rowH + 10, CONTENT_W, rowH, 0.982, 0.976, 0.97);
      text(String(item.lineNo || i + 1), col.idx, y, { font: "F1", size: 8.4, color: [0.42, 0.39, 0.36] });
      lines.forEach((ln, li) => {
        text(ln, col.product, y - li * 10.5, { font: li === 0 ? "F2" : "F1", size: 8.3, color: isReturn ? [0.75, 0.15, 0.15] : [0.09, 0.08, 0.07] });
      });
      if (attr) text(truncateText(attr, 38), col.product, y - lines.length * 10.5, { font: "F1", size: 7.2, color: [0.48, 0.45, 0.42] });

      text(truncateText(item.sku || item.productId || "-", 14), col.code, y, { font: "F3", size: 7.6, color: [0.32, 0.29, 0.26] });
      if (hsn) text(`HSN ${hsn}`, col.code, y - 9.5, { font: "F1", size: 6.7, color: [0.5, 0.47, 0.44] });

      if (item.tax?.gstPercent > 0) {
        textRight(fmtPct(item.tax.gstPercent), col.taxR, y, { font: "F2", size: 7.6, color: [0.12, 0.42, 0.22] });
        if (item.tax.taxableValue !== 0) {
          textRight(fmtRs(item.tax.gstAmount), col.taxR, y - 9.5, { font: "F1", size: 6.5, color: [0.48, 0.45, 0.42] });
        }
      } else {
        textRight("-", col.taxR, y, { font: "F1", size: 7.8, color: [0.55, 0.52, 0.49] });
      }
      textRight(String(Number(item.quantity || 0)), col.qtyR, y, { font: "F1", size: 8.3, color: [0.12, 0.1, 0.09] });
      textRight(fmtRs(item.unitPrice), col.rateR, y, { font: "F1", size: 8.1, color: [0.28, 0.25, 0.22] });
      textRight(fmtRs(item.lineTotal), col.totalR, y, { font: "F2", size: 8.5, color: isReturn ? [0.75, 0.15, 0.15] : [0.08, 0.07, 0.06] });

      y -= rowH;
      line(MARGIN, y + 10, PAGE_W - MARGIN, y + 10, [0.91, 0.89, 0.86], 0.45);
    }
  }

  // === BOTTOM SUMMARY: DISCOUNT + REAL GST SLAB BREAKUP (LEFT) + GRAND TOTAL BOX (RIGHT) ===
  y -= 10;
  const slabRows = gstSlabs.length;
  const blockH = Math.max(138, 108 + slabRows * 13 + (gst?.returnGstAmount ? 12 : 0));
  ensureSpace(blockH + 28);

  const leftBoxW = CONTENT_W * 0.54;
  const rightBoxW = CONTENT_W - leftBoxW - 14;
  const sumBoxX = MARGIN + leftBoxW + 14;

  // Left card: Discount Summary + GST Rate-Slab Breakup
  roundFill(MARGIN, y - blockH, leftBoxW, blockH, 9, [0.98, 0.974, 0.968]);
  roundStroke(MARGIN, y - blockH, leftBoxW, blockH, 9, [0.9, 0.88, 0.85], 0.65);

  let ly = y - 14;
  text("DISCOUNT SUMMARY", MARGIN + 11, ly, { font: "F2", size: 7.2, color: [0.86, 0.22, 0.2] });
  ly -= 12.5;
  if (discountTotal > 0) {
    text(`Original Amount: ${fmtRs(originalAmount)}`, MARGIN + 11, ly, { font: "F1", size: 7.6, color: [0.28, 0.25, 0.22] });
    ly -= 10.5;
    const discParts = [];
    if (lineDiscTotal > 0) discParts.push(`Item Disc: ${fmtRs(lineDiscTotal)}`);
    if (disc1 > 0) discParts.push(`Bill Disc 1: ${fmtRs(disc1)}`);
    if (disc2 > 0) discParts.push(`Bill Disc 2: ${fmtRs(disc2)}`);
    if (pointsDisc > 0) discParts.push(`Points: ${fmtRs(pointsDisc)}`);
    if (discParts.length) {
      text(truncateText(discParts.join("  |  "), 48), MARGIN + 11, ly, { font: "F1", size: 7.1, color: [0.42, 0.39, 0.36] });
      ly -= 12;
    }
    roundFill(MARGIN + 11, ly - 5, leftBoxW - 22, 15, 4, [0.9, 0.97, 0.92]);
    text(`YOU SAVED ${fmtRs(discountTotal)} (${discountPercent.toFixed(2)}% OFF)`, MARGIN + 16, ly - 0.5, { font: "F2", size: 7.4, color: [0.09, 0.48, 0.22] });
    ly -= 14;
  } else {
    text("Discount Applied: Rs. 0.00 (0.00%) - no discount recorded.", MARGIN + 11, ly, { font: "F1", size: 7.5, color: [0.38, 0.35, 0.32] });
    ly -= 12;
  }

  line(MARGIN + 11, ly, MARGIN + leftBoxW - 11, ly, [0.87, 0.84, 0.81], 0.5);
  ly -= 12;
  text("GST & TAX DETAILS", MARGIN + 11, ly, { font: "F2", size: 7.2, color: [0.1, 0.09, 0.08] });
  if (storeGstin) textRight(`GSTIN: ${storeGstin}`, MARGIN + leftBoxW - 11, ly, { font: "F2", size: 6.8, color: [0.32, 0.29, 0.26] });
  ly -= 12;

  if (gst) {
    // Crisp rate-slab table header
    const gx = {
      rate: MARGIN + 12,
      taxableR: MARGIN + 118,
      cgstR: MARGIN + 168,
      sgstR: MARGIN + 218,
      totalR: MARGIN + leftBoxW - 12,
    };
    rectFill(MARGIN + 10, ly - 4, leftBoxW - 20, 12.5, 0.91, 0.89, 0.86);
    text("RATE", gx.rate, ly - 0.5, { font: "F2", size: 6.5, color: [0.25, 0.22, 0.2] });
    textRight("TAXABLE", gx.taxableR, ly - 0.5, { font: "F2", size: 6.5, color: [0.25, 0.22, 0.2] });
    textRight("CGST", gx.cgstR, ly - 0.5, { font: "F2", size: 6.5, color: [0.25, 0.22, 0.2] });
    textRight("SGST", gx.sgstR, ly - 0.5, { font: "F2", size: 6.5, color: [0.25, 0.22, 0.2] });
    textRight("TOTAL GST", gx.totalR, ly - 0.5, { font: "F2", size: 6.5, color: [0.25, 0.22, 0.2] });
    ly -= 13;

    for (const s of gstSlabs) {
      text(`GST ${fmtPct(s.gstPercent)}`, gx.rate, ly, { font: "F2", size: 6.9, color: [0.15, 0.14, 0.12] });
      textRight(fmtRs(s.taxableValue), gx.taxableR, ly, { font: "F1", size: 6.9, color: [0.25, 0.22, 0.2] });
      textRight(fmtRs(s.cgstAmount), gx.cgstR, ly, { font: "F1", size: 6.9, color: [0.25, 0.22, 0.2] });
      textRight(fmtRs(s.sgstAmount), gx.sgstR, ly, { font: "F1", size: 6.9, color: [0.25, 0.22, 0.2] });
      textRight(fmtRs(s.gstAmount), gx.totalR, ly, { font: "F2", size: 6.9, color: [0.1, 0.09, 0.08] });
      ly -= 12;
    }

    line(MARGIN + 10, ly + 6, MARGIN + leftBoxW - 10, ly + 6, [0.82, 0.79, 0.76], 0.5);
    ly -= 2;
    text("Sigma Total", gx.rate, ly, { font: "F2", size: 7, color: [0.1, 0.09, 0.08] });
    textRight(fmtRs(gst.taxableValue), gx.taxableR, ly, { font: "F2", size: 7, color: [0.1, 0.09, 0.08] });
    textRight(fmtRs(gst.cgstAmount), gx.cgstR, ly, { font: "F2", size: 7, color: [0.1, 0.09, 0.08] });
    textRight(fmtRs(gst.sgstAmount), gx.sgstR, ly, { font: "F2", size: 7, color: [0.1, 0.09, 0.08] });
    textRight(fmtRs(gst.gstAmount), gx.totalR, ly, { font: "F2", size: 7, color: [0.09, 0.48, 0.22] });
    if (gst.returnGstAmount !== 0) {
      ly -= 11;
      text(`Return GST adjustment: ${fmtRs(gst.returnGstAmount)} (CGST ${fmtRs(gst.returnCgstAmount)}, SGST ${fmtRs(gst.returnSgstAmount)})`, gx.rate, ly, { font: "F1", size: 6.4, color: [0.75, 0.15, 0.15] });
    }
  } else {
    text(
      storeGstin ? `Store GSTIN: ${storeGstin}` : "Store GSTIN: Not configured (Admin -> Settings)",
      MARGIN + 11,
      ly,
      { font: "F1", size: 7.4, color: [0.3, 0.27, 0.24] },
    );
    ly -= 11;
    text(
      isOffline ? "GST included in price; detailed tax breakup unavailable" : "Exact order totals preserved verbatim.",
      MARGIN + 11,
      ly,
      { font: "F1", size: 7, color: [0.42, 0.39, 0.36] },
    );
  }

  // Right card: Totals Box
  roundStroke(sumBoxX, y - blockH, rightBoxW, blockH, 9, [0.87, 0.84, 0.81], 0.7);
  let sy = y - 16;
  const sumRow = (lbl, val, { color = [0.22, 0.2, 0.18], bold = false, size = 8.2 } = {}) => {
    text(lbl, sumBoxX + 11, sy, { font: bold ? "F2" : "F1", size, color });
    textRight(val, sumBoxX + rightBoxW - 11, sy, { font: bold ? "F2" : "F1", size, color });
    sy -= 14;
  };
  if (gst && gst.taxableValue > 0) sumRow("Taxable Value", fmtRs(gst.taxableValue), { color: [0.38, 0.35, 0.32], size: 7.9 });
  if (gst) sumRow("CGST + SGST", fmtRs(gst.gstAmount), { color: [0.28, 0.25, 0.22], size: 7.9 });
  if (discountTotal > 0) sumRow("Original Amount", fmtRs(originalAmount), { color: [0.4, 0.37, 0.34], size: 7.9 });
  sumRow("Subtotal", fmtRs(subtotal));
  if (lineDiscTotal > 0) sumRow("Item Discounts", `- ${fmtRs(lineDiscTotal)}`, { color: [0.09, 0.48, 0.22] });
  if (!lineDiscTotal || billDiscTotal > 0) {
    sumRow(
      `${lineDiscTotal > 0 ? "Bill Discount" : "Discount"}${!lineDiscTotal && discountPercent > 0 ? ` (${discountPercent.toFixed(1)}%)` : ""}`,
      billDiscTotal > 0 ? `- ${fmtRs(billDiscTotal)}` : fmtRs(0),
      { color: billDiscTotal > 0 ? [0.09, 0.48, 0.22] : [0.48, 0.45, 0.42] },
    );
  }
  if (isOffline && otherCharges !== 0) sumRow("Other Charges", fmtRs(otherCharges));
  if (isOffline && returnsAmt !== 0) sumRow("Returns", fmtRs(returnsAmt), { color: [0.75, 0.15, 0.15] });
  if (!isOffline) sumRow("Shipping", shippingFee > 0 ? fmtRs(shippingFee) : "Free");
  if (isOffline && roundedOff !== 0) sumRow("Rounded off", fmtRs(roundedOff), { color: [0.42, 0.39, 0.36] });

  const barY = y - blockH + (isOffline && roundingDelta !== 0 ? 16 : 6);
  roundFill(sumBoxX + 1, barY, rightBoxW - 2, 28, 7, [0.075, 0.068, 0.06]);
  rectFill(sumBoxX + 4, barY + 26, rightBoxW - 8, 2.2, 1.0, 0.4, 0.08);
  text("GRAND TOTAL", sumBoxX + 11, barY + 9.5, { font: "F2", size: 8.6, color: [1, 1, 1] });
  textRight(fmtRs(grandTotal), sumBoxX + rightBoxW - 11, barY + 9.5, { font: "F2", size: 10.6, color: [1, 1, 1] });
  if (isOffline && roundingDelta !== 0) {
    textRight(`Invoice: ${fmtRs(invoiceAmt)} (delta ${fmtRs(roundingDelta)})`, sumBoxX + rightBoxW - 11, y - blockH + 5, {
      font: "F1",
      size: 6.5,
      color: [0.46, 0.43, 0.4],
    });
  }

  // === FOOTER ===
  const fy = MARGIN + 16;
  line(MARGIN, fy + 11, PAGE_W - MARGIN, fy + 11, [0.88, 0.85, 0.82], 0.6);
  text(`Thank you for shopping at ${storeName}!`, MARGIN, fy, { font: "F2", size: 7.8, color: [0.86, 0.22, 0.2] });
  textRight(
    `Original Sigma values preserved verbatim  |  Source: ${isOffline ? "AD_STYLES2026 (Read-Only)" : "AD STYLE Website"}`,
    PAGE_W - MARGIN,
    fy,
    { font: "F1", size: 6.6, color: [0.48, 0.45, 0.42] },
  );

  pushPage();

  // Assemble valid PDF 1.4 with exact xref offsets
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontF1 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontF2 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const fontF3 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");

  const pageIds = [];
  for (const content of pages) {
    const contentId = addObj(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] `
      + `/Resources << /Font << /F1 ${fontF1} 0 R /F2 ${fontF2} 0 R /F3 ${fontF3} 0 R >> >> `
      + `/Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  const chunks = ["%PDF-1.4\n"];
  const offsets = [0];
  let byteOffset = chunks[0].length;
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(byteOffset);
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(entry);
    byteOffset += entry.length;
  }

  const xrefStart = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push("0000000000 65535 f \n");
  for (let i = 1; i <= objects.length; i += 1) {
    chunks.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const joined = chunks.join("");
  const bytes = new Uint8Array(joined.length);
  for (let i = 0; i < joined.length; i += 1) bytes[i] = joined.charCodeAt(i) & 0xff;
  return bytes;
}

export function generateBillPdfBlob(bill, store = null) {
  return new Blob([buildBillPdfBytes(bill, store)], { type: "application/pdf" });
}

export function downloadBillPdf(bill, store = null) {
  const isOffline = bill?.channel === "offline";
  const rawName = (isOffline ? bill?.billNo : bill?.orderNumber) || "bill";
  const safeName = String(rawName).replace(/[^a-zA-Z0-9._-]+/g, "-");
  const blob = generateBillPdfBlob(bill, store);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `AD-STYLE-${safeName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
