import mongoose from "mongoose";
import CloudVariantInventory from "../models/CloudVariantInventory.js";
import Order from "../models/Order.js";
import { isCommerceSqlUnavailable } from "../config/customerCommerce.js";
import { commerceSqlEnabled, getCommercePool, sql } from "./commerceSql.js";
import { getProduct as getSigmaProduct } from "./sigma.js";

const DEFAULT_LEASE_MS = 120_000;
const BASE_RETRY_SECONDS = 30;
const MAX_RETRY_SECONDS = 1800;

export const OFFLINE_CONFLICT_NOTE_PREFIX = "[OFFLINE-CLOUD-CONFLICT";
export const ALLOWED_SQL_PAYMENT_METHODS = Object.freeze(new Set([
  "cod",
  "upi",
  "card",
  "netbanking",
  "wallet",
  "razorpay",
]));

export function computeBackoffMs(attempts) {
  const exp = Math.max(0, Math.min(8, Number(attempts || 1) - 1));
  return Math.min(MAX_RETRY_SECONDS, BASE_RETRY_SECONDS * (2 ** exp)) * 1000;
}

export function cloudSaleIdempotencyKey(cloudOrderId, lineNo) {
  return `cloud-sale:${String(cloudOrderId)}:${Number(lineNo)}`;
}

export function cloudPaymentIdempotencyKey(cloudOrderId) {
  return `cloud-pay:${String(cloudOrderId)}`;
}

/**
 * Escapes T-SQL LIKE wildcards (including `[` and `]`) when building literal prefix patterns.
 * Prefer exact prefix checks (`LEFT(col, N) = @prefix`) in SQL; this helper protects any LIKE usage.
 */
export function escapeSqlLikeLiteral(value) {
  return String(value ?? "").replace(/([\\_%[\]])/g, "\\$1");
}

export function isConflictOrderNote(notes) {
  return String(notes || "").trim().startsWith(OFFLINE_CONFLICT_NOTE_PREFIX);
}

export function extractConflictCodeFromNote(notes) {
  const match = String(notes || "").match(/^\[OFFLINE-CLOUD-CONFLICT:([^\]]+)\]/);
  return match ? match[1].trim().slice(0, 120) : "insufficient_stock";
}

/**
 * Normalizes Razorpay payment methods into the exact allowlist enforced by
 * `CK_CustomerOrders_PaymentMethod` without losing the original method metadata.
 */
export function normalizeSqlPaymentMethod(rawMethod) {
  const original = String(rawMethod || "").trim().toLowerCase();
  if (ALLOWED_SQL_PAYMENT_METHODS.has(original)) {
    return { sqlMethod: original, originalMethod: original, normalized: false };
  }
  return { sqlMethod: "razorpay", originalMethod: original || "unknown", normalized: true };
}

/**
 * Builds a sanitized payment metadata object for `dbo.PaymentTransactions.PaymentDetailsJson`
 * and `dbo.Orders.StatusHistoryJson`. Never stores raw card numbers, CVV, or secrets.
 */
export function buildSafePaymentDetailsJson(order, { sqlMethod, originalMethod, normalized, providerOrderId, providerPaymentId }) {
  const raw = order?.payment?.details && typeof order.payment.details === "object" ? order.payment.details : {};
  const payload = {
    provider: "razorpay",
    method: sqlMethod,
    originalMethod,
    methodNormalized: Boolean(normalized),
    ...(providerOrderId ? { providerOrderId } : {}),
    ...(providerPaymentId ? { providerPaymentId } : {}),
    ...(raw.vpa ? { vpa: String(raw.vpa).slice(0, 120) } : {}),
    ...(raw.bank ? { bank: String(raw.bank).slice(0, 80) } : {}),
    ...(raw.wallet ? { wallet: String(raw.wallet).slice(0, 80) } : {}),
    ...(raw.cardNetwork ? { cardNetwork: String(raw.cardNetwork).slice(0, 40) } : {}),
    ...(raw.cardType ? { cardType: String(raw.cardType).slice(0, 40) } : {}),
    ...(raw.cardLast4 ? { cardLast4: String(raw.cardLast4).slice(0, 4) } : {}),
    ...(raw.upiTransactionId ? { upiTransactionId: String(raw.upiTransactionId).slice(0, 120) } : {}),
    ...(raw.rrn ? { rrn: String(raw.rrn).slice(0, 80) } : {}),
    ...(typeof raw.fee === "number" && Number.isFinite(raw.fee) ? { fee: raw.fee } : {}),
    ...(typeof raw.tax === "number" && Number.isFinite(raw.tax) ? { tax: raw.tax } : {}),
    ...(raw.email ? { email: String(raw.email).slice(0, 160) } : {}),
    ...(raw.contact ? { contact: String(raw.contact).slice(0, 20) } : {}),
  };
  return JSON.stringify(payload);
}

