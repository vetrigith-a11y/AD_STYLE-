/*
 * Mocked Gate 2 unit tests for Cloudflare R2 integration.
 * Zero real network calls, zero real R2 calls, zero real SQL/Sigma queries, never touches D:\ADSTYLE_ASSETS\.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";

// Configure fake (non-secret) test values BEFORE importing route modules.
const TEST_ACCOUNT = "testaccount123456";
const TEST_BUCKET = "adstyle-test-assets";
const TEST_ACCESS_KEY = "TEST_ACCESS_KEY_NOT_REAL";
const TEST_SECRET_KEY = "TEST_SECRET_KEY_MUST_NEVER_LEAK_123456";
const TEST_R2_BASE = "https://assets.adstyle-test.example";

const testSiteDir = await mkdtemp(join(tmpdir(), "ad-style-r2-site-"));
const syncDir = await mkdtemp(join(tmpdir(), "ad-style-r2-sync-"));
const snapDir = await mkdtemp(join(tmpdir(), "ad-style-r2-snap-"));

process.env.WEBSITE_DIR = testSiteDir;
process.env.R2_ACCOUNT_ID = TEST_ACCOUNT;
process.env.R2_BUCKET = TEST_BUCKET;
process.env.R2_ACCESS_KEY_ID = TEST_ACCESS_KEY;
process.env.R2_SECRET_ACCESS_KEY = TEST_SECRET_KEY;
process.env.R2_PUBLIC_BASE_URL = TEST_R2_BASE;
process.env.STORAGE_MODE = "local";

const r2 = await import("../server/src/config/r2.js");
const objStorage = await import("../server/src/services/objectStorage.js");
const files = await import("../server/src/services/websiteFiles.js");
const proxy = await import("../server/src/services/websiteAssetProxy.js");
const catalogMod = await import("../server/src/services/websiteCatalog.js");
const migrate = await import("../server/src/scripts/migrateAssetsToR2.js");
const shopSync = await import("../server/src/scripts/shopPcAssetSync.js");
const websiteProductsRouter = (await import("../server/src/routes/websiteProducts.js")).default;
const { errorHandler } = await import("../server/src/middleware/errors.js");
const { HttpError } = await import("../server/src/utils/http.js");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const OTHER_PNG = Buffer.concat([TINY_PNG, Buffer.from("diff")]);

function tinyGlb(extra = "") {
  const payload = Buffer.from(extra, "utf8");
  const total = 20 + payload.length;
  const buf = Buffer.alloc(total);
  buf.write("glTF", 0, "ascii");
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(total, 8);
  buf.writeUInt32LE(payload.length, 12);
  buf.write("JSON", 16, "ascii");
  if (payload.length) payload.copy(buf, 20);
  return buf;
}

/** Creates an in-memory mock R2 bucket implementing S3 REST endpoints (HEAD/PUT/GET/LIST/COPY). */
function createMockR2Fetch({ failNextPut = false } = {}) {
  const store = new Map();
  let failPut = failNextPut;
  const calls = [];

  const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const fetchImpl = async (urlStr, options = {}) => {
    const url = new URL(urlStr);
    const method = (options.method || "GET").toUpperCase();
    const parts = url.pathname.replace(/^\/+/, "").split("/");
    const key = parts.slice(1).map(decodeURIComponent).join("/");
    calls.push({ method, key, headers: options.headers || {}, url: urlStr });

    // ListObjectsV2
    if (method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") || "";
      const items = [...store.entries()]
        .filter(([k]) => !prefix || k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `<Contents><Key>${xmlEscape(k)}</Key><Size>${v.buffer.length}</Size><ETag>"${v.sha256}"</ETag></Contents>`)
        .join("");
      const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`;
      return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
    }

    if (method === "HEAD") {
      const item = store.get(key);
      if (!item) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: {
          "content-length": String(item.buffer.length),
          "content-type": item.contentType,
          "cache-control": item.cacheControl,
          "x-amz-meta-sha256": item.sha256,
          "x-amz-meta-sync-status": item.syncStatus || "pending_shop_pc",
          etag: `"${item.sha256}"`,
        },
      });
    }

    if (method === "PUT") {
      if (failPut) {
        failPut = false;
        return new Response("Simulated failure", { status: 500 });
      }
      const copySource = options.headers?.["x-amz-copy-source"];
      if (copySource) {
        const srcKey = decodeURIComponent(copySource.split("/").slice(2).join("/"));
        const srcItem = store.get(srcKey);
        if (!srcItem) return new Response("Missing source", { status: 404 });
        store.set(key, { ...srcItem });
        return new Response("<CopyObjectResult/>", { status: 200 });
      }
      const buffer = Buffer.from(options.body || []);
      const sha = (options.headers?.["x-amz-meta-sha256"] || objStorage.sha256Hex(buffer)).toLowerCase();
      store.set(key, {
        buffer,
        sha256: sha,
        contentType: options.headers?.["content-type"] || "application/octet-stream",
        cacheControl: options.headers?.["cache-control"] || "",
        syncStatus: options.headers?.["x-amz-meta-sync-status"] || "pending_shop_pc",
      });
      return new Response(null, { status: 200, headers: { etag: `"${sha}"` } });
    }

    if (method === "GET") {
      const item = store.get(key);
      if (!item) return new Response(null, { status: 404 });
      return new Response(item.buffer, {
        status: 200,
        headers: {
          "content-length": String(item.buffer.length),
          "content-type": item.contentType,
          "cache-control": item.cacheControl,
          "x-amz-meta-sha256": item.sha256,
          "x-amz-meta-sync-status": item.syncStatus || "pending_shop_pc",
          etag: `"${item.sha256}"`,
        },
      });
    }

    return new Response("Unsupported", { status: 405 });
  };

  return { store, calls, fetchImpl };
}

after(async () => {
  await rm(testSiteDir, { recursive: true, force: true });
  await rm(syncDir, { recursive: true, force: true });
  await rm(snapDir, { recursive: true, force: true });
});

describe("R2 configuration & secret protection", () => {
  it("validates HTTPS R2 URLs, rejects foreign domains, and never exposes secrets in diagnostics", () => {
    assert.equal(r2.r2Configured(), true);
    assert.equal(r2.r2Endpoint(), `https://${TEST_ACCOUNT}.r2.cloudflarestorage.com`);
    assert.equal(r2.r2PublicOrigin(), TEST_R2_BASE);
    assert.equal(r2.isAllowedR2Url(`${TEST_R2_BASE}/assets/products/BA-3615/a.webp`), true);
    assert.equal(r2.isAllowedR2Url("https://evil.example/assets/products/BA-3615/a.webp"), false);
    assert.equal(r2.isAllowedR2Url("http://assets.adstyle-test.example/assets/products/BA-3615/a.webp"), false);
    assert.equal(r2.isAllowedR2Url(`${TEST_R2_BASE}/assets/../secret.env`), false);
    assert.equal(r2.r2KeyFromPublicUrl(`${TEST_R2_BASE}/assets/3d-models/BA-3615-12345678.glb`), "assets/3d-models/BA-3615-12345678.glb");

    const diag = r2.safeR2Diagnostics();
    const diagText = JSON.stringify(diag);
    assert.equal(diag.configured, true);
    assert.equal(diag.hasSecretAccessKey, true);
    assert.ok(!diagText.includes(TEST_SECRET_KEY));
    assert.ok(!diagText.includes(TEST_ACCESS_KEY));
    assert.ok(!diagText.includes(TEST_ACCOUNT));
  });

  it("rejects unsafe R2_PUBLIC_BASE_URL values (http, IP, localhost, credentials, query)", () => {
    assert.equal(r2.normalizePublicBaseUrl("http://assets.example.com"), "");
    assert.equal(r2.normalizePublicBaseUrl("https://127.0.0.1/assets"), "");
    assert.equal(r2.normalizePublicBaseUrl("https://localhost/assets"), "");
    assert.equal(r2.normalizePublicBaseUrl("https://user:pass@assets.example.com"), "");
    assert.equal(r2.normalizePublicBaseUrl("https://assets.example.com?token=1"), "");
    assert.equal(r2.normalizePublicBaseUrl("https://assets.example.com/cdn/"), "https://assets.example.com/cdn");
  });
});

