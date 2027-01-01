/**
 * AD Styles branded pure-JS PDF 1.4 bill generator (zero external dependencies).
 * Matches the AD Styles storefront aesthetic (obsidian #12100e + crimson #e33b35 + orange #ff6514),
 * uses accurate Type-1 Helvetica/Courier width estimates (zero clipped columns), and includes full
 * Discount Breakdown + GST/Tax details (using Store Settings GSTIN when configured — never inventing
 * fake GST percentages or CGST/SGST splits).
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

/** Approximate glyph width (em units) for Helvetica / Helvetica-Bold / Courier so right-alignment never clips. */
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

export function buildBillPdfBytes(bill, store = null) {
  const isOffline = bill?.channel === "offline";
  const refNo = String((isOffline ? bill?.billNo : bill?.orderNumber) || "BILL");
  const dateText = fmtDate(isOffline ? bill?.date : bill?.createdAt);
  const items = Array.isArray(bill?.items) ? bill.items : [];
  const subtotal = Number(bill?.subtotal || 0);
  const disc1 = isOffline ? Number(bill?.discounts?.discount1 || 0) : 0;
  const disc2 = isOffline ? Number(bill?.discounts?.discount2 || 0) : 0;
  const pointsDisc = isOffline ? Number(bill?.discounts?.pointsDiscount || 0) : 0;
  const discountTotal = isOffline ? Number(bill?.discounts?.total || 0) : Number(bill?.discount || 0);
  const discountPercent = subtotal > 0 && discountTotal > 0
    ? Number(bill?.discountPercent || Math.round((discountTotal / subtotal) * 10000) / 100)
    : 0;
  const returnsAmt = isOffline ? Number(bill?.returns || 0) : 0;
  const otherCharges = isOffline ? Number(bill?.otherCharges || 0) : 0;
  const roundedOff = isOffline ? Number(bill?.roundedOff || 0) : 0;
  const shippingFee = isOffline ? 0 : Number(bill?.shippingFee || 0);
  const grandTotal = isOffline ? Number(bill?.netInvoiced ?? bill?.total ?? 0) : Number(bill?.total || 0);
  const invoiceAmt = isOffline ? Number(bill?.invoiceAmount ?? grandTotal) : grandTotal;
  const roundingDelta = isOffline ? Number(bill?.roundingDelta || 0) : 0;

  const storeName = String(store?.storeName || "AD STYLES").toUpperCase();
  const storeTagline = String(store?.tagline || "Step into Style  |  Tiruchirappalli");
  const storeGstin = String(store?.gstin || "").trim();
  const storeContact = [store?.phone, store?.email].filter(Boolean).join("  |  ");
  const storeAddress = String(store?.address || "").replace(/\s+/g, " ").trim();

  const rawCustName = isOffline
    ? (bill?.customer?.name || bill?.customerLabel || "Walk-in Customer")
    : (bill?.customerSnapshot?.name || "Customer");
  const customerName = cleanCustomerName(rawCustName, isOffline ? "Walk-in Customer" : "Customer");
  const customerPhone = isOffline
    ? (bill?.customer?.phone || "")
    : (bill?.customerSnapshot?.phone || "");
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

  const text = (str, x, posY, { font = "F1", size = 9, color = [0.1, 0.09, 0.08] } = {}) => {
    const [r, g, b] = color;
    ops.push(`${r} ${g} ${b} rg BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${posY.toFixed(2)} Tm (${pdfEscape(str)}) Tj ET`);
  };
  const textRight = (str, rightX, posY, opts = {}) => {
    const w = measureText(str, opts.size || 9, opts.font || "F1");
    text(str, Math.max(MARGIN, rightX - w), posY, opts);
  };
  const line = (x1, y1, x2, y2, [r, g, b] = [0.85, 0.82, 0.79], width = 0.6) => {
    ops.push(`${width} w ${r} ${g} ${b} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };
  const rectFill = (x, posY, w, h, r, g, b) => {
    ops.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${posY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };
  const rectStroke = (x, posY, w, h, [r, g, b] = [0.85, 0.82, 0.79], width = 0.6) => {
    ops.push(`${width} w ${r} ${g} ${b} RG ${x.toFixed(2)} ${posY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  };

  const ensureSpace = (needed) => {
    if (y - needed < MARGIN + 42) {
      pushPage();
      rectFill(MARGIN, y - 4, CONTENT_W, 3, 0.89, 0.23, 0.21);
      text(`${storeName}  -  ${refNo} (continued)`, MARGIN, y - 18, { font: "F2", size: 9.5, color: [0.22, 0.2, 0.18] });
      y -= 28;
      line(MARGIN, y, PAGE_W - MARGIN, y, [0.85, 0.82, 0.79], 0.6);
      y -= 14;
    }
  };

  // === AD STYLES STOREFRONT BRAND HEADER ===
  const hdrH = storeAddress || storeContact ? 82 : 68;
  rectFill(MARGIN, y - hdrH, CONTENT_W, hdrH, 0.08, 0.07, 0.06); // Obsidian #14120f
  // Signature crimson -> fiery orange storefront stripe
  rectFill(MARGIN, y - hdrH, CONTENT_W * 0.55, 4, 0.89, 0.23, 0.21); // #e33b35
  rectFill(MARGIN + CONTENT_W * 0.55, y - hdrH, CONTENT_W * 0.45, 4, 1.0, 0.4, 0.08); // #ff6514

  // Crimson brand emblem pill + wordmark
  rectFill(MARGIN + 14, y - 36, 28, 22, 0.82, 0.2, 0.18);
  text("AD", MARGIN + 19.5, y - 29.5, { font: "F2", size: 11.5, color: [1, 1, 1] });
  text(storeName, MARGIN + 50, y - 31, { font: "F2", size: 19, color: [1, 1, 1] });
  text(storeTagline, MARGIN + 14, y - 47, { font: "F1", size: 8.2, color: [0.82, 0.79, 0.76] });
  if (storeAddress) {
    text(truncateText(storeAddress, 62), MARGIN + 14, y - 59, { font: "F1", size: 7.4, color: [0.68, 0.65, 0.62] });
  }
  if (storeContact) {
    text(truncateText(storeContact, 62), MARGIN + 14, y - (storeAddress ? 70 : 59), { font: "F1", size: 7.4, color: [0.75, 0.72, 0.69] });
  }

  // Right-side clean bill badge
  const pillW = 132;
  const pillX = PAGE_W - MARGIN - pillW - 14;
  rectFill(pillX, y - 52, pillW, 38, 1, 1, 1);
  rectFill(pillX, y - 52, 4, 38, 1.0, 0.4, 0.08);
  textRight(isOffline ? "SHOP BILL" : "TAX INVOICE", pillX + pillW - 10, y - 28, { font: "F2", size: 11, color: [0.82, 0.2, 0.18] });
  textRight(refNo, pillX + pillW - 10, y - 43, { font: "F3", size: 10, color: [0.12, 0.1, 0.09] });
  if (storeGstin) {
    textRight(`GSTIN: ${storeGstin}`, PAGE_W - MARGIN - 14, y - 66, { font: "F2", size: 7.4, color: [0.92, 0.88, 0.84] });
  }

  y -= hdrH + 14;

  // === QUICK META BAR ===
  text(`Bill No.: ${refNo}`, MARGIN, y, { font: "F2", size: 9, color: [0.12, 0.1, 0.09] });
  text(`Date: ${dateText}`, MARGIN + 135, y, { font: "F1", size: 8.6, color: [0.28, 0.25, 0.22] });
  textRight(
    `${isOffline ? (bill?.billType || "Cash Bill") : "Online Order"}  |  ${isOffline ? "Physical Store" : "Website"}`,
    PAGE_W - MARGIN,
    y,
    { font: "F2", size: 8.2, color: [0.55, 0.22, 0.12] },
  );
  y -= 12;
  line(MARGIN, y, PAGE_W - MARGIN, y, [0.88, 0.85, 0.82], 0.7);
  y -= 14;

  // === CUSTOMER & PAYMENT CARDS (2 CLEAN BOXES) ===
  const gap = 12;
  const halfW = (CONTENT_W - gap) / 2;
  const cardH = 60;

  // Left: Customer card
  rectFill(MARGIN, y - cardH, halfW, cardH, 0.975, 0.968, 0.96);
  rectStroke(MARGIN, y - cardH, halfW, cardH, [0.89, 0.86, 0.83], 0.6);
  text("CUSTOMER DETAILS", MARGIN + 11, y - 13, { font: "F2", size: 7, color: [0.5, 0.45, 0.4] });
  text(truncateText(customerName, 34), MARGIN + 11, y - 28, { font: "F2", size: 10.5, color: [0.08, 0.07, 0.06] });
  text(`Type: ${customerType}`, MARGIN + 11, y - 41, { font: "F1", size: 8, color: [0.32, 0.29, 0.26] });
  text(
    customerPhone ? `Mobile: ${customerPhone}${customerCode ? `  |  Code: ${customerCode}` : ""}` : "Mobile: Not recorded",
    MARGIN + 11,
    y - 52,
    { font: "F1", size: 8, color: [0.32, 0.29, 0.26] },
  );

  // Right: Payment & Tax Info card
  const rightX = MARGIN + halfW + gap;
  rectFill(rightX, y - cardH, halfW, cardH, 0.975, 0.968, 0.96);
  rectStroke(rightX, y - cardH, halfW, cardH, [0.89, 0.86, 0.83], 0.6);
  text("PAYMENT & TAX INFO", rightX + 11, y - 13, { font: "F2", size: 7, color: [0.5, 0.45, 0.4] });
  text(truncateText(paymentSummary, 38), rightX + 11, y - 28, { font: "F2", size: 9, color: [0.1, 0.09, 0.08] });
  text(
    storeGstin ? `Store GSTIN: ${storeGstin}` : "Store GSTIN: Configure in Admin Settings",
    rightX + 11,
    y - 41,
    { font: "F1", size: 7.8, color: [0.32, 0.29, 0.26] },
  );
  text(
    isOffline ? "GST included in price; detailed tax breakup unavailable" : `Payment status: ${String(bill?.payment?.status || "paid").toUpperCase()}`,
    rightX + 11,
    y - 52,
    { font: "F1", size: 6.9, color: [0.42, 0.39, 0.36] },
  );

  y -= cardH + 16;

  // === ITEMIZED TABLE ===
  const col = {
    idx: MARGIN + 8,
    product: MARGIN + 26,
    code: MARGIN + 278,
    qtyR: MARGIN + 372,
    priceR: MARGIN + 444,
    totalR: PAGE_W - MARGIN - 10,
  };
  rectFill(MARGIN, y - 20, CONTENT_W, 22, 0.14, 0.12, 0.11);
  text("#", col.idx, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  text("PRODUCT DESCRIPTION", col.product, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  text("CODE", col.code, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  textRight("QTY", col.qtyR, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  textRight("RATE", col.priceR, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  textRight("TOTAL", col.totalR, y - 13, { font: "F2", size: 7.6, color: [1, 1, 1] });
  y -= 28;

  if (!items.length) {
    text("No line items recorded on this bill.", MARGIN + 12, y - 6, { font: "F1", size: 9, color: [0.45, 0.42, 0.39] });
    y -= 24;
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const isReturn = item.type === "return";
      const attr = [item.size ? `Size ${item.size}` : "", item.colour || item.colorName || ""].filter(Boolean).join(" / ");
      const lines = wrapLines(`${item.name || "Item"}${isReturn ? " [RETURN]" : ""}`, 40, 2);
      const rowH = Math.max(22, lines.length * 10.5 + (attr ? 10 : 4) + 6);
      ensureSpace(rowH + 6);

      if (i % 2 === 1) {
        rectFill(MARGIN, y - rowH + 10, CONTENT_W, rowH, 0.98, 0.975, 0.97);
      }
      text(String(item.lineNo || i + 1), col.idx, y, { font: "F1", size: 8.4, color: [0.42, 0.39, 0.36] });
      lines.forEach((ln, li) => {
        text(ln, col.product, y - li * 10.5, { font: li === 0 ? "F2" : "F1", size: 8.4, color: isReturn ? [0.75, 0.15, 0.15] : [0.1, 0.09, 0.08] });
      });
      if (attr) {
        text(truncateText(attr, 42), col.product, y - lines.length * 10.5, { font: "F1", size: 7.2, color: [0.48, 0.45, 0.42] });
      }
      text(truncateText(item.sku || item.productId || "-", 14), col.code, y, { font: "F3", size: 7.8, color: [0.35, 0.32, 0.29] });
      textRight(String(Number(item.quantity || 0)), col.qtyR, y, { font: "F1", size: 8.4, color: [0.12, 0.1, 0.09] });
      textRight(fmtRs(item.unitPrice), col.priceR, y, { font: "F1", size: 8.2, color: [0.28, 0.25, 0.22] });
      textRight(fmtRs(item.lineTotal), col.totalR, y, { font: "F2", size: 8.5, color: isReturn ? [0.75, 0.15, 0.15] : [0.08, 0.07, 0.06] });

      y -= rowH;
      line(MARGIN, y + 10, PAGE_W - MARGIN, y + 10, [0.9, 0.88, 0.85], 0.45);
    }
  }

  // === BOTTOM SUMMARY: DISCOUNT & GST DETAILS (LEFT) + TOTALS BOX (RIGHT) ===
  y -= 8;
  const blockH = 132;
  ensureSpace(blockH + 24);
  const leftBoxW = CONTENT_W * 0.50;
  const rightBoxW = CONTENT_W - leftBoxW - 14;
  const sumBoxX = MARGIN + leftBoxW + 14;

  // Left card: Discount & GST Breakdown
  rectFill(MARGIN, y - blockH, leftBoxW, blockH, 0.98, 0.975, 0.968);
  rectStroke(MARGIN, y - blockH, leftBoxW, blockH, [0.89, 0.86, 0.83], 0.6);

  text("DISCOUNT SUMMARY", MARGIN + 11, y - 14, { font: "F2", size: 7.4, color: [0.82, 0.2, 0.18] });
  if (discountTotal > 0) {
    text(`Original Amount: ${fmtRs(subtotal)}`, MARGIN + 11, y - 27, { font: "F1", size: 7.8, color: [0.28, 0.25, 0.22] });
    const discParts = [];
    if (disc1 > 0) discParts.push(`Disc 1: ${fmtRs(disc1)}`);
    if (disc2 > 0) discParts.push(`Disc 2: ${fmtRs(disc2)}`);
    if (pointsDisc > 0) discParts.push(`Points: ${fmtRs(pointsDisc)}`);
    if (discParts.length) {
      text(truncateText(discParts.join("  |  "), 46), MARGIN + 11, y - 38, { font: "F1", size: 7.3, color: [0.42, 0.39, 0.36] });
    }
    rectFill(MARGIN + 11, y - 59, leftBoxW - 22, 16, 0.9, 0.97, 0.92);
    text(`YOU SAVED ${fmtRs(discountTotal)} (${discountPercent.toFixed(2)}% OFF)`, MARGIN + 17, y - 54, { font: "F2", size: 7.8, color: [0.09, 0.48, 0.22] });
  } else {
    text("Discount Applied: Rs. 0.00 (0.00%)", MARGIN + 11, y - 29, { font: "F1", size: 8, color: [0.35, 0.32, 0.29] });
    text("No bill-level discount recorded.", MARGIN + 11, y - 42, { font: "F1", size: 7.3, color: [0.5, 0.47, 0.44] });
  }

  line(MARGIN + 11, y - 68, MARGIN + leftBoxW - 11, y - 68, [0.87, 0.84, 0.81], 0.5);
  text("GST & TAX DETAILS", MARGIN + 11, y - 81, { font: "F2", size: 7.4, color: [0.14, 0.12, 0.11] });
  text(
    storeGstin ? `Store GSTIN: ${storeGstin}` : "Store GSTIN: Not configured yet (Admin -> Settings)",
    MARGIN + 11,
    y - 93,
    { font: "F1", size: 7.5, color: [0.28, 0.25, 0.22] },
  );
  text(
    isOffline
      ? "GST included in price; detailed tax breakup unavailable"
      : "Tax details as recorded on the website invoice.",
    MARGIN + 11,
    y - 104,
    { font: "F1", size: 7.1, color: [0.36, 0.33, 0.3] },
  );
  text(
    isOffline
      ? "Original Sigma totals & rounding preserved verbatim."
      : "Exact order totals preserved verbatim.",
    MARGIN + 11,
    y - 115,
    { font: "F1", size: 6.9, color: [0.5, 0.47, 0.44] },
  );
  text(
    isOffline
      ? "Customer code / address: outside approved 26-col scope."
      : "",
    MARGIN + 11,
    y - 124,
    { font: "F1", size: 6.9, color: [0.5, 0.47, 0.44] },
  );

  // Right box: Totals summary
  rectStroke(sumBoxX, y - blockH, rightBoxW, blockH, [0.84, 0.81, 0.78], 0.7);
  let sy = y - 16;
  const sumRow = (lbl, val, { color = [0.22, 0.2, 0.18], bold = false, size = 8.4 } = {}) => {
    text(lbl, sumBoxX + 10, sy, { font: bold ? "F2" : "F1", size, color });
    textRight(val, sumBoxX + rightBoxW - 10, sy, { font: bold ? "F2" : "F1", size, color });
    sy -= 14.5;
  };
  if (discountTotal > 0) sumRow("Original Amount", fmtRs(subtotal), { color: [0.4, 0.37, 0.34], size: 8 });
  sumRow("Subtotal", fmtRs(subtotal));
  sumRow(
    `Discount${discountPercent > 0 ? ` (${discountPercent.toFixed(2)}%)` : ""}`,
    discountTotal > 0 ? `- ${fmtRs(discountTotal)}` : fmtRs(0),
    { color: discountTotal > 0 ? [0.09, 0.48, 0.22] : [0.45, 0.42, 0.39] },
  );
  if (isOffline && otherCharges !== 0) sumRow("Other Charges", fmtRs(otherCharges));
  if (isOffline && returnsAmt !== 0) sumRow("Exchange / Returns", fmtRs(returnsAmt), { color: [0.75, 0.15, 0.15] });
  if (!isOffline) sumRow("Shipping", shippingFee > 0 ? fmtRs(shippingFee) : "Free");
  if (isOffline && roundedOff !== 0) sumRow("Rounded Off", fmtRs(roundedOff), { color: [0.42, 0.39, 0.36] });

  // Highlighted Grand Total bar
  const barY = y - blockH + 16;
  rectFill(sumBoxX, barY, rightBoxW, 28, 0.08, 0.07, 0.06);
  rectFill(sumBoxX, barY + 26, rightBoxW, 2, 1.0, 0.4, 0.08);
  text("GRAND TOTAL", sumBoxX + 10, barY + 9.5, { font: "F2", size: 9, color: [1, 1, 1] });
  textRight(fmtRs(grandTotal), sumBoxX + rightBoxW - 10, barY + 9.5, { font: "F2", size: 10.8, color: [1, 1, 1] });
  if (isOffline && roundingDelta !== 0) {
    textRight(`Invoice: ${fmtRs(invoiceAmt)} (delta ${fmtRs(roundingDelta)})`, sumBoxX + rightBoxW - 10, y - blockH + 5, {
      font: "F1",
      size: 6.8,
      color: [0.45, 0.42, 0.39],
    });
  }

  // === FOOTER ===
  const fy = MARGIN + 18;
  line(MARGIN, fy + 12, PAGE_W - MARGIN, fy + 12, [0.85, 0.82, 0.79], 0.6);
  text(`Thank you for shopping at ${storeName}!`, MARGIN, fy, { font: "F2", size: 8, color: [0.82, 0.2, 0.18] });
  textRight(
    `Original historical bill values preserved verbatim  |  Source: ${isOffline ? "AD_STYLES2026 (Read-Only)" : "AD STYLE Website"}`,
    PAGE_W - MARGIN,
    fy,
    { font: "F1", size: 6.8, color: [0.48, 0.45, 0.42] },
  );

  pushPage();

  // Assemble valid PDF 1.4 with exact byte offsets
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
