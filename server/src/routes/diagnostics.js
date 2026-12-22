import { Router } from "express";
import { can } from "../middleware/auth.js";
import { adminAuthRepository } from "../services/adminAuthRepository.js";
import { commerceSqlEnabled, getCommercePool } from "../services/commerceSql.js";
import * as sigma from "../services/sigma.js";
import { getWebPool } from "../services/webDb.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

/**
 * Authenticated owner-only read-only SQL connectivity diagnostic.
 * Executes lightweight read-only checks against all 3 Phase 2 SQL databases
 * without returning credentials, usernames, hostnames, IPs, or raw error messages.
 */
router.get("/sql", can("settings:write"), asyncHandler(async (req, res) => {
  const checks = {};

  try {
    const info = await sigma.health();
    checks.sigma = { status: "connected", database: info.database, readOnly: true };
  } catch {
    checks.sigma = { status: "unavailable", readOnly: true };
  }

  try {
    const pool = await getWebPool();
    const result = await pool.request().query("SELECT DB_NAME() AS db");
    checks.website = { status: "connected", database: result.recordset?.[0]?.db || "AD_STYLE_WEBSITE" };
  } catch {
    checks.website = { status: "unavailable" };
  }

  try {
    const repository = req.app.locals.adminAuthRepository || adminAuthRepository;
    await repository.countUsers();
    checks.adminAuth = { status: "connected" };
  } catch {
    checks.adminAuth = { status: "unavailable" };
  }

  if (!commerceSqlEnabled()) {
    checks.commerce = { status: "disabled" };
  } else {
    try {
      const pool = await getCommercePool();
      const result = await pool.request().query("SELECT DB_NAME() AS db");
      checks.commerce = { status: "connected", database: result.recordset?.[0]?.db || "commerce" };
    } catch {
      checks.commerce = { status: "unavailable" };
    }
  }

  const ok = checks.sigma.status === "connected"
    && checks.website.status === "connected"
    && checks.adminAuth.status === "connected"
    && (!commerceSqlEnabled() || checks.commerce.status === "connected");

  res.status(ok ? 200 : 503).json({ ok, checks });
}));

export default router;