describe("Object storage adapter (SigV4, verification, idempotency, conflicts)", () => {
  it("validates keys and blocks traversal or unallowlisted prefixes", () => {
    assert.equal(objStorage.validateObjectKey("assets/products/BA-3615/front-a1b2c3d4.png"), "assets/products/BA-3615/front-a1b2c3d4.png");
    for (const bad of [
      "/assets/products/a.png",
      "assets/products/../secret.env",
      "assets/products\\a.png",
      "private/secret.txt",
      "assets/products/a.png?foo=bar",
      "assets/products/a.png\x00.jpg",
    ]) {
      assert.throws(() => objStorage.validateObjectKey(bad), `expected reject: ${bad}`);
    }
  });

  it("generates short-lived presigned PUT URLs without leaking the secret key", () => {
    const sha = objStorage.sha256Hex(TINY_PNG);
    const target = objStorage.createPresignedPutUrl({
      key: "assets/products/BA-3615/front-12345678.png",
      contentType: "image/png",
      sha256: sha,
      expiresIn: 300,
    });
    assert.equal(target.method, "PUT");
    assert.equal(target.expiresIn, 300);
    assert.ok(target.uploadUrl.startsWith(`https://${TEST_ACCOUNT}.r2.cloudflarestorage.com/${TEST_BUCKET}/`));
    assert.ok(target.uploadUrl.includes("X-Amz-Signature="));
    assert.ok(!target.uploadUrl.includes(TEST_SECRET_KEY));
    assert.equal(target.headers["x-amz-meta-sha256"], sha);
  });

  it("uploads, verifies via HEAD, skips duplicate SHA-256, refuses conflicting overwrites, and soft-trashes via copy", async () => {
    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    const key = "assets/products/BA-3615/front-deadbeef.png";

    const first = await storage.putObject(key, TINY_PNG, { contentType: "image/png" });
    assert.equal(first.verified, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.syncStatus, "pending_shop_pc");
    assert.equal(first.url, `${TEST_R2_BASE}/${key}`);
    // Confirm Authorization header never leaks the secret key
    assert.ok(mock.calls.every((c) => !JSON.stringify(c.headers).includes(TEST_SECRET_KEY)));

    const second = await storage.putObject(key, TINY_PNG, { contentType: "image/png" });
    assert.equal(second.skipped, true);
    assert.equal(second.duplicate, true);

    await assert.rejects(
      storage.putObject(key, OTHER_PNG, { contentType: "image/png" }),
      (err) => err.status === 409 && /conflict/i.test(err.message),
    );

    const copied = await storage.copyObject(key, "_deleted-files/2026-12-23/BA-3615/front-deadbeef.png");
    assert.equal(copied.copied, true);
    assert.equal(mock.store.has(key), true, "original must not be hard-deleted");
    assert.equal(mock.store.has("_deleted-files/2026-12-23/BA-3615/front-deadbeef.png"), true);
  });

  it("surfaces upload failures cleanly without exposing credentials", async () => {
    const mock = createMockR2Fetch({ failNextPut: true });
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    await assert.rejects(
      storage.putObject("assets/products/BA-3615/fail.png", TINY_PNG, { contentType: "image/png" }),
      (err) => err.status === 502 && !err.message.includes(TEST_SECRET_KEY),
    );
  });
});

