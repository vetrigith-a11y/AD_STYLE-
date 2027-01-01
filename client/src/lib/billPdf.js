/**
 * Pure-JS PDF 1.4 bill generator (zero external dependencies, works offline on desktop & mobile).
 * Uses standard Type-1 Helvetica/Courier fonts with ASCII-safe "Rs." formatting so glyphs render
 * identically in Chrome, Safari, Edge, iOS Quick Look, and Android PDF viewers.
 * Never invents missing customer fields or alters original historical invoice values.
 */

const PAGE_W = 595.28; // A4 pt
const PAGE_H = 841.89;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;

function pdfEscape(input) {
  return String(input ?? "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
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

export function buildBillPdfBytes(bill) {
  const isOffline = bill?.channel === "offline";
  const refNo = String((isOffline ? bill?.billNo : bill?.orderNumber) || "BILL");
  const dateText = fmtDate(isOffline ? bill?.date : bill?.createdAt);
  const items = Array.isArray(bill?.items) ? bill.items : [];
  const subtotal = Number(bill?.subtotal || 0);
  const discountTotal = isOffline ? Number(bill?.discounts?.total || 0) : Number(bill?.discount || 0);
  const discountPercent = isOffline
    ? Number(bill?.discountPercent || (subtotal > 0 && discountTotal > 0 ? Math.round((discountTotal / subtotal) * 10000) / 100 : 0))
    : (subtotal > 0 && discountTotal > 0 ? Math.round((discountTotal / subtotal) * 10000) / 100 : 0);
  const returnsAmt = isOffline ? Number(bill?.returns || 0) : 0;
  const roundedOff = isOffline ? Number(bill?.roundedOff || 0) : 0;
  const shippingFee = isOffline ? 0 : Number(bill?.shippingFee || 0);
  const grandTotal = isOffline ? Number(bill?.netInvoiced ?? bill?.total ?? 0) : Number(bill?.total || 0);
  const invoiceAmt = isOffline ? Number(bill?.invoiceAmount ?? grandTotal) : grandTotal;
  const roundingDelta = isOffline ? Number(bill?.roundingDelta || 0) : 0;

  const customerName = isOffline
    ? (bill?.customer?.name || bill?.customerLabel || "Walk-in Customer")
    : (bill?.customerSnapshot?.name || "Customer");
  const customerPhone = isOffline
    ? (bill?.customer?.phone || "")
    : (bill?.customerSnapshot?.phone || "");
  const customerType = isOffline
    ? (bill?.customer?.customerType || (bill?.customer?.linked ? "Shop Customer" : "Walk-in Customer"))
    : "Online Customer";
  const customerCode = isOffline ? (bill?.customer?.customerCode || "") : "";
  const paymentList = isOffline
    ? (bill?.payments?.methods || []).map((m) => `${m.label} (${fmtRs(m.amount)})`).join(", ")
    : (bill?.payment?.method ? String(bill.payment.method).toUpperCase() : "Not recorded");

  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;

  const pushPage = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };

  const text = (str, x, posY, { font = "F1", size = 9, gray = 0.1 } = {}) => {
    ops.push(`${gray} g BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${posY.toFixed(2)} Tm (${pdfEscape(str)}) Tj ET`);
  };
  const textRight = (str, rightX, posY, opts = {}) => {
    const size = opts.size || 9;
    const approxW = String(str).length * size * (opts.font === "F3" ? 0.6 : 0.5);
    text(str, Math.max(MARGIN, rightX - approxW), posY, opts);
  };
  const line = (x1, y1, x2, y2, gray = 0.82, width = 0.6) => {
    ops.push(`${width} w ${gray} G ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };
  const rectFill = (x, posY, w, h, r, g, b) => {
    ops.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${posY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };

  const ensureSpace = (needed) => {
    if (y - needed < MARGIN + 30) {
      pushPage();
      text(`AD STYLE  -  ${refNo} (continued)`, MARGIN, y, { font: "F2", size: 10, gray: 0.25 });
      y -= 18;
      line(MARGIN, y, PAGE_W - MARGIN, y, 0.8, 0.6);
      y -= 14;
    }
  };

  // Header band
  rectFill(MARGIN, y - 54, CONTENT_W, 54, 0.11, 0.1, 0.09);
  text("AD STYLE", MARGIN + 16, y - 24, { font: "F2", size: 20, gray: 1 });
  text("Step into Style  |  Tiruchirappalli", MARGIN + 16, y - 40, { font: "F1", size: 8.5, gray: 0.82 });
  textRight(isOffline ? "SHOP BILL" : "TAX INVOICE", PAGE_W - MARGIN - 16, y - 22, { font: "F2", size: 13, gray: 1 });
  textRight(refNo, PAGE_W - MARGIN - 16, y - 39, { font: "F3", size: 10, gray: 0.92 });
  y -= 72;

  // Metadata strip
  text(`Bill / Order No.: ${refNo}`, MARGIN, y, { font: "F2", size: 9.5, gray: 0.1 });
  textRight(`Date: ${dateText}`, PAGE_W - MARGIN, y, { font: "F1", size: 9, gray: 0.25 });
  y -= 14;
  text(`Channel: ${isOffline ? "Offline (Physical Store)" : "Online (Website)"}`, MARGIN, y, { font: "F1", size: 8.5, gray: 0.35 });
  if (isOffline && bill?.billType) {
    textRight(`Type: ${bill.billType}`, PAGE_W - MARGIN, y, { font: "F1", size: 8.5, gray: 0.35 });
  }
  y -= 14;
  line(MARGIN, y, PAGE_W - MARGIN, y, 0.82, 0.7);
  y -= 18;

  // Customer & Payment box
  rectFill(MARGIN, y - 52, CONTENT_W, 56, 0.96, 0.95, 0.94);
  text("CUSTOMER", MARGIN + 12, y - 10, { font: "F2", size: 7.5, gray: 0.45 });
  text(truncateText(customerName, 44), MARGIN + 12, y - 24, { font: "F2", size: 10, gray: 0.08 });
  text(`Type: ${customerType}`, MARGIN + 12, y - 37, { font: "F1", size: 8, gray: 0.32 });
  text(
    customerPhone ? `Mobile: ${customerPhone}${customerCode ? `  |  Code: ${customerCode}` : ""}` : "Mobile: Not recorded",
    MARGIN + 12,
    y - 48,
    { font: "F1", size: 8, gray: 0.32 },
  );

  const midX = MARGIN + CONTENT_W * 0.56;
  text("PAYMENT METHOD", midX, y - 10, { font: "F2", size: 7.5, gray: 0.45 });
  text(truncateText(paymentList || "Not recorded", 42), midX, y - 24, { font: "F2", size: 9, gray: 0.12 });
  if (isOffline && !customerCode) {
    text("Customer code / address: not in approved Sigma scope", midX, y - 48, { font: "F1", size: 7, gray: 0.48 });
  }
  y -= 72;

  // Item table header
  const colX = {
    idx: MARGIN + 6,
    product: MARGIN + 26,
    code: MARGIN + 260,
    qty: MARGIN + 355,
    price: MARGIN + 428,
    total: PAGE_W - MARGIN - 6,
  };
  rectFill(MARGIN, y - 18, CONTENT_W, 20, 0.92, 0.91, 0.89);
  text("#", colX.idx, y - 11, { font: "F2", size: 8, gray: 0.25 });
  text("PRODUCT", colX.product, y - 11, { font: "F2", size: 8, gray: 0.25 });
  text("CODE / SKU", colX.code, y - 11, { font: "F2", size: 8, gray: 0.25 });
  textRight("QTY", colX.qty, y - 11, { font: "F2", size: 8, gray: 0.25 });
  textRight("PRICE", colX.price, y - 11, { font: "F2", size: 8, gray: 0.25 });
  textRight("TOTAL", colX.total, y - 11, { font: "F2", size: 8, gray: 0.25 });
  y -= 26;

  if (!items.length) {
    text("No line items recorded on this bill.", MARGIN + 10, y - 6, { font: "F1", size: 9, gray: 0.45 });
    y -= 22;
  } else {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const isReturn = item.type === "return";
      ensureSpace(28);
      const attr = [item.size ? `Size ${item.size}` : "", item.colour || item.colorName || ""].filter(Boolean).join(" / ");
      const label = truncateText(`${item.name || "Item"}${isReturn ? " [RETURN]" : ""}`, 40);
      text(String(item.lineNo || i + 1), colX.idx, y, { font: "F1", size: 8.5, gray: 0.4 });
      text(label, colX.product, y, { font: "F1", size: 8.5, gray: 0.1 });
      text(truncateText(item.sku || item.productId || "-", 16), colX.code, y, { font: "F3", size: 7.5, gray: 0.35 });
      textRight(String(Number(item.quantity || 0)), colX.qty, y, { font: "F1", size: 8.5, gray: 0.1 });
      textRight(fmtRs(item.unitPrice), colX.price, y, { font: "F1", size: 8.5, gray: 0.2 });
      textRight(fmtRs(item.lineTotal), colX.total, y, { font: "F2", size: 8.5, gray: 0.08 });
      if (attr) {
        y -= 10;
        text(truncateText(attr, 42), colX.product, y, { font: "F1", size: 7.2, gray: 0.48 });
      }
      y -= 8;
      line(MARGIN, y, PAGE_W - MARGIN, y, 0.9, 0.4);
      y -= 12;
    }
  }

  // Totals block
  ensureSpace(125);
  y -= 6;
  const sumLabelX = PAGE_W - MARGIN - 235;
  const sumValX = PAGE_W - MARGIN - 6;
  const sumRow = (lbl, val, { bold = false, size = 9, gray = 0.2 } = {}) => {
    text(lbl, sumLabelX, y, { font: bold ? "F2" : "F1", size, gray });
    textRight(val, sumValX, y, { font: bold ? "F2" : "F1", size, gray: bold ? 0.05 : gray });
    y -= 15;
  };

  if (discountTotal > 0) {
    sumRow("Original Amount (before discount)", fmtRs(subtotal), { gray: 0.3 });
  }
  sumRow("Subtotal", fmtRs(subtotal));
  if (discountTotal > 0) {
    const pct = discountPercent > 0 ? ` (${discountPercent.toFixed(2)}%)` : "";
    sumRow(`Discount${pct}`, `- ${fmtRs(discountTotal)}`, { gray: 0.12 });
  }
  if (isOffline && returnsAmt !== 0) sumRow("Exchange / Returns", fmtRs(returnsAmt), { gray: 0.25 });
  if (!isOffline) sumRow("Shipping", shippingFee > 0 ? fmtRs(shippingFee) : "Free");
  if (isOffline && roundedOff !== 0) sumRow("Rounded Off", fmtRs(roundedOff), { gray: 0.35 });

  line(sumLabelX, y + 6, PAGE_W - MARGIN, y + 6, 0.35, 0.9);
  y -= 4;
  sumRow("Grand Total (Net Invoiced)", fmtRs(grandTotal), { bold: true, size: 11, gray: 0.05 });
  if (isOffline && roundingDelta !== 0) {
    text(`Invoice amount: ${fmtRs(invoiceAmt)} (rounding delta ${fmtRs(roundingDelta)})`, sumLabelX, y, { font: "F1", size: 7.5, gray: 0.45 });
    y -= 12;
  }

  // Footer
  y = Math.min(y - 18, MARGIN + 42);
  if (y < MARGIN + 16) y = MARGIN + 16;
  line(MARGIN, y + 12, PAGE_W - MARGIN, y + 12, 0.85, 0.5);
  text("Original historical bill values preserved verbatim. Generated read-only from AD STYLE Admin.", MARGIN, y, { font: "F1", size: 7.5, gray: 0.45 });
  textRight(`Source: ${isOffline ? "AD_STYLES2026 (Read-Only)" : "AD STYLE Website"}`, PAGE_W - MARGIN, y, { font: "F1", size: 7.5, gray: 0.45 });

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

export function generateBillPdfBlob(bill) {
  return new Blob([buildBillPdfBytes(bill)], { type: "application/pdf" });
}

export function downloadBillPdf(bill) {
  const isOffline = bill?.channel === "offline";
  const rawName = (isOffline ? bill?.billNo : bill?.orderNumber) || "bill";
  const safeName = String(rawName).replace(/[^a-zA-Z0-9._-]+/g, "-");
  const blob = generateBillPdfBlob(bill);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `AD-STYLE-${safeName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