/**
 * Resolves a guaranteed non-empty ColourName for `dbo.StockMovements` (`CK_StockMovements_Snapshot`)
 * using verified SQL variant / order item / catalogue fallback. Returns "" if none exists so callers
 * can fail safely BEFORE committing.
 */
export function resolveStockMovementColourName(variant, item, catalogueFallbackColour = "") {
  const candidates = [
    variant?.ColourName,
    item?.colorName,
    item?.colourName,
    catalogueFallbackColour,
  ];
  for (const candidate of candidates) {
    const trimmed = String(candidate || "").trim();
    if (trimmed) return trimmed.slice(0, 80);
  }
  return "";
}

function isDuplicateKeySqlError(error) {
  return error?.number === 2601 || error?.number === 2627 || error?.originalError?.number === 2601 || error?.originalError?.number === 2627;
}

function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Default read-only Sigma stock checker. NEVER writes to AD_STYLES2026.
 */
async function defaultReadSigmaStock(sigmaProductId) {
  const id = String(sigmaProductId || "").trim();
  if (!id) return null;
  const prod = await getSigmaProduct(id);
  if (!prod) return null;
  return Number(prod.stock);
}

/**
 * Pre-fetches read-only Sigma stock levels OUTSIDE the Commerce SQL write transaction
 * so slow or timed-out Sigma reads never hold `UPDLOCK, HOLDLOCK` on Commerce inventory rows.
 */
async function prefetchSigmaStocks(items, { targetPool, sqlLib, readSigmaStock }) {
  const sigmaIdByWebsiteId = new Map();
  const missingWebsiteIds = [];
  for (const item of items) {
    const direct = String(item?.sigmaProductId || "").trim();
    const webId = String(item?.productId || "").trim();
    if (direct && webId) {
      sigmaIdByWebsiteId.set(webId, direct);
    } else if (webId && !sigmaIdByWebsiteId.has(webId)) {
      missingWebsiteIds.push(webId);
    }
  }

  // Unlocked read to discover SigmaProductId for items that didn't carry it.
  if (missingWebsiteIds.length && typeof targetPool?.request === "function") {
    try {
      for (const webId of missingWebsiteIds) {
        const res = await targetPool.request()
          .input("websiteId", sqlLib.NVarChar(80), webId)
          .query(`SELECT TOP 1 SigmaProductId FROM dbo.Products WHERE WebsiteId = @websiteId;`);
        const found = String(res?.recordset?.[0]?.SigmaProductId || "").trim();
        if (found) sigmaIdByWebsiteId.set(webId, found);
      }
    } catch {
      // Leave unresolved; locked transaction check will safely catch missing variant/Sigma state.
    }
  }

  const uniqueSigmaIds = [...new Set([...sigmaIdByWebsiteId.values()].filter(Boolean))];
  const stockBySigmaId = new Map();
  const errorsBySigmaId = new Map();
  for (const sigmaId of uniqueSigmaIds) {
    try {
      const value = await readSigmaStock(sigmaId);
      if (value === null || value === undefined || !Number.isFinite(Number(value))) {
        stockBySigmaId.set(sigmaId, null);
      } else {
        stockBySigmaId.set(sigmaId, Number(value));
      }
    } catch (error) {
      stockBySigmaId.set(sigmaId, null);
      errorsBySigmaId.set(sigmaId, String(error?.code || error?.message || "sigma_read_failed").slice(0, 80));
    }
  }
  return { sigmaIdByWebsiteId, stockBySigmaId, errorsBySigmaId };
}

/**
 * Default SQL sync executor targeting AD_STYLE_COMMERCE in ONE atomic transaction.
 * NEVER calls applyProviderResult() for an already-paid cloud order.
 * Uses IdempotencyKey = `cloud-sale:${cloudOrderId}:${lineNo}` so SQL stock decreases exactly once.
 */