describe("websiteFiles storage modes (local | dual | r2) & direct upload verification", () => {
  it("supports dual and r2 modes with immutable SHA-256 keys and pending_shop_pc sync status", async () => {
    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });

    const dualImgs = await files.saveProductImages(
      "BA-3615",
      [{ originalname: "side.png", buffer: TINY_PNG, size: TINY_PNG.length }],
      { storage, mode: "dual" },
    );
    assert.equal(dualImgs[0].storage, "dual");
    assert.equal(dualImgs[0].verified, true);
    assert.equal(dualImgs[0].syncStatus, "pending_shop_pc");
    assert.match(dualImgs[0].storageKey, /^assets\/products\/BA-3615\/side-[a-f0-9]{8}\.png$/);
    assert.ok(dualImgs[0].url.startsWith(`${TEST_R2_BASE}/assets/products/BA-3615/`));
    assert.ok(existsSync(files.fileOfWebPath(dualImgs[0].canonicalUrl)));

    const r2Model = await files.saveProductModel("BA-3615", tinyGlb("{}"), { storage, mode: "r2" });
    assert.equal(r2Model.storage, "r2");
    assert.equal(r2Model.verified, true);
    assert.equal(r2Model.syncStatus, "pending_shop_pc");
    assert.match(r2Model.storageKey, /^assets\/3d-models\/BA-3615-[a-f0-9]{8}\.glb$/);
    assert.ok(r2Model.url.startsWith(`${TEST_R2_BASE}/assets/3d-models/`));
  });

  it("creates presigned direct upload targets and verifies magic bytes, size, SHA-256, and Sigma ownership", async () => {
    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    const glb = tinyGlb('{"asset":{"version":"2.0"}}');
    const sha = objStorage.sha256Hex(glb);

    const target = files.createDirectUploadTarget({
      sigmaId: "BA-3615",
      kind: "model",
      originalname: "shoe.glb",
      contentType: "model/gltf-binary",
      size: glb.length,
      sha256: sha,
    });
    assert.equal(target.method, "PUT");
    assert.match(target.key, /^assets\/3d-models\/BA-3615-[a-f0-9]{8}\.glb$/);
    assert.ok(!JSON.stringify(target).includes(TEST_SECRET_KEY));

    // Upload valid GLB into mock bucket
    await storage.putObject(target.key, glb, { contentType: "model/gltf-binary", sha256: sha });
    const verified = await files.verifyDirectUpload({
      sigmaId: "BA-3615",
      kind: "model",
      key: target.key,
      size: glb.length,
      sha256: sha,
      storage,
    });
    assert.equal(verified.verified, true);
    assert.equal(verified.safeToDeleteLocalTemp, true);
    assert.equal(verified.syncStatus, "pending_shop_pc");

    // Wrong Sigma ID ownership must be rejected
    await assert.rejects(
      files.verifyDirectUpload({ sigmaId: "8556647", kind: "model", key: target.key, size: glb.length, sha256: sha, storage }),
      /does not belong/,
    );

    // Invalid magic bytes uploaded as PNG must be rejected
    const fakeBytes = Buffer.from("not-a-real-png-file-123456");
    const fakeSha = objStorage.sha256Hex(fakeBytes);
    const fakeTarget = files.createDirectUploadTarget({
      sigmaId: "BA-3615",
      kind: "photo",
      originalname: "bad.png",
      contentType: "image/png",
      size: fakeBytes.length,
      sha256: fakeSha,
    });
    await storage.putObject(fakeTarget.key, fakeBytes, { contentType: "image/png", sha256: fakeSha });
    await assert.rejects(
      files.verifyDirectUpload({ sigmaId: "BA-3615", kind: "photo", key: fakeTarget.key, size: fakeBytes.length, sha256: fakeSha, storage }),
      /not a valid JPG, PNG, WebP or AVIF/,
    );
  });

  it("enforces exact R2 domain allowlist in isAllowedAssetPath", () => {
    assert.equal(files.isAllowedAssetPath("/assets/products/BA-3615/a.webp"), true);
    assert.equal(files.isAllowedAssetPath(`${TEST_R2_BASE}/assets/products/BA-3615/a.webp`), true);
    assert.equal(files.isAllowedAssetPath("https://foreign-cdn.example/a.webp"), false);
    assert.equal(files.isAllowedAssetPath("http://assets.adstyle-test.example/a.webp"), false);
  });
});

