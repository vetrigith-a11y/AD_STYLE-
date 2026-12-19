export function customerCommerceSqlEnabled(source = process.env) {
  return source.CUSTOMER_COMMERCE_SQL_ENABLED === "YES" && source.COMMERCE_SQL_ENABLED === "YES";
}

export function assertCommerceFlagsConsistent(source = process.env) {
  const commerceEnabled = source.COMMERCE_SQL_ENABLED === "YES";
  const customerEnabled = source.CUSTOMER_COMMERCE_SQL_ENABLED === "YES";
  if (commerceEnabled !== customerEnabled) {
    throw new Error("COMMERCE_SQL_ENABLED and CUSTOMER_COMMERCE_SQL_ENABLED must be enabled together; partial commerce cutovers are not supported.");
  }
}
