function rows(snapshot, name) {
  const value = snapshot?.[name];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array in the offline snapshot.`);
  return value;
}

function id(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return /^[a-f\d]{24}$/.test(normalized) ? normalized : "";
}

function amountCents(value) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) throw new TypeError("Snapshot monetary amounts must be finite numbers.");
  return Math.round(number * 100);
}

function quantity(value) {
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number) || number < 0) throw new TypeError("Snapshot inventory quantities must be non-negative safe integers.");
  return number;
}

function assertSnapshotContract(snapshot, label, requiredArrays, sequenceFields) {
  for (const name of requiredArrays) {
    if (!Array.isArray(snapshot[name])) throw new TypeError(`${label}.${name} must be an array in the offline snapshot.`);
  }
  if (!sequenceFields.some((field) => snapshot[field] !== undefined)) {
    throw new TypeError(`${label} must include an order sequence value.`);
  }
}

function countBy(items, selector) {
  const result = {};
  for (const item of items) {
    const key = String(selector(item) || "unknown");
    result[key] = (result[key] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)));
}

function duplicates(items, selector) {
  const counts = new Map();
  for (const item of items) {
    const key = selector(item);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 1).map(([key]) => key).sort();
}

function amountByCurrency(orders, currencySelector, amountSelector) {
  const result = new Map();
  for (const order of orders) {
    const currency = String(currencySelector(order) || "INR").toUpperCase();
    result.set(currency, (result.get(currency) || 0) + amountCents(amountSelector(order)));
  }
  return Object.fromEntries([...result].sort(([left], [right]) => left.localeCompare(right)));
}

function itemMap(sourceOrders, targetOrders, targetItems) {
  const sourceCounts = new Map();
  for (const order of sourceOrders) {
    const orderId = id(order?._id ?? order?.id);
    if (orderId) sourceCounts.set(orderId, Array.isArray(order.items) ? order.items.length : 0);
  }
  const targetCounts = new Map();
  for (const item of targetItems) {
    const orderId = id(item?.OrderId ?? item?.orderId);
    if (orderId) targetCounts.set(orderId, (targetCounts.get(orderId) || 0) + 1);
  }
  const mismatches = [];
  for (const [orderId, sourceCount] of sourceCounts) {
    const targetCount = targetCounts.get(orderId) || 0;
    if (sourceCount !== targetCount) mismatches.push({ orderId, source: sourceCount, target: targetCount });
  }
  return mismatches.sort((left, right) => left.orderId.localeCompare(right.orderId));
}

function orderValueMismatches(sourceOrders, targetOrders) {
  const targets = new Map(targetOrders.map((order) => [id(order?.OrderId ?? order?.orderId), order]));
  return sourceOrders.flatMap((source) => {
    const orderId = id(source?._id ?? source?.id);
    const target = targets.get(orderId);
    if (!target) return [];
    const sourceTotal = amountCents(source.total);
    const targetTotal = amountCents(target.Total ?? target.total);
    const sourceStatus = String(source.status ?? "").trim().toLowerCase();
    const targetStatus = String(target.Status ?? target.status ?? "").trim().toLowerCase();
    const sourcePaymentStatus = String(source.payment?.status ?? "").trim().toLowerCase();
    const targetPaymentStatus = String(target.PaymentStatus ?? target.paymentStatus ?? "").trim().toLowerCase();
    if (sourceTotal === targetTotal && sourceStatus === targetStatus && sourcePaymentStatus === targetPaymentStatus) return [];
    return [{
      orderId,
      sourceTotalCents: sourceTotal,
      targetTotalCents: targetTotal,
      sourceStatus,
      targetStatus,
      sourcePaymentStatus,
      targetPaymentStatus,
    }];
  }).sort((left, right) => left.orderId.localeCompare(right.orderId));
}

function customerAggregateMismatches(sourceCustomers, targetOrders) {
  const actual = new Map();
  for (const order of targetOrders) {
    if (String(order?.Status ?? order?.status).toLowerCase() === "cancelled") continue;
    const customerId = id(order?.CustomerId ?? order?.customerId);
    if (!customerId) continue;
    const entry = actual.get(customerId) || { ordersCount: 0, totalSpentCents: 0, lastOrderAt: null };
    entry.ordersCount += 1;
    entry.totalSpentCents += amountCents(order?.Total ?? order?.total);
    const createdAt = new Date(order?.CreatedAt ?? order?.createdAt);
    if (!Number.isNaN(createdAt.getTime()) && (!entry.lastOrderAt || createdAt > entry.lastOrderAt)) entry.lastOrderAt = createdAt;
    actual.set(customerId, entry);
  }
  const mismatches = [];
  for (const customer of sourceCustomers) {
    const customerId = id(customer?._id ?? customer?.id);
    if (!customerId) continue;
    const sql = actual.get(customerId) || { ordersCount: 0, totalSpentCents: 0, lastOrderAt: null };
    const sourceSpent = amountCents(customer.totalSpent);
    const sourceLastOrderAt = customer.lastOrderAt ? new Date(customer.lastOrderAt) : null;
    const sourceLastOrderTimestamp = sourceLastOrderAt && !Number.isNaN(sourceLastOrderAt.getTime())
      ? sourceLastOrderAt.getTime()
      : null;
    const sqlLastOrderTimestamp = sql.lastOrderAt?.getTime() ?? null;
    const sourceOrdersCount = Number(customer.ordersCount || 0);
    if (!Number.isSafeInteger(sourceOrdersCount) || sourceOrdersCount < 0) {
      throw new TypeError("Customer order counts in the snapshot must be non-negative safe integers.");
    }
    if (sourceOrdersCount !== sql.ordersCount || sourceSpent !== sql.totalSpentCents
      || sourceLastOrderTimestamp !== sqlLastOrderTimestamp) {
      mismatches.push({
        customerId,
        sourceOrders: sourceOrdersCount,
        sqlOrders: sql.ordersCount,
        sourceSpentCents: sourceSpent,
        sqlSpentCents: sql.totalSpentCents,
        sourceLastOrderAt: sourceLastOrderAt?.toISOString() ?? null,
        sqlLastOrderAt: sql.lastOrderAt?.toISOString() ?? null,
      });
    }
  }
  return mismatches.sort((left, right) => left.customerId.localeCompare(right.customerId));
}

function inventoryMismatches(sourceInventory, targetInventory) {
  const source = new Map();
  const target = new Map();
  for (const row of sourceInventory) {
    const key = id(row?.variantId ?? row?._id);
    if (key) source.set(key, quantity(row.stock ?? row.OnHandQty));
  }
  for (const row of targetInventory) {
    const key = id(row?.LegacyVariantId ?? row?.legacyVariantId);
    if (key) target.set(key, quantity(row.OnHandQty ?? row.onHandQty));
  }
  return [...source]
    .filter(([key, quantity]) => target.get(key) !== quantity)
    .map(([variantId, sourceQty]) => ({ variantId, source: sourceQty, target: target.get(variantId) ?? null }))
    .concat([...target]
      .filter(([key]) => !source.has(key))
      .map(([variantId, targetQty]) => ({ variantId, source: null, target: targetQty })))
    .sort((left, right) => left.variantId.localeCompare(right.variantId));
}

function movementIdentityDiff(sourceMovements, targetMovements) {
  const sourceIds = sourceMovements.map((row) => id(row?._id ?? row?.id));
  const targetIds = targetMovements.map((row) => id(row?.LegacyMovementId ?? row?.legacyMovementId));
  const source = new Set(sourceIds.filter(Boolean));
  const target = new Set(targetIds.filter(Boolean));
  return {
    missingInTarget: [...source].filter((key) => !target.has(key)).sort(),
    unexpectedInTarget: [...target].filter((key) => !source.has(key)).sort(),
    duplicateSourceIds: duplicates(sourceMovements, (row) => id(row?._id ?? row?.id)),
    duplicateTargetIds: duplicates(targetMovements, (row) => id(row?.LegacyMovementId ?? row?.legacyMovementId)),
  };
}

function couponDefinitionDiff(sourceCoupons, targetCoupons) {
  const sourceIds = sourceCoupons.map((row) => id(row?._id ?? row?.id));
  const targetIds = targetCoupons.map((row) => id(row?.LegacyCouponId ?? row?.legacyCouponId));
  const source = new Set(sourceIds.filter(Boolean));
  const target = new Set(targetIds.filter(Boolean));
  return {
    missingInTarget: [...source].filter((key) => !target.has(key)).sort(),
    unexpectedInTarget: [...target].filter((key) => !source.has(key)).sort(),
    duplicateSourceIds: duplicates(sourceCoupons, (row) => id(row?._id ?? row?.id)),
    duplicateTargetIds: duplicates(targetCoupons, (row) => id(row?.LegacyCouponId ?? row?.legacyCouponId)),
  };
}

function webhookKeys(webhooks) {
  return webhooks
    .map((event) => {
      const provider = String(event?.provider ?? event?.Provider ?? "").trim().toLowerCase();
      const eventId = String(event?.eventId ?? event?.EventId ?? "").trim();
      return provider && eventId ? `${provider}:${eventId}` : "";
    })
    .filter(Boolean);
}

export function buildCommerceMigrationDryRun(source, target) {
  if (!source || typeof source !== "object" || !target || typeof target !== "object") {
    throw new TypeError("Source and target offline snapshots are required.");
  }
  assertSnapshotContract(source, "source", [
    "customers", "carts", "orders", "coupons", "stockMovements", "webhookEvents", "inventory",
  ], ["orderSequence", "counters"]);
  assertSnapshotContract(target, "target", [
    "customerProfiles", "carts", "cartItems", "orders", "orderItems", "coupons", "couponRedemptions",
    "stockMovements", "webhookEvents", "inventory",
  ], ["orderSequence", "sequenceLastValue", "orderNumberSequence"]);
  const sourceOrders = rows(source, "orders");
  const targetOrders = rows(target, "orders");
  const sourceItems = sourceOrders.flatMap((order) => Array.isArray(order?.items) ? order.items : []);
  const targetItems = rows(target, "orderItems");
  const sourceOrderIds = sourceOrders.map((order) => id(order?._id ?? order?.id));
  const targetOrderIds = targetOrders.map((order) => id(order?.OrderId ?? order?.orderId));
  const sourceOrderSet = new Set(sourceOrderIds.filter(Boolean));
  const targetOrderSet = new Set(targetOrderIds.filter(Boolean));
  const sourceNumbers = new Map(sourceOrders.map((order) => [String(order?.orderNumber ?? ""), id(order?._id ?? order?.id)]));
  const targetNumbers = new Map(targetOrders.map((order) => [String(order?.OrderNumber ?? order?.orderNumber ?? ""), id(order?.OrderId ?? order?.orderId)]));
  const orderNumberConflicts = [...sourceNumbers]
    .filter(([number, sourceId]) => number && targetNumbers.has(number) && targetNumbers.get(number) !== sourceId)
    .map(([orderNumber]) => orderNumber)
    .sort();
  const sourceCurrencies = amountByCurrency(sourceOrders, (row) => row.currency, (row) => row.total);
  const targetCurrencies = amountByCurrency(targetOrders, (row) => row.Currency ?? row.currency, (row) => row.Total ?? row.total);
  const currencyDeltas = {};
  for (const currency of new Set([...Object.keys(sourceCurrencies), ...Object.keys(targetCurrencies)])) {
    const delta = (targetCurrencies[currency] || 0) - (sourceCurrencies[currency] || 0);
    if (delta !== 0) currencyDeltas[currency] = delta;
  }
  const sourceWebhooks = rows(source, "webhookEvents");
  const targetWebhooks = rows(target, "webhookEvents");
  const sourceWebhookKeys = webhookKeys(sourceWebhooks);
  const targetWebhookKeys = webhookKeys(targetWebhooks);
  const sourceWebhookSet = new Set(sourceWebhookKeys);
  const targetWebhookSet = new Set(targetWebhookKeys);
  const sourceCoupons = rows(source, "coupons");
  const targetRedemptions = rows(target, "couponRedemptions");
  const sourceCouponUsage = sourceCoupons.reduce((total, coupon) => total + Number(coupon.usedCount || 0), 0);
  if (!Number.isSafeInteger(sourceCouponUsage) || sourceCouponUsage < 0) {
    throw new TypeError("Coupon usage counts in the source snapshot must be non-negative safe integers.");
  }
  const targetCouponUsage = targetRedemptions.filter((row) => ["reserved", "redeemed"].includes(String(row.state ?? row.RedemptionState).toLowerCase())).length;
  const maximumOrderSequence = sourceOrders.reduce((maximum, order) => {
    const match = /^ADS-(\d+)$/i.exec(String(order.orderNumber || ""));
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0);
  const sourceCarts = rows(source, "carts");
  const targetCarts = rows(target, "carts");
  const sourceMovements = rows(source, "stockMovements");
  const targetMovements = rows(target, "stockMovements");
  const unmatchedOrders = [...sourceOrderSet].filter((key) => !targetOrderSet.has(key)).sort();
  const unexpectedOrders = [...targetOrderSet].filter((key) => !sourceOrderSet.has(key)).sort();
  const sourceDuplicateOrderIds = duplicates(sourceOrders, (row) => id(row?._id ?? row?.id));
  const targetDuplicateOrderIds = duplicates(targetOrders, (row) => id(row?.OrderId ?? row?.orderId));
  const sourceDuplicateOrderNumbers = duplicates(sourceOrders, (row) => String(row?.orderNumber || "").toUpperCase());
  const targetDuplicateOrderNumbers = duplicates(targetOrders, (row) => String(row?.OrderNumber ?? row?.orderNumber ?? "").toUpperCase());
  const sourceEventDuplicates = duplicates(sourceWebhookKeys, (key) => key);
  const targetEventDuplicates = duplicates(targetWebhookKeys, (key) => key);
  const couponDefinitionMismatches = couponDefinitionDiff(sourceCoupons, rows(target, "coupons"));
  const movementIdentityMismatches = movementIdentityDiff(sourceMovements, targetMovements);
  const targetUnmappedItems = targetItems.filter((item) => item.ProductId == null && item.VariantId == null).length;
  const itemCountMismatches = itemMap(sourceOrders, targetOrders, targetItems);
  const perOrderMismatches = orderValueMismatches(sourceOrders, targetOrders);
  const targetOrderIdSet = new Set(targetOrderIds.filter(Boolean));
  const orphanedTargetItems = targetItems.filter((item) => !targetOrderIdSet.has(id(item?.OrderId ?? item?.orderId))).length;
  const inventoryBalanceMismatches = inventoryMismatches(rows(source, "inventory"), rows(target, "inventory"));
  const customerMismatches = customerAggregateMismatches(rows(source, "customers"), targetOrders);
  const sourceCartLines = sourceCarts.reduce((sum, cart) => sum + (Array.isArray(cart?.items) ? cart.items.length : 0), 0);
  const targetCartLines = rows(target, "cartItems").length;
  const sourceInvalidOrderIds = sourceOrderIds.filter((key) => !key).length;
  const targetInvalidOrderIds = targetOrderIds.filter((key) => !key).length;
  const sourceSequence = Number(source.orderSequence ?? source.counters?.order ?? 0);
  const targetSequence = Number(target.orderSequence ?? target.sequenceLastValue ?? target.orderNumberSequence?.LastValue ?? 0);
  if (!Number.isSafeInteger(sourceSequence) || sourceSequence < 0 || !Number.isSafeInteger(targetSequence) || targetSequence < 0) {
    throw new TypeError("Order sequence values in the snapshots must be non-negative safe integers.");
  }

  const blockers = [];
  if (unmatchedOrders.length || unexpectedOrders.length || orderNumberConflicts.length
    || sourceDuplicateOrderIds.length || targetDuplicateOrderIds.length
    || sourceDuplicateOrderNumbers.length || targetDuplicateOrderNumbers.length
    || sourceInvalidOrderIds || targetInvalidOrderIds) blockers.push("order_identity");
  if (itemCountMismatches.length || targetUnmappedItems || orphanedTargetItems) blockers.push("order_items");
  if (Object.keys(currencyDeltas).length || perOrderMismatches.length) blockers.push("order_totals");
  if (customerMismatches.length) blockers.push("customer_aggregates");
  if (sourceCartLines !== targetCartLines) blockers.push("carts");
  if (sourceCouponUsage !== targetCouponUsage || Object.values(couponDefinitionMismatches).some((list) => list.length)) blockers.push("coupon_usage");
  if (inventoryBalanceMismatches.length) blockers.push("inventory_balances");
  if (Object.values(movementIdentityMismatches).some((list) => list.length)) blockers.push("stock_movement_identity");
  if (sourceEventDuplicates.length || targetEventDuplicates.length
    || sourceWebhookSet.size !== targetWebhookSet.size
    || [...sourceWebhookSet].some((key) => !targetWebhookSet.has(key))) blockers.push("webhook_events");
  if (sourceSequence < maximumOrderSequence || targetSequence < maximumOrderSequence) blockers.push("order_number_sequence");

  return {
    mode: "offline-dry-run",
    noDatabaseAccess: true,
    noWrites: true,
    sourceCounts: {
      customers: rows(source, "customers").length,
      carts: sourceCarts.length,
      cartItems: sourceCartLines,
      orders: sourceOrders.length,
      orderItems: sourceItems.length,
      coupons: sourceCoupons.length,
      stockMovements: sourceMovements.length,
      webhookEvents: sourceWebhooks.length,
    },
    targetCounts: {
      customersWithProfiles: rows(target, "customerProfiles").length,
      carts: targetCarts.length,
      cartItems: targetCartLines,
      orders: targetOrders.length,
      orderItems: targetItems.length,
      coupons: rows(target, "coupons").length,
      couponRedemptions: targetRedemptions.length,
      stockMovements: targetMovements.length,
      webhookEvents: targetWebhooks.length,
    },
    orders: {
      matchedIds: sourceOrderSet.size - unmatchedOrders.length,
      missingInTarget: unmatchedOrders,
      unexpectedInTarget: unexpectedOrders,
      duplicateSourceIds: sourceDuplicateOrderIds,
      duplicateTargetIds: targetDuplicateOrderIds,
      duplicateSourceOrderNumbers: sourceDuplicateOrderNumbers,
      duplicateTargetOrderNumbers: targetDuplicateOrderNumbers,
      invalidSourceIdCount: sourceInvalidOrderIds,
      invalidTargetIdCount: targetInvalidOrderIds,
      orderNumberConflicts,
      itemCountMismatches,
      perOrderMismatches,
      orphanedTargetItems,
      targetUnmappedItems,
      sourceAmountCentsByCurrency: sourceCurrencies,
      targetAmountCentsByCurrency: targetCurrencies,
      targetMinusSourceAmountCentsByCurrency: currencyDeltas,
      sourceStatusCounts: countBy(sourceOrders, (row) => row.status),
      targetStatusCounts: countBy(targetOrders, (row) => row.Status ?? row.status),
      sourcePaymentStatusCounts: countBy(sourceOrders, (row) => row.payment?.status),
      targetPaymentStatusCounts: countBy(targetOrders, (row) => row.PaymentStatus ?? row.paymentStatus),
    },
    customerAggregateMismatches: customerMismatches,
    couponDefinitions: couponDefinitionMismatches,
    couponUsage: { sourceUsedCount: sourceCouponUsage, targetActiveRedemptions: targetCouponUsage },
    inventory: {
      sourceMovementCount: sourceMovements.length,
      targetMovementCount: targetMovements.length,
      movementIdentity: movementIdentityMismatches,
      balanceMismatches: inventoryBalanceMismatches,
    },
    webhookEvents: {
      missingInTarget: [...sourceWebhookSet].filter((key) => !targetWebhookSet.has(key)).sort(),
      unexpectedInTarget: [...targetWebhookSet].filter((key) => !sourceWebhookSet.has(key)).sort(),
      duplicateSourceKeys: sourceEventDuplicates,
      duplicateTargetKeys: targetEventDuplicates,
      legacyUnverified: targetWebhooks.filter((event) => String(event.ProcessingState ?? event.processingState) === "legacy_unverified").length,
    },
    sequence: {
      sourceValue: sourceSequence,
      targetValue: targetSequence,
      highestOrderSuffix: maximumOrderSequence,
    },
    blockers,
    reviewRequired: blockers.length > 0,
  };
}
