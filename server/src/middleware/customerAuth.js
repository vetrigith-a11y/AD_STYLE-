import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import Customer from "../models/Customer.js";
import { HttpError } from "../utils/http.js";

export const CUSTOMER_SESSION_COOKIE = "ads_customer_session";

const cookieOptions = () => ({
  httpOnly: true,
  secure: env.cookieSecure,
  sameSite: env.customerCookieSameSite,
  path: "/api/public/customer",
});

export function issueCustomerSession(res, customer) {
  const token = jwt.sign(
    { sub: String(customer._id), v: customer.tokenVersion, aud: "ads_customer" },
    env.jwtSecret,
    { expiresIn: "7d", algorithm: "HS256" },
  );
  res.cookie(CUSTOMER_SESSION_COOKIE, token, { ...cookieOptions(), maxAge: 7 * 86400000 });
}

export function clearCustomerSession(res) {
  res.clearCookie(CUSTOMER_SESSION_COOKIE, cookieOptions());
}

export async function requireCustomer(req, _res, next) {
  try {
    const token = req.cookies?.[CUSTOMER_SESSION_COOKIE];
    if (!token) throw new HttpError(401, "Please sign in to continue.");
    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"], audience: "ads_customer" });
    } catch {
      throw new HttpError(401, "Your session has expired. Please sign in again.");
    }
    const customer = await Customer.findById(payload.sub, {
      _id: 1,
      name: 1,
      email: 1,
      phone: 1,
      addresses: 1,
      status: 1,
      authProvider: 1,
      emailVerified: 1,
      tokenVersion: 1,
    });
    if (!customer || customer.status !== "active" || customer.tokenVersion !== payload.v) {
      throw new HttpError(401, "Your session is no longer valid. Please sign in again.");
    }
    req.customer = customer;
    next();
  } catch (error) {
    next(error);
  }
}

export const customerCookieOptions = cookieOptions;
