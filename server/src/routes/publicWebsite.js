/*
 * Public, READ-ONLY product API for ad-styles-website: /api/public/website/*
 *   GET /products     JSON
 *   GET /catalog.js   the same data as a script (window.ADS_CATALOG = {...}), so the static site can load
 *                     it with a plain <script> tag before its own code runs (no CORS setup needed).
 * Only GET is routed; any other method falls through to 404. Nothing here writes anywhere.
 */
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { websiteCatalog } from "../services/websiteCatalog.js";

const router = Router();

router.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again in a minute." },
}));

const fail = (res, error, next) => {
  if (error?.name === "RequestError" || error?.name === "TransactionError") {
    console.error(`Website catalogue query failed: ${error.message}`);
    return res.status(500).json({ error: "The product list could not be loaded." });
  }
  return next(error);
};

router.get("/products", async (_req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await websiteCatalog());
  } catch (error) {
    fail(res, error, next);
  }
});

router.get("/catalog.js", async (_req, res, next) => {
  try {
    const data = await websiteCatalog();
    // JSON.stringify output is valid JS; escape "<" so no value can close the script context.
    const LS = String.fromCharCode(0x2028);
    const PS = String.fromCharCode(0x2029);
    const body = JSON.stringify(data).replace(/</g, "\\u003c").split(LS).join("\\u2028").split(PS).join("\\u2029");
    res.set("Cache-Control", "no-store");
    res.type("application/javascript").send(`window.ADS_CATALOG=${body};\n`);
  } catch (error) {
    fail(res, error, next);
  }
});

export default router;
