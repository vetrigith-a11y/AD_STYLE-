import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { env } from "./config/env.js";
import { can, requireAuth } from "./middleware/auth.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { adminAuthRepository } from "./services/adminAuthRepository.js";
import authRouter from "./routes/auth.js";
import categoriesRouter from "./routes/categories.js";
import customersRouter from "./routes/customers.js";
import dashboardRouter from "./routes/dashboard.js";
import inventoryRouter from "./routes/inventory.js";
import { banners, coupons, reviews } from "./routes/marketing.js";
import ordersRouter from "./routes/orders.js";
import productsRouter from "./routes/products.js";
import publicRouter from "./routes/public.js";
import reportsRouter from "./routes/reports.js";
import sigmaRouter from "./routes/sigma.js";
import { notifications, settings, users } from "./routes/settings.js";
import uploadsRouter from "./routes/uploads.js";
import websiteProductsRouter from "./routes/websiteProducts.js";

const app = express();
app.locals.adminAuthRepository = adminAuthRepository;
app.locals.phaseOneReadOnly = true;
app.locals.phaseOneCommerceDisabled = true;
app.locals.phaseOneMongoBusinessDataDisabled = true;
app.disable("x-powered-by");
app.set("trust proxy", "loopback");

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }, // the storefront displays uploaded images
  contentSecurityPolicy: {
    directives: {
      "img-src": ["'self'", "data:", "blob:", "https:", "http:"],
      "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
      "style-src": ["'self'", "https://fonts.googleapis.com", "'unsafe-inline'"],
    },
  },
}));
app.use(cookieParser());
app.use("/api/public/customer/payments/webhook", express.raw({ type: "application/json", limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));

/** CORS: only the public storefront API and static images are cross-origin. */
function storefrontCors(req, res, next) {
  const origin = req.get("origin");
  if (origin && env.clientOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(origin && env.clientOrigins.includes(origin) ? 204 : 403);
  return next();
}

/** CSRF defence in depth (the session cookie is also SameSite=Strict): admin writes must be same-origin or from the trusted proxied admin UI. */
function sameOriginWrites(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (!origin) return next();
  if (env.adminClientOrigins.includes(origin)) return next();
  try {
    if (new URL(origin).host === req.get("host")) return next();
  } catch {
    // fall through
  }
  return res.status(403).json({ error: "Cross-origin request blocked." });
}

function phaseOneReadOnly(req, res, next) {
  if (req.app.locals.phaseOneReadOnly === false) return next();
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return res.status(503).json({ error: "Admin write operations are disabled during Phase 1." });
  }
  const sqlBackedReads = ["/users", "/website-products", "/sigma/health", "/sigma/categories"];
  if (sqlBackedReads.some((route) => req.path === route || req.path.startsWith(`${route}/`))) return next();
  return res.status(503).json({ error: "MongoDB business data is unavailable during Phase 1." });
}

const staticOptions = { fallthrough: true, index: false, maxAge: "7d", setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff") };
app.use("/uploads", storefrontCors, express.static(env.uploadDir, staticOptions));
// The storefront's original product photos (/img/...), so the admin can show them without the storefront running.
const storefrontPublic = process.env.STOREFRONT_PUBLIC_DIR ? resolve(env.serverRoot, process.env.STOREFRONT_PUBLIC_DIR) : "";
if (storefrontPublic && existsSync(resolve(storefrontPublic, "img"))) {
  app.use("/img", express.static(resolve(storefrontPublic, "img"), staticOptions));
}
// ad-styles-website photos and 3D files (read-only), so the admin can preview "img/..." and "models/..." paths.
// WEBSITE_DIR may be the old static site (img/, models/) or the React + Vite site (public/assets/images, public/assets/models).
const websiteDir = resolve(env.serverRoot, process.env.WEBSITE_DIR || "../ad-styles-website");
const websiteFolders = existsSync(resolve(websiteDir, "public/assets"))
  ? { img: "public/assets/images", models: "public/assets/models" }
  : { img: "img", models: "models" };
for (const [folder, dir] of Object.entries(websiteFolders)) {
  const full = resolve(websiteDir, dir);
  if (!existsSync(full)) continue;
  app.use(`/website-files/${folder}`, express.static(full, staticOptions));
  if (folder === "img") app.use("/img", express.static(full, staticOptions)); // photos the storefront folder does not have
}

// Photos and 3D models the admin saves into the website folder (products/<SigmaID>/, 3d-models/<SigmaID>.glb), for previews.
for (const folder of ["products", "3d-models"]) {
  const full = resolve(websiteDir, websiteFolders.img === "img" ? folder : `public/assets/${folder}`);
  app.use(`/website-files/assets/${folder}`, folder === "3d-models" ? requireAuth : (_req, _res, next) => next(), express.static(full, staticOptions));
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", database: mongoose.connection.readyState === 1 ? "connected" : "disconnected" });
});

app.use("/api/public", storefrontCors, publicRouter);

const admin = express.Router();
admin.use(sameOriginWrites);
admin.use("/auth", authRouter);
admin.use(requireAuth);
admin.use(phaseOneReadOnly);
admin.use("/dashboard", dashboardRouter);
admin.use("/products", productsRouter);
admin.use("/categories", categoriesRouter);
admin.use("/orders", ordersRouter);
admin.use("/customers", customersRouter);
admin.use("/inventory", inventoryRouter);
admin.use("/coupons", coupons);
admin.use("/banners", banners);
admin.use("/reviews", reviews);
admin.use("/reports", can("reports:read"), reportsRouter);
admin.use("/settings", settings);
admin.use("/users", users);
admin.use("/notifications", notifications);
admin.use("/uploads", can("catalog:write"), uploadsRouter);
admin.use("/website-products", websiteProductsRouter); // website products in SQL Server (AD_STYLE_WEBSITE)
admin.use("/sigma", sigmaRouter); // read-only Sigma SQL Server data; 503 when SQL is unavailable
app.use("/api/admin", admin);

app.use("/api", notFoundHandler);

// Production: serve the built admin app (client/dist) with SPA fallback.
const clientDist = resolve(env.serverRoot, "../client/dist");
if (existsSync(resolve(clientDist, "index.html"))) {
  app.use(express.static(clientDist, { index: false }));
  app.get(/^\/(?!api|uploads|img).*/, (_req, res) => res.sendFile(resolve(clientDist, "index.html")));
}

app.use(errorHandler);

export default app;