export async function executeCloudOrderSqlSync(order, {
  pool = null,
  sqlLib = sql,
  readSigmaStock = defaultReadSigmaStock,
  lookupCatalogueColour = async () => "",
  now = new Date(),
} = {}) {
  const targetPool = pool || await getCommercePool();
  const orderId = String(order._id);
  const providerOrderId = String(order.payment?.providerOrderId || "").trim();
  const providerPaymentId = String(order.payment?.providerPaymentId || order.payment?.transactionId || "").trim();
  const items = order.items || [];

  // 1. External read-only Sigma check MUST run OUTSIDE the Commerce SQL write transaction.
  const sigmaPrefetch = await prefetchSigmaStocks(items, { targetPool, sqlLib, readSigmaStock });

  const { sqlMethod, originalMethod, normalized } = normalizeSqlPaymentMethod(order.payment?.method);
  const paymentDetailsJson = buildSafePaymentDetailsJson(order, {
    sqlMethod,
    originalMethod,
    normalized,
    providerOrderId,
    providerPaymentId,
  });

  const tx = new sqlLib.Transaction(targetPool);
  await tx.begin(sqlLib.ISOLATION_LEVEL.READ_COMMITTED);
  try {
    // 2. Idempotency & duplicate-payment check (OrderId, ProviderOrderId, AND ProviderPaymentId).
    const existingCheck = await new sqlLib.Request(tx)
      .input("orderId", sqlLib.Char(24), orderId)
      .input("providerOrderId", sqlLib.NVarChar(100), providerOrderId || null)
      .input("providerPaymentId", sqlLib.NVarChar(120), providerPaymentId || null)
      .query(`
        SELECT TOP 1
          o.OrderId,
          o.OrderNumber,
          o.Status,
          o.Notes,
          pt.ProviderOrderId,
          pt.ProviderPaymentId
        FROM dbo.Orders o
        LEFT JOIN dbo.PaymentTransactions pt ON pt.OrderId = o.OrderId AND pt.Provider = N'razorpay'
        WHERE o.OrderId = @orderId
           OR (@providerOrderId IS NOT NULL AND pt.ProviderOrderId = @providerOrderId)
           OR (@providerPaymentId IS NOT NULL AND pt.ProviderPaymentId = @providerPaymentId)
        ORDER BY CASE WHEN o.OrderId = @orderId THEN 0 ELSE 1 END;
      `);

    if (existingCheck.recordset?.length) {
      const existing = existingCheck.recordset[0];
      const existingOrderId = String(existing.OrderId).trim();
      const existingOrderNumber = String(existing.OrderNumber).trim();
      const existingStatus = String(existing.Status).trim();
      const existingNotes = String(existing.Notes || "");
      const existingPaymentId = String(existing.ProviderPaymentId || "").trim();
      const existingProviderOrderId = String(existing.ProviderOrderId || "").trim();

      if (existingOrderId !== orderId) {
        // Permanent manual-review conflict (NEVER loop on unique-key retry!).
        const isDupPayment = Boolean(providerPaymentId && existingPaymentId === providerPaymentId);
        const conflictCode = isDupPayment
          ? `duplicate_provider_payment_id:${existingOrderNumber || existingOrderId}`
          : `duplicate_provider_order_id:${existingOrderNumber || existingOrderId}`;
        await tx.commit();
        return {
          outcome: "duplicate_payment_conflict",
          sqlOrderId: existingOrderId,
          sqlOrderNumber: existingOrderNumber,
          sqlStatus: existingStatus,
          conflictCode,
          duplicateProviderOrderId: existingProviderOrderId,
          duplicateProviderPaymentId: existingPaymentId,
        };
      }

      // Same order already committed in SQL — preserve conflict classification across crash-retries!
      if (isConflictOrderNote(existingNotes)) {
        await tx.commit();
        return {
          outcome: "already_synced_conflict",
          sqlOrderId: existingOrderId,
          sqlOrderNumber: existingOrderNumber,
          sqlStatus: existingStatus,
          conflictCode: extractConflictCodeFromNote(existingNotes),
        };
      }

      await tx.commit();
      return {
        outcome: "already_synced",
        sqlOrderId: existingOrderId,
        sqlOrderNumber: existingOrderNumber,
        sqlStatus: existingStatus,
      };
    }

    // 3. Detect whether optional migration 005 PaymentDetailsJson column exists.
    const colCheck = await new sqlLib.Request(tx).query(`
      SELECT CASE WHEN COL_LENGTH(N'dbo.PaymentTransactions', N'PaymentDetailsJson') IS NULL THEN 0 ELSE 1 END AS HasDetails;
    `);
    const hasPaymentDetailsColumn = Number(colCheck?.recordset?.[0]?.HasDetails || 0) === 1;

    // 4. Resolve SQL products/colours/variants in deterministic order with UPDLOCK, HOLDLOCK
    //    and REVALIDATE Commerce inventory under lock against pre-fetched Sigma stock.
    const indexedItems = items.map((item, lineNo) => ({ item, lineNo }))
      .sort((a, b) => {
        const ka = `${a.item.productId || ""}|${a.item.colorName || ""}|${a.item.size || ""}`.toLowerCase();
        const kb = `${b.item.productId || ""}|${b.item.colorName || ""}|${b.item.size || ""}`.toLowerCase();
        return ka.localeCompare(kb) || (a.lineNo - b.lineNo);
      });

    const resolvedLines = [];
    let conflictReason = "";

    for (const { item, lineNo } of indexedItems) {
      const variantReq = new sqlLib.Request(tx)
        .input("websiteId", sqlLib.NVarChar(80), String(item.productId || ""))
        .input("colourName", sqlLib.NVarChar(80), String(item.colorName || ""))
        .input("size", sqlLib.NVarChar(12), String(item.size || ""))
        .query(`
          SELECT TOP 1
            v.VariantId,
            v.ProductId,
            v.OnHandQty,
            p.SigmaProductId,
            p.Name AS ProductName,
            c.Name AS ColourName,
            v.Size,
            COALESCE(NULLIF(v.VariantSku, N''), CONCAT(p.WebsiteId, N'-', v.Size)) AS VariantSku
          FROM dbo.ProductVariantInventory v WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.Products p ON p.ProductId = v.ProductId
          INNER JOIN dbo.ProductColours c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId
          WHERE p.WebsiteId = @websiteId
            AND LOWER(LTRIM(RTRIM(c.Name))) = LOWER(LTRIM(RTRIM(@colourName)))
            AND LOWER(LTRIM(RTRIM(v.Size))) = LOWER(LTRIM(RTRIM(@size)))
            AND v.IsActive = 1;
        `);
      const variant = (await variantReq).recordset?.[0] || null;
      if (!variant) {
        conflictReason = conflictReason || `variant_not_found:${item.productId}:${item.colorName}:${item.size}`;
        resolvedLines.push({ lineNo, item, variant: null, sigmaStock: null });
        continue;
      }

      // Revalidate Commerce SQL inventory under UPDLOCK, HOLDLOCK.
      if (Number(variant.OnHandQty) < Number(item.quantity)) {
        conflictReason = conflictReason || `insufficient_commerce_stock:${item.productId}:${item.size}`;
      }

      // Evaluate pre-fetched Sigma stock safely (never run Sigma RPC inside SQL tx!).
      const sigmaId = String(variant.SigmaProductId || item.sigmaProductId || sigmaPrefetch.sigmaIdByWebsiteId.get(String(item.productId || "")) || "").trim();
      let sigmaStock = null;
      if (sigmaId) {
        if (!sigmaPrefetch.stockBySigmaId.has(sigmaId)) {
          conflictReason = conflictReason || `sigma_stock_unverified:${item.productId}:${item.size}`;
        } else {
          sigmaStock = sigmaPrefetch.stockBySigmaId.get(sigmaId);
          if (sigmaStock === null) {
            const readErr = sigmaPrefetch.errorsBySigmaId.get(sigmaId);
            conflictReason = conflictReason || (readErr ? `sigma_stock_unverified:${readErr}` : `sigma_stock_unverified:${item.productId}:${item.size}`);
          } else if (sigmaStock < Number(item.quantity)) {
            conflictReason = conflictReason || `insufficient_sigma_stock:${item.productId}:${item.size}`;
          }
        }
      }
      resolvedLines.push({ lineNo, item, variant, sigmaStock });
    }

    // Restore original line ordering for clean inserts.
    resolvedLines.sort((a, b) => a.lineNo - b.lineNo);

    const isConflict = Boolean(conflictReason);
    // Guarantee non-empty ColourName BEFORE any stock deduction / movement insert.
    if (!isConflict) {
      for (const line of resolvedLines) {
        let fallbackColour = "";
        if (!String(line.variant?.ColourName || line.item?.colorName || line.item?.colourName || "").trim()) {
          fallbackColour = await lookupCatalogueColour(line.item.productId);
        }
        const safeColour = resolveStockMovementColourName(line.variant, line.item, fallbackColour);
        if (!safeColour) {
          throw new Error(`Cannot commit StockMovement without verified non-empty ColourName for ${line.item.productId} (${line.item.size}).`);
        }
        line.safeColourName = safeColour;
      }
    }

    // dbo.Orders CHECK constraint allows: pending, confirmed, processing, shipped, delivered, cancelled.
    // Conflict orders MUST stay 'pending' (NEVER falsely 'confirmed') with explicit manual review note + alert.
    const sqlOrderStatus = isConflict ? "pending" : "confirmed";
    const notePrefix = isConflict ? `${OFFLINE_CONFLICT_NOTE_PREFIX}:${conflictReason}] ` : "[CLOUD-FALLBACK] ";
    const methodNote = normalized ? ` (original payment method: ${originalMethod})` : "";
    const historyNote = isConflict
      ? `Paid – Stock Conflict – Manual Review (${conflictReason})${methodNote}. Do not ship until reviewed.`
      : `Synced from 24/7 cloud fallback with verified Razorpay payment${methodNote}; SQL stock deducted once.`;

    const statusHistory = [
      ...(order.statusHistory || []),
      {
        status: sqlOrderStatus,
        note: historyNote,
        at: now.toISOString(),
        by: "offline-sync",
        paymentDetails: JSON.parse(paymentDetailsJson),
      },
    ];

    // 5. Insert dbo.Orders (online website order — Source='storefront').
    await new sqlLib.Request(tx)
      .input("orderId", sqlLib.Char(24), orderId)
      .input("orderNumber", sqlLib.NVarChar(32), String(order.orderNumber))
      .input("customerId", sqlLib.Char(24), String(order.customer))
      .input("customerName", sqlLib.NVarChar(120), String(order.customerSnapshot?.name || "Customer").slice(0, 120))
      .input("customerEmail", sqlLib.NVarChar(160), String(order.customerSnapshot?.email || "").slice(0, 160))
      .input("customerPhone", sqlLib.NVarChar(20), String(order.customerSnapshot?.phone || "").slice(0, 20))
      .input("subtotal", sqlLib.Decimal(12, 2), roundMoney(order.subtotal))
      .input("discount", sqlLib.Decimal(12, 2), roundMoney(order.discount || 0))
      .input("couponCode", sqlLib.NVarChar(32), String(order.couponCode || "").slice(0, 32))
      .input("shippingFee", sqlLib.Decimal(12, 2), roundMoney(order.shippingFee || 0))
      .input("total", sqlLib.Decimal(12, 2), roundMoney(order.total))
      .input("currency", sqlLib.Char(3), String(order.currency || "INR").slice(0, 3))
      .input("paymentMethod", sqlLib.NVarChar(20), sqlMethod)
      .input("paidAt", sqlLib.DateTime2(3), order.payment?.paidAt ? new Date(order.payment.paidAt) : now)
      .input("shippingAddressJson", sqlLib.NVarChar(sqlLib.MAX), JSON.stringify(order.shippingAddress || {}))
      .input("status", sqlLib.NVarChar(20), sqlOrderStatus)
      .input("statusHistoryJson", sqlLib.NVarChar(sqlLib.MAX), JSON.stringify(statusHistory))
      .input("shippingJson", sqlLib.NVarChar(sqlLib.MAX), JSON.stringify(order.shipping || {}))
      .input("testMode", sqlLib.Bit, order.testMode ? 1 : 0)
      .input("notes", sqlLib.NVarChar(1000), `${notePrefix}${String(order.notes || "")}`.slice(0, 1000))
      .input("createdAt", sqlLib.DateTime2(3), order.createdAt ? new Date(order.createdAt) : now)
      .query(`
        INSERT dbo.Orders (
          OrderId, OrderNumber, CustomerId, CustomerName, CustomerEmail, CustomerPhone,
          Subtotal, Discount, CouponCode, ShippingFee, Total, Currency,
          PaymentMethod, PaymentStatus, PaidAt, ShippingAddressJson,
          Status, StatusHistoryJson, ShippingJson, TestMode, Source, Notes, CreatedAt, UpdatedAt
        )
        VALUES (
          @orderId, @orderNumber, @customerId, @customerName, @customerEmail, @customerPhone,
          @subtotal, @discount, @couponCode, @shippingFee, @total, @currency,
          @paymentMethod, N'paid', @paidAt, @shippingAddressJson,
          @status, @statusHistoryJson, @shippingJson, @testMode, N'storefront', @notes, @createdAt, SYSUTCDATETIME()
        );
      `);

    // 6. Insert dbo.OrderItems.
    for (const line of resolvedLines) {
      const item = line.item;
      const v = line.variant;
      const colourForItem = line.safeColourName || String(v?.ColourName || item.colorName || item.colourName || "").trim();
      await new sqlLib.Request(tx)
        .input("orderId", sqlLib.Char(24), orderId)
        .input("lineNo", sqlLib.Int, line.lineNo)
        .input("productId", sqlLib.Int, v ? v.ProductId : null)
        .input("websiteId", sqlLib.NVarChar(80), String(item.productId || "").slice(0, 80))
        .input("variantId", sqlLib.BigInt, v ? v.VariantId : null)
        .input("sigmaProductId", sqlLib.NVarChar(16), (v?.SigmaProductId || item.sigmaProductId || "").trim() || null)
        .input("name", sqlLib.NVarChar(160), String(item.name || "Product").slice(0, 160))
        .input("sku", sqlLib.NVarChar(60), String(v?.VariantSku || item.sku || item.productId).slice(0, 60))
        .input("image", sqlLib.NVarChar(500), String(item.image || "").slice(0, 500))
        .input("colourName", sqlLib.NVarChar(80), colourForItem.slice(0, 80))
        .input("size", sqlLib.NVarChar(12), String(v?.Size || item.size || "").slice(0, 12))
        .input("quantity", sqlLib.Int, Number(item.quantity))
        .input("unitPrice", sqlLib.Decimal(12, 2), roundMoney(item.unitPrice))
        .input("lineTotal", sqlLib.Decimal(12, 2), roundMoney(item.lineTotal))
        .input("category", sqlLib.NVarChar(60), String(item.category || "").slice(0, 60))
        .query(`
          INSERT dbo.OrderItems (
            OrderId, [LineNo], ProductId, WebsiteId, VariantId, SigmaProductId,
            Name, Sku, Image, ColourName, Size, Quantity, UnitPrice, LineTotal, Category
          )
          VALUES (
            @orderId, @lineNo, @productId, @websiteId, @variantId, @sigmaProductId,
            @name, @sku, @image, @colourName, @size, @quantity, @unitPrice, @lineTotal, @category
          );
        `);
    }

    // 7. Insert dbo.PaymentTransactions with original Razorpay IDs and PaymentDetailsJson (when column exists).
    const ptReq = new sqlLib.Request(tx)
      .input("orderId", sqlLib.Char(24), orderId)
      .input("providerOrderId", sqlLib.NVarChar(100), providerOrderId || null)
      .input("providerPaymentId", sqlLib.NVarChar(120), providerPaymentId || null)
      .input("idempotencyKey", sqlLib.NVarChar(160), cloudPaymentIdempotencyKey(orderId))
      .input("amount", sqlLib.Decimal(12, 2), roundMoney(order.total))
      .input("currency", sqlLib.Char(3), String(order.currency || "INR").slice(0, 3));
    if (hasPaymentDetailsColumn) {
      ptReq.input("paymentDetailsJson", sqlLib.NVarChar(sqlLib.MAX), paymentDetailsJson);
    }
    const ptRes = await ptReq.query(hasPaymentDetailsColumn
      ? `
        INSERT dbo.PaymentTransactions (
          OrderId, AttemptNo, Provider, ProviderOrderId, ProviderPaymentId,
          IdempotencyKey, Status, Amount, Currency, PaymentDetailsJson
        )
        OUTPUT INSERTED.PaymentTransactionId
        VALUES (
          @orderId, 1, N'razorpay', @providerOrderId, @providerPaymentId,
          @idempotencyKey, N'paid', @amount, @currency, @paymentDetailsJson
        );
      `
      : `
        INSERT dbo.PaymentTransactions (
          OrderId, AttemptNo, Provider, ProviderOrderId, ProviderPaymentId,
          IdempotencyKey, Status, Amount, Currency
        )
        OUTPUT INSERTED.PaymentTransactionId
        VALUES (
          @orderId, 1, N'razorpay', @providerOrderId, @providerPaymentId,
          @idempotencyKey, N'paid', @amount, @currency
        );
      `);
    const paymentTransactionId = ptRes.recordset?.[0]?.PaymentTransactionId;
    if (paymentTransactionId) {
      await new sqlLib.Request(tx)
        .input("orderId", sqlLib.Char(24), orderId)
        .input("ptId", sqlLib.BigInt, paymentTransactionId)
        .query(`UPDATE dbo.Orders SET CurrentPaymentTransactionId = @ptId WHERE OrderId = @orderId;`);
    }

    // 8. Inventory deduction (EXACTLY ONCE via IdempotencyKey) — ONLY if no stock conflict!
    if (!isConflict) {
      for (const line of resolvedLines) {
        const v = line.variant;
        const item = line.item;
        const qty = Number(item.quantity);
        const moveKey = cloudSaleIdempotencyKey(orderId, line.lineNo);

        const moveCheck = await new sqlLib.Request(tx)
          .input("moveKey", sqlLib.NVarChar(160), moveKey)
          .query(`SELECT 1 AS ExistsRow FROM dbo.StockMovements WHERE IdempotencyKey = @moveKey;`);
        if (moveCheck.recordset?.length) continue;

        const decRes = await new sqlLib.Request(tx)
          .input("variantId", sqlLib.BigInt, v.VariantId)
          .input("qty", sqlLib.Int, qty)
          .query(`
            UPDATE dbo.ProductVariantInventory
            SET OnHandQty = OnHandQty - @qty, UpdatedAt = SYSUTCDATETIME()
            OUTPUT DELETED.OnHandQty AS BeforeQty, INSERTED.OnHandQty AS AfterQty
            WHERE VariantId = @variantId AND OnHandQty >= @qty;
          `);
        const updatedRow = decRes.recordset?.[0];
        if (!updatedRow) {
          throw new Error(`Concurrent SQL stock conflict during sync for variant ${v.VariantId}`);
        }

        await new sqlLib.Request(tx)
          .input("variantId", sqlLib.BigInt, v.VariantId)
          .input("orderId", sqlLib.Char(24), orderId)
          .input("lineNo", sqlLib.Int, line.lineNo)
          .input("moveKey", sqlLib.NVarChar(160), moveKey)
          .input("websiteId", sqlLib.NVarChar(80), String(item.productId || "").slice(0, 80))
          .input("productName", sqlLib.NVarChar(160), String(v.ProductName || item.name || "Product").slice(0, 160))
          .input("variantSku", sqlLib.NVarChar(60), String(v.VariantSku || item.sku || item.productId).slice(0, 60))
          .input("colourName", sqlLib.NVarChar(80), line.safeColourName)
          .input("size", sqlLib.NVarChar(12), String(v.Size || item.size || "").slice(0, 12))
          .input("delta", sqlLib.Int, -qty)
          .input("beforeQty", sqlLib.Int, Number(updatedRow.BeforeQty))
          .input("afterQty", sqlLib.Int, Number(updatedRow.AfterQty))
          .input("reason", sqlLib.NVarChar(500), `24/7 cloud fallback online order ${order.orderNumber}`)
          .query(`
            INSERT dbo.StockMovements (
              VariantId, MovementType, OrderId, [LineNo], IdempotencyKey,
              WebsiteId, ProductName, VariantSku, ColourName, Size,
              QuantityDelta, BeforeQty, AfterQty, Reason, ChangedBy
            )
            VALUES (
              @variantId, N'sale', @orderId, @lineNo, @moveKey,
              @websiteId, @productName, @variantSku, @colourName, @size,
              @delta, @beforeQty, @afterQty, @reason, N'offline-sync'
            );
          `);
      }
    }

    // 9. Admin notification (high-priority alert for stock conflicts).
    await new sqlLib.Request(tx)
      .input("type", sqlLib.NVarChar(20), isConflict ? "out-of-stock" : "order")
      .input("title", sqlLib.NVarChar(120), isConflict
        ? `PAID STOCK CONFLICT: ${order.orderNumber}`.slice(0, 120)
        : `Cloud order synced: ${order.orderNumber}`.slice(0, 120))
      .input("message", sqlLib.NVarChar(1000), isConflict
        ? `Paid online order (${providerPaymentId || "verified"}) has insufficient live stock (${conflictReason}). Preserved for manual review.`.slice(0, 1000)
        : `Paid online website order synced cleanly to Commerce SQL.`.slice(0, 1000))
      .input("link", sqlLib.NVarChar(500), `/orders/${orderId}`)
      .query(`
        INSERT dbo.AdminNotifications (Type, Title, Message, Link)
        VALUES (@type, @title, @message, @link);
      `);

    await tx.commit();
    return {
      outcome: isConflict ? "stock_conflict" : "synced",
      sqlOrderId: orderId,
      sqlOrderNumber: String(order.orderNumber),
      conflictCode: conflictReason,
      sqlMethod,
      originalMethod,
      paymentDetailsPersisted: hasPaymentDetailsColumn,
    };
  } catch (error) {
    await tx.rollback().catch(() => {});
    // Convert simultaneous unique-key race on ProviderPaymentId / ProviderOrderId into permanent manual review.
    if (isDuplicateKeySqlError(error) && /ProviderPayment|ProviderOrder/i.test(String(error?.message || ""))) {
      return {
        outcome: "duplicate_payment_conflict",
        sqlOrderId: "",
        sqlOrderNumber: "",
        conflictCode: "duplicate_provider_payment_race",
      };
    }
    throw error;
  }
}

