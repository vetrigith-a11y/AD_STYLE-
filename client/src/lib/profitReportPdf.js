import { AD_STYLES_PATH } from "./adStylesPath.js";

/**
 * AD Styles branded pure-JS PDF 1.4 generator for Weekly / Monthly / Yearly Profit Closing Reports.
 * Uses the exact official RED AD Styles vector SVG wordmark (`AD_STYLES_PATH`), obsidian header
 * banner, crimson-to-orange accent stripe, rounded cards, exact xref offsets, and multi-page support.
 */

const PAGE_W = 595.28; // A4 pt
const PAGE_H = 841.89;
const MARGIN = 32;
const CONTENT_W = PAGE_W - MARGIN * 2;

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
  if (value == null || Number.isNaN(Number(value))) return "-";
  const n = Number(value);
  const abs = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "-" : ""}Rs. ${abs}`;
}

function fmtRsShort(value) {
  if (value == null || Number.isNaN(Number(value))) return "-";
  const n = Number(value);
  const abs = Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  return `${n < 0 ? "-" : ""}Rs. ${abs}`;
}

function fmtPct(value) {
  if (value == null || Number.isNaN(Number(value))) return "-";
  return `${Number(value).toFixed(1)}%`;
}

function truncateText(text, maxChars) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 3))}...`;
}