describe("Proxy allowlist & R2 candidate ordering", () => {
  it("accepts configured R2 origin and storefront origin, rejects foreign hosts", () => {
    assert.equal(
      proxy.safeAssetUrl(`${TEST_R2_BASE}/assets/3d-models/BA-3615.glb`),
      `${TEST_R2_BASE}/assets/3d-models/BA-3615.glb`,
    );
    assert.equal(proxy.safeAssetUrl("https://evil.example/assets/3d-models/BA-3615.glb"), null);

    const prevMode = process.env.STORAGE_MODE;
    process.env.STORAGE_MODE = "r2";
    try {
      const cands = proxy.assetCandidateUrls("/assets/products/BA-3615/front.webp");
      assert.equal(cands[0], `${TEST_R2_BASE}/assets/products/BA-3615/front.webp`);
      assert.equal(cands[1], "https://ad-style-client.vercel.app/assets/products/BA-3615/front.webp");
    } finally {
      process.env.STORAGE_MODE = prevMode;
    }
  });
});

describe("Public catalogue snapshot & Shop PC OFF stale-stock fallback", () => {
  it("sanitizes snapshots (zero Sigma IDs/cost/PII/secrets) and serves stale stock honestly when DB is unavailable", async () => {
    const snapPath = join(snapDir, "catalog-public.json");
    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    const fakeProducts = [
      {
        _id: "1",
        id: "web-abc123",
        sigmaId: "BA-3615",
        websiteCategory: "shirts",
        displayName: "Olive Shirt",
        price: 1299,
        compareAtPrice: 1599,
        priceConfirmed: true,
        images: { card: `${TEST_R2_BASE}/assets/products/BA-3615/card-12345678.webp`, gallery: [], railCutout: "", detail: "" },
        model3d: { glbUrl: `${TEST_R2_BASE}/assets/3d-models/BA-3615-12345678.glb`, kind: "tryon", validated: true },
        colors: [],
        websiteSizes: [{ size: "M" }],
      },
    ];

    const live = await catalogMod.websiteCatalog({
      loadProducts: async () => fakeProducts,
      lookup: async () => [{ id: "BA-3615", stock: 3 }],
      snapshotWriter: (c) => catalogMod.writeCatalogSnapshot(c, { path: snapPath, storage }),
    });
    assert.equal(live.stockLive, true);
    assert.equal(live.stockStale, false);
    assert.ok(live.stockAsOf);
    // Storefront gets direct R2 URLs for 24/7 media delivery
    assert.equal(live.products[0].images.card, `${TEST_R2_BASE}/assets/products/BA-3615/card-12345678.webp`);
    assert.equal(live.products[0].model3d.glbUrl, `${TEST_R2_BASE}/assets/3d-models/BA-3615-12345678.glb`);

    const rawSnap = await readFile(snapPath, "utf8");
    for (const forbidden of ["sigmaId", "OtherInfo", "adstyle_web_ro", TEST_SECRET_KEY, TEST_ACCESS_KEY]) {
      assert.ok(!rawSnap.includes(forbidden), `snapshot must not contain ${forbidden}`);
    }

    // Simulate Shop PC OFF (AD_STYLE_WEBSITE unreachable)
    const fallback = await catalogMod.websiteCatalog({
      loadProducts: async () => {
        const err = new Error("WEB_SQL_UNREACHABLE");
        err.code = "WEB_SQL_NOT_CONFIGURED";
        throw err;
      },
      snapshotReader: () => catalogMod.readCatalogSnapshot({ path: snapPath, storage }),
      useSnapshotFallback: true,
    });
    assert.equal(fallback.fromSnapshot, true);
    assert.equal(fallback.stockLive, false);
    assert.equal(fallback.stockStale, true);
    assert.equal(fallback.stockAsOf, live.stockAsOf);
    assert.equal(fallback.products[0].availability.status, "unknown");
    assert.equal(fallback.products[0].stockSource, "snapshot-stale");
    assert.equal(fallback.products[0].purchasable, false);
  });
});

