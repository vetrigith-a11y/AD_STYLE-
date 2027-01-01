import crypto from "node:crypto";
import { getCommercePool, invalidateCommercePool, sql } from "./commerceSql.js";
import { normalizeIndianPhone } from "../utils/phone.js";
import { isFatalSqlError, safeRollback } from "./sqlPoolLifecycle.js";

const OBJECT_ID = /^[a-f\d]{24}$/i;
const ORDER_STATUSES = new Set(["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"]);
const PAYMENT_METHODS = new Set(["cod", "upi", "card", "netbanking", "wallet", "razorpay"]);
const PAYMENT_STATUSES = new Set(["pending", "paid", "failed", "refunded"]);
const SOURCES = new Set(["storefront", "admin"]);
const MAX_CART_ITEMS = 50;
const SQL_TIME_ZONES = new Map([
  ["Asia/Kolkata", "India Standard Time"],
  ["UTC", "UTC"],
]);

function requireObjectId(value, label) {
  const id = String(value || "");
  if (!OBJECT_ID.test(id)) throw new TypeError(`${label} must be a 24-character hexadecimal ID.`);
  return id.toLowerCase();
}

function requireText(value, label, maxLength, { allowEmpty = false } = {}) {
  if (typeof value !== "string" || value.length > maxLength || (!allowEmpty && !value.trim())) {
    throw new TypeError(`${label} must be a non-empty string of at most ${maxLength} characters.`);
  }
  return value;
}