let cachedLogoPdfOps = null;
function getLogoPdfOps() {
  if (cachedLogoPdfOps !== null) return cachedLogoPdfOps;
  const tokens = AD_STYLES_PATH.match(/[MLCZmlcz]|-?\d*\.?\d+/g) || [];
  const out = [];
  let cmd = "";
  let i = 0;
  const next = () => Number(tokens[i++]).toFixed(2);
  while (i < tokens.length) {
    if (/^[MLCZmlcz]$/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === "M") {
      out.push(`${next()} ${next()} m`);
      cmd = "L";
    } else if (cmd === "L") {
      out.push(`${next()} ${next()} l`);
    } else if (cmd === "C") {
      out.push(`${next()} ${next()} ${next()} ${next()} ${next()} ${next()} c`);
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

export function buildProfitReportPdfBytes(report, store = null) {
  const range = report?.range || {};
  const s = report?.summary || {};
  const pay = report?.payments || {};
  const breakdown = Array.isArray(report?.breakdown) ? report.breakdown : [];
  const categories = Array.isArray(report?.categories) ? report.categories : [];
  const topProducts = Array.isArray(report?.topProducts) ? report.topProducts : [];

  const periodUpper = String(range.period || "monthly").toUpperCase();
  const storeName = String(store?.storeName || "AD STYLE").toUpperCase();
  const storeTagline = String(store?.tagline || "Men's Wear & Footwear");
  const storeGstin = String(store?.gstin || "").trim();
  const generatedText = new Date(report?.generatedAt || Date.now()).toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata",
  }).replace(/[^\x20-\x7E]/g, " ");

  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;

  const pushPage = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  const text = (str, x, posY, { font = "F1", size = 8.5, color = [0.1, 0.09, 0.08] } = {}) => {
    const [r, g, b] = color;
    ops.push(`${r} ${g} ${b} rg BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${posY.toFixed(2)} Tm (${pdfEscape(str)}) Tj ET`);
  };
  const textRight = (str, rightX, posY, opts = {}) => {
    const w = measureText(str, opts.size || 8.5, opts.font || "F1");
    text(str, Math.max(MARGIN, rightX - w), posY, opts);
  };
  const line = (x1, y1, x2, y2, [r, g, b] = [0.88, 0.85, 0.82], width = 0.6) => {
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
  const drawFooter = () => {
    const fy = MARGIN + 10;
    line(MARGIN, fy + 10, PAGE_W - MARGIN, fy + 10, [0.88, 0.85, 0.82], 0.55);
    text(`${storeName}  -  ${periodUpper} PROFIT CLOSING REPORT`, MARGIN, fy, { font: "F2", size: 6.9, color: [0.86, 0.22, 0.2] });
    textRight(
      `Source: AD_STYLES2026 (Read-Only)  |  Generated: ${generatedText} IST`,
      PAGE_W - MARGIN,
      fy,
      { font: "F1", size: 6.5, color: [0.46, 0.43, 0.4] },
    );
  };
  const ensureSpace = (needed) => {
    if (y - needed < MARGIN + 34) {
      drawFooter();
      pushPage();
      rectFill(MARGIN, y - 4, CONTENT_W, 3, 0.86, 0.22, 0.2);
      text(`${storeName}  -  ${periodUpper} PROFIT REPORT (continued)  |  ${range.label || ""}`, MARGIN, y - 16, { font: "F2", size: 8.6, color: [0.22, 0.2, 0.18] });
      y -= 26;
      line(MARGIN, y, PAGE_W - MARGIN, y, [0.86, 0.83, 0.8], 0.6);
      y -= 12;
    }
  };

  // === OFFICIAL AD STYLES HEADER BANNER WITH RED VECTOR LOGO ===
  const hdrH = 78;
  const hdrY = y - hdrH;
  roundFill(MARGIN, hdrY, CONTENT_W, hdrH, 12, [0.075, 0.068, 0.06]);
  rectFill(MARGIN + 2, hdrY, (CONTENT_W - 4) * 0.48, 3.5, 0.86, 0.22, 0.2);
  rectFill(MARGIN + 2 + (CONTENT_W - 4) * 0.48, hdrY, (CONTENT_W - 4) * 0.34, 3.5, 1.0, 0.4, 0.08);
  rectFill(MARGIN + 2 + (CONTENT_W - 4) * 0.82, hdrY, (CONTENT_W - 4) * 0.18, 3.5, 1.0, 0.54, 0.16);

  // Dark frosted badge with exact official RED AD Styles vector logo
  const badgeX = MARGIN + 16;
  const badgeW = 108;
  const badgeH = 40;
  const badgeY = y - 18 - badgeH;
  roundFill(badgeX, badgeY, badgeW, badgeH, 10, [0.15, 0.14, 0.13]);
  roundStroke(badgeX, badgeY, badgeW, badgeH, 10, [0.3, 0.28, 0.26], 0.8);
  const logoScale = 0.14;
  const logoDrawW = 654 * logoScale;
  const logoDrawH = 192 * logoScale;
  const logoTx = badgeX + (badgeW - logoDrawW) / 2;
  const logoTy = badgeY + (badgeH + logoDrawH) / 2 - 1.2;
  ops.push(`q ${logoScale.toFixed(4)} 0 0 ${(-logoScale).toFixed(4)} ${logoTx.toFixed(2)} ${logoTy.toFixed(2)} cm 0.86 0.22 0.20 rg ${getLogoPdfOps()} f* Q`);

  const wordX = badgeX + badgeW + 14;
  text(storeName, wordX, y - 35, { font: "F2", size: 16, color: [1, 1, 1] });
  text(truncateText(storeTagline, 36), wordX, y - 48, { font: "F1", size: 8.2, color: [0.84, 0.81, 0.78] });
  if (storeGstin) text(`GSTIN: ${storeGstin}`, wordX, y - 61, { font: "F1", size: 7.2, color: [0.76, 0.73, 0.7] });

  // Rounded white report pill on right
  const pillW = 152;
  const pillH = 44;
  const pillX = PAGE_W - MARGIN - pillW - 16;
  const pillY = y - 17 - pillH;
  roundFill(pillX, pillY, pillW, pillH, 9, [1, 1, 1]);
  rectFill(pillX + 1, pillY + 6, 3.5, pillH - 12, 0.86, 0.22, 0.2);
  textRight(`${periodUpper} PROFIT REPORT`, pillX + pillW - 11, pillY + 28, { font: "F2", size: 8, color: [0.86, 0.22, 0.2] });
  textRight(truncateText(range.shortLabel || range.label || "", 24), pillX + pillW - 11, pillY + 12, { font: "F3", size: 8.5, color: [0.08, 0.07, 0.06] });

  y = hdrY - 12;

  // Period meta line
  text(`Period: ${range.label || "-"}`, MARGIN, y, { font: "F2", size: 8.6, color: [0.1, 0.09, 0.08] });
  textRight(`Date Range: ${range.from || "-"} to ${range.to || "-"} (IST)`, PAGE_W - MARGIN, y, { font: "F1", size: 7.8, color: [0.35, 0.32, 0.29] });
  y -= 10;
  line(MARGIN, y, PAGE_W - MARGIN, y, [0.9, 0.88, 0.85], 0.65);
  y -= 12;

  // === KPI CARDS (4 columns) ===
  const gap = 8;
  const cardW = (CONTENT_W - gap * 3) / 4;
  const cardH = 54;
  const kpis = [
    { lbl: "NET SALES (INVOICED)", val: fmtRs(s.netInvoicedIncGst), sub: `${s.bills || 0} bills | Avg ${fmtRsShort(s.averageBillValue)}`, color: [0.08, 0.07, 0.06] },
    { lbl: "VERIFIED PROFIT (EX-GST)", val: s.verifiedProfitExGst != null ? fmtRs(s.verifiedProfitExGst) : "N/A", sub: `Margin: ${fmtPct(s.verifiedMarginPct)} (${s.verifiedLines || 0} lines)`, color: [0.08, 0.48, 0.22] },
    { lbl: "DISCOUNTS & RETURNS", val: fmtRs(s.totalDiscounts), sub: `Returns ${fmtRsShort(s.returnsIncGst)} (${s.billsWithReturns || 0} bills)`, color: [0.76, 0.25, 0.05] },
    { lbl: "GST COLLECTED", val: fmtRs(s.gstTotal), sub: `CGST ${fmtRsShort(s.cgstTotal)} | SGST ${fmtRsShort(s.sgstTotal)}`, color: [0.12, 0.32, 0.65] },
  ];
  kpis.forEach((k, idx) => {
    const cx = MARGIN + idx * (cardW + gap);
    roundFill(cx, y - cardH, cardW, cardH, 8, [0.98, 0.974, 0.968]);
    roundStroke(cx, y - cardH, cardW, cardH, 8, [0.89, 0.87, 0.84], 0.6);
    text(k.lbl, cx + 9, y - 14, { font: "F2", size: 6.1, color: [0.45, 0.42, 0.38] });
    text(truncateText(k.val, 18), cx + 9, y - 31, { font: "F2", size: 10.6, color: k.color });
    text(truncateText(k.sub, 36), cx + 9, y - 44, { font: "F1", size: 6.0, color: [0.42, 0.39, 0.36] });
  });
  y -= cardH + 10;

  // === PAYMENT MODE CLOSING STRIP ===
  roundFill(MARGIN, y - 28, CONTENT_W, 28, 7, [0.955, 0.948, 0.94]);
  roundStroke(MARGIN, y - 28, CONTENT_W, 28, 7, [0.89, 0.86, 0.83], 0.55);
  text("PAYMENT CLOSING SPLIT", MARGIN + 10, y - 11, { font: "F2", size: 6.3, color: [0.48, 0.44, 0.4] });
  text(
    `Cash: ${fmtRs(pay.cash)}   |   UPI (GPay/PhonePe/Paytm): ${fmtRs(pay.upiTotal)}   |   Card: ${fmtRs(pay.card)}   |   Total Collected: ${fmtRs(pay.total)}`,
    MARGIN + 10,
    y - 21.5,
    { font: "F1", size: 7.4, color: [0.16, 0.14, 0.12] },
  );
  y -= 38;

  // === ACCOUNTING NOTE (Opening Stock separation) ===
  if (s.openingLines > 0 || s.missingLines > 0) {
    roundFill(MARGIN, y - 22, CONTENT_W, 22, 6, [1.0, 0.96, 0.89]);
    roundStroke(MARGIN, y - 22, CONTENT_W, 22, 6, [0.94, 0.81, 0.58], 0.5);
    text(
      truncateText(`Note: ${s.openingLines || 0} Opening Stock line(s) (rev ${fmtRs(s.openingRevenueExGst)}) and ${s.missingLines || 0} missing-cost line(s) excluded from Verified Profit.`, 142),
      MARGIN + 9,
      y - 13.5,
      { font: "F1", size: 6.8, color: [0.55, 0.34, 0.04] },
    );
    y -= 30;
  }

  // === PERIOD BREAKDOWN TABLE (Day-by-day for Weekly/Monthly, Month-by-month for Yearly) ===
  text(range.granularity === "month" ? "MONTH-BY-MONTH BREAKDOWN" : "DAY-BY-DAY BREAKDOWN", MARGIN, y, { font: "F2", size: 7.6, color: [0.1, 0.09, 0.08] });
  y -= 8;

  const col = {
    lbl: MARGIN + 8,
    billsR: MARGIN + 128,
    qtyR: MARGIN + 162,
    salesR: MARGIN + 236,
    discR: MARGIN + 294,
    retR: MARGIN + 350,
    gstR: MARGIN + 404,
    profitR: MARGIN + 482,
    marginR: PAGE_W - MARGIN - 8,
  };
  const drawBreakdownHead = () => {
    roundFill(MARGIN, y - 18, CONTENT_W, 19, 5, [0.105, 0.095, 0.088]);
    text(range.granularity === "month" ? "MONTH" : "DATE", col.lbl, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("BILLS", col.billsR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("QTY", col.qtyR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("NET SALES", col.salesR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("DISC.", col.discR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("RETURNS", col.retR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("GST", col.gstR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("PROFIT (EX-GST)", col.profitR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    textRight("MARGIN", col.marginR, y - 11.5, { font: "F2", size: 6.4, color: [1, 1, 1] });
    y -= 24;
  };
  drawBreakdownHead();

  if (!breakdown.length) {
    text("No sales recorded in this period.", MARGIN + 10, y, { font: "F1", size: 8, color: [0.46, 0.43, 0.4] });
    y -= 18;
  } else {
    breakdown.forEach((b, idx) => {
      if (y - 18 < MARGIN + 34) {
        ensureSpace(24);
        drawBreakdownHead();
      }
      if (idx % 2 === 1) rectFill(MARGIN, y - 4, CONTENT_W, 14, 0.982, 0.976, 0.97);
      text(truncateText(b.label, 20), col.lbl, y, { font: "F1", size: 7.2, color: [0.16, 0.14, 0.12] });
      textRight(String(b.bills), col.billsR, y, { font: "F1", size: 7.1, color: [0.28, 0.25, 0.22] });
      textRight(String(b.netUnits), col.qtyR, y, { font: "F1", size: 7.1, color: [0.28, 0.25, 0.22] });
      textRight(fmtRsShort(b.revenueIncGst), col.salesR, y, { font: "F2", size: 7.1, color: [0.1, 0.09, 0.08] });
      textRight(b.billDiscounts > 0 ? fmtRsShort(b.billDiscounts) : "-", col.discR, y, { font: "F1", size: 7, color: [0.46, 0.43, 0.4] });
      textRight(b.returnsIncGst !== 0 ? fmtRsShort(b.returnsIncGst) : "-", col.retR, y, { font: "F1", size: 7, color: b.returnsIncGst !== 0 ? [0.75, 0.15, 0.15] : [0.46, 0.43, 0.4] });
      textRight(fmtRsShort(b.gstTotal), col.gstR, y, { font: "F1", size: 7, color: [0.35, 0.32, 0.29] });
      textRight(b.verifiedProfitExGst != null ? fmtRs(b.verifiedProfitExGst) : "-", col.profitR, y, { font: "F2", size: 7.1, color: b.verifiedProfitExGst == null ? [0.5, 0.47, 0.44] : b.verifiedProfitExGst >= 0 ? [0.08, 0.48, 0.22] : [0.75, 0.15, 0.15] });
      textRight(fmtPct(b.verifiedMarginPct), col.marginR, y, { font: "F1", size: 7, color: [0.25, 0.22, 0.2] });
      y -= 12;
      line(MARGIN, y + 9, PAGE_W - MARGIN, y + 9, [0.92, 0.9, 0.87], 0.4);
    });
    // Totals row
    rectFill(MARGIN, y - 5, CONTENT_W, 16, 0.93, 0.915, 0.895);
    text("PERIOD TOTAL", col.lbl, y, { font: "F2", size: 7.3, color: [0.08, 0.07, 0.06] });
    textRight(String(s.bills || 0), col.billsR, y, { font: "F2", size: 7.3, color: [0.08, 0.07, 0.06] });
    textRight(String(s.netUnits || 0), col.qtyR, y, { font: "F2", size: 7.3, color: [0.08, 0.07, 0.06] });
    textRight(fmtRsShort(s.netInvoicedIncGst), col.salesR, y, { font: "F2", size: 7.3, color: [0.08, 0.07, 0.06] });
    textRight(fmtRsShort(s.billDiscounts), col.discR, y, { font: "F2", size: 7.2, color: [0.25, 0.22, 0.2] });
    textRight(fmtRsShort(s.returnsIncGst), col.retR, y, { font: "F2", size: 7.2, color: s.returnsIncGst !== 0 ? [0.75, 0.15, 0.15] : [0.25, 0.22, 0.2] });
    textRight(fmtRsShort(s.gstTotal), col.gstR, y, { font: "F2", size: 7.2, color: [0.25, 0.22, 0.2] });
    textRight(s.verifiedProfitExGst != null ? fmtRs(s.verifiedProfitExGst) : "-", col.profitR, y, { font: "F2", size: 7.3, color: [0.08, 0.48, 0.22] });
    textRight(fmtPct(s.verifiedMarginPct), col.marginR, y, { font: "F2", size: 7.2, color: [0.08, 0.48, 0.22] });
    y -= 24;
  }

  // === CATEGORY BREAKDOWN ===
  if (categories.length) {
    ensureSpace(64 + categories.length * 14);
    text("CATEGORY SUMMARY (EX-GST)", MARGIN, y, { font: "F2", size: 7.6, color: [0.1, 0.09, 0.08] });
    y -= 8;
    roundFill(MARGIN, y - 16, CONTENT_W, 17, 5, [0.91, 0.89, 0.86]);
    text("CATEGORY", MARGIN + 8, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    textRight("NET QTY", MARGIN + 190, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    textRight("REV (EX-GST)", MARGIN + 290, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    textRight("VERIFIED COST", MARGIN + 382, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    textRight("PROFIT (EX-GST)", MARGIN + 474, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    textRight("MARGIN", PAGE_W - MARGIN - 8, y - 10, { font: "F2", size: 6.4, color: [0.22, 0.2, 0.18] });
    y -= 22;
    categories.forEach((c) => {
      text(c.category, MARGIN + 8, y, { font: "F2", size: 7.3, color: [0.12, 0.1, 0.09] });
      textRight(String(c.netUnits), MARGIN + 190, y, { font: "F1", size: 7.2, color: [0.25, 0.22, 0.2] });
      textRight(fmtRs(c.revenueExGst), MARGIN + 290, y, { font: "F1", size: 7.2, color: [0.18, 0.16, 0.14] });
      textRight(fmtRs(c.verifiedCostExGst), MARGIN + 382, y, { font: "F1", size: 7.2, color: [0.28, 0.25, 0.22] });
      textRight(c.verifiedProfitExGst != null ? fmtRs(c.verifiedProfitExGst) : "-", MARGIN + 474, y, { font: "F2", size: 7.2, color: [0.08, 0.48, 0.22] });
      textRight(fmtPct(c.verifiedMarginPct), PAGE_W - MARGIN - 8, y, { font: "F1", size: 7.1, color: [0.25, 0.22, 0.2] });
      y -= 13.5;
    });
    y -= 10;
  }

  // === TOP PROFIT PRODUCTS ===
  if (topProducts.length) {
    ensureSpace(46);
    text("TOP PRODUCTS IN PERIOD (BY VERIFIED PROFIT)", MARGIN, y, { font: "F2", size: 7.6, color: [0.1, 0.09, 0.08] });
    y -= 8;
    const drawProdHead = () => {
      roundFill(MARGIN, y - 16, CONTENT_W, 17, 5, [0.91, 0.89, 0.86]);
      text("PRODUCT", MARGIN + 8, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      text("CODE", MARGIN + 210, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      textRight("QTY", MARGIN + 290, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      textRight("REV (EX-GST)", MARGIN + 370, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      textRight("PROFIT (EX-GST)", MARGIN + 468, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      textRight("MARGIN", PAGE_W - MARGIN - 8, y - 10, { font: "F2", size: 6.3, color: [0.22, 0.2, 0.18] });
      y -= 22;
    };
    drawProdHead();
    topProducts.forEach((p, idx) => {
      if (y - 16 < MARGIN + 34) {
        ensureSpace(24);
        drawProdHead();
      }
      if (idx % 2 === 1) rectFill(MARGIN, y - 4, CONTENT_W, 13, 0.982, 0.976, 0.97);
      text(truncateText(p.name, 36), MARGIN + 8, y, { font: "F1", size: 7.1, color: [0.14, 0.12, 0.1] });
      text(p.id, MARGIN + 210, y, { font: "F3", size: 6.9, color: [0.35, 0.32, 0.29] });
      textRight(String(p.netUnits), MARGIN + 290, y, { font: "F1", size: 7.1, color: [0.28, 0.25, 0.22] });
      textRight(fmtRs(p.revenueExGst), MARGIN + 370, y, { font: "F1", size: 7, color: [0.2, 0.18, 0.16] });
      textRight(p.profitExGst != null ? fmtRs(p.profitExGst) : "Verify cost", MARGIN + 468, y, { font: p.profitExGst != null ? "F2" : "F1", size: 7, color: p.profitExGst == null ? [0.58, 0.4, 0.08] : p.profitExGst >= 0 ? [0.08, 0.48, 0.22] : [0.75, 0.15, 0.15] });
      textRight(fmtPct(p.marginPct), PAGE_W - MARGIN - 8, y, { font: "F1", size: 7, color: [0.28, 0.25, 0.22] });
      y -= 11.4;
    });
  }

  drawFooter();
  pushPage();

  // Assemble PDF 1.4 with exact xref offsets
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

export function downloadProfitReportPdf(report, store = null) {
  const period = String(report?.range?.period || "monthly").toUpperCase();
  const short = String(report?.range?.shortLabel || "report").replace(/[^a-zA-Z0-9._-]+/g, "-");
  const blob = new Blob([buildProfitReportPdfBytes(report, store)], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `AD-STYLE-${period}-PROFIT-${short}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
