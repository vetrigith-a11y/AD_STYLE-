import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { after, before, describe, it } from "node:test";
import bcrypt from "bcryptjs";

process.env.JWT_SECRET = "phase2-diagnostics-secret-".padEnd(64, "x");

const FAKE_PUBLIC_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtestpubliccertonly000",
  "-----END CERTIFICATE-----",
].join("\n");

const FAKE_PRIVATE_KEY = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCfakekey000000",
  "-----END PRIVATE KEY-----",
].join("\n");

describe("SQL public Root CA loader", async () => {
  const { applySqlCa, loadSqlCaPem } = await import("../server/src/config/sqlTlsCa.js");
  let tempDir;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "adstyle-ca-test-"));
  });

  after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns null and leaves tedious config untouched when unset", () => {
    assert.equal(loadSqlCaPem({}), null);
    const config = { options: { encrypt: true, trustServerCertificate: false } };
    applySqlCa(config, {});
    assert.equal(config.options.cryptoCredentialsDetails, undefined);
  });

  it("loads inline public CA PEM (including escaped newlines) and merges with default roots", () => {
    const escaped = FAKE_PUBLIC_CERT.replace(/\n/g, "\\n");
    const config = { options: { encrypt: true, trustServerCertificate: false } };
    applySqlCa(config, { SQL_CA_CERT_PEM: escaped });
    assert.equal(config.options.trustServerCertificate, false);
    const ca = config.options.cryptoCredentialsDetails.ca;
    assert.ok(Array.isArray(ca));
    assert.equal(ca.length, tls.rootCertificates.length + 1);
    assert.equal(ca[ca.length - 1], FAKE_PUBLIC_CERT);
  });

  it("loads public CA PEM from SQL_CA_CERT_PATH", async () => {
    const filePath = join(tempDir, "root-ca.crt.pem");
    await writeFile(filePath, FAKE_PUBLIC_CERT, "utf8");
    assert.equal(loadSqlCaPem({ SQL_CA_CERT_PATH: filePath }), FAKE_PUBLIC_CERT);
  });

  it("refuses any private key material or invalid PEM", async () => {
    assert.throws(() => loadSqlCaPem({ SQL_CA_CERT_PEM: FAKE_PRIVATE_KEY }), /never a private key/i);
    assert.throws(() => loadSqlCaPem({ SQL_CA_CERT_PEM: `${FAKE_PUBLIC_CERT}\n${FAKE_PRIVATE_KEY}` }), /never a private key/i);
    assert.throws(() => loadSqlCaPem({ SQL_CA_CERT_PEM: "not a certificate" }), /valid PEM certificate/i);

    const keyFile = join(tempDir, "bad.pem");
    await writeFile(keyFile, FAKE_PRIVATE_KEY, "utf8");
    assert.throws(() => loadSqlCaPem({ SQL_CA_CERT_PATH: keyFile }), /never a private key/i);
  });

  it("applies custom CA through withTailscaleConnector while keeping strict TLS", () => {
    const prevEnabled = process.env.TAILSCALE_ENABLED;
    const prevAllow = process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS;
    const prevName = process.env.TAILSCALE_SQL_TLS_SERVER_NAME;
    const prevCa = process.env.SQL_CA_CERT_PEM;
    return (async () => {
      try {
        process.env.TAILSCALE_ENABLED = "true";
        process.env.TAILSCALE_ALLOWED_SQL_DESTINATIONS = "100.99.201.49:51535";
        process.env.TAILSCALE_SQL_TLS_SERVER_NAME = "footwear.tail7161b2.ts.net";
        process.env.SQL_CA_CERT_PEM = FAKE_PUBLIC_CERT;
        const { withTailscaleConnector } = await import("../server/src/config/tailscaleSql.js");
        const cfg = withTailscaleConnector({
          server: "100.99.201.49",
          port: 51535,
          options: { encrypt: true, trustServerCertificate: false },
        }, "Website");
        assert.equal(cfg.options.serverName, "footwear.tail7161b2.ts.net");
        assert.equal(cfg.options.trustServerCertificate, false);
        assert.equal(typeof cfg.options.connector, "function");
        assert.equal(cfg.options.cryptoCredentialsDetails.ca.at(-1), FAKE_PUBLIC_CERT);
      } finally {
        const restore = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
        restore("TAILSCALE_ENABLED", prevEnabled);
        restore("TAILSCALE_ALLOWED_SQL_DESTINATIONS", prevAllow);
        restore("TAILSCALE_SQL_TLS_SERVER_NAME", prevName);
        restore("SQL_CA_CERT_PEM", prevCa);
      }
    })();
  });
});

describe("CORS origin normalization and trust proxy config", async () => {
  const { normalizeOrigin, originList, parseTrustProxy } = await import("../server/src/config/env.js");

  it("strips trailing slashes and deduplicates configured origins", () => {
    assert.equal(normalizeOrigin("https://ad-style.vercel.app/"), "https://ad-style.vercel.app");
    assert.deepEqual(
      originList("https://ad-style.vercel.app/, https://ad-style.vercel.app, http://localhost:5173/"),
      ["https://ad-style.vercel.app", "http://localhost:5173"],
    );
  });

  it("parses TRUST_PROXY safely with loopback default", () => {
    assert.equal(parseTrustProxy(undefined), "loopback");
    assert.equal(parseTrustProxy(""), "loopback");
    assert.equal(parseTrustProxy("1"), 1);
    assert.equal(parseTrustProxy("true"), true);
    assert.equal(parseTrustProxy("false"), false);
    assert.equal(parseTrustProxy("uniquelocal"), "uniquelocal");
  });
});

describe("authenticated SQL diagnostics endpoint", () => {
  let server;
  let base;
  let app;
  let ownerCookie = "";
  let staffCookie = "";

  before(async () => {
    process.env.JWT_SECRET = "phase2-diagnostics-secret-".padEnd(64, "x");
    ({ default: app } = await import("../server/src/app.js"));
    const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");
    const repo = createMemoryAdminAuthRepository();
    const pass = "Diag-Test-Pass-1";
    await repo.createUser({ username: "owner", name: "Owner", role: "owner", passwordHash: await bcrypt.hash(pass, 10) });
    await repo.createUser({ username: "staff", name: "Staff", role: "staff", passwordHash: await bcrypt.hash(pass, 10) });
    app.locals.adminAuthRepository = repo;
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
    const login = async (username) => {
      const r = await fetch(`${base}/api/admin/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: username, password: pass }),
      });
      return r.headers.get("set-cookie")?.split(";")[0] || "";
    };
    ownerCookie = await login("owner");
    staffCookie = await login("staff");
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it("requires owner authentication and never leaks secrets or internal errors", async () => {
    const anon = await fetch(`${base}/api/admin/diagnostics/sql`);
    assert.equal(anon.status, 401);

    const staff = await fetch(`${base}/api/admin/diagnostics/sql`, { headers: { Cookie: staffCookie } });
    assert.equal(staff.status, 403);

    const owner = await fetch(`${base}/api/admin/diagnostics/sql`, { headers: { Cookie: ownerCookie } });
    assert.equal(owner.status, 503);
    const body = await owner.json();
    assert.equal(body.ok, false);
    assert.equal(body.checks.sigma.status, "unavailable");
    assert.equal(body.checks.sigma.readOnly, true);
    assert.equal(body.checks.website.status, "unavailable");
    assert.equal(body.checks.adminAuth.status, "connected");
    assert.equal(body.checks.commerce.status, "disabled");
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(serialized, /password|secret|100\.99|footwear|stack|Error/i);
  });
});
