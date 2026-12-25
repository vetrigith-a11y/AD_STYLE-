import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { safeAvatarRule } from "../src/routes/auth.js";

const repoRoot = resolve(import.meta.dirname, "../..");

test("safeAvatarRule accepts safe paths and https URLs, rejects dangerous schemes", () => {
  assert.equal(safeAvatarRule.safeParse("").success, true);
  assert.equal(safeAvatarRule.safeParse("/assets/products/a.webp").success, true);
  assert.equal(safeAvatarRule.safeParse("https://example.com/avatar.jpg").success, true);
  assert.equal(safeAvatarRule.safeParse("javascript:alert(1)").success, false);
  assert.equal(safeAvatarRule.safeParse("data:image/svg+xml,<svg onload=alert(1)>").success, false);
  assert.equal(safeAvatarRule.safeParse("//evil.example/a.jpg").success, false);
  assert.equal(safeAvatarRule.safeParse("http://evil.example/a.jpg").success, false);
  assert.equal(safeAvatarRule.safeParse("https://user:pass@example.com/a.jpg").success, false);
});

test("client/vercel.json preserves all rewrites and sets required security headers", () => {
  const cfg = JSON.parse(readFileSync(resolve(repoRoot, "client/vercel.json"), "utf8"));
  assert.ok(cfg.rewrites.some((r) => r.source === "/api/admin/:path*"));
  assert.ok(cfg.rewrites.some((r) => r.source === "/website-files/:path*"));
  assert.ok(cfg.rewrites.some((r) => r.source === "/(.*)"));
  const headerBlock = cfg.headers.find((h) => h.source === "/(.*)");
  assert.ok(headerBlock, "Missing global security header rule");
  const map = Object.fromEntries(headerBlock.headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(map["x-content-type-options"], "nosniff");
  assert.equal(map["x-frame-options"], "DENY");
  assert.equal(map["referrer-policy"], "strict-origin-when-cross-origin");
  assert.match(map["strict-transport-security"] || "", /max-age=\d+/);
  assert.ok(map["permissions-policy"]);
});

test("customerStorefront routes enforce rate limiting on cart, orders, profile, and webhook", () => {
  const src = readFileSync(resolve(repoRoot, "server/src/routes/customerStorefront.js"), "utf8");
  assert.match(src, /router\.get\("\/cart",\s*requireCustomer,\s*customerRateLimit\(60\)/);
  assert.match(src, /router\.put\("\/cart",\s*requireCustomer,\s*customerRateLimit\(60\)/);
  assert.match(src, /router\.post\("\/cart\/merge",\s*requireCustomer,\s*customerRateLimit\(60\)/);
  assert.match(src, /router\.post\("\/payments\/webhook",\s*customerRateLimit\(120,\s*60 \* 1000\)/);
  assert.match(src, /router\.get\("\/orders",\s*requireCustomer,\s*customerRateLimit\(60\)/);
  assert.match(src, /router\.get\("\/orders\/:id",\s*requireCustomer,\s*customerRateLimit\(60\)/);
  assert.match(src, /router\.post\("\/auth\/profile",\s*requireCustomer,\s*customerRateLimit\(30\)/);
  assert.match(src, /phone:\s*z\.string\(\)\.trim\(\)\.max\(20\)\.regex\(/);
});

test("production env config excludes localhost from defaultAdminClientOrigins", () => {
  const src = readFileSync(resolve(repoRoot, "server/src/config/env.js"), "utf8");
  assert.match(src, /process\.env\.NODE_ENV === "production" \? \[\]/);
  assert.match(src, /const defaultClientOrigins = \[/);
});

test("server CSP omits plain http: img-src in production", () => {
  const src = readFileSync(resolve(repoRoot, "server/src/app.js"), "utf8");
  assert.match(src, /const isProd = process\.env\.NODE_ENV === "production";/);
  assert.match(src, /\.\.\.\(isProd \? \[\] : \["http:"\]\)/);
});