function requireInteger(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new TypeError(`${label} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function requireValidDate(value, label) {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new TypeError(`${label} must be a valid date.`);
  return parsed;
}

function requireMoney(value, label) {
  const parsed = Number(value);
  const cents = Math.round(parsed * 100);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isSafeInteger(cents) || Math.abs(parsed * 100 - cents) > 1e-7) {
    throw new TypeError(`${label} must be a non-negative amount with at most two decimal places.`);
  }
  return cents / 100;
}

function serializeJson(value, label, defaultValue, { allowArray = false } = {}) {
  const normalized = value === undefined ? defaultValue : value;
  if (!normalized || typeof normalized !== "object" || (!allowArray && Array.isArray(normalized))) {
    throw new TypeError(`${label} must be an object.`);
  }
  const serialized = JSON.stringify(normalized);
  if (serialized === undefined) throw new TypeError(`${label} must be JSON serializable.`);
  return serialized;
}

function parseJson(value, label, fallback) {
  if (value == null || value === "") return fallback;
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new Error(`Commerce SQL returned invalid ${label} JSON.`, { cause: error });
  }
}

function normalizeCartItems(items) {
  if (!Array.isArray(items) || items.length > MAX_CART_ITEMS) {
    throw new TypeError(`Cart items must be an array of at most ${MAX_CART_ITEMS} entries.`);
  }
  const seen = new Set();
  return items.map((item) => {
    const variantId = requireInteger(item?.variantId, "Cart variant ID", { min: 1 });
    if (seen.has(variantId)) throw new TypeError("Cart items must not contain duplicate variant IDs.");
    seen.add(variantId);
    return {
      variantId,
      quantity: requireInteger(item.quantity, "Cart quantity", { min: 1, max: 9 }),
    };
  });
}

function normalizeCartOptions(items) {
  if (!Array.isArray(items) || items.length > MAX_CART_ITEMS) {
    throw new TypeError(`Cart items must be an array of at most ${MAX_CART_ITEMS} entries.`);
  }
  return items.map((item) => {
    const productId = requireText(String(item?.productId ?? "").trim(), "Cart product ID", 80);
    const color = String(item?.color ?? "").trim();
    requireText(color, "Cart colour", 80, { allowEmpty: true });
    const size = requireText(String(item?.size ?? "").trim(), "Cart size", 12);
    const quantity = requireInteger(item.quantity, "Cart quantity", { min: 1, max: 9 });
    return { productId, color, size, quantity };
  });
}

function normalizeCheckoutOptions(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_CART_ITEMS) {
    throw new TypeError(`Checkout requires between 1 and ${MAX_CART_ITEMS} items.`);
  }
  const merged = new Map();
  for (const item of items) {
    const productId = requireText(String(item?.productId ?? "").trim(), "Checkout product ID", 80);
    const color = String(item?.color ?? "").trim();
    requireText(color, "Checkout colour", 80, { allowEmpty: true });
    const size = requireText(String(item?.size ?? "").trim(), "Checkout size", 12);
    const quantity = requireInteger(item.quantity, "Checkout quantity", { min: 1, max: 9 });
    const key = `${productId.toLowerCase()}\u0000${color.toLowerCase()}\u0000${size.toLowerCase()}`;
    const existing = merged.get(key);
    const combined = quantity + (existing?.quantity || 0);
    if (combined > 9) {
      const error = new TypeError("Choose a quantity of 9 or less for each product option.");
      error.code = "COMMERCE_CART_QUANTITY_EXCEEDED";
      throw error;
    }
    merged.set(key, { productId, color, size, quantity: combined });
  }
  return [...merged.values()];
}

function commerceError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_CART_ITEMS) {
    throw new TypeError(`An order must contain between 1 and ${MAX_CART_ITEMS} items.`);
  }

  return items.map((item, lineNo) => {
    const productId = item.productId == null ? null : requireInteger(item.productId, "Order item product ID", { min: 1, max: 2_147_483_647 });
    const variantId = item.variantId == null ? null : requireInteger(item.variantId, "Order item variant ID", { min: 1 });
    if (variantId != null && productId == null) throw new TypeError("An order item variant requires a product ID.");

    const quantity = requireInteger(item.quantity, "Order item quantity", { min: 1, max: 1_000_000 });
    const unitPrice = requireMoney(item.unitPrice, "Order item unit price");
    const lineTotal = requireMoney(item.lineTotal, "Order item line total");
    if (Math.round(unitPrice * quantity * 100) !== Math.round(lineTotal * 100)) {
      throw new TypeError("Order item line total must equal quantity multiplied by unit price.");
    }

    return {
      lineNo,
      productId,
      websiteId: requireText(item.websiteId, "Order item website ID", 80),
      variantId,
      sigmaProductId: item.sigmaProductId == null ? null : requireText(item.sigmaProductId, "Order item Sigma ID", 16),
      name: requireText(item.name, "Order item name", 160),
      sku: requireText(item.sku, "Order item SKU", 60),
      image: requireText(item.image ?? "", "Order item image", 500, { allowEmpty: true }),
      colourName: requireText(item.colourName, "Order item colour", 80),
      size: requireText(item.size, "Order item size", 12),
      quantity,
      unitPrice,
      lineTotal,
      category: requireText(item.category ?? "", "Order item category", 60, { allowEmpty: true }),
    };
  });
}

function normalizeOrder(order, items) {
  const orderId = requireObjectId(order.orderId, "Order ID");
  const customerId = requireObjectId(order.customerId, "Customer ID");
  const orderNumber = requireText(order.orderNumber, "Order number", 32);
  if (orderNumber.trim() !== orderNumber) throw new TypeError("Order number must not have surrounding whitespace.");

  const customer = order.customerSnapshot;
  if (!customer || typeof customer !== "object") throw new TypeError("Order customer snapshot is required.");
  const customerName = requireText(customer.name, "Customer name", 120);
  const customerEmail = requireText(customer.email, "Customer email", 160);
  const customerPhone = requireText(customer.phone ?? "", "Customer phone", 20, { allowEmpty: true });

  const subtotal = requireMoney(order.subtotal, "Order subtotal");
  const discount = requireMoney(order.discount ?? 0, "Order discount");
  const shippingFee = requireMoney(order.shippingFee ?? 0, "Order shipping fee");
  const total = requireMoney(order.total, "Order total");
  const itemSubtotalCents = items.reduce((sum, item) => sum + Math.round(item.lineTotal * 100), 0);
  if (itemSubtotalCents !== Math.round(subtotal * 100)) throw new TypeError("Order subtotal must equal the sum of its item totals.");
  if (Math.round((subtotal - discount + shippingFee) * 100) !== Math.round(total * 100)) {
    throw new TypeError("Order total must equal subtotal minus discount plus shipping fee.");
  }

  const currency = requireText(order.currency ?? "INR", "Order currency", 3);
  if (!/^[A-Z]{3}$/.test(currency)) throw new TypeError("Order currency must be a three-letter uppercase code.");
  if (!PAYMENT_METHODS.has(order.paymentMethod)) throw new TypeError("Order payment method is not supported.");
  if (!PAYMENT_STATUSES.has(order.paymentStatus)) throw new TypeError("Order payment status is not supported.");
  if (!ORDER_STATUSES.has(order.status)) throw new TypeError("Order status is not supported.");
  if (!SOURCES.has(order.source ?? "storefront")) throw new TypeError("Order source is not supported.");

  const paidAt = order.paidAt == null ? null : new Date(order.paidAt);
  if (paidAt && Number.isNaN(paidAt.getTime())) throw new TypeError("Order paidAt must be a valid date.");
  if (paidAt && !["paid", "refunded"].includes(order.paymentStatus)) {
    throw new TypeError("Order paidAt is only valid for paid or refunded orders.");
  }

  const couponId = order.couponId == null ? null : requireInteger(order.couponId, "Order coupon ID", { min: 1, max: 2_147_483_647 });
  return {
    orderId,
    orderNumber,
    customerId,
    customerName,
    customerEmail,
    customerPhone,
    subtotal,
    discount,
    couponId,
    couponCode: requireText(order.couponCode ?? "", "Order coupon code", 32, { allowEmpty: true }),
    shippingFee,
    total,
    currency,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    paidAt,
    shippingAddressJson: serializeJson(order.shippingAddress, "Shipping address", null),
    status: order.status,
    statusHistoryJson: serializeJson(order.statusHistory, "Order status history", [], { allowArray: true }),
    shippingJson: serializeJson(order.shipping, "Order shipping", {}),
    cancelReason: requireText(order.cancelReason ?? "", "Order cancellation reason", 500, { allowEmpty: true }),
    testMode: order.testMode === true,
    source: order.source ?? "storefront",
    notes: requireText(order.notes ?? "", "Order notes", 1000, { allowEmpty: true }),
  };
}

function bind(request, params) {
  for (const [name, [type, value]] of Object.entries(params)) request.input(name, type, value);
  return request;
}

async function query(runner, driver, statement, params = {}) {
  const request = bind(new driver.Request(runner), params);
  return request.query(statement);
}

function createTransactionManager({ getPool, driver, onFatalError = null }) {
  async function run(work, { isolationLevel = driver.ISOLATION_LEVEL.SERIALIZABLE } = {}) {
    const pool = await getPool();
    const transaction = new driver.Transaction(pool);
    let begun = false;
    try {
      await transaction.begin(isolationLevel);
      begun = true;
      const result = await work(transaction);
      await transaction.commit();
      begun = false;
      return result;
    } catch (error) {
      if (isFatalSqlError(error) && typeof onFatalError === "function") {
        onFatalError(error);
      }
      if (begun) {
        await safeRollback(transaction, {
          label: "Commerce SQL",
          originalError: error,
        });
      }
      throw error;
    }
  }

  function use(transaction, work) {
    return transaction ? work(transaction) : run(work);
  }

  return { run, use };
}

function hydrateCartItem(row) {
  return {
    lineNo: Number(row.LineNo),
    variantId: String(row.VariantId),
    quantity: Number(row.Quantity),
  };
}

const CART_COLUMNS = "CustomerId, UpdatedAt";
const ORDER_COLUMNS = `o.OrderId, o.OrderNumber, o.CustomerId, o.CustomerName, o.CustomerEmail, o.CustomerPhone,
  o.Subtotal, o.Discount, o.CouponId, o.CouponCode, o.ShippingFee, o.Total, o.Currency, o.PaymentMethod, o.PaymentStatus,
  o.CurrentPaymentTransactionId, t.Provider AS PaymentProvider, t.ProviderOrderId, t.ProviderPaymentId, o.PaidAt,
  o.ShippingAddressJson, o.Status, o.StatusHistoryJson, o.ShippingJson, o.CancelReason, o.TestMode, o.Source, o.Notes,
  o.CreatedAt, o.UpdatedAt,
  (SELECT MIN(r.ExpiresAt) FROM dbo.OrderReservations AS r
    WHERE r.OrderId = o.OrderId AND r.ReservationState = N'active' AND r.ExpiresAt > SYSUTCDATETIME()) AS ReservationExpiresAt,
  CONVERT(bit, CASE WHEN EXISTS (
    SELECT 1 FROM dbo.OrderReservations AS r
    WHERE r.OrderId = o.OrderId AND r.ReservationState = N'committed'
  ) THEN 1 ELSE 0 END) AS InventoryCommitted`;

function extractPaymentDetailsFromHistory(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (entry?.paymentDetails && typeof entry.paymentDetails === "object" && !Array.isArray(entry.paymentDetails)) {
      return entry.paymentDetails;
    }
  }
  return null;
}

function hydrateOrder(row) {
  const statusHistory = parseJson(row.StatusHistoryJson, "order status history", []);
  const columnDetails = row.PaymentDetailsJson
    ? parseJson(row.PaymentDetailsJson, "payment details", null)
    : null;
  return {
    orderId: row.OrderId,
    orderNumber: row.OrderNumber,
    customerId: row.CustomerId,
    customerSnapshot: {
      name: row.CustomerName,
      email: row.CustomerEmail,
      phone: row.CustomerPhone,
    },
    subtotal: Number(row.Subtotal),
    discount: Number(row.Discount),
    couponId: row.CouponId == null ? null : Number(row.CouponId),
    couponCode: row.CouponCode,
    shippingFee: Number(row.ShippingFee),
    total: Number(row.Total),
    currency: row.Currency,
    paymentMethod: row.PaymentMethod,
    paymentStatus: row.PaymentStatus,
    currentPaymentTransactionId: row.CurrentPaymentTransactionId == null ? null : Number(row.CurrentPaymentTransactionId),
    paymentProvider: row.PaymentProvider || "",
    providerOrderId: row.ProviderOrderId || "",
    providerPaymentId: row.ProviderPaymentId || "",
    paymentDetails: columnDetails || extractPaymentDetailsFromHistory(statusHistory),
    paidAt: row.PaidAt,
    shippingAddress: parseJson(row.ShippingAddressJson, "shipping address", {}),
    status: row.Status,
    statusHistory,
    shipping: parseJson(row.ShippingJson, "shipping", {}),
    cancelReason: row.CancelReason,
    testMode: Boolean(row.TestMode),
    source: row.Source,
    notes: row.Notes,
    createdAt: row.CreatedAt,
    updatedAt: row.UpdatedAt,
    reservationExpiresAt: row.ReservationExpiresAt || null,
    inventoryCommitted: Boolean(row.InventoryCommitted),
  };
}

function hydrateOrderItem(row) {
  return {
    lineNo: Number(row.LineNo),
    productId: row.ProductId == null ? null : Number(row.ProductId),
    productLegacyId: row.LegacyProductId || null,
    websiteId: row.WebsiteId,
    variantId: row.VariantId == null ? null : String(row.VariantId),
    sigmaProductId: row.SigmaProductId,
    name: row.Name,
    sku: row.Sku,
    image: row.Image,
    colourName: row.ColourName,
    size: row.Size,
    quantity: Number(row.Quantity),
    unitPrice: Number(row.UnitPrice),
    lineTotal: Number(row.LineTotal),
    category: row.Category,
  };
}

export function createCommerceRepositories({
  getPool = getCommercePool,
  driver = sql,
  onFatalError = (getPool === getCommercePool ? invalidateCommercePool : null),
} = {}) {
  const transactions = createTransactionManager({ getPool, driver, onFatalError });
  let paymentDetailsColPromise = null;

  async function hasPaymentDetailsColumn(runner) {
    if (!paymentDetailsColPromise) {
      paymentDetailsColPromise = query(runner, driver, "SELECT COL_LENGTH(N'dbo.PaymentTransactions', N'PaymentDetailsJson') AS Len;")
        .then((res) => res.recordset?.[0]?.Len != null)
        .catch(() => {
          paymentDetailsColPromise = null;
          return false;
        });
    }
    return paymentDetailsColPromise;
  }

  let variantSkuColPromise = null;
  async function hasVariantSkuColumn(runner) {
    if (!variantSkuColPromise) {
      variantSkuColPromise = query(runner, driver, "SELECT COL_LENGTH(N'dbo.ProductVariantInventory', N'VariantSku') AS Len;")
        .then((res) => res.recordset?.[0]?.Len != null)
        .catch(() => {
          variantSkuColPromise = null;
          return false;
        });
    }
    return variantSkuColPromise;
  }

  async function ensureMissingCheckoutVariant(runner, item, readLiveStockFn, ensureDefaultColourFn = null, ensureVariantInventoryFn = null, ensureSizeWhenEmptyFn = null) {
    const productRes = await query(runner, driver, `SELECT TOP (1)
        ProductId, WebsiteId, SigmaProductId, Name, DisplayName, Sku, Price, PriceConfirmed
      FROM dbo.Products
      WHERE WebsiteId = @websiteId AND WebsiteVisible = 1 AND SigmaProductId IS NOT NULL;`, {
      websiteId: [driver.NVarChar(80), item.productId],
    });
    const product = productRes.recordset?.[0];
    if (!product) {
      console.warn("[checkout] variant skip: product not found/visible", { websiteId: item.productId });
      return false;
    }
    if (product.PriceConfirmed !== true || !(Number(product.Price) > 0)) {
      throw commerceError("COMMERCE_PRICE_UNCONFIRMED", `${product.DisplayName || product.Name} has no confirmed online price.`);
    }
    const productId = Number(product.ProductId);

    // Match exact colour row, or delegate empty default colour creation to the website SQL login (adstyle_website_app).
    let colourRes = await query(runner, driver, `SELECT TOP (2) ColourId, Name
      FROM dbo.ProductColours
      WHERE ProductId = @productId AND Name = @colour;`, {
      productId: [driver.Int, productId],
      colour: [driver.NVarChar(80), item.color],
    });
    if (!colourRes.recordset?.length && !item.color) {
      const anyColour = await query(runner, driver, "SELECT COUNT_BIG(*) AS Cnt FROM dbo.ProductColours WHERE ProductId = @productId;", {
        productId: [driver.Int, productId],
      });
      if (Number(anyColour.recordset?.[0]?.Cnt || 0) === 0) {
        try {
          if (ensureDefaultColourFn) {
            const created = await ensureDefaultColourFn(productId);
            if (created?.ColourId != null) colourRes = { recordset: [created] };
          } else {
            colourRes = await query(runner, driver, `INSERT dbo.ProductColours (ProductId, Name, Hex, RackImage, GarmentModelUrl, SortOrder)
              OUTPUT INSERTED.ColourId, INSERTED.Name
              VALUES (@productId, N'', N'#cccccc', N'', N'', 0);`, {
              productId: [driver.Int, productId],
            });
          }
        } catch (error) {
          console.warn("[checkout] could not insert default ProductColours row", { websiteId: item.productId, code: error?.number || error?.code, message: error?.message });
          return false;
        }
      }
    }
    if (colourRes.recordset?.length !== 1) {
      console.warn("[checkout] variant skip: colour mismatch", { websiteId: item.productId, colour: item.color, matches: colourRes.recordset?.length || 0 });
      return false;
    }
    const colourId = Number(colourRes.recordset[0].ColourId);

    let sizeRes = await query(runner, driver, `SELECT TOP (1) Size
      FROM dbo.ProductSizes
      WHERE ProductId = @productId AND Size = @size;`, {
      productId: [driver.Int, productId],
      size: [driver.NVarChar(12), item.size],
    });
    if (!sizeRes.recordset?.length && ensureSizeWhenEmptyFn) {
      const insertedSize = await ensureSizeWhenEmptyFn({ productId, size: item.size });
      if (insertedSize) sizeRes = { recordset: [{ Size: insertedSize }] };
    }
    if (!sizeRes.recordset?.length) {
      console.warn("[checkout] variant skip: size missing in ProductSizes", { websiteId: item.productId, size: item.size });
      return false;
    }
    const matchedSize = sizeRes.recordset[0].Size;

    const existing = await query(runner, driver, `SELECT TOP (1) VariantId, IsActive
      FROM dbo.ProductVariantInventory
      WHERE ProductId = @productId AND ColourId = @colourId AND Size = @size;`, {
      productId: [driver.Int, productId],
      colourId: [driver.Int, colourId],
      size: [driver.NVarChar(12), matchedSize],
    });
    if (existing.recordset?.length) {
      console.warn("[checkout] variant skip: existing variant inactive", { websiteId: item.productId, isActive: existing.recordset[0].IsActive });
      return false;
    }

    const sigmaId = requireText(product.SigmaProductId, "Sigma product ID", 16);
    const liveRows = readLiveStockFn ? await readLiveStockFn([sigmaId]) : null;
    const matched = Array.isArray(liveRows)
      ? liveRows.find((entry) => String(entry?.id || "") === sigmaId)
      : null;
    const liveQty = Number(matched?.stock);
    if (!matched || !Number.isSafeInteger(liveQty) || liveQty < 0) {
      throw commerceError("COMMERCE_SIGMA_STOCK_UNVERIFIED", "Live stock could not be confirmed. Please try again.");
    }
    if (liveQty < item.quantity) {
      throw commerceError("COMMERCE_SIGMA_STOCK_INSUFFICIENT", `Only ${liveQty} left in stock right now.`);
    }

    const skuPart = String(product.Sku || product.WebsiteId || "ITEM").trim();
    const colPart = String(item.color || "STD").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 10) || "STD";
    const variantSku = `${skuPart}-${colPart}-${matchedSize}`.slice(0, 60);

    try {
      if (ensureVariantInventoryFn) {
        await ensureVariantInventoryFn({
          productId,
          colourId,
          size: matchedSize,
          onHandQty: liveQty,
          variantSku,
        });
      } else {
        const includeSku = await hasVariantSkuColumn(runner);
        if (includeSku) {
          await query(runner, driver, `INSERT dbo.ProductVariantInventory (ProductId, ColourId, Size, OnHandQty, IsActive, VariantSku)
            VALUES (@productId, @colourId, @size, @onHandQty, 1, @variantSku);`, {
            productId: [driver.Int, productId],
            colourId: [driver.Int, colourId],
            size: [driver.NVarChar(12), matchedSize],
            onHandQty: [driver.Int, liveQty],
            variantSku: [driver.NVarChar(60), variantSku],
          });
        } else {
          await query(runner, driver, `INSERT dbo.ProductVariantInventory (ProductId, ColourId, Size, OnHandQty, IsActive)
            VALUES (@productId, @colourId, @size, @onHandQty, 1);`, {
            productId: [driver.Int, productId],
            colourId: [driver.Int, colourId],
            size: [driver.NVarChar(12), matchedSize],
            onHandQty: [driver.Int, liveQty],
          });
        }
      }
    } catch (error) {
      const code = Number(error?.number ?? error?.originalError?.number);
      if (code !== 2627 && code !== 2601) {
        console.warn("[checkout] variant insert failed", { websiteId: item.productId, code: code || error?.code, message: error?.message });
        throw error;
      }
    }
    return true;
  }

  async function resolveCheckoutItems(items, runner, { autoSeedFromSigma = false, readLiveStockFn = null, ensureDefaultColourFn = null, ensureVariantInventoryFn = null, ensureSizeWhenEmptyFn = null } = {}) {
    const options = normalizeCheckoutOptions(items);
    const resolved = [];
    for (const item of options) {
      const fetchVariant = () => query(runner, driver, `SELECT TOP (2)
          p.ProductId, p.WebsiteId, p.SigmaProductId, p.WebsiteCategory, p.Name, p.DisplayName, p.Sku,
          p.Price, p.PriceConfirmed, v.VariantId, c.Name AS ColourName, v.Size,
          COALESCE(colourImage.Src, cardImage.Src, N'') AS Image
        FROM dbo.Products AS p
        INNER JOIN dbo.ProductColours AS c ON c.ProductId = p.ProductId AND c.Name = @colour
        INNER JOIN dbo.ProductVariantInventory AS v
          ON v.ProductId = p.ProductId AND v.ColourId = c.ColourId AND v.Size = @size AND v.IsActive = 1
        OUTER APPLY (
          SELECT TOP (1) i.Src FROM dbo.ProductImages AS i
          WHERE i.ProductId = p.ProductId AND i.ColourId = c.ColourId AND i.ImageRole = 'colour'
          ORDER BY i.SortOrder, i.ImageId
        ) AS colourImage
        OUTER APPLY (
          SELECT TOP (1) i.Src FROM dbo.ProductImages AS i
          WHERE i.ProductId = p.ProductId AND i.ColourId IS NULL AND i.ImageRole = 'card'
          ORDER BY i.SortOrder, i.ImageId
        ) AS cardImage
        WHERE p.WebsiteId = @websiteId AND p.WebsiteVisible = 1 AND p.SigmaProductId IS NOT NULL;`, {
        websiteId: [driver.NVarChar(80), item.productId],
        colour: [driver.NVarChar(80), item.color],
        size: [driver.NVarChar(12), item.size],
      });
      let result = await fetchVariant();
      if (result.recordset?.length === 0 && autoSeedFromSigma) {
        const seeded = await ensureMissingCheckoutVariant(runner, item, readLiveStockFn, ensureDefaultColourFn, ensureVariantInventoryFn, ensureSizeWhenEmptyFn);
        if (seeded) result = await fetchVariant();
      }
      if (result.recordset?.length !== 1) {
        throw commerceError("COMMERCE_PRODUCT_OPTION_UNAVAILABLE", "A product in your bag is no longer available.");
      }
      const row = result.recordset[0];
      if (row.PriceConfirmed !== true || !(Number(row.Price) > 0)) {
        throw commerceError("COMMERCE_PRICE_UNCONFIRMED", `${row.DisplayName || row.Name} has no confirmed online price.`);
      }
      const unitPrice = requireMoney(row.Price, "Catalogue price");
      const rawColour = String(row.ColourName ?? "").trim();
      resolved.push({
        productId: requireInteger(row.ProductId, "SQL product ID", { min: 1, max: 2_147_483_647 }),
        websiteId: requireText(row.WebsiteId, "Website product ID", 80),
        variantId: requireInteger(row.VariantId, "SQL variant ID", { min: 1 }),
        sigmaProductId: requireText(row.SigmaProductId, "Sigma product ID", 16),
        category: requireText(row.WebsiteCategory, "Website category", 60, { allowEmpty: true }),
        name: requireText(row.DisplayName || row.Name, "Product name", 160),
        sku: requireText(row.Sku || row.WebsiteId, "Product SKU", 40),
        image: requireText(row.Image || "", "Product image", 500, { allowEmpty: true }),
        colourName: requireText(rawColour || "Default", "Product colour", 80),
        size: requireText(row.Size, "Product size", 12),
        quantity: item.quantity,
        unitPrice,
        lineTotal: Math.round((unitPrice * item.quantity + Number.EPSILON) * 100) / 100,
      });
    }
    return resolved;
  }

  async function getCheckoutSettings(runner) {
    const result = await query(runner, driver, `SELECT TOP (1) ShippingFee, FreeShippingThreshold
      FROM dbo.CommerceSettings WITH (UPDLOCK, HOLDLOCK)
      WHERE SettingKey = 'checkout';`);
    const row = result.recordset?.[0];
    if (!row) {
      throw commerceError("COMMERCE_SETTINGS_MISSING", "SQL checkout settings are not configured.");
    }
    return {
      shippingFee: requireMoney(row.ShippingFee, "SQL shipping fee"),
      freeShippingThreshold: requireMoney(row.FreeShippingThreshold, "SQL free-shipping threshold"),
    };
  }

  async function lockCheckoutResources(transaction, items) {
    const resources = [...new Set(items.map((item) => item.sigmaProductId))]
      .map((resourceKey) => ({ resourceType: "sigma", resourceKey }));
    resources.push(...[...new Set(items.map((item) => String(item.variantId)))]
      .map((resourceKey) => ({ resourceType: "variant", resourceKey })));
    resources.sort((left, right) => left.resourceType.localeCompare(right.resourceType)
      || left.resourceKey.localeCompare(right.resourceKey));

    for (const resource of resources) {
      const result = await query(transaction, driver, `UPDATE dbo.CheckoutLocks WITH (UPDLOCK, HOLDLOCK)
        SET TouchedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.ResourceType
        WHERE ResourceType = @resourceType AND ResourceKey = @resourceKey;`, {
        resourceType: [driver.VarChar(12), resource.resourceType],
        resourceKey: [driver.NVarChar(80), resource.resourceKey],
      });
      if (result.recordset?.length !== 1) {
        throw commerceError("COMMERCE_CHECKOUT_LOCK_MISSING", `A checkout lock is missing for ${resource.resourceType} ${resource.resourceKey}.`);
      }
    }
  }

  function bindIdList(ids, type, prefix = "key") {
    const params = {};
    const placeholders = ids.map((id, index) => {
      const name = `${prefix}${index}`;
      params[name] = [type, id];
      return `@${name}`;
    });
    return { params, placeholders: placeholders.join(", ") };
  }

  async function assertCheckoutAvailability(transaction, items, liveStock, now) {
    if (!Array.isArray(liveStock)) {
      throw commerceError("COMMERCE_SIGMA_STOCK_UNVERIFIED", "Live stock could not be confirmed. Please try again.");
    }
    const quantitiesByVariant = new Map();
    const quantitiesBySigma = new Map();
    for (const item of items) {
      quantitiesByVariant.set(item.variantId, (quantitiesByVariant.get(item.variantId) || 0) + item.quantity);
      quantitiesBySigma.set(
        item.sigmaProductId,
        (quantitiesBySigma.get(item.sigmaProductId) || 0) + item.quantity,
      );
    }

    const liveStockById = new Map();
    for (const row of liveStock) {
      const id = String(row?.id || "");
      const quantity = Number(row?.stock);
      if (!id || !Number.isSafeInteger(quantity) || quantity < 0 || liveStockById.has(id)) {
        throw commerceError("COMMERCE_SIGMA_STOCK_UNVERIFIED", "Live stock could not be confirmed. Please try again.");
      }
      liveStockById.set(id, quantity);
    }

    const variantIds = [...quantitiesByVariant.keys()];
    const variantFilter = bindIdList(variantIds, driver.BigInt, "variant");
    const inventory = await query(transaction, driver, `SELECT VariantId, OnHandQty
      FROM dbo.ProductVariantInventory WITH (UPDLOCK, HOLDLOCK)
      WHERE VariantId IN (${variantFilter.placeholders});`, variantFilter.params);
    const onHandByVariant = new Map((inventory.recordset || []).map((row) => [Number(row.VariantId), Number(row.OnHandQty)]));
    if (onHandByVariant.size !== quantitiesByVariant.size) {
      throw commerceError("COMMERCE_VARIANT_UNAVAILABLE", "A product in your bag is no longer available.");
    }

    const activeVariantReservations = await query(transaction, driver, `SELECT VariantId, SUM(Quantity) AS Reserved
      FROM dbo.OrderReservations WITH (UPDLOCK, HOLDLOCK)
      WHERE ReservationState = N'active' AND ExpiresAt > @now
        AND VariantId IN (${variantFilter.placeholders})
      GROUP BY VariantId;`, {
      ...variantFilter.params,
      now: [driver.DateTime2(3), now],
    });
    const reservedByVariant = new Map((activeVariantReservations.recordset || [])
      .map((row) => [Number(row.VariantId), Number(row.Reserved)]));
    for (const [variantId, quantity] of quantitiesByVariant) {
      if ((onHandByVariant.get(variantId) || 0) - (reservedByVariant.get(variantId) || 0) < quantity) {
        throw commerceError("COMMERCE_STOCK_INSUFFICIENT", "There is not enough website stock to complete this checkout.");
      }
    }

    const sigmaIds = [...quantitiesBySigma.keys()];
    const sigmaFilter = bindIdList(sigmaIds, driver.NVarChar(16), "sigma");
    const activeSigmaReservations = await query(transaction, driver, `SELECT SigmaProductId, SUM(Quantity) AS Reserved
      FROM dbo.OrderReservations WITH (UPDLOCK, HOLDLOCK)
      WHERE ReservationState = N'active' AND ExpiresAt > @now
        AND SigmaProductId IN (${sigmaFilter.placeholders})
      GROUP BY SigmaProductId;`, {
      ...sigmaFilter.params,
      now: [driver.DateTime2(3), now],
    });
    const reservedBySigma = new Map((activeSigmaReservations.recordset || [])
      .map((row) => [row.SigmaProductId, Number(row.Reserved)]));
    for (const [sigmaId, quantity] of quantitiesBySigma) {
      const current = liveStockById.get(sigmaId);
      if (!Number.isSafeInteger(current)) {
        throw commerceError("COMMERCE_SIGMA_STOCK_UNVERIFIED", "Live stock could not be confirmed. Please try again.");
      }
      if (current - (reservedBySigma.get(sigmaId) || 0) < quantity) {
        throw commerceError("COMMERCE_SIGMA_STOCK_INSUFFICIENT", "There is not enough live stock to complete this checkout.");
      }
    }
  }

  async function allocateOrderNumber(transaction) {
    const result = await query(transaction, driver, `UPDATE dbo.OrderNumberSequence WITH (UPDLOCK, HOLDLOCK)
      SET LastValue = LastValue + 1, UpdatedAt = SYSUTCDATETIME()
      OUTPUT INSERTED.LastValue
      WHERE SequenceName = N'orders';`);
    const value = result.recordset?.[0]?.LastValue;
    if (value == null) throw commerceError("COMMERCE_ORDER_SEQUENCE_MISSING", "The SQL order-number sequence is not configured.");
    const sequence = BigInt(value);
    if (sequence <= 0n) throw new Error("Commerce SQL returned an invalid order-number sequence.");
    const orderNumber = `ADS-${sequence.toString().padStart(6, "0")}`;
    if (orderNumber.length > 32) throw new Error("The SQL order-number sequence exceeded the supported format.");
    return orderNumber;
  }

  async function insertPaymentAttempt(transaction, orderId, { provider, idempotencyKey, amount, currency }) {
    const existing = await query(transaction, driver, `SELECT PaymentTransactionId, OrderId, Amount, Currency
      FROM dbo.PaymentTransactions WITH (UPDLOCK, HOLDLOCK)
      WHERE Provider = @provider AND IdempotencyKey = @idempotencyKey;`, {
      provider: [driver.NVarChar(32), provider],
      idempotencyKey: [driver.NVarChar(160), idempotencyKey],
    });
    const existingRow = existing.recordset?.[0];
    if (existingRow) {
      if (existingRow.OrderId !== orderId || Number(existingRow.Amount) !== amount || existingRow.Currency !== currency) {
        throw commerceError("COMMERCE_PAYMENT_IDEMPOTENCY_CONFLICT", "The payment idempotency key was already used with different order details.");
      }
      return Number(existingRow.PaymentTransactionId);
    }
    const result = await query(transaction, driver, `INSERT dbo.PaymentTransactions (
        OrderId, AttemptNo, Provider, IdempotencyKey, Status, Amount, Currency
      )
      OUTPUT INSERTED.PaymentTransactionId
      SELECT @orderId, COALESCE(MAX(AttemptNo), 0) + 1, @provider, @idempotencyKey, N'created', @amount, @currency
      FROM dbo.PaymentTransactions WITH (UPDLOCK, HOLDLOCK)
      WHERE OrderId = @orderId;`, {
      orderId: [driver.Char(24), orderId],
      provider: [driver.NVarChar(32), provider],
      idempotencyKey: [driver.NVarChar(160), idempotencyKey],
      amount: [driver.Decimal(12, 2), amount],
      currency: [driver.Char(3), currency],
    });
    const id = result.recordset?.[0]?.PaymentTransactionId;
    if (id == null) throw new Error("Commerce SQL did not return the inserted payment transaction ID.");
    return Number(id);
  }

  async function insertNotification(transaction, notification) {
    await query(transaction, driver, `INSERT dbo.AdminNotifications (Type, Title, Message, Link)
      VALUES (@type, @title, @message, @link);`, {
      type: [driver.NVarChar(20), notification.type],
      title: [driver.NVarChar(120), notification.title],
      message: [driver.NVarChar(1000), notification.message],
      link: [driver.NVarChar(500), notification.link],
    });
  }

  async function ensureCart(transaction, customerId) {
    await query(transaction, driver, `IF NOT EXISTS (
        SELECT 1 FROM dbo.CustomerCarts WITH (UPDLOCK, HOLDLOCK) WHERE CustomerId = @customerId
      )
      INSERT dbo.CustomerCarts (CustomerId) VALUES (@customerId);`, {
      customerId: [driver.Char(24), customerId],
    });
  }

  async function listCartItems(customerId, transaction) {
    const runner = transaction || await getPool();
    const result = await query(runner, driver, `SELECT [LineNo], VariantId, Quantity
      FROM dbo.CartItems WHERE CustomerId = @customerId ORDER BY [LineNo];`, {
      customerId: [driver.Char(24), customerId],
    });
    return (result.recordset || []).map(hydrateCartItem);
  }

  async function resolveApiCartItems(items, transaction) {
    const resolved = [];
    for (const item of items) {
      const result = await query(transaction || await getPool(), driver, `SELECT TOP (2) v.VariantId
        FROM dbo.Products AS p
        INNER JOIN dbo.ProductColours AS c ON c.ProductId = p.ProductId
        INNER JOIN dbo.ProductVariantInventory AS v
          ON v.ProductId = p.ProductId AND v.ColourId = c.ColourId AND v.Size = @size
        WHERE p.WebsiteId = @websiteId AND p.WebsiteVisible = 1 AND p.SigmaProductId IS NOT NULL
          AND c.Name = @colour AND v.IsActive = 1;`, {
        websiteId: [driver.NVarChar(80), item.productId],
        colour: [driver.NVarChar(80), item.color],
        size: [driver.NVarChar(12), item.size],
      });
      if (result.recordset?.length !== 1) {
        const error = new Error("The requested website product option has no unique active SQL variant.");
        error.code = "COMMERCE_VARIANT_UNAVAILABLE";
        throw error;
      }
      resolved.push({ variantId: Number(result.recordset[0].VariantId), quantity: item.quantity });
    }

    const quantitiesByVariant = new Map();
    for (const item of resolved) {
      quantitiesByVariant.set(item.variantId, Math.max(quantitiesByVariant.get(item.variantId) || 0, item.quantity));
    }
    return normalizeCartItems([...quantitiesByVariant].map(([variantId, quantity]) => ({ variantId, quantity })));
  }

  async function listApiCartItems(customerId, transaction) {
    const runner = transaction || await getPool();
    const result = await query(runner, driver, `SELECT p.WebsiteId AS ProductId, c.Name AS Colour, v.Size, i.Quantity
      FROM dbo.CartItems AS i
      INNER JOIN dbo.ProductVariantInventory AS v ON v.VariantId = i.VariantId
      INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
      INNER JOIN dbo.ProductColours AS c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId
      WHERE i.CustomerId = @customerId ORDER BY i.[LineNo];`, {
      customerId: [driver.Char(24), customerId],
    });
    return (result.recordset || []).map((row) => ({
      productId: row.ProductId,
      color: row.Colour,
      size: row.Size,
      quantity: Number(row.Quantity),
    }));
  }

  async function replaceCartItems(customerId, items, transaction) {
    await ensureCart(transaction, customerId);
    await query(transaction, driver, "DELETE dbo.CartItems WHERE CustomerId = @customerId;", {
      customerId: [driver.Char(24), customerId],
    });
    for (const [lineNo, item] of items.entries()) {
      await query(transaction, driver, `INSERT dbo.CartItems (CustomerId, [LineNo], VariantId, Quantity)
        VALUES (@customerId, @lineNo, @variantId, @quantity);`, {
        customerId: [driver.Char(24), customerId],
        lineNo: [driver.Int, lineNo],
        variantId: [driver.BigInt, item.variantId],
        quantity: [driver.SmallInt, item.quantity],
      });
    }
    await query(transaction, driver, "UPDATE dbo.CustomerCarts SET UpdatedAt = SYSUTCDATETIME() WHERE CustomerId = @customerId;", {
      customerId: [driver.Char(24), customerId],
    });
    return listCartItems(customerId, transaction);
  }

  const cartItems = {
    async listByCustomerId(customerId, { transaction } = {}) {
      return listCartItems(requireObjectId(customerId, "Customer ID"), transaction);
    },

    async replaceForCustomer(customerId, items, { transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const normalized = normalizeCartItems(items);
      return transactions.use(transaction, (tx) => replaceCartItems(id, normalized, tx));
    },
  };

  const carts = {
    async listApiItems(customerId, { transaction } = {}) {
      return listApiCartItems(requireObjectId(customerId, "Customer ID"), transaction);
    },

    async getByCustomerId(customerId, { transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT ${CART_COLUMNS}
        FROM dbo.CustomerCarts WHERE CustomerId = @customerId;`, {
        customerId: [driver.Char(24), id],
      });
      const row = result.recordset?.[0];
      if (!row) return null;
      return {
        customerId: row.CustomerId,
        updatedAt: row.UpdatedAt,
        items: await listCartItems(id, transaction || runner),
      };
    },

    async replaceItems(customerId, items, { transaction } = {}) {
      return cartItems.replaceForCustomer(customerId, items, { transaction });
    },

    async replaceApiItems(customerId, items, { transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const options = normalizeCartOptions(items);
      return transactions.use(transaction, async (tx) => {
        const resolved = await resolveApiCartItems(options, tx);
        await replaceCartItems(id, resolved, tx);
        return listApiCartItems(id, tx);
      });
    },

    async mergeItems(customerId, incomingItems, { transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const incoming = normalizeCartItems(incomingItems);
      return transactions.use(transaction, async (tx) => {
        await ensureCart(tx, id);
        const existing = await listCartItems(id, tx);
        const merged = new Map(existing.map((item) => [Number(item.variantId), item.quantity]));
        for (const item of incoming) {
          merged.set(item.variantId, Math.max(merged.get(item.variantId) || 0, item.quantity));
        }
        return replaceCartItems(id, [...merged].map(([variantId, quantity]) => ({ variantId, quantity })), tx);
      });
    },

    async mergeApiItems(customerId, incomingItems, { transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const options = normalizeCartOptions(incomingItems);
      return transactions.use(transaction, async (tx) => {
        await ensureCart(tx, id);
        const incoming = await resolveApiCartItems(options, tx);
        const existing = await listCartItems(id, tx);
        const merged = new Map(existing.map((item) => [Number(item.variantId), item.quantity]));
        for (const item of incoming) {
          merged.set(item.variantId, Math.max(merged.get(item.variantId) || 0, item.quantity));
        }
        await replaceCartItems(id, [...merged].map(([variantId, quantity]) => ({ variantId, quantity })), tx);
        return listApiCartItems(id, tx);
      });
    },
  };

  const orderItems = {
    async listByOrderId(orderId, { transaction } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT i.[LineNo], i.ProductId, p.LegacyProductId, i.WebsiteId, i.VariantId, i.SigmaProductId,
          i.Name, i.Sku, i.Image, i.ColourName, i.Size, i.Quantity, i.UnitPrice, i.LineTotal, i.Category
        FROM dbo.OrderItems AS i LEFT JOIN dbo.Products AS p ON p.ProductId = i.ProductId
        WHERE i.OrderId = @orderId ORDER BY i.[LineNo];`, {
        orderId: [driver.Char(24), id],
      });
      return (result.recordset || []).map(hydrateOrderItem);
    },
  };

  function externalInventoryId(value, label) {
    const id = String(value || "");
    if (OBJECT_ID.test(id)) return { legacyId: id.toLowerCase(), internalId: null };
    if (/^\d+$/.test(id)) {
      const internalId = Number(id);
      if (Number.isSafeInteger(internalId) && internalId > 0) return { legacyId: null, internalId };
    }
    throw new TypeError(`${label} must be a legacy ObjectId or a positive SQL ID.`);
  }

  const inventory = {
    async summary() {
      const result = await query(await getPool(), driver, `SELECT
          (SELECT COUNT_BIG(*) FROM dbo.Products AS p
            WHERE EXISTS (SELECT 1 FROM dbo.ProductVariantInventory AS v WHERE v.ProductId = p.ProductId AND v.IsActive = 1)) AS TrackedProducts,
          (SELECT COUNT_BIG(*) FROM dbo.Products AS p
            WHERE NOT EXISTS (SELECT 1 FROM dbo.ProductVariantInventory AS v WHERE v.ProductId = p.ProductId AND v.IsActive = 1)) AS UntrackedProducts,
          COUNT_BIG(v.VariantId) AS TotalVariants,
          COALESCE(SUM(CONVERT(bigint, v.OnHandQty)), 0) AS TotalUnits,
          SUM(CONVERT(bigint, CASE WHEN v.VariantId IS NOT NULL AND v.OnHandQty > COALESCE(p.LowStockThreshold, 5) THEN 1 ELSE 0 END)) AS InStockVariants,
          SUM(CONVERT(bigint, CASE WHEN v.VariantId IS NOT NULL AND v.OnHandQty > 0 AND v.OnHandQty <= COALESCE(p.LowStockThreshold, 5) THEN 1 ELSE 0 END)) AS LowStockVariants,
          SUM(CONVERT(bigint, CASE WHEN v.VariantId IS NOT NULL AND v.OnHandQty = 0 THEN 1 ELSE 0 END)) AS OutOfStockVariants
        FROM dbo.Products AS p
        LEFT JOIN dbo.ProductVariantInventory AS v ON v.ProductId = p.ProductId AND v.IsActive = 1;`);
      const row = result.recordset?.[0] || {};
      return {
        trackedProducts: Number(row.TrackedProducts || 0),
        untrackedProducts: Number(row.UntrackedProducts || 0),
        totalUnits: Number(row.TotalUnits || 0),
        inStockVariants: Number(row.InStockVariants || 0),
        lowStockVariants: Number(row.LowStockVariants || 0),
        outOfStockVariants: Number(row.OutOfStockVariants || 0),
      };
    },

    async list({ search = "", category = "", stock = "", sort = "stock-asc", page = 1, limit = 25 } = {}) {
      const boundedPage = requireInteger(page, "Inventory page", { min: 1 });
      const boundedLimit = requireInteger(limit, "Inventory page size", { min: 1, max: 100 });
      const filters = ["v.IsActive = 1"];
      const params = {
        offset: [driver.Int, (boundedPage - 1) * boundedLimit],
        limit: [driver.Int, boundedLimit],
      };
      if (category) {
        filters.push("p.WebsiteCategory = @category");
        params.category = [driver.NVarChar(80), category];
      }
      if (search) {
        filters.push("(p.Name LIKE @search ESCAPE '\\' OR p.DisplayName LIKE @search ESCAPE '\\' OR p.Sku LIKE @search ESCAPE '\\' OR v.VariantSku LIKE @search ESCAPE '\\' OR c.Name LIKE @search ESCAPE '\\')");
        params.search = [driver.NVarChar(200), `%${String(search).replace(/[\\%_[\]]/g, (char) => `\\${char}`)}%`];
      }
      if (stock === "attention") filters.push("v.OnHandQty <= COALESCE(p.LowStockThreshold, 5)");
      else if (stock === "in") filters.push("v.OnHandQty > COALESCE(p.LowStockThreshold, 5)");
      else if (stock === "low") filters.push("v.OnHandQty > 0 AND v.OnHandQty <= COALESCE(p.LowStockThreshold, 5)");
      else if (stock === "out") filters.push("v.OnHandQty = 0");
      else if (stock) throw new TypeError("Inventory stock filter is not supported.");
      const orderBy = {
        "stock-asc": "v.OnHandQty ASC, p.DisplayName ASC, c.Name ASC, v.Size ASC",
        "stock-desc": "v.OnHandQty DESC, p.DisplayName ASC, c.Name ASC, v.Size ASC",
        name: "p.DisplayName ASC, c.Name ASC, v.Size ASC",
      }[sort];
      if (!orderBy) throw new TypeError("Inventory sort is not supported.");
      const where = filters.join(" AND ");
      const runner = await getPool();
      const [items, count] = await Promise.all([
        query(runner, driver, `SELECT p.LegacyProductId, p.ProductId, p.WebsiteId, p.Name, p.DisplayName, p.Sku AS ProductSku,
            p.WebsiteCategory, p.WebsiteVisible, p.LowStockThreshold, v.LegacyVariantId, v.VariantId,
            v.VariantSku, v.OnHandQty, c.Name AS ColourName, COALESCE(colourImage.Src, cardImage.Src, N'') AS Image
          FROM dbo.ProductVariantInventory AS v
          INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
          INNER JOIN dbo.ProductColours AS c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId
          OUTER APPLY (
            SELECT TOP (1) i.Src FROM dbo.ProductImages AS i
            WHERE i.ProductId = p.ProductId AND i.ColourId = c.ColourId AND i.ImageRole = 'colour'
            ORDER BY i.SortOrder, i.ImageId
          ) AS colourImage
          OUTER APPLY (
            SELECT TOP (1) i.Src FROM dbo.ProductImages AS i
            WHERE i.ProductId = p.ProductId AND i.ColourId IS NULL AND i.ImageRole = 'card'
            ORDER BY i.SortOrder, i.ImageId
          ) AS cardImage
          WHERE ${where}
          ORDER BY ${orderBy}
          OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`, params),
        query(runner, driver, `SELECT COUNT_BIG(*) AS Total
          FROM dbo.ProductVariantInventory AS v
          INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
          INNER JOIN dbo.ProductColours AS c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId
          WHERE ${where};`, Object.fromEntries(Object.entries(params).filter(([key]) => !["offset", "limit"].includes(key)))),
      ]);
      const total = Number(count.recordset?.[0]?.Total || 0);
      const resultItems = (items.recordset || []).map((row) => {
        const stockCount = Number(row.OnHandQty);
        const threshold = Number(row.LowStockThreshold ?? 5);
        return {
          _id: row.LegacyVariantId || String(row.VariantId),
          productId: row.LegacyProductId || String(row.ProductId),
          productName: row.DisplayName || row.Name,
          productSku: row.ProductSku || "",
          category: row.WebsiteCategory || "",
          status: row.WebsiteVisible ? "published" : "draft",
          image: row.Image || "",
          colorName: row.ColourName,
          size: row.Size,
          sku: row.VariantSku,
          stock: stockCount,
          threshold,
          state: stockCount === 0 ? "out" : stockCount <= threshold ? "low" : "in",
        };
      });
      return {
        items: resultItems,
        total,
        page: boundedPage,
        limit: boundedLimit,
        pages: Math.max(1, Math.ceil(total / boundedLimit)),
      };
    },

    async adjust({ productId, variantId, mode, quantity, reason, by, idempotencyKey = crypto.randomUUID() }) {
      const product = externalInventoryId(productId, "Product ID");
      const variant = externalInventoryId(variantId, "Variant ID");
      if (!["add", "remove", "set"].includes(mode)) throw new TypeError("Inventory adjustment mode is not supported.");
      const amount = requireInteger(quantity, "Inventory adjustment quantity", { min: 0, max: 1_000_000 });
      const actor = requireText(String(by || ""), "Inventory adjustment actor", 80);
      const description = requireText(reason, "Inventory adjustment reason", 500);
      const key = requireText(idempotencyKey, "Inventory adjustment idempotency key", 160);
      return transactions.run(async (tx) => {
      const existing = await query(tx, driver, `SELECT a.AdjustmentId, a.Reason, a.ChangedBy, m.VariantId, v.LegacyVariantId,
            m.QuantityDelta, m.BeforeQty, m.AfterQty, m.IdempotencyKey
          FROM dbo.InventoryAdjustments AS a WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.StockMovements AS m ON m.AdjustmentId = a.AdjustmentId
        INNER JOIN dbo.ProductVariantInventory AS v ON v.VariantId = m.VariantId
          WHERE a.IdempotencyKey = @idempotencyKey;`, {
          idempotencyKey: [driver.NVarChar(160), key],
        });
        if (existing.recordset?.length) {
          const previous = existing.recordset[0];
          const expected = mode === "add" ? amount : mode === "remove" ? -amount : null;
        if (previous.Reason !== description
          || (variant.internalId != null && Number(previous.VariantId) !== variant.internalId)
          || (variant.legacyId != null && String(previous.LegacyVariantId).toLowerCase() !== variant.legacyId)
          || (expected != null && Number(previous.QuantityDelta) !== expected)
          || (mode === "set" && Number(previous.AfterQty) !== amount)) {
            throw commerceError("COMMERCE_INVENTORY_IDEMPOTENCY_CONFLICT", "The inventory adjustment key was already used with different details.");
          }
          return {
            variant: { _id: variant.legacyId || String(previous.VariantId) },
            before: Number(previous.BeforeQty),
            after: Number(previous.AfterQty),
          };
        }
        const found = await query(tx, driver, `SELECT TOP (2) p.ProductId, p.LegacyProductId, p.WebsiteId,
            p.Name, p.DisplayName, v.VariantId, v.LegacyVariantId, v.VariantSku, v.OnHandQty,
            c.Name AS ColourName, v.Size
          FROM dbo.ProductVariantInventory AS v WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
          INNER JOIN dbo.ProductColours AS c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId
          WHERE (p.LegacyProductId = @productLegacyId OR p.ProductId = @productInternalId)
            AND (v.LegacyVariantId = @variantLegacyId OR v.VariantId = @variantInternalId)
            AND v.IsActive = 1;`, {
          productLegacyId: [driver.Char(24), product.legacyId],
          productInternalId: [driver.Int, product.internalId],
          variantLegacyId: [driver.Char(24), variant.legacyId],
          variantInternalId: [driver.BigInt, variant.internalId],
        });
        const row = found.recordset?.[0];
        if (!row || found.recordset.length !== 1) throw commerceError("COMMERCE_VARIANT_NOT_FOUND", "Product variant not found.");
        const variantLock = await query(tx, driver, `UPDATE dbo.CheckoutLocks WITH (UPDLOCK, HOLDLOCK)
          SET TouchedAt = SYSUTCDATETIME() OUTPUT INSERTED.ResourceType
          WHERE ResourceType = 'variant' AND ResourceKey = @variantKey;`, {
          variantKey: [driver.NVarChar(80), String(row.VariantId)],
        });
        if (variantLock.recordset?.length !== 1) throw commerceError("COMMERCE_CHECKOUT_LOCK_MISSING", `A checkout lock is missing for variant ${row.VariantId}.`);
        const activeReservations = await query(tx, driver, `SELECT COALESCE(SUM(CONVERT(bigint, Quantity)), 0) AS Quantity
          FROM dbo.OrderReservations WITH (UPDLOCK, HOLDLOCK)
          WHERE VariantId = @variantId AND ReservationState = N'active' AND ExpiresAt > SYSUTCDATETIME();`, {
          variantId: [driver.BigInt, row.VariantId],
        });
        const reserved = Number(activeReservations.recordset?.[0]?.Quantity || 0);
        const before = Number(row.OnHandQty);
        const after = mode === "add" ? before + amount : mode === "remove" ? before - amount : amount;
        const delta = after - before;
        if (delta === 0) throw commerceError("COMMERCE_INVENTORY_NO_CHANGE", "The stock is already at that quantity.");
        if (after < 0) throw commerceError("COMMERCE_INVENTORY_INSUFFICIENT", "Not enough stock for this change.");
        if (after < reserved) throw commerceError("COMMERCE_INVENTORY_RESERVED", "This change would reduce stock below quantities reserved for checkout.");
        const header = await query(tx, driver, `INSERT dbo.InventoryAdjustments (IdempotencyKey, Reason, ChangedBy)
          OUTPUT INSERTED.AdjustmentId VALUES (@idempotencyKey, @reason, @changedBy);`, {
          idempotencyKey: [driver.NVarChar(160), key],
          reason: [driver.NVarChar(500), description],
          changedBy: [driver.NVarChar(80), actor],
        });
        const adjustmentId = header.recordset?.[0]?.AdjustmentId;
        if (adjustmentId == null) throw new Error("Commerce SQL did not return the inventory adjustment ID.");
        const updated = await query(tx, driver, `UPDATE dbo.ProductVariantInventory
          SET OnHandQty = @after, UpdatedAt = SYSUTCDATETIME()
          OUTPUT DELETED.OnHandQty AS BeforeQty, INSERTED.OnHandQty AS AfterQty
          WHERE VariantId = @variantId AND OnHandQty = @before;`, {
          variantId: [driver.BigInt, row.VariantId],
          before: [driver.Int, before],
          after: [driver.Int, after],
        });
        const quantities = updated.recordset?.[0];
        if (!quantities) throw commerceError("COMMERCE_INVENTORY_CONCURRENT_CHANGE", "Stock changed while this adjustment was being saved. Reload and try again.");
        await query(tx, driver, `INSERT dbo.StockMovements (
            VariantId, MovementType, AdjustmentId, IdempotencyKey, WebsiteId, ProductName, VariantSku,
            ColourName, Size, QuantityDelta, BeforeQty, AfterQty, Reason, ChangedBy
          )
          VALUES (
            @variantId, N'adjustment', @adjustmentId, @movementKey, @websiteId, @productName, @variantSku,
            @colourName, @size, @delta, @before, @after, @reason, @changedBy
          );`, {
          variantId: [driver.BigInt, row.VariantId],
          adjustmentId: [driver.BigInt, adjustmentId],
          movementKey: [driver.NVarChar(160), key],
          websiteId: [driver.NVarChar(80), row.WebsiteId],
          productName: [driver.NVarChar(160), row.DisplayName || row.Name],
          variantSku: [driver.NVarChar(60), row.VariantSku],
          colourName: [driver.NVarChar(80), row.ColourName],
          size: [driver.NVarChar(12), row.Size],
          delta: [driver.Int, delta],
          before: [driver.Int, quantities.BeforeQty],
          after: [driver.Int, quantities.AfterQty],
          reason: [driver.NVarChar(500), description],
          changedBy: [driver.NVarChar(80), actor],
        });
        return {
          variant: {
            _id: row.LegacyVariantId || String(row.VariantId),
            productId: row.LegacyProductId || String(row.ProductId),
            colorName: row.ColourName,
            size: row.Size,
            sku: row.VariantSku,
            stock: Number(quantities.AfterQty),
          },
          before: Number(quantities.BeforeQty),
          after: Number(quantities.AfterQty),
        };
      });
    },

    async history({ product, type = "", search = "", from, to, page = 1, limit = 25 } = {}) {
      const boundedPage = requireInteger(page, "Inventory history page", { min: 1 });
      const boundedLimit = requireInteger(limit, "Inventory history page size", { min: 1, max: 100 });
      const filters = [];
      const params = {
        offset: [driver.Int, (boundedPage - 1) * boundedLimit],
        limit: [driver.Int, boundedLimit],
      };
      if (type) {
        if (!["initial", "adjustment", "sale", "cancellation", "variant-removed", "return"].includes(type)) {
          throw new TypeError("Inventory movement type is not supported.");
        }
        filters.push("m.MovementType = @type");
        params.type = [driver.NVarChar(24), type];
      }
      if (product) {
        const id = externalInventoryId(product, "Product ID");
        filters.push("(p.LegacyProductId = @productLegacyId OR p.ProductId = @productInternalId)");
        params.productLegacyId = [driver.Char(24), id.legacyId];
        params.productInternalId = [driver.Int, id.internalId];
      }
      if (search) {
        filters.push("(m.ProductName LIKE @search ESCAPE '\\' OR m.VariantSku LIKE @search ESCAPE '\\' OR o.OrderNumber LIKE @search ESCAPE '\\' OR m.Reason LIKE @search ESCAPE '\\')");
        params.search = [driver.NVarChar(200), `%${String(search).replace(/[\\%_[\]]/g, (char) => `\\${char}`)}%`];
      }
      if (from) {
        filters.push("m.CreatedAt >= @fromDate");
        params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Movement start")];
      }
      if (to) {
        filters.push("m.CreatedAt <= @toDate");
        params.toDate = [driver.DateTime2(3), requireValidDate(to, "Movement end")];
      }
      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
      const runner = await getPool();
      const [items, count] = await Promise.all([
        query(runner, driver, `SELECT m.MovementId, m.LegacyMovementId, m.MovementType, m.VariantId, v.LegacyVariantId,
            p.LegacyProductId, p.ProductId, m.ProductName, m.VariantSku, m.ColourName, m.Size,
            m.QuantityDelta, m.BeforeQty, m.AfterQty, m.Reason, m.ChangedBy, m.OrderId,
            o.OrderNumber, m.CreatedAt
          FROM dbo.StockMovements AS m
          INNER JOIN dbo.ProductVariantInventory AS v ON v.VariantId = m.VariantId
          INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
          LEFT JOIN dbo.Orders AS o ON o.OrderId = m.OrderId
          ${where}
          ORDER BY m.CreatedAt DESC, m.MovementId DESC
          OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`, params),
        query(runner, driver, `SELECT COUNT_BIG(*) AS Total
          FROM dbo.StockMovements AS m
          INNER JOIN dbo.ProductVariantInventory AS v ON v.VariantId = m.VariantId
          INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
          LEFT JOIN dbo.Orders AS o ON o.OrderId = m.OrderId
          ${where};`, Object.fromEntries(Object.entries(params).filter(([key]) => !["offset", "limit"].includes(key)))),
      ]);
      const total = Number(count.recordset?.[0]?.Total || 0);
      return {
        items: (items.recordset || []).map((row) => ({
          _id: row.LegacyMovementId || String(row.MovementId),
          product: row.LegacyProductId || String(row.ProductId),
          productName: row.ProductName,
          variantId: row.LegacyVariantId || String(row.VariantId),
          variantSku: row.VariantSku,
          colorName: row.ColourName,
          size: row.Size,
          type: row.MovementType,
          delta: Number(row.QuantityDelta),
          before: Number(row.BeforeQty),
          after: Number(row.AfterQty),
          reason: row.Reason,
          by: row.ChangedBy,
          order: row.OrderId || null,
          orderNumber: row.OrderNumber || "",
          createdAt: row.CreatedAt,
        })),
        total,
        page: boundedPage,
        limit: boundedLimit,
        pages: Math.max(1, Math.ceil(total / boundedLimit)),
      };
    },
  };

  function couponDto(row, usedCount = 0, now = new Date()) {
    const active = Boolean(row.IsActive);
    const startsAt = row.StartsAt;
    const expiresAt = row.ExpiresAt;
    const state = !active ? "inactive"
      : startsAt > now ? "scheduled"
        : expiresAt < now ? "expired"
          : Number(row.UsageLimit) > 0 && usedCount >= Number(row.UsageLimit) ? "exhausted"
            : "live";
    return {
      _id: row.LegacyCouponId || String(row.CouponId),
      code: row.Code,
      description: row.Description,
      type: row.DiscountType,
      value: Number(row.Value),
      minOrderAmount: Number(row.MinOrderAmount),
      maxDiscount: Number(row.MaxDiscount),
      startsAt,
      expiresAt,
      usageLimit: Number(row.UsageLimit),
      usedCount,
      active,
      state,
      createdAt: row.CreatedAt,
      updatedAt: row.UpdatedAt,
    };
  }

  function normalizeCoupon(input) {
    const code = requireText(String(input?.code || "").trim().toUpperCase(), "Coupon code", 32);
    if (!/^[A-Z0-9_-]+$/.test(code) || code.length < 3) throw new TypeError("Coupon code must contain at least three letters, numbers, dashes, or underscores.");
    const type = input.type;
    if (!["percentage", "fixed"].includes(type)) throw new TypeError("Coupon type is not supported.");
    const value = requireMoney(input.value, "Coupon value");
    if (value <= 0 || (type === "percentage" && value > 100)) throw new TypeError("Coupon value is outside its supported range.");
    const minOrderAmount = requireMoney(input.minOrderAmount ?? 0, "Coupon minimum order amount");
    const maxDiscount = requireMoney(input.maxDiscount ?? 0, "Coupon maximum discount");
    if (type === "fixed" && minOrderAmount > 0 && value > minOrderAmount) {
      throw new TypeError("A fixed discount cannot exceed the coupon minimum order amount.");
    }
    const startsAt = new Date(input.startsAt);
    const expiresAt = new Date(input.expiresAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(expiresAt.getTime()) || expiresAt <= startsAt) {
      throw new TypeError("Coupon dates must be valid and expiry must follow its start.");
    }
    const usageLimit = requireInteger(input.usageLimit ?? 0, "Coupon usage limit");
    return {
      code,
      description: requireText(input.description ?? "", "Coupon description", 300, { allowEmpty: true }),
      type,
      value,
      minOrderAmount,
      maxDiscount,
      startsAt,
      expiresAt,
      usageLimit,
      active: input.active !== false,
    };
  }

  async function getCouponRow(couponId, runner, { lock = false } = {}) {
    const id = String(couponId || "");
    const predicate = OBJECT_ID.test(id)
      ? "LegacyCouponId = @legacyId"
      : "CouponId = @couponId";
    const params = OBJECT_ID.test(id)
      ? { legacyId: [driver.Char(24), id.toLowerCase()] }
      : { couponId: [driver.Int, requireInteger(id, "Coupon ID", { min: 1, max: 2_147_483_647 })] };
    const result = await query(runner, driver, `SELECT TOP (1) CouponId, LegacyCouponId, Code, Description, DiscountType,
        Value, MinOrderAmount, MaxDiscount, StartsAt, ExpiresAt, UsageLimit, IsActive, CreatedAt, UpdatedAt
      FROM dbo.Coupons ${lock ? "WITH (UPDLOCK, HOLDLOCK)" : ""}
      WHERE ${predicate};`, params);
    return result.recordset?.[0] || null;
  }

  async function couponUsageCount(couponId, runner, { lock = false } = {}) {
    const result = await query(runner, driver, `SELECT COUNT_BIG(*) AS UsedCount
      FROM dbo.CouponRedemptions ${lock ? "WITH (UPDLOCK, HOLDLOCK)" : ""}
      WHERE CouponId = @couponId AND RedemptionState IN ('reserved', 'redeemed');`, {
      couponId: [driver.Int, couponId],
    });
    return Number(result.recordset?.[0]?.UsedCount || 0);
  }

  const coupons = {
    async list({ search = "", state = "", page = 1, limit = 20 } = {}) {
      const boundedPage = requireInteger(page, "Coupon page", { min: 1 });
      const boundedLimit = requireInteger(limit, "Coupon page size", { min: 1, max: 100 });
      const offset = (boundedPage - 1) * boundedLimit;
      const params = {
        offset: [driver.Int, offset],
        limit: [driver.Int, boundedLimit],
        now: [driver.DateTime2(3), new Date()],
      };
      const where = [];
      if (search) {
        where.push("c.Code LIKE @search ESCAPE '\\'");
        params.search = [driver.NVarChar(100), `%${String(search).replace(/[\\%_[\]]/g, (char) => `\\${char}`)}%`];
      }
      const activeState = {
        live: "c.IsActive = 1 AND c.StartsAt <= @now AND c.ExpiresAt >= @now AND (c.UsageLimit = 0 OR usage.UsedCount < c.UsageLimit)",
        scheduled: "c.IsActive = 1 AND c.StartsAt > @now",
        expired: "c.ExpiresAt < @now",
        inactive: "c.IsActive = 0",
      }[state];
      if (activeState) where.push(activeState);
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const runner = await getPool();
      const [items, count] = await Promise.all([
        query(runner, driver, `SELECT c.CouponId, c.LegacyCouponId, c.Code, c.Description, c.DiscountType,
            c.Value, c.MinOrderAmount, c.MaxDiscount, c.StartsAt, c.ExpiresAt, c.UsageLimit, c.IsActive,
            c.CreatedAt, c.UpdatedAt, usage.UsedCount
          FROM dbo.Coupons AS c
          OUTER APPLY (
            SELECT COUNT_BIG(*) AS UsedCount FROM dbo.CouponRedemptions AS cr
            WHERE cr.CouponId = c.CouponId AND cr.RedemptionState IN ('reserved', 'redeemed')
          ) AS usage
          ${whereSql}
          ORDER BY c.CreatedAt DESC, c.CouponId DESC
          OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`, params),
        query(runner, driver, `SELECT COUNT_BIG(*) AS Total
          FROM dbo.Coupons AS c
          OUTER APPLY (
            SELECT COUNT_BIG(*) AS UsedCount FROM dbo.CouponRedemptions AS cr
            WHERE cr.CouponId = c.CouponId AND cr.RedemptionState IN ('reserved', 'redeemed')
          ) AS usage
          ${whereSql};`, Object.fromEntries(Object.entries(params).filter(([key]) => !["offset", "limit"].includes(key)))),
      ]);
      const total = Number(count.recordset?.[0]?.Total || 0);
      return {
        items: (items.recordset || []).map((row) => couponDto(row, Number(row.UsedCount))),
        total,
        page: boundedPage,
        limit: boundedLimit,
        pages: Math.max(1, Math.ceil(total / boundedLimit)),
      };
    },

    async create(input, { transaction } = {}) {
      const coupon = normalizeCoupon(input);
      const legacyId = crypto.randomBytes(12).toString("hex");
      return transactions.use(transaction, async (tx) => {
        const inserted = await query(tx, driver, `INSERT dbo.Coupons (
            LegacyCouponId, Code, Description, DiscountType, Value, MinOrderAmount, MaxDiscount,
            StartsAt, ExpiresAt, UsageLimit, IsActive
          )
          OUTPUT INSERTED.CouponId, INSERTED.LegacyCouponId, INSERTED.Code, INSERTED.Description,
            INSERTED.DiscountType, INSERTED.Value, INSERTED.MinOrderAmount, INSERTED.MaxDiscount,
            INSERTED.StartsAt, INSERTED.ExpiresAt, INSERTED.UsageLimit, INSERTED.IsActive,
            INSERTED.CreatedAt, INSERTED.UpdatedAt
          VALUES (@legacyId, @code, @description, @type, @value, @minimum, @maximum,
            @startsAt, @expiresAt, @usageLimit, @active);`, {
          legacyId: [driver.Char(24), legacyId],
          code: [driver.NVarChar(32), coupon.code],
          description: [driver.NVarChar(300), coupon.description],
          type: [driver.VarChar(12), coupon.type],
          value: [driver.Decimal(12, 2), coupon.value],
          minimum: [driver.Decimal(12, 2), coupon.minOrderAmount],
          maximum: [driver.Decimal(12, 2), coupon.maxDiscount],
          startsAt: [driver.DateTime2(3), coupon.startsAt],
          expiresAt: [driver.DateTime2(3), coupon.expiresAt],
          usageLimit: [driver.BigInt, coupon.usageLimit],
          active: [driver.Bit, coupon.active],
        });
        const row = inserted.recordset?.[0];
        if (!row) throw new Error("Commerce SQL did not return the inserted coupon.");
        return { coupon: couponDto(row) };
      });
    },

    async update(couponId, input, { transaction } = {}) {
      const id = String(couponId || "");
      const normalized = normalizeCoupon(input);
      return transactions.use(transaction, async (tx) => {
        const current = await getCouponRow(id, tx, { lock: true });
        if (!current) return null;
        const usedCount = await couponUsageCount(current.CouponId, tx, { lock: true });
        if (normalized.code !== current.Code && usedCount > 0) {
          throw commerceError("COMMERCE_COUPON_CODE_IN_USE", "This coupon has been used, so its code cannot be changed.");
        }
        if (normalized.usageLimit > 0 && normalized.usageLimit < usedCount) {
          throw commerceError("COMMERCE_COUPON_LIMIT_BELOW_USAGE", `The usage limit cannot be below the ${usedCount} uses already made.`);
        }
        const updated = await query(tx, driver, `UPDATE dbo.Coupons
          SET Code = @code, Description = @description, DiscountType = @type, Value = @value,
              MinOrderAmount = @minimum, MaxDiscount = @maximum, StartsAt = @startsAt,
              ExpiresAt = @expiresAt, UsageLimit = @usageLimit, IsActive = @active,
              UpdatedAt = SYSUTCDATETIME()
          OUTPUT INSERTED.CouponId, INSERTED.LegacyCouponId, INSERTED.Code, INSERTED.Description,
            INSERTED.DiscountType, INSERTED.Value, INSERTED.MinOrderAmount, INSERTED.MaxDiscount,
            INSERTED.StartsAt, INSERTED.ExpiresAt, INSERTED.UsageLimit, INSERTED.IsActive,
            INSERTED.CreatedAt, INSERTED.UpdatedAt
          WHERE CouponId = @couponId;`, {
          couponId: [driver.Int, current.CouponId],
          code: [driver.NVarChar(32), normalized.code],
          description: [driver.NVarChar(300), normalized.description],
          type: [driver.VarChar(12), normalized.type],
          value: [driver.Decimal(12, 2), normalized.value],
          minimum: [driver.Decimal(12, 2), normalized.minOrderAmount],
          maximum: [driver.Decimal(12, 2), normalized.maxDiscount],
          startsAt: [driver.DateTime2(3), normalized.startsAt],
          expiresAt: [driver.DateTime2(3), normalized.expiresAt],
          usageLimit: [driver.BigInt, normalized.usageLimit],
          active: [driver.Bit, normalized.active],
        });
        return { coupon: couponDto(updated.recordset?.[0], usedCount) };
      });
    },

    async setActive(couponId, active) {
      if (typeof active !== "boolean") throw new TypeError("Coupon active state must be boolean.");
      return transactions.run(async (tx) => {
        const row = await getCouponRow(couponId, tx, { lock: true });
        if (!row) return null;
        const result = await query(tx, driver, `UPDATE dbo.Coupons
          SET IsActive = @active, UpdatedAt = SYSUTCDATETIME()
          OUTPUT INSERTED.CouponId, INSERTED.LegacyCouponId, INSERTED.Code, INSERTED.Description,
            INSERTED.DiscountType, INSERTED.Value, INSERTED.MinOrderAmount, INSERTED.MaxDiscount,
            INSERTED.StartsAt, INSERTED.ExpiresAt, INSERTED.UsageLimit, INSERTED.IsActive,
            INSERTED.CreatedAt, INSERTED.UpdatedAt
          WHERE CouponId = @couponId;`, {
          couponId: [driver.Int, row.CouponId],
          active: [driver.Bit, active],
        });
        const usedCount = await couponUsageCount(row.CouponId, tx, { lock: true });
        return { coupon: couponDto(result.recordset?.[0], usedCount) };
      });
    },

    async delete(couponId) {
      const id = String(couponId || "");
      return transactions.run(async (tx) => {
        const row = await getCouponRow(id, tx, { lock: true });
        if (!row) return false;
        const linked = await query(tx, driver, `SELECT TOP (1) OrderId
          FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE CouponId = @couponId;`, {
          couponId: [driver.Int, row.CouponId],
        });
        if (linked.recordset?.length) throw commerceError("COMMERCE_COUPON_HAS_ORDERS", "Orders have used this coupon, so it is kept for their records. Deactivate it instead.");
        await query(tx, driver, "DELETE dbo.Coupons WHERE CouponId = @couponId;", {
          couponId: [driver.Int, row.CouponId],
        });
        return true;
      });
    },

    async quote(code, subtotal, runner) {
      const normalizedCode = requireText(String(code || "").trim().toUpperCase(), "Coupon code", 32);
      const amount = requireMoney(subtotal, "Order subtotal");
      const db = runner || await getPool();
      const result = await query(db, driver, `SELECT TOP (1) c.CouponId, c.LegacyCouponId, c.Code, c.Description,
          c.DiscountType, c.Value, c.MinOrderAmount, c.MaxDiscount, c.StartsAt, c.ExpiresAt,
          c.UsageLimit, c.IsActive, c.CreatedAt, c.UpdatedAt, usage.UsedCount
        FROM dbo.Coupons AS c WITH (UPDLOCK, HOLDLOCK)
        OUTER APPLY (
          SELECT COUNT_BIG(*) AS UsedCount FROM dbo.CouponRedemptions AS cr WITH (UPDLOCK, HOLDLOCK)
          WHERE cr.CouponId = c.CouponId AND cr.RedemptionState IN ('reserved', 'redeemed')
        ) AS usage
        WHERE c.Code = @code;`, {
        code: [driver.NVarChar(32), normalizedCode],
      });
      const row = result.recordset?.[0];
      if (!row) throw commerceError("COMMERCE_COUPON_NOT_FOUND", "This coupon code does not exist.");
      const usedCount = Number(row.UsedCount);
      const coupon = couponDto(row, usedCount);
      const reason = {
        inactive: "This coupon is not active.",
        scheduled: "This coupon is not valid yet.",
        expired: "This coupon has expired.",
        exhausted: "This coupon has reached its usage limit.",
      }[coupon.state];
      if (reason) throw commerceError("COMMERCE_COUPON_INVALID", reason);
      if (amount < Number(row.MinOrderAmount)) throw commerceError("COMMERCE_COUPON_MINIMUM", `This coupon needs a minimum order of ₹${Number(row.MinOrderAmount)}.`);
      let discount = row.DiscountType === "percentage" ? amount * Number(row.Value) / 100 : Number(row.Value);
      if (row.DiscountType === "percentage" && Number(row.MaxDiscount) > 0) discount = Math.min(discount, Number(row.MaxDiscount));
      discount = Math.round((Math.min(discount, amount) + Number.EPSILON) * 100) / 100;
      return { couponId: Number(row.CouponId), code: row.Code, type: row.DiscountType, value: Number(row.Value), discount };
    },

    async reserve(couponId, orderId, { transaction } = {}) {
      if (couponId == null) return false;
      if (!transaction) throw new TypeError("Coupon reservations must be part of the order creation transaction.");
      const id = requireObjectId(orderId, "Order ID");
      const coupon = await getCouponRow(couponId, transaction, { lock: true });
      if (!coupon) throw commerceError("COMMERCE_COUPON_NOT_FOUND", "Coupon not found.");
      const usedCount = await couponUsageCount(coupon.CouponId, transaction, { lock: true });
      const now = new Date();
      if (!coupon.IsActive || coupon.StartsAt > now || coupon.ExpiresAt < now
        || (Number(coupon.UsageLimit) > 0 && usedCount >= Number(coupon.UsageLimit))) {
        throw commerceError("COMMERCE_COUPON_INVALID", "This coupon is no longer available.");
      }
      await query(transaction, driver, `INSERT dbo.CouponRedemptions (CouponId, OrderId, RedemptionState)
        VALUES (@couponId, @orderId, 'reserved');`, {
        couponId: [driver.Int, coupon.CouponId],
        orderId: [driver.Char(24), id],
      });
      return true;
    },

    async releaseForOrder(orderId, { transaction } = {}) {
      if (!transaction) throw new TypeError("Coupon reservation changes must be part of the order transaction.");
      const id = requireObjectId(orderId, "Order ID");
      const result = await query(transaction, driver, `UPDATE dbo.CouponRedemptions
        SET RedemptionState = 'released', ReleasedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.OrderId
        WHERE OrderId = @orderId AND RedemptionState IN ('reserved', 'redeemed');`, {
        orderId: [driver.Char(24), id],
      });
      return Boolean(result.recordset?.length);
    },

    async redeemForOrder(orderId, { transaction } = {}) {
      if (!transaction) throw new TypeError("Coupon redemption changes must be part of the order transaction.");
      const id = requireObjectId(orderId, "Order ID");
      const result = await query(transaction, driver, `UPDATE dbo.CouponRedemptions
        SET RedemptionState = 'redeemed', RedeemedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.OrderId
        WHERE OrderId = @orderId AND RedemptionState = 'reserved';`, {
        orderId: [driver.Char(24), id],
      });
      return Boolean(result.recordset?.length);
    },
  };

  async function releaseOrderReservations(tx, orderId, resolutionCode) {
    await query(tx, driver, `UPDATE dbo.OrderReservations
      SET ReservationState = N'released', ResolvedAt = SYSUTCDATETIME(), ResolutionCode = @resolutionCode
      WHERE OrderId = @orderId AND ReservationState = N'active';`, {
      orderId: [driver.Char(24), orderId],
      resolutionCode: [driver.NVarChar(40), resolutionCode],
    });
  }

  async function restoreCommittedInventory(tx, order, actor, reason) {
    const items = await orderItems.listByOrderId(order.orderId, { transaction: tx });
    for (const item of [...items].sort((left, right) => Number(left.variantId) - Number(right.variantId))) {
      if (item.variantId == null) {
        throw commerceError("COMMERCE_ORDER_VARIANT_MISSING", `Order item ${item.sku} has no SQL inventory variant.`);
      }
      const variantId = requireInteger(item.variantId, "Order variant ID", { min: 1 });
      const lock = await query(tx, driver, `UPDATE dbo.CheckoutLocks WITH (UPDLOCK, HOLDLOCK)
        SET TouchedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.ResourceType
        WHERE ResourceType = 'variant' AND ResourceKey = @variantKey;`, {
        variantKey: [driver.NVarChar(80), String(variantId)],
      });
      if (lock.recordset?.length !== 1) {
        throw commerceError("COMMERCE_CHECKOUT_LOCK_MISSING", `A checkout lock is missing for variant ${variantId}.`);
      }
      const stock = await query(tx, driver, `UPDATE dbo.ProductVariantInventory
        SET OnHandQty = OnHandQty + @quantity, UpdatedAt = SYSUTCDATETIME()
        OUTPUT DELETED.OnHandQty AS BeforeQty, INSERTED.OnHandQty AS AfterQty
        WHERE VariantId = @variantId;`, {
        variantId: [driver.BigInt, variantId],
        quantity: [driver.Int, item.quantity],
      });
      const quantities = stock.recordset?.[0];
      if (!quantities) throw commerceError("COMMERCE_ORDER_VARIANT_MISSING", `Inventory variant ${variantId} no longer exists.`);
      await query(tx, driver, `INSERT dbo.StockMovements (
          VariantId, MovementType, OrderId, [LineNo], IdempotencyKey, WebsiteId, ProductName, VariantSku,
          ColourName, Size, QuantityDelta, BeforeQty, AfterQty, Reason, ChangedBy
        )
        VALUES (
          @variantId, N'cancellation', @orderId, @lineNo, @idempotencyKey, @websiteId, @productName, @variantSku,
          @colourName, @size, @quantity, @beforeQty, @afterQty, @reason, @changedBy
        );`, {
        variantId: [driver.BigInt, variantId],
        orderId: [driver.Char(24), order.orderId],
        lineNo: [driver.Int, item.lineNo],
        idempotencyKey: [driver.NVarChar(160), `cancel:${order.orderId}:${item.lineNo}`],
        websiteId: [driver.NVarChar(80), item.websiteId],
        productName: [driver.NVarChar(160), item.name],
        variantSku: [driver.NVarChar(60), item.sku],
        colourName: [driver.NVarChar(80), item.colourName],
        size: [driver.NVarChar(12), item.size],
        quantity: [driver.Int, item.quantity],
        beforeQty: [driver.Int, quantities.BeforeQty],
        afterQty: [driver.Int, quantities.AfterQty],
        reason: [driver.NVarChar(500), `Order cancelled: ${reason}`],
        changedBy: [driver.NVarChar(80), actor],
      });
    }
  }

  const orders = {
    async createWithItems(order, items, { transaction } = {}) {
      const normalizedItems = normalizeOrderItems(items);
      const normalizedOrder = normalizeOrder(order, normalizedItems);
      return transactions.use(transaction, async (tx) => {
        const inserted = await query(tx, driver, `INSERT dbo.Orders (
            OrderId, OrderNumber, CustomerId, CustomerName, CustomerEmail, CustomerPhone,
            Subtotal, Discount, CouponId, CouponCode, ShippingFee, Total, Currency, PaymentMethod, PaymentStatus,
            PaidAt, ShippingAddressJson, Status, StatusHistoryJson, ShippingJson, CancelReason, TestMode, Source, Notes
          )
          OUTPUT INSERTED.OrderId
          VALUES (
            @orderId, @orderNumber, @customerId, @customerName, @customerEmail, @customerPhone,
            @subtotal, @discount, @couponId, @couponCode, @shippingFee, @total, @currency, @paymentMethod, @paymentStatus,
            @paidAt, @shippingAddressJson, @status, @statusHistoryJson, @shippingJson, @cancelReason, @testMode, @source, @notes
          );`, {
          orderId: [driver.Char(24), normalizedOrder.orderId],
          orderNumber: [driver.NVarChar(32), normalizedOrder.orderNumber],
          customerId: [driver.Char(24), normalizedOrder.customerId],
          customerName: [driver.NVarChar(120), normalizedOrder.customerName],
          customerEmail: [driver.NVarChar(160), normalizedOrder.customerEmail],
          customerPhone: [driver.NVarChar(20), normalizedOrder.customerPhone],
          subtotal: [driver.Decimal(12, 2), normalizedOrder.subtotal],
          discount: [driver.Decimal(12, 2), normalizedOrder.discount],
          couponId: [driver.Int, normalizedOrder.couponId],
          couponCode: [driver.NVarChar(32), normalizedOrder.couponCode],
          shippingFee: [driver.Decimal(12, 2), normalizedOrder.shippingFee],
          total: [driver.Decimal(12, 2), normalizedOrder.total],
          currency: [driver.Char(3), normalizedOrder.currency],
          paymentMethod: [driver.NVarChar(20), normalizedOrder.paymentMethod],
          paymentStatus: [driver.NVarChar(20), normalizedOrder.paymentStatus],
          paidAt: [driver.DateTime2(3), normalizedOrder.paidAt],
          shippingAddressJson: [driver.NVarChar(driver.MAX), normalizedOrder.shippingAddressJson],
          status: [driver.NVarChar(20), normalizedOrder.status],
          statusHistoryJson: [driver.NVarChar(driver.MAX), normalizedOrder.statusHistoryJson],
          shippingJson: [driver.NVarChar(driver.MAX), normalizedOrder.shippingJson],
          cancelReason: [driver.NVarChar(500), normalizedOrder.cancelReason],
          testMode: [driver.Bit, normalizedOrder.testMode],
          source: [driver.NVarChar(20), normalizedOrder.source],
          notes: [driver.NVarChar(1000), normalizedOrder.notes],
        });
        if (!inserted.recordset?.length) throw new Error("Commerce SQL did not return the inserted order ID.");

        for (const item of normalizedItems) {
          await query(tx, driver, `INSERT dbo.OrderItems (
              OrderId, [LineNo], ProductId, WebsiteId, VariantId, SigmaProductId, Name, Sku, Image,
              ColourName, Size, Quantity, UnitPrice, LineTotal, Category
            )
            VALUES (
              @orderId, @lineNo, @productId, @websiteId, @variantId, @sigmaProductId, @name, @sku, @image,
              @colourName, @size, @quantity, @unitPrice, @lineTotal, @category
            );`, {
            orderId: [driver.Char(24), normalizedOrder.orderId],
            lineNo: [driver.Int, item.lineNo],
            productId: [driver.Int, item.productId],
            websiteId: [driver.NVarChar(80), item.websiteId],
            variantId: [driver.BigInt, item.variantId],
            sigmaProductId: [driver.NVarChar(16), item.sigmaProductId],
            name: [driver.NVarChar(160), item.name],
            sku: [driver.NVarChar(60), item.sku],
            image: [driver.NVarChar(500), item.image],
            colourName: [driver.NVarChar(80), item.colourName],
            size: [driver.NVarChar(12), item.size],
            quantity: [driver.Int, item.quantity],
            unitPrice: [driver.Decimal(12, 2), item.unitPrice],
            lineTotal: [driver.Decimal(12, 2), item.lineTotal],
            category: [driver.NVarChar(60), item.category],
          });
        }
        return {
          orderId: normalizedOrder.orderId,
          orderNumber: normalizedOrder.orderNumber,
          items: normalizedItems.map(({ lineNo, ...item }) => ({ lineNo, ...item })),
        };
      });
    },

    async getById(orderId, { transaction } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT ${ORDER_COLUMNS}
        FROM dbo.Orders AS o
        LEFT JOIN dbo.PaymentTransactions AS t
          ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
        WHERE o.OrderId = @orderId;`, {
        orderId: [driver.Char(24), id],
      });
      const row = result.recordset?.[0];
      if (!row) return null;
      return {
        ...hydrateOrder(row),
        items: await orderItems.listByOrderId(id, { transaction: transaction || runner }),
      };
    },

    async getByIdForCustomer(orderId, customerId, { transaction } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const ownerId = requireObjectId(customerId, "Customer ID");
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT ${ORDER_COLUMNS}
        FROM dbo.Orders AS o
        LEFT JOIN dbo.PaymentTransactions AS t
          ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
        WHERE o.OrderId = @orderId AND o.CustomerId = @customerId;`, {
        orderId: [driver.Char(24), id],
        customerId: [driver.Char(24), ownerId],
      });
      const row = result.recordset?.[0];
      if (!row) return null;
      return {
        ...hydrateOrder(row),
        items: await orderItems.listByOrderId(id, { transaction: transaction || runner }),
      };
    },

    async listForCustomer(customerId, { limit = 100, transaction } = {}) {
      const id = requireObjectId(customerId, "Customer ID");
      const boundedLimit = requireInteger(limit, "Order list limit", { min: 1, max: 100 });
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT TOP (@limit) ${ORDER_COLUMNS}
        FROM dbo.Orders AS o
        LEFT JOIN dbo.PaymentTransactions AS t
          ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
        WHERE o.CustomerId = @customerId ORDER BY o.CreatedAt DESC, o.OrderId DESC;`, {
        limit: [driver.Int, boundedLimit],
        customerId: [driver.Char(24), id],
      });
      const rows = result.recordset || [];
      if (!rows.length) return [];
      const orderFilter = bindIdList(rows.map((row) => row.OrderId), driver.Char(24), "order");
      const itemsResult = await query(runner, driver, `SELECT i.OrderId, i.[LineNo], i.ProductId, p.LegacyProductId, i.WebsiteId, i.VariantId, i.SigmaProductId,
          i.Name, i.Sku, i.Image, i.ColourName, i.Size, i.Quantity, i.UnitPrice, i.LineTotal, i.Category
        FROM dbo.OrderItems AS i LEFT JOIN dbo.Products AS p ON p.ProductId = i.ProductId
        WHERE i.OrderId IN (${orderFilter.placeholders})
        ORDER BY i.OrderId, i.[LineNo];`, orderFilter.params);
      const itemsByOrder = new Map(rows.map((row) => [row.OrderId, []]));
      for (const itemRow of itemsResult.recordset || []) {
        itemsByOrder.get(itemRow.OrderId)?.push(hydrateOrderItem(itemRow));
      }
      return rows.map((row) => ({
        ...hydrateOrder(row),
        items: itemsByOrder.get(row.OrderId) || [],
      }));
    },

    async listForAdmin({ search = "", status, paymentStatus, from, to, customer, sort = "newest", page = 1, limit = 20 } = {}) {
      const boundedPage = requireInteger(page, "Order page", { min: 1 });
      const boundedLimit = requireInteger(limit, "Order page size", { min: 1, max: 100 });
      const filters = [];
      const params = {
        offset: [driver.Int, (boundedPage - 1) * boundedLimit],
        limit: [driver.Int, boundedLimit],
      };
      if (search) {
        filters.push("(o.OrderNumber LIKE @search ESCAPE '\\' OR o.CustomerName LIKE @search ESCAPE '\\' OR o.CustomerEmail LIKE @search ESCAPE '\\' OR o.CustomerPhone LIKE @search ESCAPE '\\')");
        params.search = [driver.NVarChar(200), `%${String(search).replace(/[\\%_[\]]/g, (char) => `\\${char}`)}%`];
      }
      if (status) {
        if (!ORDER_STATUSES.has(status)) throw new TypeError("Order status is not supported.");
        filters.push("o.Status = @status");
        params.status = [driver.NVarChar(20), status];
      }
      if (paymentStatus) {
        if (!PAYMENT_STATUSES.has(paymentStatus)) throw new TypeError("Payment status is not supported.");
        filters.push("o.PaymentStatus = @paymentStatus");
        params.paymentStatus = [driver.NVarChar(20), paymentStatus];
      }
      if (!status && !paymentStatus) {
        // Default Orders view shows only fully payment-confirmed, non-cancelled orders.
        filters.push("o.Status <> N'cancelled' AND o.PaymentStatus = N'paid'");
      }
      if (from) {
        const fromDate = new Date(from);
        if (Number.isNaN(fromDate.getTime())) throw new TypeError("Order start date is invalid.");
        filters.push("o.CreatedAt >= @fromDate");
        params.fromDate = [driver.DateTime2(3), fromDate];
      }
      if (to) {
        const toDate = new Date(to);
        if (Number.isNaN(toDate.getTime())) throw new TypeError("Order end date is invalid.");
        filters.push("o.CreatedAt <= @toDate");
        params.toDate = [driver.DateTime2(3), toDate];
      }
      if (customer && OBJECT_ID.test(String(customer))) {
        filters.push("o.CustomerId = @customerId");
        params.customerId = [driver.Char(24), String(customer).toLowerCase()];
      }
      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
      const orderBy = {
        newest: "o.CreatedAt DESC, o.OrderId DESC",
        oldest: "o.CreatedAt ASC, o.OrderId ASC",
        "total-desc": "o.Total DESC, o.CreatedAt DESC",
        "total-asc": "o.Total ASC, o.CreatedAt DESC",
      }[sort];
      if (!orderBy) throw new TypeError("Order sort is not supported.");
      const countParams = Object.fromEntries(Object.entries(params).filter(([key]) => !["offset", "limit"].includes(key)));
      const runner = await getPool();
      const [rowsResult, countResult, statusResult] = await Promise.all([
        query(runner, driver, `SELECT ${ORDER_COLUMNS}
          FROM dbo.Orders AS o
          LEFT JOIN dbo.PaymentTransactions AS t
            ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
          ${where}
          ORDER BY ${orderBy}
          OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`, params),
        query(runner, driver, `SELECT COUNT_BIG(*) AS Total FROM dbo.Orders AS o ${where};`, countParams),
        query(runner, driver, "SELECT Status, COUNT_BIG(*) AS Total FROM dbo.Orders WHERE Status <> N'cancelled' AND PaymentStatus = N'paid' GROUP BY Status;"),
      ]);
      const rows = rowsResult.recordset || [];
      const itemsByOrder = new Map(rows.map((row) => [row.OrderId, []]));
      if (rows.length) {
        const orderFilter = bindIdList(rows.map((row) => row.OrderId), driver.Char(24), "order");
        const itemResult = await query(runner, driver, `SELECT i.OrderId, i.[LineNo], i.ProductId, p.LegacyProductId, i.WebsiteId, i.VariantId, i.SigmaProductId,
            i.Name, i.Sku, i.Image, i.ColourName, i.Size, i.Quantity, i.UnitPrice, i.LineTotal, i.Category
          FROM dbo.OrderItems AS i LEFT JOIN dbo.Products AS p ON p.ProductId = i.ProductId
          WHERE i.OrderId IN (${orderFilter.placeholders})
          ORDER BY i.OrderId, i.[LineNo];`, orderFilter.params);
        for (const row of itemResult.recordset || []) itemsByOrder.get(row.OrderId)?.push(hydrateOrderItem(row));
      }
      return {
        items: rows.map((row) => ({
          ...hydrateOrder(row),
          items: itemsByOrder.get(row.OrderId) || [],
        })),
        total: Number(countResult.recordset?.[0]?.Total || 0),
        page: boundedPage,
        limit: boundedLimit,
        pages: Math.max(1, Math.ceil(Number(countResult.recordset?.[0]?.Total || 0) / boundedLimit)),
        statusCounts: Object.fromEntries((statusResult.recordset || []).map((row) => [row.Status, Number(row.Total)])),
      };
    },

    async updateStatus(orderId, { status, note = "", carrier, trackingNumber, trackingUrl, cancelReason } = {}, { by = "" } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      if (!ORDER_STATUSES.has(status)) throw new TypeError("Order status is not supported.");
      const actor = requireText(String(by || "System"), "Order status actor", 80);
      return transactions.run(async (tx) => {
        const locked = await query(tx, driver, `SELECT ${ORDER_COLUMNS}
          FROM dbo.Orders AS o WITH (UPDLOCK, HOLDLOCK)
          LEFT JOIN dbo.PaymentTransactions AS t
            ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
          WHERE o.OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
        });
        const row = locked.recordset?.[0];
        if (!row) return null;
        const current = hydrateOrder(row);
        if (current.status === status) throw commerceError("COMMERCE_ORDER_ALREADY_STATUS", `The order is already ${status}.`);
        const flow = {
          pending: ["confirmed", "cancelled"],
          confirmed: ["processing", "cancelled"],
          processing: ["shipped", "cancelled"],
          shipped: ["delivered"],
          delivered: [],
          cancelled: [],
        };
        if (!flow[current.status]?.includes(status)) {
          throw commerceError("COMMERCE_ORDER_INVALID_TRANSITION", status === "cancelled"
            ? `A ${current.status} order cannot be cancelled.`
            : `An order cannot move from ${current.status} to ${status}.`);
        }
        const now = new Date();
        const historyNote = [String(note || "").trim()];
        const shipping = { ...current.shipping };
        if (status === "shipped") {
          shipping.carrier = carrier ?? shipping.carrier;
          shipping.trackingNumber = trackingNumber ?? shipping.trackingNumber;
          shipping.trackingUrl = trackingUrl ?? shipping.trackingUrl;
          if (!shipping.carrier || !shipping.trackingNumber) {
            throw commerceError("COMMERCE_ORDER_SHIPPING_REQUIRED", "Add the courier and tracking number before marking the order as shipped.");
          }
          shipping.shippedAt = now;
        }
        if (status === "delivered") {
          shipping.deliveredAt = now;
          if (current.paymentMethod === "cod" && current.paymentStatus === "pending") {
            current.paymentStatus = "paid";
            current.paidAt = now;
            historyNote.push("Cash on delivery collected.");
            const paymentTransactionId = await insertPaymentAttempt(tx, id, {
              provider: "cash",
              idempotencyKey: `cod-collected:${id}`,
              amount: current.total,
              currency: current.currency,
            });
            await query(tx, driver, `UPDATE dbo.PaymentTransactions SET Status = N'paid', UpdatedAt = @now
              WHERE PaymentTransactionId = @paymentTransactionId AND OrderId = @orderId;`, {
              paymentTransactionId: [driver.BigInt, paymentTransactionId],
              orderId: [driver.Char(24), id],
              now: [driver.DateTime2(3), now],
            });
            current.currentPaymentTransactionId = paymentTransactionId;
          }
        }
        let normalizedCancelReason = current.cancelReason;
        if (status === "cancelled") {
          normalizedCancelReason = String(cancelReason || "").trim();
          if (!normalizedCancelReason) throw commerceError("COMMERCE_ORDER_CANCEL_REASON_REQUIRED", "Give a reason for cancelling this order.");
          current.inventoryCommitted = false;
          if (current.paymentStatus === "paid") historyNote.push("Payment was received: issue a refund and mark the payment as refunded.");
          await releaseOrderReservations(tx, id, "cancelled");
          if (row.InventoryCommitted) await restoreCommittedInventory(tx, current, actor, normalizedCancelReason);
          await coupons.releaseForOrder(id, { transaction: tx });
        }
        const historyEntry = { status, note: historyNote.filter(Boolean).join(" "), by: actor, at: now };
        const update = await query(tx, driver, `UPDATE dbo.Orders
          SET Status = @status, PaymentStatus = @paymentStatus, PaidAt = @paidAt,
              CurrentPaymentTransactionId = @paymentTransactionId,
              ShippingJson = @shippingJson, CancelReason = @cancelReason, UpdatedAt = @now,
              StatusHistoryJson = JSON_MODIFY(StatusHistoryJson, 'append $', JSON_QUERY(@history))
          WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
          status: [driver.NVarChar(20), status],
          paymentStatus: [driver.NVarChar(20), current.paymentStatus],
          paidAt: [driver.DateTime2(3), current.paidAt],
          paymentTransactionId: [driver.BigInt, current.currentPaymentTransactionId],
          shippingJson: [driver.NVarChar(driver.MAX), JSON.stringify(shipping)],
          cancelReason: [driver.NVarChar(500), normalizedCancelReason],
          now: [driver.DateTime2(3), now],
          history: [driver.NVarChar(driver.MAX), JSON.stringify(historyEntry)],
        });
        if (!update.rowsAffected?.some((count) => count === 1)) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        return orders.getById(id, { transaction: tx });
      });
    },

    async updatePayment(orderId, { status, transactionId } = {}, { by = "" } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      if (!PAYMENT_STATUSES.has(status)) throw new TypeError("Payment status is not supported.");
      const actor = requireText(String(by || "System"), "Payment status actor", 80);
      return transactions.run(async (tx) => {
        const result = await query(tx, driver, `SELECT OrderId, Total, Currency, PaymentStatus, CurrentPaymentTransactionId,
            PaidAt, Status, StatusHistoryJson
          FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
        });
        const order = result.recordset?.[0];
        if (!order) return null;
        if (status === "refunded" && order.PaymentStatus !== "paid") {
          throw commerceError("COMMERCE_PAYMENT_REFUND_UNPAID", "Only a paid order can be marked as refunded.");
        }
        const now = new Date();
        let paymentTransactionId = order.CurrentPaymentTransactionId == null ? null : Number(order.CurrentPaymentTransactionId);
        const externalId = transactionId === undefined ? undefined : requireText(String(transactionId), "Payment transaction ID", 120, { allowEmpty: true });
        if (paymentTransactionId == null && status !== "pending") {
          paymentTransactionId = await insertPaymentAttempt(tx, id, {
            provider: "manual",
            idempotencyKey: `manual:${id}:${crypto.randomUUID()}`,
            amount: Number(order.Total),
            currency: order.Currency,
          });
        }
        if (paymentTransactionId != null) {
          await query(tx, driver, `UPDATE dbo.PaymentTransactions
            SET Status = @status,
                ProviderPaymentId = CASE WHEN @setProviderPaymentId = 1 THEN @providerPaymentId ELSE ProviderPaymentId END,
                UpdatedAt = @now
            WHERE PaymentTransactionId = @paymentTransactionId AND OrderId = @orderId;`, {
            paymentTransactionId: [driver.BigInt, paymentTransactionId],
            orderId: [driver.Char(24), id],
            status: [driver.NVarChar(20), status],
            providerPaymentId: [driver.NVarChar(120), externalId || null],
            setProviderPaymentId: [driver.Bit, externalId === undefined ? 0 : 1],
            now: [driver.DateTime2(3), now],
          });
        }
        const paidAt = status === "paid" ? order.PaidAt || now : order.PaidAt;
        const historyEntry = {
          status: order.Status,
          note: `Payment ${order.PaymentStatus} to ${status}.`,
          by: actor,
          at: now,
        };
        const updated = await query(tx, driver, `UPDATE dbo.Orders
          SET PaymentStatus = @status, CurrentPaymentTransactionId = @paymentTransactionId, PaidAt = @paidAt,
              UpdatedAt = @now, StatusHistoryJson = JSON_MODIFY(StatusHistoryJson, 'append $', JSON_QUERY(@history))
          WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
          status: [driver.NVarChar(20), status],
          paymentTransactionId: [driver.BigInt, paymentTransactionId],
          paidAt: [driver.DateTime2(3), paidAt],
          now: [driver.DateTime2(3), now],
          history: [driver.NVarChar(driver.MAX), JSON.stringify(historyEntry)],
        });
        if (!updated.rowsAffected?.some((count) => count === 1)) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        return orders.getById(id, { transaction: tx });
      });
    },

    async updateShipping(orderId, shippingInput) {
      const id = requireObjectId(orderId, "Order ID");
      const shipping = {
        carrier: requireText(shippingInput.carrier, "Shipping carrier", 80, { allowEmpty: true }),
        trackingNumber: requireText(shippingInput.trackingNumber, "Tracking number", 80, { allowEmpty: true }),
        trackingUrl: requireText(shippingInput.trackingUrl || "", "Tracking URL", 500, { allowEmpty: true }),
      };
      return transactions.run(async (tx) => {
        const locked = await query(tx, driver, `SELECT Status, ShippingJson FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK)
          WHERE OrderId = @orderId;`, { orderId: [driver.Char(24), id] });
        const row = locked.recordset?.[0];
        if (!row) return null;
        if (row.Status === "cancelled") throw commerceError("COMMERCE_ORDER_CANCELLED", "A cancelled order has no shipment.");
        const current = parseJson(row.ShippingJson, "shipping", {});
        const result = await query(tx, driver, `UPDATE dbo.Orders SET ShippingJson = @shippingJson, UpdatedAt = SYSUTCDATETIME()
          WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
          shippingJson: [driver.NVarChar(driver.MAX), JSON.stringify({ ...current, ...shipping })],
        });
        if (!result.rowsAffected?.some((count) => count === 1)) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        return orders.getById(id, { transaction: tx });
      });
    },

    async findCustomerPhonesByNormalizedPhones(phones = []) {
      const normalized = [...new Set(
        (Array.isArray(phones) ? phones : []).map(normalizeIndianPhone).filter(Boolean),
      )];
      if (!normalized.length) return [];
      const pool = await getPool();
      const rows = [];
      for (let i = 0; i < normalized.length; i += 100) {
        const chunk = normalized.slice(i, i + 100);
        const params = {};
        const inList = chunk.map((phone, idx) => {
          params[`p${idx}`] = [driver.Char(10), phone];
          return `@p${idx}`;
        }).join(", ");
        const result = await query(pool, driver, `SELECT DISTINCT
            o.CustomerId,
            o.CustomerPhone,
            JSON_VALUE(o.ShippingAddressJson, '$.phone') AS ShippingPhone
          FROM dbo.Orders AS o
          WHERE RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(ISNULL(o.CustomerPhone, N''), N'+', N''), N'-', N''), N' ', N''), N'(', N''), N')', N''), 10) IN (${inList})
             OR RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(ISNULL(JSON_VALUE(o.ShippingAddressJson, '$.phone'), N''), N'+', N''), N'-', N''), N' ', N''), N'(', N''), N')', N''), 10) IN (${inList});`, params);
        for (const row of result.recordset || []) {
          rows.push({
            customerId: String(row.CustomerId || "").trim().toLowerCase(),
            customerPhone: row.CustomerPhone || "",
            shippingPhone: row.ShippingPhone || "",
          });
        }
      }
      return rows;
    },

    async updateNotes(orderId, notes) {
      const id = requireObjectId(orderId, "Order ID");
      const normalized = requireText(notes, "Order notes", 1000, { allowEmpty: true });
      const result = await query(await getPool(), driver, `UPDATE dbo.Orders
        SET Notes = @notes, UpdatedAt = SYSUTCDATETIME() WHERE OrderId = @orderId;`, {
        orderId: [driver.Char(24), id],
        notes: [driver.NVarChar(1000), normalized],
      });
      if (!result.rowsAffected?.some((count) => count === 1)) return null;
      return orders.getById(id);
    },

    async deleteById(orderId, { pool } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const txManager = pool ? createTransactionManager({ getPool: async () => pool, driver }) : transactions;
      const params = { orderId: [driver.Char(24), id], link: [driver.NVarChar(300), `/orders/${id}`] };
      return txManager.run(async (tx) => {
        const found = await query(tx, driver, "SELECT OrderId FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE OrderId = @orderId;", {
          orderId: params.orderId,
        });
        if (!found.recordset?.length) return { deleted: false, deletedCount: 0 };
        await query(tx, driver, "UPDATE dbo.Orders SET CurrentPaymentTransactionId = NULL WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.PaymentWebhookEvents WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.PaymentTransactions WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.CouponRedemptions WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.OrderReservations WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.StockMovements WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, "DELETE FROM dbo.OrderItems WHERE OrderId = @orderId;", { orderId: params.orderId });
        await query(tx, driver, `DELETE FROM dbo.AdminNotificationReads
          WHERE NotificationId IN (SELECT NotificationId FROM dbo.AdminNotifications WHERE Link = @link);`, { link: params.link });
        await query(tx, driver, "DELETE FROM dbo.AdminNotifications WHERE Link = @link;", { link: params.link });
        const deleted = await query(tx, driver, "DELETE FROM dbo.Orders WHERE OrderId = @orderId;", { orderId: params.orderId });
        const deletedCount = Number(deleted.rowsAffected?.[0] || 0);
        return { deleted: deletedCount > 0, deletedCount };
      });
    },

    async deleteAll({ pool } = {}) {
      const txManager = pool ? createTransactionManager({ getPool: async () => pool, driver }) : transactions;
      return txManager.run(async (tx) => {
        await query(tx, driver, "UPDATE dbo.Orders SET CurrentPaymentTransactionId = NULL WHERE CurrentPaymentTransactionId IS NOT NULL;");
        await query(tx, driver, "DELETE FROM dbo.PaymentWebhookEvents WHERE OrderId IS NOT NULL;");
        await query(tx, driver, "DELETE FROM dbo.PaymentTransactions;");
        await query(tx, driver, "DELETE FROM dbo.CouponRedemptions;");
        await query(tx, driver, "DELETE FROM dbo.OrderReservations;");
        await query(tx, driver, "DELETE FROM dbo.StockMovements WHERE OrderId IS NOT NULL;");
        await query(tx, driver, "DELETE FROM dbo.OrderItems;");
        await query(tx, driver, `DELETE FROM dbo.AdminNotificationReads
          WHERE NotificationId IN (SELECT NotificationId FROM dbo.AdminNotifications WHERE Link LIKE N'/orders/%');`);
        await query(tx, driver, "DELETE FROM dbo.AdminNotifications WHERE Link LIKE N'/orders/%';");
        const deleted = await query(tx, driver, "DELETE FROM dbo.Orders;");
        const deletedCount = Number(deleted.rowsAffected?.[0] || 0);
        return { deletedCount };
      });
    },
  };

  const payments = {
    async createAttempt(orderId, attempt, { transaction } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const provider = requireText(attempt.provider, "Payment provider", 32);
      const idempotencyKey = requireText(attempt.idempotencyKey, "Payment idempotency key", 160);
      const amount = requireMoney(attempt.amount, "Payment amount");
      const currency = requireText(attempt.currency || "INR", "Payment currency", 3);
      return transactions.use(transaction, async (tx) => {
        const orderResult = await query(tx, driver, `SELECT OrderId, Status, PaymentStatus, Total, Currency
          FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
        });
        const order = orderResult.recordset?.[0];
        if (!order) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        if (order.Status === "cancelled" || order.PaymentStatus === "paid" || order.PaymentStatus === "refunded") {
          throw commerceError("COMMERCE_PAYMENT_ATTEMPT_NOT_ALLOWED", "This order cannot start another payment attempt.");
        }
        if (Number(order.Total) !== amount || order.Currency !== currency) {
          throw commerceError("COMMERCE_PAYMENT_AMOUNT_MISMATCH", "Payment amount must match the order total.");
        }
        const paymentTransactionId = await insertPaymentAttempt(tx, id, { provider, idempotencyKey, amount, currency });
        await query(tx, driver, `UPDATE dbo.Orders
          SET CurrentPaymentTransactionId = @paymentTransactionId, UpdatedAt = SYSUTCDATETIME()
          WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
          paymentTransactionId: [driver.BigInt, paymentTransactionId],
        });
        return paymentTransactionId;
      });
    },

    async listForOrder(orderId, { transaction } = {}) {
      const id = requireObjectId(orderId, "Order ID");
      const runner = transaction || await getPool();
      const withDetails = await hasPaymentDetailsColumn(runner);
      const result = await query(runner, driver, `SELECT PaymentTransactionId, OrderId, AttemptNo, Provider,
          ProviderOrderId, ProviderPaymentId, IdempotencyKey, Status, Amount, Currency, FailureCode,
          ${withDetails ? "PaymentDetailsJson," : ""} CreatedAt, UpdatedAt
        FROM dbo.PaymentTransactions WHERE OrderId = @orderId ORDER BY AttemptNo DESC;`, {
        orderId: [driver.Char(24), id],
      });
      return (result.recordset || []).map((row) => ({
        paymentTransactionId: String(row.PaymentTransactionId),
        orderId: row.OrderId,
        attemptNo: Number(row.AttemptNo),
        provider: row.Provider,
        providerOrderId: row.ProviderOrderId,
        providerPaymentId: row.ProviderPaymentId,
        idempotencyKey: row.IdempotencyKey,
        status: row.Status,
        amount: Number(row.Amount),
        currency: row.Currency,
        failureCode: row.FailureCode,
        paymentDetails: withDetails && row.PaymentDetailsJson
          ? parseJson(row.PaymentDetailsJson, "payment details", null)
          : null,
        createdAt: row.CreatedAt,
        updatedAt: row.UpdatedAt,
      }));
    },

    async attachProviderOrder({ orderId, paymentTransactionId, provider, providerOrderId }) {
      const id = requireObjectId(orderId, "Order ID");
      const attemptId = requireInteger(paymentTransactionId, "Payment transaction ID", { min: 1 });
      const normalizedProvider = requireText(provider, "Payment provider", 32);
      const externalOrderId = requireText(providerOrderId, "Provider order ID", 100);
      return transactions.run(async (tx) => {
        const result = await query(tx, driver, `UPDATE dbo.PaymentTransactions
          SET Provider = @provider, ProviderOrderId = @providerOrderId,
              Status = CASE WHEN Status = N'created' THEN N'pending' ELSE Status END,
              UpdatedAt = SYSUTCDATETIME()
          OUTPUT INSERTED.PaymentTransactionId
          WHERE PaymentTransactionId = @paymentTransactionId AND OrderId = @orderId
            AND (Provider = N'unassigned' OR Provider = @provider)
            AND (ProviderOrderId IS NULL OR ProviderOrderId = @providerOrderId);`, {
          orderId: [driver.Char(24), id],
          paymentTransactionId: [driver.BigInt, attemptId],
          provider: [driver.NVarChar(32), normalizedProvider],
          providerOrderId: [driver.NVarChar(100), externalOrderId],
        });
        if (result.recordset?.length !== 1) {
          throw commerceError("COMMERCE_PAYMENT_PROVIDER_ID_MISMATCH", "Could not attach provider order to payment attempt.");
        }
        return { orderId: id, paymentTransactionId: attemptId, provider: normalizedProvider, providerOrderId: externalOrderId };
      });
    },

    async findByProviderOrderId(provider, providerOrderId) {
      const normalizedProvider = requireText(provider, "Payment provider", 32);
      const externalOrderId = requireText(providerOrderId, "Provider order ID", 100);
      const runner = await getPool();
      const result = await query(runner, driver, `SELECT TOP (1)
          t.PaymentTransactionId, t.OrderId, t.Provider, t.ProviderOrderId, t.ProviderPaymentId,
          t.Status, t.Amount, t.Currency, o.CustomerId, o.OrderNumber, o.PaymentStatus, o.Status AS OrderStatus,
          o.Total, o.Currency AS OrderCurrency
        FROM dbo.PaymentTransactions AS t
        INNER JOIN dbo.Orders AS o ON o.OrderId = t.OrderId
        WHERE t.Provider = @provider AND t.ProviderOrderId = @providerOrderId;`, {
        provider: [driver.NVarChar(32), normalizedProvider],
        providerOrderId: [driver.NVarChar(100), externalOrderId],
      });
      const row = result.recordset?.[0];
      if (!row) return null;
      return {
        paymentTransactionId: Number(row.PaymentTransactionId),
        orderId: row.OrderId,
        orderNumber: row.OrderNumber,
        customerId: row.CustomerId,
        provider: row.Provider,
        providerOrderId: row.ProviderOrderId,
        providerPaymentId: row.ProviderPaymentId || "",
        status: row.Status,
        paymentStatus: row.PaymentStatus,
        orderStatus: row.OrderStatus,
        amount: Number(row.Amount),
        currency: row.Currency,
        total: Number(row.Total),
        orderCurrency: row.OrderCurrency,
      };
    },

    async findByProviderPaymentId(provider, providerPaymentId) {
      const normalizedProvider = requireText(provider, "Payment provider", 32);
      const externalPaymentId = requireText(providerPaymentId, "Provider payment ID", 100);
      const runner = await getPool();
      const result = await query(runner, driver, `SELECT TOP (1)
          t.PaymentTransactionId, t.OrderId, t.Provider, t.ProviderOrderId, t.ProviderPaymentId,
          t.Status, t.Amount, t.Currency, o.CustomerId, o.OrderNumber, o.PaymentStatus, o.Status AS OrderStatus,
          o.Total, o.Currency AS OrderCurrency
        FROM dbo.PaymentTransactions AS t
        INNER JOIN dbo.Orders AS o ON o.OrderId = t.OrderId
        WHERE t.Provider = @provider AND t.ProviderPaymentId = @providerPaymentId;`, {
        provider: [driver.NVarChar(32), normalizedProvider],
        providerPaymentId: [driver.NVarChar(100), externalPaymentId],
      });
      const row = result.recordset?.[0];
      if (!row) return null;
      return {
        paymentTransactionId: Number(row.PaymentTransactionId),
        orderId: row.OrderId,
        orderNumber: row.OrderNumber,
        customerId: row.CustomerId,
        provider: row.Provider,
        providerOrderId: row.ProviderOrderId || "",
        providerPaymentId: row.ProviderPaymentId,
        status: row.Status,
        paymentStatus: row.PaymentStatus,
        orderStatus: row.OrderStatus,
        amount: Number(row.Amount),
        currency: row.Currency,
        total: Number(row.Total),
        orderCurrency: row.OrderCurrency,
      };
    },

    async applyProviderResult({
      orderId,
      paymentTransactionId,
      provider,
      providerOrderId,
      providerPaymentId,
      status,
      amount,
      currency,
      failureCode = "",
      paymentMethod = null,
      paymentDetails = null,
    }) {
      const id = requireObjectId(orderId, "Order ID");
      const attemptId = requireInteger(paymentTransactionId, "Payment transaction ID", { min: 1 });
      const normalizedProvider = requireText(provider, "Payment provider", 32);
      if (!["paid", "failed"].includes(status)) throw new TypeError("Provider payment result must be paid or failed.");
      const expectedAmount = requireMoney(amount, "Provider payment amount");
      const normalizedCurrency = requireText(currency, "Provider payment currency", 3);
      if (!/^[A-Z]{3}$/.test(normalizedCurrency)) throw new TypeError("Provider payment currency must be a three-letter uppercase code.");
      const externalOrderId = providerOrderId == null ? null : requireText(providerOrderId, "Provider order ID", 100);
      const externalPaymentId = providerPaymentId == null ? null : requireText(providerPaymentId, "Provider payment ID", 100);
      const failure = requireText(failureCode, "Payment failure code", 80, { allowEmpty: true });
      if (status === "paid" && !externalPaymentId) throw new TypeError("A successful provider payment requires its payment ID.");
      return transactions.run(async (tx) => {
        const orderResult = await query(tx, driver, `SELECT ${ORDER_COLUMNS}
          FROM dbo.Orders AS o WITH (UPDLOCK, HOLDLOCK)
          LEFT JOIN dbo.PaymentTransactions AS t
            ON t.PaymentTransactionId = o.CurrentPaymentTransactionId AND t.OrderId = o.OrderId
          WHERE o.OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
        });
        const orderRow = orderResult.recordset?.[0];
        if (!orderRow) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        const order = hydrateOrder(orderRow);
        const attemptResult = await query(tx, driver, `SELECT PaymentTransactionId, OrderId, AttemptNo, Provider,
            Status, Amount, Currency, ProviderOrderId, ProviderPaymentId
          FROM dbo.PaymentTransactions WITH (UPDLOCK, HOLDLOCK)
          WHERE PaymentTransactionId = @paymentTransactionId AND OrderId = @orderId;`, {
          paymentTransactionId: [driver.BigInt, attemptId],
          orderId: [driver.Char(24), id],
        });
        const attempt = attemptResult.recordset?.[0];
        if (!attempt) throw commerceError("COMMERCE_PAYMENT_ATTEMPT_NOT_FOUND", "Payment attempt not found.");
        if (order.currentPaymentTransactionId !== attemptId) {
          throw commerceError("COMMERCE_PAYMENT_ATTEMPT_STALE", "This payment attempt is no longer the current attempt for the order.");
        }
        if (Number(attempt.Amount) !== expectedAmount || attempt.Currency !== normalizedCurrency || expectedAmount !== order.total) {
          throw commerceError("COMMERCE_PAYMENT_AMOUNT_MISMATCH", "Provider amount and currency must match the order and payment attempt.");
        }
        if (attempt.Provider !== normalizedProvider && attempt.Provider !== "unassigned") {
          throw commerceError("COMMERCE_PAYMENT_PROVIDER_MISMATCH", "Payment provider does not match the stored payment attempt.");
        }
        if (externalOrderId && attempt.ProviderOrderId && attempt.ProviderOrderId !== externalOrderId) {
          throw commerceError("COMMERCE_PAYMENT_PROVIDER_ID_MISMATCH", "Provider order ID does not match the stored payment attempt.");
        }
        if (externalPaymentId && attempt.ProviderPaymentId && attempt.ProviderPaymentId !== externalPaymentId) {
          throw commerceError("COMMERCE_PAYMENT_PROVIDER_ID_MISMATCH", "Provider payment ID does not match the stored payment attempt.");
        }
        if (order.paymentStatus === status && (!externalPaymentId || attempt.ProviderPaymentId === externalPaymentId)
          && (attempt.Status === status || attempt.ProviderPaymentId === externalPaymentId)) {
          return { order: await orders.getById(id, { transaction: tx }), duplicate: true, requiresManualRefund: false };
        }
        if (!["created", "pending"].includes(attempt.Status)) {
          throw commerceError("COMMERCE_PAYMENT_RESULT_CONFLICT", `A ${attempt.Status} payment attempt cannot transition to ${status}.`);
        }
        const now = new Date();
        const withDetails = await hasPaymentDetailsColumn(tx);
        const safeDetails = paymentDetails && typeof paymentDetails === "object" && !Array.isArray(paymentDetails)
          ? paymentDetails
          : null;
        const normalizedMethod = paymentMethod && PAYMENT_METHODS.has(paymentMethod)
          ? paymentMethod
          : null;
        await query(tx, driver, `UPDATE dbo.PaymentTransactions
          SET Provider = @provider, ProviderOrderId = COALESCE(@providerOrderId, ProviderOrderId),
              ProviderPaymentId = COALESCE(@providerPaymentId, ProviderPaymentId), Status = @status,
              FailureCode = @failureCode,
              ${withDetails && safeDetails ? "PaymentDetailsJson = @paymentDetailsJson," : ""}
              UpdatedAt = @now
          WHERE PaymentTransactionId = @paymentTransactionId AND OrderId = @orderId;`, {
          paymentTransactionId: [driver.BigInt, attemptId],
          orderId: [driver.Char(24), id],
          provider: [driver.NVarChar(32), normalizedProvider],
          providerOrderId: [driver.NVarChar(100), externalOrderId],
          providerPaymentId: [driver.NVarChar(100), externalPaymentId],
          status: [driver.NVarChar(20), status],
          failureCode: [driver.NVarChar(80), failure],
          ...(withDetails && safeDetails ? { paymentDetailsJson: [driver.NVarChar(driver.MAX), JSON.stringify(safeDetails)] } : {}),
          now: [driver.DateTime2(3), now],
        });

        let nextOrderStatus = order.status;
        let paymentNote;
        let requiresManualRefund = false;
        if (status === "failed") {
          if (order.paymentStatus === "paid") {
            throw commerceError("COMMERCE_PAYMENT_RESULT_CONFLICT", "A paid order cannot be changed to failed.");
          }
          if (order.status === "pending") {
            await releaseOrderReservations(tx, id, failure || "provider_failed");
            await coupons.releaseForOrder(id, { transaction: tx });
            nextOrderStatus = "cancelled";
            paymentNote = "Payment failed; checkout reservations were released.";
          } else {
            paymentNote = "Payment attempt failed.";
          }
        } else {
          const reservationResult = await query(tx, driver, `SELECT r.[LineNo], r.VariantId, r.Quantity, r.SigmaProductId,
              i.WebsiteId, i.Name, i.Sku, i.ColourName, i.Size
            FROM dbo.OrderReservations AS r WITH (UPDLOCK, HOLDLOCK)
            INNER JOIN dbo.OrderItems AS i ON i.OrderId = r.OrderId AND i.[LineNo] = r.[LineNo]
            WHERE r.OrderId = @orderId AND r.ReservationState = N'active' AND r.ExpiresAt > @now
            ORDER BY r.VariantId, r.[LineNo];`, {
            orderId: [driver.Char(24), id],
            now: [driver.DateTime2(3), now],
          });
          const activeReservations = reservationResult.recordset || [];
          const orderLines = await orderItems.listByOrderId(id, { transaction: tx });
          const reservationMatches = activeReservations.length === orderLines.length
            && activeReservations.every((reservation, index) => {
              const line = orderLines.find((item) => item.lineNo === Number(reservation.LineNo));
              return line && line.variantId === String(reservation.VariantId) && line.quantity === Number(reservation.Quantity);
            });
          if (order.status === "pending" && reservationMatches) {
            for (const reservation of activeReservations) {
              const variantId = requireInteger(reservation.VariantId, "Reserved variant ID", { min: 1 });
              const lock = await query(tx, driver, `UPDATE dbo.CheckoutLocks WITH (UPDLOCK, HOLDLOCK)
                SET TouchedAt = @now OUTPUT INSERTED.ResourceType
                WHERE ResourceType = 'variant' AND ResourceKey = @variantKey;`, {
                now: [driver.DateTime2(3), now],
                variantKey: [driver.NVarChar(80), String(variantId)],
              });
              if (lock.recordset?.length !== 1) {
                throw commerceError("COMMERCE_CHECKOUT_LOCK_MISSING", `A checkout lock is missing for variant ${variantId}.`);
              }
              const stock = await query(tx, driver, `UPDATE dbo.ProductVariantInventory
                SET OnHandQty = OnHandQty - @quantity, UpdatedAt = @now
                OUTPUT DELETED.OnHandQty AS BeforeQty, INSERTED.OnHandQty AS AfterQty
                WHERE VariantId = @variantId AND OnHandQty >= @quantity;`, {
                variantId: [driver.BigInt, variantId],
                quantity: [driver.Int, reservation.Quantity],
                now: [driver.DateTime2(3), now],
              });
              const amounts = stock.recordset?.[0];
              if (!amounts) throw commerceError("COMMERCE_STOCK_INSUFFICIENT", `Reserved stock for ${reservation.Sku} is no longer available.`);
              await query(tx, driver, `INSERT dbo.StockMovements (
                  VariantId, MovementType, OrderId, [LineNo], IdempotencyKey, WebsiteId, ProductName, VariantSku,
                  ColourName, Size, QuantityDelta, BeforeQty, AfterQty, Reason, ChangedBy
                )
                VALUES (
                  @variantId, N'sale', @orderId, @lineNo, @idempotencyKey, @websiteId, @productName, @variantSku,
                  @colourName, @size, -@quantity, @beforeQty, @afterQty, N'Payment confirmed.', N'Payment provider'
                );`, {
                variantId: [driver.BigInt, variantId],
                orderId: [driver.Char(24), id],
                lineNo: [driver.Int, reservation.LineNo],
                idempotencyKey: [driver.NVarChar(160), `sale:${id}:${reservation.LineNo}`],
                websiteId: [driver.NVarChar(80), reservation.WebsiteId],
                productName: [driver.NVarChar(160), reservation.Name],
                variantSku: [driver.NVarChar(60), reservation.Sku],
                colourName: [driver.NVarChar(80), reservation.ColourName],
                size: [driver.NVarChar(12), reservation.Size],
                quantity: [driver.Int, reservation.Quantity],
                beforeQty: [driver.Int, amounts.BeforeQty],
                afterQty: [driver.Int, amounts.AfterQty],
              });
            }
            await query(tx, driver, `UPDATE dbo.OrderReservations
              SET ReservationState = N'committed', ResolvedAt = @now, ResolutionCode = N'payment_succeeded'
              WHERE OrderId = @orderId AND ReservationState = N'active';`, {
              orderId: [driver.Char(24), id],
              now: [driver.DateTime2(3), now],
            });
            await coupons.redeemForOrder(id, { transaction: tx });
            paymentNote = "Payment confirmed; reserved inventory committed.";
            await insertNotification(tx, {
              type: "order",
              title: "New paid online order",
              message: `${order.orderNumber} from ${order.customerSnapshot?.name || "Customer"} · ₹${Number(order.total || 0).toLocaleString("en-IN")}`,
              link: `/orders/${id}`,
            });
          } else {
            await releaseOrderReservations(tx, id, "payment_after_cancel");
            await coupons.redeemForOrder(id, { transaction: tx });
            if (order.status === "pending") {
              await releaseOrderReservations(tx, id, "payment_after_reservation_expiry");
              nextOrderStatus = "cancelled";
            }
            requiresManualRefund = true;
            paymentNote = "Payment received after its inventory reservation expired; manual refund review is required.";
            await insertNotification(tx, {
              type: "order",
              title: "Payment needs refund review",
              message: `${order.orderNumber} was paid after its inventory reservation expired.`,
              link: `/orders/${id}`,
            });
          }
        }
        const history = {
          status: nextOrderStatus,
          note: paymentNote,
          by: "Payment provider",
          at: now,
          ...(safeDetails ? { paymentDetails: safeDetails } : {}),
        };
        await query(tx, driver, `UPDATE dbo.Orders
          SET Status = @status, PaymentStatus = @paymentStatus,
              PaymentMethod = COALESCE(@paymentMethod, PaymentMethod),
              PaidAt = @paidAt, UpdatedAt = @now,
              CancelReason = CASE WHEN @requiresRefund = 1 AND Status = N'pending'
                THEN N'Payment arrived after reservation expiry.' ELSE CancelReason END,
              StatusHistoryJson = JSON_MODIFY(StatusHistoryJson, 'append $', JSON_QUERY(@history))
          WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
          status: [driver.NVarChar(20), nextOrderStatus],
          paymentStatus: [driver.NVarChar(20), status],
          paymentMethod: [driver.NVarChar(20), normalizedMethod],
          paidAt: [driver.DateTime2(3), status === "paid" ? now : order.paidAt],
          now: [driver.DateTime2(3), now],
          requiresRefund: [driver.Bit, requiresManualRefund],
          history: [driver.NVarChar(driver.MAX), JSON.stringify(history)],
        });
        return {
          order: await orders.getById(id, { transaction: tx }),
          duplicate: false,
          requiresManualRefund,
        };
      });
    },
  };

  const webhooks = {
    async accept({ provider, eventId, eventType, payloadSha256, orderId, paymentTransactionId }) {
      const source = requireText(provider, "Webhook provider", 32);
      const key = requireText(eventId, "Webhook event ID", 150);
      const type = requireText(eventType, "Webhook event type", 100);
      const digest = String(payloadSha256 || "").toLowerCase();
      if (!/^[a-f\d]{64}$/.test(digest)) throw new TypeError("A verified webhook payload SHA-256 hash is required.");
      const orderKey = orderId == null ? null : requireObjectId(orderId, "Webhook order ID");
      const transactionKey = paymentTransactionId == null
        ? null
        : requireInteger(paymentTransactionId, "Webhook payment transaction ID", { min: 1 });
      if (transactionKey != null && orderKey == null) throw new TypeError("A webhook payment transaction requires an order ID.");
      return transactions.run(async (tx) => {
        const existing = await query(tx, driver, `SELECT PayloadSha256, PayloadHashState, ProcessingState
          FROM dbo.PaymentWebhookEvents WITH (UPDLOCK, HOLDLOCK)
          WHERE Provider = @provider AND EventId = @eventId;`, {
          provider: [driver.NVarChar(32), source],
          eventId: [driver.NVarChar(150), key],
        });
        const row = existing.recordset?.[0];
        if (row) {
          if (row.PayloadHashState !== "verified" || String(row.PayloadSha256).toLowerCase() !== digest) {
            throw commerceError("COMMERCE_WEBHOOK_HASH_MISMATCH", "Webhook event ID was already recorded with a different payload hash.");
          }
          return { duplicate: true, state: row.ProcessingState };
        }
        await query(tx, driver, `INSERT dbo.PaymentWebhookEvents (
            Provider, EventId, EventType, PayloadSha256, PayloadHashState, ProcessingState,
            OrderId, PaymentTransactionId
          )
          VALUES (@provider, @eventId, @eventType, @payloadSha256, 'verified', N'received', @orderId, @paymentTransactionId);`, {
          provider: [driver.NVarChar(32), source],
          eventId: [driver.NVarChar(150), key],
          eventType: [driver.NVarChar(100), type],
          payloadSha256: [driver.Char(64), digest],
          orderId: [driver.Char(24), orderKey],
          paymentTransactionId: [driver.BigInt, transactionKey],
        });
        return { duplicate: false, state: "received" };
      });
    },

    async finish({ provider, eventId, payloadSha256, state, failureCode = "", retryAt = null }) {
      const source = requireText(provider, "Webhook provider", 32);
      const key = requireText(eventId, "Webhook event ID", 150);
      const digest = String(payloadSha256 || "").toLowerCase();
      if (!/^[a-f\d]{64}$/.test(digest)) throw new TypeError("A verified webhook payload SHA-256 hash is required.");
      if (!["processed", "retryable", "rejected"].includes(state)) throw new TypeError("Webhook processing state is not supported.");
      const failure = requireText(failureCode, "Webhook failure code", 80, { allowEmpty: true });
      const nextAttempt = retryAt == null ? null : new Date(retryAt);
      if (nextAttempt && Number.isNaN(nextAttempt.getTime())) throw new TypeError("Webhook retry time must be valid.");
      return transactions.run(async (tx) => {
        const current = await query(tx, driver, `SELECT PayloadSha256, PayloadHashState, ProcessingState
          FROM dbo.PaymentWebhookEvents WITH (UPDLOCK, HOLDLOCK)
          WHERE Provider = @provider AND EventId = @eventId;`, {
          provider: [driver.NVarChar(32), source],
          eventId: [driver.NVarChar(150), key],
        });
        const row = current.recordset?.[0];
        if (!row) throw commerceError("COMMERCE_WEBHOOK_NOT_FOUND", "Webhook event not found.");
        if (row.PayloadHashState !== "verified" || String(row.PayloadSha256).toLowerCase() !== digest) {
          throw commerceError("COMMERCE_WEBHOOK_HASH_MISMATCH", "Webhook event payload hash does not match the stored event.");
        }
        if (["processed", "rejected"].includes(row.ProcessingState)) return false;
        if (!["received", "retryable"].includes(row.ProcessingState)) {
          throw commerceError("COMMERCE_WEBHOOK_STATE_CONFLICT", "Webhook event is not eligible for processing.");
        }
        const now = new Date();
        await query(tx, driver, `UPDATE dbo.PaymentWebhookEvents
          SET ProcessingState = @state, AttemptCount = AttemptCount + 1,
              NextAttemptAt = @nextAttempt,
              ProcessedAt = CASE WHEN @terminal = 1 THEN @now ELSE NULL END,
              FailureCode = @failureCode
          WHERE Provider = @provider AND EventId = @eventId;`, {
          provider: [driver.NVarChar(32), source],
          eventId: [driver.NVarChar(150), key],
          state: [driver.NVarChar(24), state],
          nextAttempt: [driver.DateTime2(3), state === "retryable" ? nextAttempt : null],
          terminal: [driver.Bit, state === "processed" || state === "rejected"],
          now: [driver.DateTime2(3), now],
          failureCode: [driver.NVarChar(80), failure],
        });
        return true;
      });
    },
  };

  const notifications = {
    async create(notification, { transaction } = {}) {
      const normalized = {
        type: requireText(notification.type, "Notification type", 20),
        title: requireText(notification.title, "Notification title", 120),
        message: requireText(notification.message ?? "", "Notification message", 1000, { allowEmpty: true }),
        link: requireText(notification.link ?? "", "Notification link", 500, { allowEmpty: true }),
      };
      if (!["order", "low-stock", "out-of-stock", "review"].includes(normalized.type)) {
        throw new TypeError("Notification type is not supported.");
      }
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `INSERT dbo.AdminNotifications (Type, Title, Message, Link)
        OUTPUT INSERTED.NotificationId, INSERTED.CreatedAt
        VALUES (@type, @title, @message, @link);`, {
        type: [driver.NVarChar(20), normalized.type],
        title: [driver.NVarChar(120), normalized.title],
        message: [driver.NVarChar(1000), normalized.message],
        link: [driver.NVarChar(500), normalized.link],
      });
      const row = result.recordset?.[0];
      if (row?.NotificationId == null) throw new Error("Commerce SQL did not return the inserted notification ID.");
      return {
        _id: String(row.NotificationId),
        ...normalized,
        createdAt: row.CreatedAt,
      };
    },

    async listForAdmin(adminId, types, { limit = 30, transaction } = {}) {
      const id = requireObjectId(adminId, "Admin ID");
      const boundedLimit = requireInteger(limit, "Notification list limit", { min: 1, max: 30 });
      const normalizedTypes = [...new Set(types)].filter((type) => (
        ["order", "low-stock", "out-of-stock", "review"].includes(type)
      ));
      if (normalizedTypes.length === 0) return { unread: 0, items: [] };
      const typeFilter = bindIdList(normalizedTypes, driver.NVarChar(20), "type");
      const runner = transaction || await getPool();
      const result = await query(runner, driver, `SELECT TOP (@limit) n.NotificationId, n.Type, n.Title,
          n.Message, n.Link, n.CreatedAt,
          CONVERT(bit, CASE WHEN r.AdminUserId IS NULL THEN 0 ELSE 1 END) AS IsRead
        FROM dbo.AdminNotifications AS n
        LEFT JOIN dbo.AdminNotificationReads AS r
          ON r.NotificationId = n.NotificationId AND r.AdminUserId = @adminId
        WHERE n.Type IN (${typeFilter.placeholders})
        ORDER BY n.CreatedAt DESC, n.NotificationId DESC;`, {
        limit: [driver.Int, boundedLimit],
        adminId: [driver.Char(24), id],
        ...typeFilter.params,
      });
      const unreadResult = await query(runner, driver, `SELECT COUNT_BIG(*) AS Unread
        FROM dbo.AdminNotifications AS n
        WHERE n.Type IN (${typeFilter.placeholders})
          AND NOT EXISTS (
            SELECT 1 FROM dbo.AdminNotificationReads AS r
            WHERE r.NotificationId = n.NotificationId AND r.AdminUserId = @adminId
          );`, {
        adminId: [driver.Char(24), id],
        ...typeFilter.params,
      });
      return {
        unread: Number(unreadResult.recordset?.[0]?.Unread || 0),
        items: (result.recordset || []).map((row) => ({
          _id: String(row.NotificationId),
          type: row.Type,
          title: row.Title,
          message: row.Message,
          link: row.Link,
          createdAt: row.CreatedAt,
          read: Boolean(row.IsRead),
        })),
      };
    },

    async markAllRead(adminId) {
      const id = requireObjectId(adminId, "Admin ID");
      await query(await getPool(), driver, `INSERT dbo.AdminNotificationReads (NotificationId, AdminUserId)
        SELECT n.NotificationId, @adminId
        FROM dbo.AdminNotifications AS n
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.AdminNotificationReads AS r WITH (UPDLOCK, HOLDLOCK)
          WHERE r.NotificationId = n.NotificationId AND r.AdminUserId = @adminId
        );`, {
        adminId: [driver.Char(24), id],
      });
    },

    async markRead(adminId, notificationId) {
      const id = requireObjectId(adminId, "Admin ID");
      const notificationKey = requireInteger(notificationId, "Notification ID", { min: 1 });
      await query(await getPool(), driver, `IF EXISTS (
          SELECT 1 FROM dbo.AdminNotifications WHERE NotificationId = @notificationId
        )
        AND NOT EXISTS (
          SELECT 1 FROM dbo.AdminNotificationReads WITH (UPDLOCK, HOLDLOCK)
          WHERE NotificationId = @notificationId AND AdminUserId = @adminId
        )
        INSERT dbo.AdminNotificationReads (NotificationId, AdminUserId) VALUES (@notificationId, @adminId);`, {
        notificationId: [driver.BigInt, notificationKey],
        adminId: [driver.Char(24), id],
      });
    },
  };

  const checkout = {
    async prepareItems(items) {
      return resolveCheckoutItems(items, await getPool());
    },

    async createCustomerOrder({
      customer,
      items,
      shippingAddress,
      liveStock,
      readLiveStock,
      ensureDefaultColour,
      ensureSizeWhenEmpty,
      ensureVariantInventory,
      ensureLocks,
      fallbackSettings,
      reservationExpiresAt,
      testMode = false,
      notes = "",
    }) {
      const customerId = requireObjectId(customer?.id || customer?._id, "Customer ID");
      const customerName = requireText(customer?.name, "Customer name", 120);
      const customerEmail = requireText(customer?.email, "Customer email", 160);
      const addressJson = serializeJson(shippingAddress, "Shipping address", null);
      const expiresAt = reservationExpiresAt == null ? null : new Date(reservationExpiresAt);
      if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
        throw new TypeError("Reservation expiry must be a future date.");
      }
      const options = normalizeCheckoutOptions(items);
      const liveReader = readLiveStock || (() => Promise.resolve(liveStock));
      const initiallyResolved = await resolveCheckoutItems(options, await getPool(), {
        autoSeedFromSigma: true,
        readLiveStockFn: liveReader,
        ensureDefaultColourFn: ensureDefaultColour || null,
        ensureSizeWhenEmptyFn: ensureSizeWhenEmpty || null,
        ensureVariantInventoryFn: ensureVariantInventory || null,
      });
      if (ensureLocks) {
        const lockResources = [
          ...[...new Set(initiallyResolved.map((item) => item.sigmaProductId))].map((resourceKey) => ({ resourceType: "sigma", resourceKey })),
          ...[...new Set(initiallyResolved.map((item) => String(item.variantId)))].map((resourceKey) => ({ resourceType: "variant", resourceKey })),
        ];
        await ensureLocks(lockResources);
      }

      return transactions.run(async (tx) => {
        await lockCheckoutResources(tx, initiallyResolved);
        const resolved = await resolveCheckoutItems(options, tx);
        if (resolved.some((item, index) => (
          item.variantId !== initiallyResolved[index].variantId
          || item.sigmaProductId !== initiallyResolved[index].sigmaProductId
        ))) {
          throw commerceError("COMMERCE_CATALOG_CHANGED", "A product in your bag changed during checkout. Please try again.");
        }
        const now = new Date();
        const currentLiveStock = readLiveStock
          ? await readLiveStock([...new Set(resolved.map((item) => item.sigmaProductId))])
          : liveStock;
        await assertCheckoutAvailability(tx, resolved, currentLiveStock, now);
        let settings;
        try {
          settings = await getCheckoutSettings(tx);
        } catch (error) {
          if (error?.code === "COMMERCE_SETTINGS_MISSING" && fallbackSettings) {
            settings = {
              shippingFee: requireMoney(fallbackSettings.shippingFee, "SQL shipping fee"),
              freeShippingThreshold: requireMoney(fallbackSettings.freeShippingThreshold, "SQL free-shipping threshold"),
            };
          } else {
            throw error;
          }
        }
        const subtotal = Math.round((resolved.reduce((sum, item) => sum + item.lineTotal, 0) + Number.EPSILON) * 100) / 100;
        const shippingFee = settings.freeShippingThreshold > 0 && subtotal >= settings.freeShippingThreshold
          ? 0
          : settings.shippingFee;
        const total = Math.round((subtotal + shippingFee + Number.EPSILON) * 100) / 100;
        const orderId = crypto.randomBytes(12).toString("hex");
        const orderNumber = await allocateOrderNumber(tx);
        const paymentMethod = "razorpay";
        const orderInput = {
          orderId,
          orderNumber,
          customerId,
          customerSnapshot: {
            name: customerName,
            email: customerEmail,
            phone: String(shippingAddress.phone || "").slice(0, 20),
          },
          subtotal,
          discount: 0,
          couponCode: "",
          shippingFee,
          total,
          currency: "INR",
          paymentMethod,
          paymentStatus: "pending",
          shippingAddress: JSON.parse(addressJson),
          status: "pending",
          statusHistory: [{ status: "pending", note: "Checkout started; waiting for payment.", by: "Customer", at: now }],
          shipping: {},
          testMode: testMode === true,
          source: "storefront",
          notes: String(notes || "").trim().slice(0, 1000),
        };
        await orders.createWithItems(orderInput, resolved, { transaction: tx });
        const paymentTransactionId = await insertPaymentAttempt(tx, orderId, {
          provider: "unassigned",
          idempotencyKey: `checkout:${orderId}`,
          amount: total,
          currency: "INR",
        });
        await query(tx, driver, `UPDATE dbo.Orders SET CurrentPaymentTransactionId = @paymentTransactionId,
            UpdatedAt = SYSUTCDATETIME()
          WHERE OrderId = @orderId;`, {
          paymentTransactionId: [driver.BigInt, paymentTransactionId],
          orderId: [driver.Char(24), orderId],
        });
        for (const [lineNo, item] of resolved.entries()) {
          await query(tx, driver, `INSERT dbo.OrderReservations (
              OrderId, [LineNo], VariantId, SigmaProductId, Quantity, ReservationState, ExpiresAt
            )
            VALUES (@orderId, @lineNo, @variantId, @sigmaProductId, @quantity, N'active', @expiresAt);`, {
            orderId: [driver.Char(24), orderId],
            lineNo: [driver.Int, lineNo],
            variantId: [driver.BigInt, item.variantId],
            sigmaProductId: [driver.NVarChar(16), item.sigmaProductId],
            quantity: [driver.Int, item.quantity],
            expiresAt: [driver.DateTime2(3), expiresAt],
          });
        }
        const createdOrder = await orders.getById(orderId, { transaction: tx });
        return { order: createdOrder, reservationExpiresAt: expiresAt };
      });
    },
  };

  const reservations = {
    async expireDue(now = new Date()) {
      if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("Reservation expiry time must be valid.");
      // Lightweight READ_COMMITTED probe avoids opening a SERIALIZABLE UPDLOCK/HOLDLOCK transaction
      // on every poll tick when zero reservations are actually due.
      const pool = await getPool();
      let hasDue = false;
      try {
        const probe = await query(pool, driver, `SELECT TOP (1) 1 AS HasDue
          FROM dbo.OrderReservations AS r
          INNER JOIN dbo.Orders AS o ON o.OrderId = r.OrderId
          WHERE r.ReservationState = N'active'
            AND r.ExpiresAt <= @now
            AND o.Status = N'pending' AND o.PaymentStatus = N'pending';`, {
          now: [driver.DateTime2(3), now],
        });
        hasDue = (probe.recordset || []).length > 0;
      } catch (error) {
        if (isFatalSqlError(error) && typeof onFatalError === "function") onFatalError(error);
        throw error;
      }
      if (!hasDue) return 0;

      return transactions.run(async (tx) => {
        const expired = await query(tx, driver, `UPDATE r
          SET ReservationState = N'expired', ResolvedAt = @now, ResolutionCode = N'expired'
          OUTPUT INSERTED.OrderId
          FROM dbo.OrderReservations AS r WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.Orders AS o ON o.OrderId = r.OrderId
          WHERE r.ReservationState = N'active'
            AND (r.ExpiresAt <= @now OR EXISTS (
              SELECT 1 FROM dbo.OrderReservations AS due
              WHERE due.OrderId = r.OrderId AND due.ReservationState = N'active' AND due.ExpiresAt <= @now
            ))
            AND o.Status = N'pending' AND o.PaymentStatus = N'pending';`, {
          now: [driver.DateTime2(3), now],
        });
        const orderIds = [...new Set((expired.recordset || []).map((row) => row.OrderId))];
        for (const orderId of orderIds) {
          await query(tx, driver, `UPDATE dbo.Orders
            SET Status = N'cancelled', PaymentStatus = N'failed', UpdatedAt = @now,
                StatusHistoryJson = JSON_MODIFY(StatusHistoryJson, 'append $', JSON_QUERY(@history))
            WHERE OrderId = @orderId AND Status = N'pending' AND PaymentStatus = N'pending'
              AND NOT EXISTS (
                SELECT 1 FROM dbo.OrderReservations AS r
                WHERE r.OrderId = @orderId AND r.ReservationState = N'active' AND r.ExpiresAt > @now
              );`, {
            orderId: [driver.Char(24), orderId],
            now: [driver.DateTime2(3), now],
            history: [driver.NVarChar(driver.MAX), JSON.stringify({
              status: "cancelled",
              note: "Checkout reservation expired.",
              by: "System",
              at: now,
            })],
          });
          await query(tx, driver, `UPDATE dbo.PaymentTransactions
            SET Status = N'failed', FailureCode = N'reservation_expired', UpdatedAt = @now
            WHERE OrderId = @orderId AND Status IN (N'created', N'pending');`, {
            orderId: [driver.Char(24), orderId],
            now: [driver.DateTime2(3), now],
          });
        }
        return orderIds.length;
      });
    },

    async releaseForUnpaidOrder(orderId, resolutionCode) {
      const id = requireObjectId(orderId, "Order ID");
      const code = requireText(resolutionCode, "Reservation resolution", 40);
      return transactions.run(async (tx) => {
        const orderResult = await query(tx, driver, `SELECT Status, PaymentStatus
          FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE OrderId = @orderId;`, {
          orderId: [driver.Char(24), id],
        });
        const order = orderResult.recordset?.[0];
        if (!order) throw commerceError("COMMERCE_ORDER_NOT_FOUND", "Order not found.");
        if (order.Status !== "pending" || order.PaymentStatus !== "pending") {
          throw commerceError("COMMERCE_RESERVATION_NOT_RELEASABLE", "Only an unpaid pending order can release its reservation.");
        }
        const result = await query(tx, driver, `UPDATE dbo.OrderReservations
          SET ReservationState = N'released', ResolvedAt = SYSUTCDATETIME(), ResolutionCode = @resolutionCode
          OUTPUT INSERTED.OrderId
          WHERE OrderId = @orderId AND ReservationState = N'active';`, {
          orderId: [driver.Char(24), id],
          resolutionCode: [driver.NVarChar(40), code],
        });
        const released = result.recordset?.length || 0;
        if (released) {
          const now = new Date();
          await query(tx, driver, `UPDATE dbo.Orders
            SET Status = N'cancelled', PaymentStatus = N'failed', UpdatedAt = @now,
                StatusHistoryJson = JSON_MODIFY(StatusHistoryJson, 'append $', JSON_QUERY(@history))
            WHERE OrderId = @orderId AND Status = N'pending' AND PaymentStatus = N'pending';`, {
            orderId: [driver.Char(24), id],
            now: [driver.DateTime2(3), now],
            history: [driver.NVarChar(driver.MAX), JSON.stringify({
              status: "cancelled",
              note: `Checkout reservation released (${code}).`,
              by: "System",
              at: now,
            })],
          });
          await query(tx, driver, `UPDATE dbo.PaymentTransactions
            SET Status = N'failed', FailureCode = @resolutionCode, UpdatedAt = @now
            WHERE OrderId = @orderId AND Status IN (N'created', N'pending');`, {
            orderId: [driver.Char(24), id],
            resolutionCode: [driver.NVarChar(80), code],
            now: [driver.DateTime2(3), now],
          });
        }
        return released;
      });
    },
  };

  const customerBusiness = {
    async summaries(customerIds) {
      if (!Array.isArray(customerIds) || customerIds.length > 100) {
        throw new TypeError("Customer summary IDs must be an array of at most 100 entries.");
      }
      const ids = [...new Set(customerIds.map((id) => requireObjectId(id, "Customer ID")))];
      if (!ids.length) return [];
      const params = {};
      const values = ids.map((id, index) => {
        params[`customer${index}`] = [driver.Char(24), id];
        return `(@customer${index})`;
      });
      const result = await query(await getPool(), driver, `SELECT requested.CustomerId,
          COALESCE(profile.Notes, N'') AS Notes,
          COUNT_BIG(CASE WHEN o.OrderId IS NOT NULL THEN 1 END) AS OrdersCount,
          COALESCE(SUM(o.Total), 0) AS TotalSpent,
          MAX(o.CreatedAt) AS LastOrderAt,
          AVG(o.Total) AS AverageOrderValue,
          MIN(o.CreatedAt) AS FirstOrderAt
        FROM (VALUES ${values.join(", ")}) AS requested(CustomerId)
        LEFT JOIN dbo.CustomerBusinessProfiles AS profile ON profile.CustomerId = requested.CustomerId
        LEFT JOIN dbo.Orders AS o ON o.CustomerId = requested.CustomerId AND o.Status <> N'cancelled' AND o.PaymentStatus = N'paid'
        GROUP BY requested.CustomerId, profile.Notes;`, params);
      return (result.recordset || []).map((row) => ({
        customerId: String(row.CustomerId).toLowerCase(),
        notes: row.Notes || "",
        ordersCount: Number(row.OrdersCount || 0),
        totalSpent: Number(row.TotalSpent || 0),
        lastOrderAt: row.LastOrderAt || null,
        averageOrderValue: row.AverageOrderValue == null ? 0 : Number(row.AverageOrderValue),
        firstOrderAt: row.FirstOrderAt || null,
      }));
    },
  };

  const analytics = {
    async dashboardSummary({ currentFrom, previousFrom, now = new Date() } = {}) {
      const currentStart = requireValidDate(currentFrom, "Current reporting period start");
      const previousStart = requireValidDate(previousFrom, "Previous reporting period start");
      const end = requireValidDate(now, "Reporting period end");
      if (previousStart >= currentStart || currentStart >= end) {
        throw new TypeError("Dashboard reporting periods must be increasing.");
      }
      const runner = await getPool();
      const [orders, products] = await Promise.all([
        query(runner, driver, `SELECT
            COALESCE(SUM(CASE WHEN Status <> N'cancelled' AND PaymentStatus = N'paid' THEN Total ELSE 0 END), 0) AS AllTimeRevenue,
            COALESCE(SUM(CASE WHEN CreatedAt >= @currentFrom AND CreatedAt < @now
              AND Status <> N'cancelled' AND PaymentStatus = N'paid' THEN Total ELSE 0 END), 0) AS CurrentRevenue,
            COALESCE(SUM(CASE WHEN CreatedAt >= @previousFrom AND CreatedAt < @currentFrom
              AND Status <> N'cancelled' AND PaymentStatus = N'paid' THEN Total ELSE 0 END), 0) AS PreviousRevenue,
            SUM(CASE WHEN Status <> N'cancelled' AND PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS AllOrders,
            SUM(CASE WHEN CreatedAt >= @currentFrom AND CreatedAt < @now
              AND Status <> N'cancelled' AND PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS CurrentOrders,
            SUM(CASE WHEN CreatedAt >= @previousFrom AND CreatedAt < @currentFrom
              AND Status <> N'cancelled' AND PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS PreviousOrders,
            SUM(CASE WHEN CreatedAt < @currentFrom
              AND Status <> N'cancelled' AND PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS HasOlderOrders,
            SUM(CASE WHEN Status = N'pending' AND PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS PendingOrders
          FROM dbo.Orders;`, {
          currentFrom: [driver.DateTime2(3), currentStart],
          previousFrom: [driver.DateTime2(3), previousStart],
          now: [driver.DateTime2(3), end],
        }),
        query(runner, driver, `SELECT COUNT_BIG(*) AS TotalProducts,
            SUM(CASE WHEN Status <> 'draft' THEN CONVERT(bigint, 1) ELSE 0 END) AS PublishedProducts,
            SUM(CASE WHEN CreatedAt < @currentFrom THEN CONVERT(bigint, 1) ELSE 0 END) AS ProductsBefore
          FROM dbo.Products;`, {
          currentFrom: [driver.DateTime2(3), currentStart],
        }),
      ]);
      const orderRow = orders.recordset?.[0] || {};
      const productRow = products.recordset?.[0] || {};
      return {
        orders: {
          allTimeRevenue: Number(orderRow.AllTimeRevenue || 0),
          currentRevenue: Number(orderRow.CurrentRevenue || 0),
          previousRevenue: Number(orderRow.PreviousRevenue || 0),
          allOrders: Number(orderRow.AllOrders || 0),
          currentOrders: Number(orderRow.CurrentOrders || 0),
          previousOrders: Number(orderRow.PreviousOrders || 0),
          hasOlderOrders: Number(orderRow.HasOlderOrders || 0) > 0,
          pendingOrders: Number(orderRow.PendingOrders || 0),
        },
        products: {
          total: Number(productRow.TotalProducts || 0),
          published: Number(productRow.PublishedProducts || 0),
          before: Number(productRow.ProductsBefore || 0),
        },
      };
    },

    async salesByRanges(ranges) {
      if (!Array.isArray(ranges) || ranges.length > 300) {
        throw new TypeError("Sales ranges must be an array of at most 300 entries.");
      }
      const seen = new Set();
      const normalized = ranges.map((range) => {
        const key = requireText(String(range?.key ?? ""), "Sales bucket key", 40);
        const start = requireValidDate(range.start, "Sales bucket start");
        const end = requireValidDate(range.end, "Sales bucket end");
        if (start >= end) throw new TypeError("Sales bucket end must be after its start.");
        if (seen.has(key)) throw new TypeError("Sales bucket keys must be unique.");
        seen.add(key);
        return { key, start, end };
      });
      if (!normalized.length) return [];
      const params = {};
      const values = normalized.map(({ key, start, end }, index) => {
        params[`key${index}`] = [driver.NVarChar(40), key];
        params[`start${index}`] = [driver.DateTime2(3), start];
        params[`end${index}`] = [driver.DateTime2(3), end];
        return `(@key${index}, @start${index}, @end${index})`;
      });
      const result = await query(await getPool(), driver, `SELECT b.BucketKey,
          SUM(CASE WHEN o.OrderId IS NOT NULL AND o.Status <> N'cancelled' AND o.PaymentStatus = N'paid' THEN CONVERT(bigint, 1) ELSE 0 END) AS Orders,
          COALESCE(SUM(CASE WHEN o.Status <> N'cancelled' AND o.PaymentStatus = N'paid' THEN o.Total ELSE 0 END), 0) AS Revenue,
          SUM(CASE WHEN o.Status = N'cancelled' THEN CONVERT(bigint, 1) ELSE 0 END) AS Cancelled
        FROM (VALUES ${values.join(", ")}) AS b(BucketKey, StartsAt, EndsAt)
        LEFT JOIN dbo.Orders AS o ON o.CreatedAt >= b.StartsAt AND o.CreatedAt < b.EndsAt
        GROUP BY b.BucketKey;`, params);
      return (result.recordset || []).map((row) => ({
        key: row.BucketKey,
        orders: Number(row.Orders || 0),
        revenue: Number(row.Revenue || 0),
        cancelled: Number(row.Cancelled || 0),
      }));
    },

    async salesDailyReport({ from, to, toExclusive, timeZone = "Asia/Kolkata" } = {}) {
      const windowsTimeZone = SQL_TIME_ZONES.get(timeZone);
      if (!windowsTimeZone) {
        throw new TypeError(`The SQL sales report does not support the configured time zone "${timeZone}".`);
      }
      const params = {};
      const filters = ["o.Status <> N'cancelled'", "o.PaymentStatus = N'paid'"];
      if (from) {
        filters.push("o.CreatedAt >= @fromDate");
        params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Report start")];
      }
      if (toExclusive) {
        filters.push("o.CreatedAt < @toExclusive");
        params.toExclusive = [driver.DateTime2(3), requireValidDate(toExclusive, "Report exclusive end")];
      } else if (to) {
        filters.push("o.CreatedAt <= @toDate");
        params.toDate = [driver.DateTime2(3), requireValidDate(to, "Report end")];
      }
      const localDate = `CONVERT(date, (o.CreatedAt AT TIME ZONE N'UTC') AT TIME ZONE N'${windowsTimeZone}')`;
      const result = await query(await getPool(), driver, `WITH FilteredOrders AS (
          SELECT o.OrderId, o.Subtotal, o.Discount, o.ShippingFee, o.Total, ${localDate} AS SaleDate
          FROM dbo.Orders AS o
          WHERE ${filters.join(" AND ")}
        ),
        DailyOrders AS (
          SELECT SaleDate, COUNT_BIG(*) AS Orders, SUM(Subtotal) AS Gross,
              SUM(Discount) AS Discounts, SUM(ShippingFee) AS Shipping, SUM(Total) AS Net
          FROM FilteredOrders GROUP BY SaleDate
        ),
        DailyUnits AS (
          SELECT f.SaleDate, SUM(CONVERT(bigint, i.Quantity)) AS Units
          FROM FilteredOrders AS f
          INNER JOIN dbo.OrderItems AS i ON i.OrderId = f.OrderId
          GROUP BY f.SaleDate
        )
        SELECT CONVERT(char(10), d.SaleDate, 23) AS SaleDate, d.Orders,
            COALESCE(u.Units, 0) AS Units, d.Gross, d.Discounts, d.Shipping, d.Net
        FROM DailyOrders AS d
        LEFT JOIN DailyUnits AS u ON u.SaleDate = d.SaleDate
        ORDER BY d.SaleDate;`, params);
      return (result.recordset || []).map((row) => ({
        _id: row.SaleDate,
        orders: Number(row.Orders || 0),
        units: Number(row.Units || 0),
        gross: Number(row.Gross || 0),
        discounts: Number(row.Discounts || 0),
        shipping: Number(row.Shipping || 0),
        net: Number(row.Net || 0),
      }));
    },

    async categoryPerformance({ from } = {}) {
      const params = {};
      const dateFilter = from ? "AND o.CreatedAt >= @fromDate" : "";
      if (from) params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Report start")];
      const result = await query(await getPool(), driver, `SELECT
          NULLIF(i.Category, N'') AS Slug,
          COALESCE(c.Name, NULLIF(i.Category, N''), N'Uncategorised') AS Name,
          SUM(i.LineTotal) AS Revenue,
          SUM(CONVERT(bigint, i.Quantity)) AS Units
        FROM dbo.Orders AS o
        INNER JOIN dbo.OrderItems AS i ON i.OrderId = o.OrderId
        LEFT JOIN dbo.WebsiteCategories AS c ON c.Slug = i.Category
        WHERE o.Status <> N'cancelled' AND o.PaymentStatus = N'paid' ${dateFilter}
        GROUP BY i.Category, c.Name
        ORDER BY SUM(i.LineTotal) DESC;`, params);
      return (result.recordset || []).map((row) => ({
        slug: row.Slug,
        name: row.Name,
        revenue: Number(row.Revenue || 0),
        units: Number(row.Units || 0),
      }));
    },

    async topProducts({ from, limit = 5 } = {}) {
      const boundedLimit = requireInteger(limit, "Top product limit", { min: 1, max: 50 });
      const params = { limit: [driver.Int, boundedLimit] };
      const dateFilter = from ? "AND o.CreatedAt >= @fromDate" : "";
      if (from) params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Report start")];
      const result = await query(await getPool(), driver, `WITH Sold AS (
          SELECT i.WebsiteId, SUM(CONVERT(bigint, i.Quantity)) AS UnitsSold,
              SUM(i.LineTotal) AS Revenue, MAX(i.Name) AS SnapshotName,
              MAX(i.Image) AS SnapshotImage, MAX(i.Category) AS SnapshotCategory
          FROM dbo.Orders AS o
          INNER JOIN dbo.OrderItems AS i ON i.OrderId = o.OrderId
          WHERE o.Status <> N'cancelled' AND o.PaymentStatus = N'paid' ${dateFilter}
          GROUP BY i.WebsiteId
        )
        SELECT TOP (@limit) s.WebsiteId,
            COALESCE(p.LegacyProductId, CONVERT(nvarchar(32), p.ProductId), s.WebsiteId) AS ProductKey,
            COALESCE(NULLIF(p.DisplayName, N''), p.Name, s.SnapshotName) AS Name,
            COALESCE(image.Src, s.SnapshotImage, N'') AS Image,
            COALESCE(c.Name, NULLIF(s.SnapshotCategory, N''), N'Uncategorised') AS Category,
            p.Price, s.UnitsSold, s.Revenue,
            CASE WHEN inventory.VariantCount > 0 THEN inventory.TotalStock ELSE NULL END AS Stock
        FROM Sold AS s
        LEFT JOIN dbo.Products AS p ON p.WebsiteId = s.WebsiteId
        LEFT JOIN dbo.WebsiteCategories AS c ON c.Slug = COALESCE(p.WebsiteCategory, s.SnapshotCategory)
        OUTER APPLY (
          SELECT TOP (1) i.Src FROM dbo.ProductImages AS i
          WHERE i.ProductId = p.ProductId AND i.ImageRole = 'card'
          ORDER BY i.SortOrder, i.ImageId
        ) AS image
        OUTER APPLY (
          SELECT COUNT_BIG(*) AS VariantCount, SUM(CONVERT(bigint, v.OnHandQty)) AS TotalStock
          FROM dbo.ProductVariantInventory AS v
          WHERE v.ProductId = p.ProductId AND v.IsActive = 1
        ) AS inventory
        ORDER BY s.UnitsSold DESC, s.Revenue DESC, s.WebsiteId;`, params);
      return (result.recordset || []).map((row) => ({
        id: row.ProductKey,
        websiteId: row.WebsiteId,
        name: row.Name,
        image: row.Image || "",
        category: row.Category || "Uncategorised",
        price: row.Price == null ? null : Number(row.Price),
        unitsSold: Number(row.UnitsSold || 0),
        revenue: Number(row.Revenue || 0),
        stock: row.Stock == null ? null : Number(row.Stock),
        deleted: row.Price == null && row.ProductKey === row.WebsiteId,
      }));
    },

    async productPerformance({ from, to } = {}) {
      const params = {};
      const dateFilters = [];
      if (from) {
        dateFilters.push("o.CreatedAt >= @fromDate");
        params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Report start")];
      }
      if (to) {
        dateFilters.push("o.CreatedAt <= @toDate");
        params.toDate = [driver.DateTime2(3), requireValidDate(to, "Report end")];
      }
      const where = dateFilters.length ? `AND ${dateFilters.join(" AND ")}` : "";
      const result = await query(await getPool(), driver, `WITH Sold AS (
          SELECT i.WebsiteId, SUM(CONVERT(bigint, i.Quantity)) AS UnitsSold,
              SUM(i.LineTotal) AS Revenue
          FROM dbo.Orders AS o
          INNER JOIN dbo.OrderItems AS i ON i.OrderId = o.OrderId
          WHERE o.Status <> N'cancelled' AND o.PaymentStatus = N'paid' ${where}
          GROUP BY i.WebsiteId
        )
        SELECT p.LegacyProductId, p.ProductId, p.WebsiteId, p.Name, p.DisplayName, p.Sku,
            p.WebsiteCategory, p.Status, p.Price, p.WebsiteVisible,
            COALESCE(s.UnitsSold, 0) AS UnitsSold, COALESCE(s.Revenue, 0) AS Revenue,
            CASE WHEN inventory.VariantCount > 0 THEN inventory.TotalStock ELSE NULL END AS Stock,
            COALESCE(c.Name, p.WebsiteCategory) AS CategoryName
        FROM dbo.Products AS p
        LEFT JOIN Sold AS s ON s.WebsiteId = p.WebsiteId
        LEFT JOIN dbo.WebsiteCategories AS c ON c.Slug = p.WebsiteCategory
        OUTER APPLY (
          SELECT COUNT_BIG(*) AS VariantCount, SUM(CONVERT(bigint, v.OnHandQty)) AS TotalStock
          FROM dbo.ProductVariantInventory AS v
          WHERE v.ProductId = p.ProductId AND v.IsActive = 1
        ) AS inventory
        ORDER BY COALESCE(NULLIF(p.DisplayName, N''), p.Name), p.ProductId;`, params);
      return (result.recordset || []).map((row) => ({
        id: row.LegacyProductId || String(row.ProductId),
        websiteId: row.WebsiteId,
        name: row.DisplayName || row.Name,
        sku: row.Sku,
        category: row.CategoryName,
        status: row.Status,
        price: Number(row.Price),
        units: Number(row.UnitsSold || 0),
        revenue: Number(row.Revenue || 0),
        stock: row.Stock == null ? "not tracked" : Number(row.Stock),
      }));
    },

    async paymentBreakdown({ from, to } = {}) {
      const params = {};
      const dateFilters = [];
      if (from) {
        dateFilters.push("CreatedAt >= @fromDate");
        params.fromDate = [driver.DateTime2(3), requireValidDate(from, "Report start")];
      }
      if (to) {
        dateFilters.push("CreatedAt <= @toDate");
        params.toDate = [driver.DateTime2(3), requireValidDate(to, "Report end")];
      }
      const dateFilter = dateFilters.length ? `AND ${dateFilters.join(" AND ")}` : "";
      const runner = await getPool();
      const [totals, methods, statuses, refunded] = await Promise.all([
        query(runner, driver, `SELECT
            COALESCE(SUM(Subtotal), 0) AS Gross,
            COALESCE(SUM(Discount), 0) AS Discounts,
            COALESCE(SUM(ShippingFee), 0) AS Shipping,
            COALESCE(SUM(Total), 0) AS Net,
            COALESCE(SUM(CASE WHEN PaymentStatus = N'paid' THEN Total ELSE 0 END), 0) AS Paid,
            COALESCE(SUM(CASE WHEN PaymentStatus = N'pending' THEN Total ELSE 0 END), 0) AS Outstanding,
            COUNT_BIG(*) AS Orders
          FROM dbo.Orders WHERE Status <> N'cancelled' AND PaymentStatus = N'paid' ${dateFilter};`, params),
        query(runner, driver, `SELECT PaymentMethod AS Method, SUM(Total) AS Revenue, COUNT_BIG(*) AS Orders
          FROM dbo.Orders WHERE Status <> N'cancelled' AND PaymentStatus = N'paid' ${dateFilter}
          GROUP BY PaymentMethod ORDER BY SUM(Total) DESC;`, params),
        query(runner, driver, `SELECT Status, COUNT_BIG(*) AS Count, SUM(Total) AS Value
          FROM dbo.Orders WHERE Status <> N'cancelled' AND PaymentStatus = N'paid' ${dateFilter}
          GROUP BY Status;`, params),
        query(runner, driver, `SELECT COALESCE(SUM(Total), 0) AS Value
          FROM dbo.Orders WHERE PaymentStatus = N'refunded' ${dateFilter};`, params),
      ]);
      return {
        totals: totals.recordset?.[0] || {},
        methods: methods.recordset || [],
        statuses: statuses.recordset || [],
        refunded: Number(refunded.recordset?.[0]?.Value || 0),
      };
    },
  };

  const defaultStoreSettings = {
    key: "store",
    storeName: "AD STYLE",
    tagline: "Men's Wear & Footwear",
    logo: "",
    email: "",
    phone: "",
    whatsapp: "",
    address: "",
    gstin: "",
    shippingFee: 0,
    freeShippingThreshold: 0,
    defaultLowStockThreshold: 5,
    sigmaLowStockThreshold: 5,
    sigmaPricesEnabled: false,
    invoiceFooter: "Thank you for shopping with AD STYLE.",
    dashboardBackground: "",
  };

  const settings = {
    getCheckout: async () => getCheckoutSettings(await getPool()),

    async getStore() {
      const result = await query(await getPool(), driver, `SELECT SettingsJson
        FROM dbo.StoreSettings WHERE SettingsKey = N'store';`);
      const serialized = result.recordset?.[0]?.SettingsJson;
      return serialized ? parseJson(serialized, "store settings", defaultStoreSettings) : { ...defaultStoreSettings };
    },

    async setStore(input) {
      const values = {
        ...defaultStoreSettings,
        ...input,
        key: "store",
        shippingFee: requireMoney(input.shippingFee, "Shipping fee"),
        freeShippingThreshold: requireMoney(input.freeShippingThreshold, "Free shipping threshold"),
      };
      const settingsJson = serializeJson(values, "Store settings", defaultStoreSettings);
      return transactions.run(async (tx) => {
        const existing = await query(tx, driver, `SELECT SettingsKey
          FROM dbo.StoreSettings WITH (UPDLOCK, HOLDLOCK)
          WHERE SettingsKey = N'store';`);
        if (existing.recordset?.length) {
          await query(tx, driver, `UPDATE dbo.StoreSettings
            SET SettingsJson = @settingsJson, UpdatedAt = SYSUTCDATETIME()
            WHERE SettingsKey = N'store';`, {
            settingsJson: [driver.NVarChar(driver.MAX), settingsJson],
          });
        } else {
          await query(tx, driver, `INSERT dbo.StoreSettings (SettingsKey, SettingsJson)
            VALUES (N'store', @settingsJson);`, {
            settingsJson: [driver.NVarChar(driver.MAX), settingsJson],
          });
        }
        await query(tx, driver, `IF EXISTS (
            SELECT 1 FROM dbo.CommerceSettings WITH (UPDLOCK, HOLDLOCK) WHERE SettingKey = N'checkout'
          )
          UPDATE dbo.CommerceSettings
          SET ShippingFee = @shippingFee, FreeShippingThreshold = @freeShippingThreshold, UpdatedAt = SYSUTCDATETIME()
          WHERE SettingKey = N'checkout';
          ELSE
          INSERT dbo.CommerceSettings (SettingKey, ShippingFee, FreeShippingThreshold)
          VALUES (N'checkout', @shippingFee, @freeShippingThreshold);`, {
          shippingFee: [driver.Decimal(12, 2), requireMoney(values.shippingFee, "Shipping fee")],
          freeShippingThreshold: [driver.Decimal(12, 2), requireMoney(values.freeShippingThreshold, "Free shipping threshold")],
        });
        return { ...values };
      });
    },
  };

  return {
    transactions,
    cart: carts,
    cartItems,
    customers: customerBusiness,
    inventory,
    coupons,
    orders,
    orderItems,
    checkout,
    payments,
    webhooks,
    reservations,
    notifications,
    settings,
    analytics,
  };
}