export function createOfflineOrderSyncService({
  orderModel = Order,
  variantModel = CloudVariantInventory,
  mongooseRef = mongoose,
  pingSql = async () => {
    if (!commerceSqlEnabled()) return false;
    const pool = await getCommercePool();
    await pool.request().query("SELECT 1 AS ok");
    return true;
  },
  syncOrderToSql = executeCloudOrderSqlSync,
  leaseMs = DEFAULT_LEASE_MS,
} = {}) {
  async function claimNextOrder(now = new Date()) {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    return orderModel.findOneAndUpdate(
      {
        source: "CLOUD_FALLBACK",
        "payment.status": "paid",
        $or: [
          { "offlineSync.status": "paid_sql_sync_pending" },
          {
            "offlineSync.status": "sql_sync_failed_retry",
            $or: [
              { "offlineSync.nextRetryAt": null },
              { "offlineSync.nextRetryAt": { $lte: now } },
            ],
          },
          {
            "offlineSync.status": "sql_sync_in_progress",
            "offlineSync.leaseUntil": { $lte: now },
          },
        ],
      },
      {
        $set: {
          "offlineSync.status": "sql_sync_in_progress",
          "offlineSync.leaseUntil": leaseUntil,
        },
        $inc: { "offlineSync.attempts": 1 },
      },
      { sort: { createdAt: 1 }, returnDocument: "after" },
    ).lean();
  }

  async function finalizeSyncedOrder(order, result, now = new Date()) {
    const session = await mongooseRef.startSession();
    try {
      await session.withTransaction(async () => {
        const updated = await orderModel.findOneAndUpdate(
          {
            _id: order._id,
            source: "CLOUD_FALLBACK",
            "offlineSync.status": { $ne: "synced_to_sql" },
          },
          {
            $set: {
              "offlineSync.status": "synced_to_sql",
              "offlineSync.sqlOrderId": String(result.sqlOrderId || order._id),
              "offlineSync.sqlOrderNumber": String(result.sqlOrderNumber || order.orderNumber),
              "offlineSync.syncedAt": now,
              "offlineSync.lastError": "",
              "offlineSync.leaseUntil": null,
              "offlineSync.nextRetryAt": null,
            },
            $push: {
              statusHistory: {
                status: order.status,
                note: `Synced to AD_STYLE_COMMERCE SQL (${result.sqlOrderNumber || order.orderNumber}).`,
                at: now,
                by: "offline-sync",
              },
            },
          },
          { session, returnDocument: "after" },
        );
        // Only decrement committedOfflineQty ONCE, strictly after SQL commit AND state transition!
        if (updated) {
          for (const item of order.items || []) {
            if (!item.variantKey) continue;
            await variantModel.updateOne(
              { variantKey: item.variantKey, committedOfflineQty: { $gte: item.quantity } },
              { $inc: { committedOfflineQty: -item.quantity } },
              { session },
            );
          }
        }
      });
    } finally {
      await session.endSession().catch(() => {});
    }
  }

  async function finalizeConflictOrder(order, result, now = new Date()) {
    const isDuplicatePayment = result.outcome === "duplicate_payment_conflict";
    const note = isDuplicatePayment
      ? `Paid – Duplicate Payment ID – Manual Review (${result.conflictCode || "duplicate_provider_payment_id"}). Do not retry automatically.`
      : `Paid – Stock Conflict – Manual Review (${result.conflictCode || "insufficient_stock"}). High-priority admin alert created.`;
    await orderModel.updateOne(
      { _id: order._id, source: "CLOUD_FALLBACK" },
      {
        $set: {
          status: "manual_review",
          "offlineSync.status": "paid_stock_conflict_manual_review",
          "offlineSync.sqlOrderId": String(result.sqlOrderId || ""),
          "offlineSync.sqlOrderNumber": String(result.sqlOrderNumber || ""),
          "offlineSync.conflictCode": String(result.conflictCode || "insufficient_stock").slice(0, 120),
          "offlineSync.lastError": "",
          "offlineSync.leaseUntil": null,
          "offlineSync.nextRetryAt": null,
        },
        $push: {
          statusHistory: {
            status: "manual_review",
            note,
            at: now,
            by: "offline-sync",
          },
        },
      },
    );
  }

  async function releaseForRetry(order, error, now = new Date()) {
    const attempts = Number(order.offlineSync?.attempts || 1);
    const delayMs = computeBackoffMs(attempts);
    await orderModel.updateOne(
      { _id: order._id, source: "CLOUD_FALLBACK", "offlineSync.status": "sql_sync_in_progress" },
      {
        $set: {
          "offlineSync.status": "sql_sync_failed_retry",
          "offlineSync.lastError": String(error?.message || error?.code || "sql_sync_failed").slice(0, 500),
          "offlineSync.leaseUntil": null,
          "offlineSync.nextRetryAt": new Date(now.getTime() + delayMs),
        },
      },
    );
  }

  return {
    async syncPendingBatch({ maxOrders = 10, now = new Date() } = {}) {
      let sqlHealthy = false;
      try {
        sqlHealthy = await pingSql();
      } catch {
        sqlHealthy = false;
      }
      if (!sqlHealthy) {
        return { sqlHealthy: false, synced: 0, conflicts: 0, failed: 0, alreadySynced: 0 };
      }

      const stats = { sqlHealthy: true, synced: 0, conflicts: 0, failed: 0, alreadySynced: 0 };
      for (let i = 0; i < maxOrders; i += 1) {
        const order = await claimNextOrder(now);
        if (!order) break;
        try {
          const result = await syncOrderToSql(order, { now });
          if (
            result.outcome === "stock_conflict"
            || result.outcome === "already_synced_conflict"
            || result.outcome === "duplicate_payment_conflict"
          ) {
            await finalizeConflictOrder(order, result, now);
            stats.conflicts += 1;
          } else {
            await finalizeSyncedOrder(order, result, now);
            if (result.outcome === "already_synced") stats.alreadySynced += 1;
            else stats.synced += 1;
          }
        } catch (error) {
          await releaseForRetry(order, error, now);
          stats.failed += 1;
          if (isCommerceSqlUnavailable(error)) break;
        }
      }
      return stats;
    },
  };
}

export const offlineOrderSyncService = createOfflineOrderSyncService();
