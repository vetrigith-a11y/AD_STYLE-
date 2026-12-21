import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachStartupStage, formatStartupError, sanitizeLogText } from "../server/src/utils/safeStartupError.js";

describe("safe startup error diagnostics", () => {
  it("redacts passwords, URIs, auth keys, and private keys", () => {
    const raw = [
      "Connection failed for mongodb+srv://admin:super-secret-pw@cluster.example.net/db",
      "Auth key tskey-auth-abcdef123456 rejected",
      "password=MySecretPassword123",
      "-----BEGIN PRIVATE KEY-----\nSECRETKEYDATA\n-----END PRIVATE KEY-----",
    ].join(" | ");
    const safe = sanitizeLogText(raw, {
      SQL_PASSWORD: "sql-env-password",
    });
    assert.ok(!safe.includes("super-secret-pw"));
    assert.ok(!safe.includes("tskey-auth-abcdef123456"));
    assert.ok(!safe.includes("MySecretPassword123"));
    assert.ok(!safe.includes("SECRETKEYDATA"));
    assert.ok(safe.includes("[redacted]"));
    assert.ok(safe.includes("[redacted-private-key]"));
  });

  it("preserves stage, message, nested cause, and AggregateError entries", () => {
    const root = new Error("TAILSCALE_AUTH_KEY is required for Tailscale userspace startup.");
    const wrapper = new AggregateError([root], "API startup failed and cleanup was incomplete.");
    wrapper.cause = new Error("nested reason with password=abc12345");
    attachStartupStage(wrapper, "admin-auth-check");

    const formatted = formatStartupError(wrapper, {
      fallbackStage: "api-start",
      envSource: { NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "staging" },
    });
    assert.equal(formatted.stage, "admin-auth-check");
    assert.equal(formatted.name, "AggregateError");
    assert.match(formatted.message, /API startup failed/);
    assert.equal(formatted.errors[0].message, "TAILSCALE_AUTH_KEY is required for Tailscale userspace startup.");
    assert.ok(!formatted.cause.message.includes("abc12345"));
    assert.ok(typeof formatted.stack === "string");
  });

  it("omits stack trace in production outside staging unless STARTUP_DEBUG=true", () => {
    const error = new Error("Invalid server configuration");
    const prod = formatStartupError(error, {
      fallbackStage: "runtime-config",
      envSource: { NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production" },
    });
    assert.equal(prod.stack, undefined);
    assert.equal(prod.stage, "runtime-config");
    assert.equal(prod.message, "Invalid server configuration");
  });
});
