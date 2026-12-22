import assert from "node:assert/strict";
import { once } from "node:events";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";

process.env.JWT_SECRET = process.env.JWT_SECRET || "phase3-dashboard-test-secret-".padEnd(64, "x");

const { commerceSqlConnectionConfig } = await import("../server/src/services/commerceSql.js");
const { createCustomerCommerceSqlService } = await import("../server/src/services/customerCommerceSql.js");

const FAKE_PUBLIC_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtestpubliccertonly000",
  "-----END CERTIFICATE-----",
].join("\n");

const baseEnv = {
  COMMERCE_SQL_ENABLED: "YES",
  COMMERCE_SQL_SERVER: "100.99.201.49",
  COMMERCE_SQL_PORT: "51535",
  COMMERCE_SQL_DATABASE: "AD_STYLE_WEBSITE",
  COMMERCE_SQL_USER: "adstyle_commerce_app",
  COMMERCE_SQL_PASSWORD: "test-only-placeholder",
};

describe("commerce SQL strict TLS and Tailscale SOCKS5 connector", () => {
  it("refuses protected databases including AD_SS and Sigma", () => {
    for (const db of ["AD_STYLES2026", "AD_STYLE_ADMIN_AUTH", "AD_STYLE_COMMERCE_TEST", "AD_SS"]) {
      assert.throws(
        () => commerceSqlConnectionConfig({ ...baseEnv, COMMERCE_SQL_DATABASE: db }),
        /refuses the protected database/i,
      );
    }
  });

  it("enforces strict TLS encryption and certificate verification", () => {
    assert.throws(
      () => commerceSqlConnectionConfig({ ...baseEnv, COMMERCE_SQL_ENCRYPT: "false" }),
      /TLS encryption must remain enabled/i,
    );
    assert.throws(
      () => commerceSqlConnectionConfig({ ...baseEnv, COMMERCE_SQL_TRUST_SERVER_CERTIFICATE: "true" }),
      /certificate verification cannot be disabled/i,
    );
  });

  it("attaches loopback SOCKS5 connector, TLS serverName, and public Root CA when Tailscale is enabled", () => {
    const saved = {
      TAILSCALE_ENABLED: process.env.TAILSCALE_ENABLED,
      TAILSCALE_ALLOWED_SQL_DESTINATIONS: process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS,
      TAILSCALE_SQL_TLS_SERVER_NAME: process.env.TAILSCALE_SQL_TLS_SERVER_NAME,
      SQL_CA_CERT_PEM: process.env.SQL_CA_CERT_PEM,
    };
    try {
      process.env.TAILSCALE_ENABLED = "true";
      process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS = "100.99.201.49:51535";
      process.env.TAILSCALE_SQL_TLS_SERVER_NAME = "footwear.tail7161b2.ts.net";
      process.env.SQL_CA_CERT_PEM = FAKE_PUBLIC_CERT;

      const cfg = commerceSqlConnectionConfig({
        ...baseEnv,
        COMMERCE_SQL_TLS_SERVER_NAME: "footwear.tail7161b2.ts.net",
      });
      assert.equal(cfg.options.encrypt, true);
      assert.equal(cfg.options.trustServerCertificate, false);
      assert.equal(cfg.options.serverName, "footwear.tail7161b2.ts.net");
      assert.equal(typeof cfg.options.connector, "function");
      assert.equal(cfg.options.cryptoCredentialsDetails.ca.at(-1), FAKE_PUBLIC_CERT);

      const fallbackNameCfg = commerceSqlConnectionConfig(baseEnv);
      assert.equal(fallbackNameCfg.options.serverName, "footwear.tail7161b2.ts.net");
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("customerCommerceSql.salesDailyReport forwarding", () => {
  it("delegates salesDailyReport to repositories.analytics", async () => {
    let captured;
    const expected = [{ _id: "2026-12-22", orders: 2, units: 3, gross: 1000, discounts: 0, shipping: 0, net: 1000 }];
    const service = createCustomerCommerceSqlService({
      repositories: {
        analytics: {
          salesDailyReport: async (options) => {
            captured = options;
            return expected;
          },
        },
      },
    });

    const input = { from: new Date("2026-12-01T00:00:00.000Z"), to: new Date("2026-12-22T23:59:59.999Z"), timeZone: "Asia/Kolkata" };
    const result = await service.salesDailyReport(input);
    assert.deepEqual(captured, input);
    assert.deepEqual(result, expected);
  });
});

describe("dashboard summary and overview fail closed when Commerce SQL is disabled", () => {
  it("returns 503 for /dashboard/summary and /dashboard/overview without MongoDB fallback", async () => {
    const prevCommerce = process.env.COMMERCE_SQL_ENABLED;
    const prevCustomerCommerce = process.env.CUSTOMER_COMMERCE_SQL_ENABLED;
    process.env.COMMERCE_SQL_ENABLED = "NO";
    process.env.CUSTOMER_COMMERCE_SQL_ENABLED = "NO";

    const { default: app } = await import("../server/src/app.js");
    const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");
    const repo = createMemoryAdminAuthRepository();
    const pass = "Dash-Test-Pass-1";
    await repo.createUser({ username: "dashowner", name: "Owner", role: "owner", passwordHash: await bcrypt.hash(pass, 10) });
    const prevRepo = app.locals.adminAuthRepository;
    app.locals.adminAuthRepository = repo;

    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const login = await fetch(`${base}/api/admin/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: "dashowner", password: pass }),
      });
      const cookie = login.headers.get("set-cookie")?.split(";")[0] || "";
      assert.ok(cookie);

      for (const path of ["/api/admin/dashboard/summary", "/api/admin/dashboard/overview"]) {
        const res = await fetch(`${base}${path}`, { headers: { Cookie: cookie } });
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.match(body.error, /Commerce SQL is disabled/i);
      }
    } finally {
      app.locals.adminAuthRepository = prevRepo;
      await new Promise((resolve) => server.close(resolve));
      const restore = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
      restore("COMMERCE_SQL_ENABLED", prevCommerce);
      restore("CUSTOMER_COMMERCE_SQL_ENABLED", prevCustomerCommerce);
    }
  });
});
