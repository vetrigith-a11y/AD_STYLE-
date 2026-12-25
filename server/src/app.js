import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { env } from "./config/env.js";
import { r2PublicOrigin } from "./config/r2.js";
import { tailscaleEnabled } from "./services/tailscaleSupervisor.js";
import { tailscaleStatus } from "./services/tailscaleStatus.js";
import { healthStatus } from "./services/health.js";
import { can, requireAuth } from "./middleware/auth.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { adminAuthRepository } from "./services/adminAuthRepository.js";
import { assetCandidateUrls, streamRemoteAsset } from "./services/websiteAssetProxy.js";
import authRouter from "./routes/auth.js";
import categoriesRouter from "./routes/categories.js";
import customersRouter from "./routes/customers.js";
import dashboardRouter from "./routes/dashboard.js";
import diagnosticsRouter from "./routes/diagnostics.js";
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
app.disable("x-powered-by");
app.set("trust proxy", env.trustProxy);

const r2Origin = r2PublicOrigin();
const cspConnectSrc = ["'self'", ...(r2Origin ? [r2Origin] : [])];
const isProd = process.env.NODE_ENV === "production";
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }, // the storefront displays uploaded images
  contentSecurityPolicy: {
    directives: {
      "img-src": ["'self'", "data:", "blob:", "https:", ...(isProd ? [] : ["http:"]), ...(r2Origin ? [r2Origin] : [])],
      "connect-src": cspConnectSrc, // Three.js GLTFLoader CORS fetch against configured R2 origin only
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
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(origin && env.clientOrigins.includes(origin) ? 204 : 403);
  return next();
}

/** CSRF defence in depth: admin writes must be same-origin or from a trusted proxied admin UI. */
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
// Falls back read-only to the allowlisted storefront asset CDN when local files are absent (e.g. Railway container).
for (const folder of ["products", "3d-models"]) {
  const full = resolve(websiteDir, websiteFolders.img === "img" ? folder : `public/assets/${folder}`);
  const gate = folder === "3d-models" ? requireAuth : (_req, _res, next) => next();
  app.use(
    `/website-files/assets/${folder}`,
    gate,
    express.static(full, staticOptions),
    async (req, res, next) => {
      if (req.method !== "GET") return next();
      const webPath = `/assets/${folder}${req.path}`;
      const rawCandidates = folder === "products"
        ? [webPath.replace(/\.(jpg|jpeg|png)$/i, ".webp"), webPath]
        : [webPath];
      const candidates = rawCandidates.flatMap((p) => assetCandidateUrls(p));
      try {
        const streamed = await streamRemoteAsset(res, candidates, {
          contentType: folder === "3d-models" ? "model/gltf-binary" : undefined,
          cacheControl: "public, max-age=3600",
          timeoutMs: folder === "3d-models" ? 30000 : 15000,
        });
        if (streamed) return undefined;
      } catch (error) {
        return next(error);
      }
      return next();
    },
  );
}

app.get("/api/health", (_req, res) => {
  const health = healthStatus({
    mongoReady: mongoose.connection.readyState === 1,
    tailscaleEnabled: tailscaleEnabled(),
    tailscaleStatus,
  });
  res.status(health.status === "ok" ? 200 : 503).json(health);
});

app.use("/api/public", storefrontCors, publicRouter);

const admin = express.Router();
admin.use(sameOriginWrites);
admin.use("/auth", authRouter);
admin.use(requireAuth);
admin.use("/dashboard", dashboardRouter);
admin.use("/diagnostics", diagnosticsRouter);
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
