import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import { env } from "../src/config/env.js";

const origEnv = {
  jwtSecret: env.jwtSecret,
  googleClientId: env.googleClientId,
  googleClientSecret: env.googleClientSecret,
  googleRedirectUri: env.googleRedirectUri,
  clientOrigins: env.clientOrigins,
  cookieSecure: env.cookieSecure,
};

async function createApp() {
  const { default: router } = await import(`../src/routes/customerStorefront.js?t=${Math.random()}`);
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use("/api/public/customer", router);
  return app;
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test.afterEach(() => {
  Object.assign(env, origEnv);
});

test("google redirect config reports disabled when client secret is missing", async () => {
  env.jwtSecret = "x".repeat(40);
  env.googleClientId = "test-client-id.apps.googleusercontent.com";
  env.googleClientSecret = "";
  const app = await createApp();
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/public/customer/auth/google/config`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.enabled, true);
    assert.equal(body.mode, "id_token");
    assert.equal(body.redirectEnabled, false);
  });
});

test("google redirect start redirects with not_configured when secret missing", async () => {
  env.jwtSecret = "x".repeat(40);
  env.googleClientId = "test-client-id.apps.googleusercontent.com";
  env.googleClientSecret = "";
  const app = await createApp();
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/public/customer/auth/google/start`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/?googleAuth=error&reason=not_configured");
  });
});

test("google redirect start uses allowlisted Referer origin and sets HttpOnly Lax state cookie", async () => {
  env.jwtSecret = "x".repeat(40);
  env.googleClientId = "test-client-id.apps.googleusercontent.com";
  env.googleClientSecret = "test-client-secret-value";
  env.googleRedirectUri = "";
  env.clientOrigins = ["https://ad-style-client.vercel.app"];
  env.cookieSecure = true;
  const app = await createApp();
  await withServer(app, async (baseUrl) => {
    const res = await fetch(
      `${baseUrl}/api/public/customer/auth/google/start?returnTo=${encodeURIComponent("https://evil.example/steal")}`,
      {
        redirect: "manual",
        headers: {
          referer: "https://www.adstyletrichy.com/shirts",
          "x-forwarded-host": "ad-style-adminserver-production.up.railway.app",
          "x-forwarded-proto": "https",
        },
      },
    );
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get("location"));
    assert.equal(loc.origin, "https://accounts.google.com");
    assert.equal(loc.searchParams.get("client_id"), env.googleClientId);
    assert.equal(loc.searchParams.get("redirect_uri"), "https://www.adstyletrichy.com/api/public/customer/auth/google/callback");
    assert.ok(loc.searchParams.get("state")?.length >= 20);
    const setCookie = res.headers.get("set-cookie") || "";
    assert.match(setCookie, /ads_google_oauth_state=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Secure/i);
  });
});

test("google redirect callback rejects mismatched state cookie", async () => {
  env.jwtSecret = "x".repeat(40);
  env.googleClientId = "test-client-id.apps.googleusercontent.com";
  env.googleClientSecret = "test-client-secret-value";
  const app = await createApp();
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/public/customer/auth/google/callback?code=abc&state=bad`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/?googleAuth=error&reason=state_mismatch");
  });
});

test("google redirect callback handles user cancel cleanly", async () => {
  env.jwtSecret = "x".repeat(40);
  env.googleClientId = "test-client-id.apps.googleusercontent.com";
  env.googleClientSecret = "test-client-secret-value";
  const app = await createApp();
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/public/customer/auth/google/callback?error=access_denied`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/?googleAuth=cancelled");
  });
});
