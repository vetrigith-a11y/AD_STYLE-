import { customerCommerceSqlEnabled, offlineCloudCheckoutEnabled } from "../config/customerCommerce.js";
import { commerceSqlEnabled } from "../services/commerceSql.js";
import { HttpError } from "../utils/http.js";

export function requireCommerceSql(_req, _res, next) {
  if (!commerceSqlEnabled()) {
    return next(new HttpError(503, "Commerce SQL is disabled; MongoDB business-data fallback is blocked."));
  }
  return next();
}

export function requireCommerceSqlOrOfflineCloud(_req, _res, next) {
  if (!commerceSqlEnabled() && !offlineCloudCheckoutEnabled()) {
    return next(new HttpError(503, "Commerce SQL is disabled; MongoDB business-data fallback is blocked."));
  }
  return next();
}

export function requireCustomerCommerceSql(_req, _res, next) {
  if (!customerCommerceSqlEnabled()) {
    return next(new HttpError(503, "Customer commerce SQL is disabled; MongoDB business-data fallback is blocked."));
  }
  return next();
}