describe("Migration script (dry-run default, duplicate detection, never deletes originals)", () => {
  it("reports duplicate hashes, skips matching uploads, and preserves originals", async () => {
    const src = join(testSiteDir, "migration-src");
    await mkdir(join(src, "products/BA-1"), { recursive: true });
    await mkdir(join(src, "3d-models"), { recursive: true });
    const f1 = join(src, "products/BA-1/a.png");
    const f2 = join(src, "products/BA-1/b.png");
    const m1 = join(src, "3d-models/BA-1.glb");
    await writeFile(f1, TINY_PNG);
    await writeFile(f2, TINY_PNG); // duplicate hash
    await writeFile(m1, tinyGlb());

    const dry = await migrate.runMigration({ sourceDir: src, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.summary.totalFiles, 3);
    assert.equal(dry.summary.duplicateGroups, 1);
    assert.equal(dry.summary.uploaded, 0);

    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    const firstCommit = await migrate.runMigration({ sourceDir: src, dryRun: false, storage });
    assert.equal(firstCommit.summary.uploaded, 3);
    assert.equal(firstCommit.summary.conflicts, 0);

    const secondCommit = await migrate.runMigration({ sourceDir: src, dryRun: false, storage });
    assert.equal(secondCommit.summary.uploaded, 0);
    assert.equal(secondCommit.summary.skipped, 3);

    // Originals untouched
    assert.equal(existsSync(f1), true);
    assert.equal(existsSync(f2), true);
    assert.equal(existsSync(m1), true);
  });
});

describe("Shop PC sync agent (pending_shop_pc -> synced -> conflict; temp dir only)", () => {
  it("downloads verified objects, skips matching files, and preserves local originals on conflict", async () => {
    const mock = createMockR2Fetch();
    const storage = objStorage.createObjectStorage({ fetchImpl: mock.fetchImpl });
    const key = "assets/products/BA-3615/sync-12345678.png";
    const conflictKey = "assets/products/BA-3615/conflict-12345678.png";
    await storage.putObject(key, TINY_PNG, { contentType: "image/png" });
    await storage.putObject(conflictKey, TINY_PNG, { contentType: "image/png" });

    // Dry-run marks pending_shop_pc without writing files
    const dry = await shopSync.syncOnce({ targetDir: syncDir, storage, dryRun: true });
    assert.equal(dry.summary.pending, 2);
    assert.equal(dry.manifest.entries[key].syncStatus, "pending_shop_pc");

    // Pre-create a conflicting local file (must NEVER be overwritten!)
    const conflictLocal = shopSync.safeLocalTarget(syncDir, conflictKey);
    await mkdir(join(syncDir, "assets/products/BA-3615"), { recursive: true });
    await writeFile(conflictLocal, OTHER_PNG);

    const synced = await shopSync.syncOnce({ targetDir: syncDir, storage, dryRun: false });
    assert.equal(synced.summary.downloaded, 1);
    assert.equal(synced.summary.conflicts, 1);
    assert.equal(synced.manifest.entries[key].syncStatus, "synced");
    assert.equal(synced.manifest.entries[conflictKey].syncStatus, "conflict");
    assert.deepEqual(await readFile(shopSync.safeLocalTarget(syncDir, key)), TINY_PNG);
    assert.deepEqual(await readFile(conflictLocal), OTHER_PNG, "Shop PC original must never be overwritten");
  });
});

describe("Admin R2 upload route authorization & CSRF/auth guards", () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/admin/website-products", (req, _res, next) => {
      if (req.get("x-test-role") === "viewer") {
        req.user = { role: "viewer", permissions: ["catalog:read"] };
      } else if (req.get("x-test-role") === "owner") {
        req.user = { role: "owner", permissions: ["catalog:read", "catalog:write", "catalog:delete"] };
      } else {
        return next(new HttpError(401, "Please sign in."));
      }
      return next();
    }, websiteProductsRouter);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it("blocks unauthenticated (401) and read-only (403) callers on upload-url and verify endpoints", async () => {
    const body = {
      kind: "photo",
      originalname: "a.png",
      contentType: "image/png",
      size: TINY_PNG.length,
      sha256: objStorage.sha256Hex(TINY_PNG),
    };
    const r401 = await fetch(`${base}/api/admin/website-products/files/BA-3615/upload-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(r401.status, 401);

    const r403 = await fetch(`${base}/api/admin/website-products/files/BA-3615/upload-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "viewer" },
      body: JSON.stringify(body),
    });
    assert.equal(r403.status, 403);

    // Owner in local mode fails closed with 503 (direct R2 upload disabled in local mode)
    const r503 = await fetch(`${base}/api/admin/website-products/files/BA-3615/upload-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "owner" },
      body: JSON.stringify(body),
    });
    assert.equal(r503.status, 503);

    // Same auth/permission/mode guards on /verify
    const verifyBody = { kind: "photo", key: "assets/products/BA-3615/a-12345678.png", size: TINY_PNG.length, sha256: body.sha256 };
    const v401 = await fetch(`${base}/api/admin/website-products/files/BA-3615/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(verifyBody),
    });
    assert.equal(v401.status, 401);
    const v403 = await fetch(`${base}/api/admin/website-products/files/BA-3615/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "viewer" },
      body: JSON.stringify(verifyBody),
    });
    assert.equal(v403.status, 403);
    const v503 = await fetch(`${base}/api/admin/website-products/files/BA-3615/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "owner" },
      body: JSON.stringify(verifyBody),
    });
    assert.equal(v503.status, 503);
  });
});
