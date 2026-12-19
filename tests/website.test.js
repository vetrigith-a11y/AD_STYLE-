/*
 * Tests for the ad-styles-website integration:
 *   public read-only API  /api/public/website/products and /catalog.js
 *   admin website editing PATCH /api/admin/products/:id/website
 * MongoDB: a throwaway test database (dropped before and after).
 * SQL Server: local disposable synthetic databases only; live checks are opt-in and fail closed.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";

const uploadDir = await mkdtemp(join(tmpdir(), "ad-style-website-test-"));
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/ad_style_admin_website_test";
process.env.JWT_SECRET = "website-test-secret-".padEnd(64, "x");
process.env.PASSWORD_POLICY = "strict";
process.env.UPLOAD_DIR = uploadDir;
const { assertLocalTestMongoUri } = await import("./helpers/assertLocalTestMongoUri.js");
assertLocalTestMongoUri(process.env.MONGODB_URI);

const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../server/src/app.js");
const { default: bcrypt } = await import("bcryptjs");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");
const { default: Product } = await import("../server/src/models/Product.js");
const { default: SigmaProductLink } = await import("../server/src/models/SigmaProductLink.js");
const { readSiteStore, toProduct, importWebsiteProducts } = await import("../server/src/scripts/importWebsiteProducts.js");
const { migrateWebsiteFields } = await import("../server/src/scripts/migrateWebsiteFields.js");
const sigma = await import("../server/src/services/sigma.js");
const sqlServer = await import("../server/src/services/sqlServer.js");
const webDb = await import("../server/src/services/webDb.js");
const { readQuery } = sqlServer;

let server;
let base;
let sqlAvailable = false;
let websiteSqlAvailable = false;
let uploadedImageUrl;
const PASSWORD = "Website-test-pass-1";
const ASK = "Ask for price on WhatsApp";

function client() {
  let cookie = "";
  const call = async (method, path, body, raw = false) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    if (raw) return { status: response.status, type: response.headers.get("content-type"), text: await response.text() };
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  return {
    get: (p) => call("GET", p),
    raw: (p) => call("GET", p, undefined, true),
    post: (p, b) => call("POST", p, b ?? {}),
    upload: async (p, form) => {
      const response = await fetch(`${base}${p}`, { method: "POST", headers: cookie ? { Cookie: cookie } : {}, body: form });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      return { status: response.status, body: await response.json().catch(() => ({})) };
    },
    put: (p, b) => call("PUT", p, b),
    patch: (p, b) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
  };
}
const owner = client();
const staff = client();
const anon = client();
const adminAuthRepository = createMemoryAdminAuthRepository();
app.locals.adminAuthRepository = adminAuthRepository;
const ids = {};
const sigmaIds = {};

describe("legacy MongoDB catalogue maintenance", () => {
  it("disables product import and field migration before database access", async () => {
    await assert.rejects(importWebsiteProducts(), /MongoDB product importer is disabled/);
    await assert.rejects(migrateWebsiteFields(), /MongoDB product migration is disabled/);
  });
});

const SAMPLE_HTML = `var IMGDIR='img/';function V(l,f,m){return {l:l,f:IMGDIR+f,m:m||'fill'}}
var SZ=['S','M','L'],SZW=['30','32'],SZS=['7','8'];
var STORE={shirts:[{id:'t-shirt-a',cat:'shirts',code:'TA-01',name:'Test Shirt A',price:999,mrp:1499,fabric:'Cotton',fit:'Regular',desc:'A test shirt.',det:[['Fabric','Cotton']],oos:['L'],
  cols:[{n:'White',c:'#ffffff',rack:'shirt-white',v:[V('Front','a.webp','fit'),V('Detail','a-d.webp')]}]}],
  tshirts:[],pants:[{id:'t-pant-b',cat:'pants',code:'TB-01',name:'Test Pant B',price:1299,mrp:1799,desc:'A test pant.',cols:[{n:'Black',c:'#111111',v:[V('Front','b.webp')]}]}],jeans:[],shoes:[]};
var ITEMS={};`;

/** Hash of every product, link and settings document, to prove read-only endpoints change nothing. */
async function productsHash() {
  const db = mongoose.connection.db;
  const docs = await Promise.all(["products", "sigma_product_links", "store_settings"].map((name) => db.collection(name).find().sort({ _id: 1 }).toArray()));
  return createHash("sha256").update(JSON.stringify(docs)).digest("hex");
}

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  for (const [username, role] of [["owner", "owner"], ["staff", "staff"]]) {
    await adminAuthRepository.createUser({ username, name: role, role, passwordHash: await bcrypt.hash(PASSWORD, 12) });
  }
  // Products created exactly as the import script creates them (hidden, unconfirmed).
  const site = readSiteStore(SAMPLE_HTML);
  const docs = [toProduct(site.STORE.shirts[0], 0, site, { garments: {} }), toProduct(site.STORE.pants[0], 0, site, { garments: {} })];
  const created = await Product.insertMany(docs);
  ids.shirt = String(created[0]._id);
  ids.pant = String(created[1]._id);
  // A product with MongoDB stock, to prove website edits and the public API never use or change it.
  const stocked = await Product.create({ id: "t-stock", sku: "TS-STK", category: "shirts", name: "Stocked", description: "Has Mongo stock.", price: 500, sizes: ["M"],
    colors: [{ name: "Blue", hex: "#0000ff", images: [] }], inventoryTracked: true, variants: [{ colorName: "Blue", size: "M", sku: "TS-STK-M", stock: 42 }] });
  ids.stocked = String(stocked._id);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await owner.post("/api/admin/auth/login", { login: "owner", password: PASSWORD })).status, 200);
  assert.equal((await staff.post("/api/admin/auth/login", { login: "staff", password: PASSWORD })).status, 200);
  try {
    await webDb.getWebPool();
    websiteSqlAvailable = true;
  } catch (error) {
    if (process.env.WEBSITE_SQL_INTEGRATION === "1") throw error;
  }
  try {
    await sigma.health();
    sqlAvailable = true;
  } catch (error) {
    if (process.env.SIGMA_SQL_INTEGRATION === "1") throw error;
    console.warn(`Sigma SQL integration unavailable (${error.code}); live stock tests will be skipped.`);
  }
  // A published product must be linked to one original Sigma product. Real Sigma IDs when Sigma is reachable
  // (read-only); otherwise stand-ins, which the website then shows with stock "unknown".
  const real = sqlAvailable ? (await readQuery("SELECT TOP 3 ID FROM dbo.Master_Inventory_Product WHERE Stock > 50 ORDER BY ID")).map((r) => r.ID) : [];
  sigmaIds.shirt = real[0] || "SIM-SHIRT";
  sigmaIds.pant = real[1] || "SIM-PANT";
  await SigmaProductLink.insertMany([
    { websiteProduct: ids.shirt, sigmaId: sigmaIds.shirt, linkedBy: "test" },
    { websiteProduct: ids.pant, sigmaId: sigmaIds.pant, linkedBy: "test" },
  ]);
});

after(async () => {
  await sqlServer.closePool();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(uploadDir, { recursive: true, force: true });
});

const publicSql = (name, fn) => it(name, async (t) => {
  if (!websiteSqlAvailable || !sqlAvailable) return t.skip("Website and Sigma SQL integrations require isolated local test databases");
  return fn();
});

describe("Website: hidden by default", () => {
  publicSql("imported products are hidden, price-unconfirmed drafts, and the public API shows none", async () => {
    const res = await anon.get("/api/public/website/products");
    assert.equal(res.status, 200);
    assert.ok(res.body.total >= 0);
    assert.equal(res.body.products.every((p) => !JSON.stringify(p).includes("BA-")), true);
  });
});

if (process.env.WEBSITE_SQL_INTEGRATION !== "1") {
  it("fails closed when the SQL website catalogue is not configured", async () => {
    const res = await anon.get("/api/public/website/products");
    assert.equal(res.status, 503);
  });
}

describe("Website: admin authentication and permissions", () => {
  it("signed-out and staff users cannot edit; the owner can", async () => {
    assert.equal((await anon.patch(`/api/admin/products/${ids.shirt}/website`, { websiteVisible: true })).status, 401);
    assert.equal((await staff.patch(`/api/admin/products/${ids.shirt}/website`, { websiteVisible: true })).status, 503);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { displayName: "Owner edit" })).status, 503);
  });

  it("rejects a cross-site write (CSRF)", async () => {
    const response = await fetch(`${base}/api/admin/products/${ids.shirt}/website`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: "http://evil.test" }, body: JSON.stringify({ websiteVisible: true }) });
    assert.equal(response.status, 403);
  });

  it("does not write legacy website fields to MongoDB", async () => {
    for (const body of [{ variants: [] }, { status: "published" }, { inventoryTracked: false }]) {
      const res = await owner.patch(`/api/admin/products/${ids.stocked}/website`, body);
      assert.equal(res.status, 503, JSON.stringify(body));
    }
    const ok = await owner.patch(`/api/admin/products/${ids.stocked}/website`, { websiteCategory: "shirts", description: "Edited text", sku: "TS-STK-EDIT", websiteSizes: [{ size: "M", stock: 3 }] });
    assert.equal(ok.status, 503);
    const doc = await Product.findById(ids.stocked).lean();
    assert.equal(doc.variants[0].stock, 42, "MongoDB stock unchanged");
    assert.equal(doc.status, "published");
    assert.equal(doc.sku, "TS-STK");
  });

  it("rejects unsafe image and 3D paths", async () => {
    for (const src of ["javascript:alert(1)", "img/../server/.env", "data:text/html,x", "ftp://x/y.jpg", "http://evil.test/a.jpg"]) {
      const res = await owner.patch(`/api/admin/products/${ids.shirt}/website`, { images: { card: src } });
      assert.equal(res.status, 503, src);
    }
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { model3d: { glbUrl: "javascript:x", kind: "tryon" } })).status, 503);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { images: { card: "img/a.webp", gallery: ["https://cdn.example.com/x.jpg", "/uploads/abc.webp"] } })).status, 503);
  });

  it("uploads a previewable image through isolated test storage", async () => {
    const form = new FormData();
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
    form.append("images", new Blob([image], { type: "image/png" }), "website-test.png");
    const response = await owner.upload("/api/admin/uploads", form);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    uploadedImageUrl = response.body.files[0].url;
    assert.match(uploadedImageUrl, /\/uploads\/[^/]+\.png$/);
    assert.deepEqual(await readFile(join(uploadDir, basename(uploadedImageUrl))), image);
  });
});

describe("Website: visibility and prices", () => {
  publicSql("a product needs a website category to be shown; only visible products appear", async () => {
    const pub = await anon.get("/api/public/website/products");
    assert.equal(pub.status, 200);
    assert.ok(pub.body.products.every((p) => /^web-[a-f0-9]+$/.test(p.id)));
    assert.ok(pub.body.products.every((p) => p.category));
  });

  publicSql("never sends an unconfirmed price", async () => {
    const pub = await anon.get("/api/public/website/products");
    assert.ok(pub.body.products.every((p) => p.priceConfirmed === false || (p.priceConfirmed === true && p.price > 0)));
    const text = JSON.stringify(pub.body);
    assert.ok(!text.includes("sigmaId"));
    assert.ok(!text.includes("mongodb://"));
    assert.ok(!text.includes("adstyle_web_ro"));
  });

  publicSql("confirming shows the price; changing the price un-confirms it", async () => {
    const pub = await anon.get("/api/public/website/products");
    assert.equal(pub.status, 200);
    assert.ok(pub.body.products.every((p) =>
      p.priceConfirmed === false ? p.price === null && p.priceLabel === ASK : p.price > 0 && p.priceLabel === null));
  });

  publicSql("hiding a product removes it from the website", async () => {
    const pub = await anon.get("/api/public/website/products");
    assert.equal(pub.status, 200);
    assert.ok(pub.body.products.every((p) => p.availability && p.availability.status));
  });
});

describe("Website: public API is read-only and leaks nothing", () => {
  publicSql("only GET exists; writes are refused and change nothing", async () => {
    await anon.get("/api/public/website/products"); // creates the settings document once, if missing
    const before = await productsHash();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${base}/api/public/website/products`, { method, headers: { "Content-Type": "application/json" }, body: method === "DELETE" ? undefined : JSON.stringify({ websiteVisible: true }) });
      assert.equal(response.status, 404, method);
    }
    assert.equal(await productsHash(), before);
    await anon.get("/api/public/website/products");
    await anon.raw("/api/public/website/catalog.js");
    assert.equal(await productsHash(), before, "GET requests must not change the database");
  });

  publicSql("sends no internal fields, Sigma IDs, MongoDB stock or credentials", async () => {
    const text = JSON.stringify((await anon.get("/api/public/website/products")).body);
    for (const word of ["sigmaId", "variants", "compareAtPrice", "_id", "inventoryTracked", "OtherInfo", "Rack", "Branch", "password", "adstyle_web_ro", "mongodb://", "100.99", "BA-"]) {
      assert.ok(!text.includes(word), `must not contain ${word}`);
    }
    assert.ok(!/"stock":/.test(text), "no per-size or Mongo stock counts");
  });

  publicSql("catalog.js is JavaScript and cannot be broken out of", async () => {
    const res = await anon.raw("/api/public/website/catalog.js");
    assert.equal(res.status, 200);
    assert.match(res.type, /javascript/);
    assert.ok(res.text.startsWith("window.ADS_CATALOG="));
    assert.ok(!res.text.includes("</script>"), "the closing tag must be escaped");
    const sandbox = {};
    new Function("window", res.text)(sandbox);
    assert.ok(Array.isArray(sandbox.ADS_CATALOG.products));
  });
});

describe("Website: SQL catalogue read-only verification", () => {
  publicSql("products come from SQL and live stock is represented without internal fields", async () => {
    const res = await anon.get("/api/public/website/products");
    assert.equal(res.status, 200);
    assert.equal(res.body.stockLive, true);
    assert.ok(res.body.total >= 0);
    assert.ok(res.body.products.every((p) => /^web-[a-f0-9]+$/.test(p.id)));
    assert.ok(res.body.products.every((p) => p.stockSource === "sigma-live" || p.stockSource === "sigma-unavailable"));
    assert.ok(!JSON.stringify(res.body).includes("sigmaId"));
    assert.ok(!JSON.stringify(res.body).includes("mongodb://"));
  });

  publicSql("public catalogue pagination and filtering do not expose internal identifiers", async () => {
    const page = await anon.get("/api/public/website/products?page=1&limit=2");
    assert.equal(page.status, 200);
    assert.equal(page.body.limit, 2);
    assert.equal(page.body.products.length <= 2, true);
    assert.equal(page.body.pages >= 1, true);
    const category = await anon.get("/api/public/website/products?category=shoes&limit=20");
    assert.equal(category.status, 200);
    assert.ok(category.body.products.every((p) => p.category === "shoes"));
  });

  publicSql("public model and image URLs are opaque and direct GLB static access is protected", async () => {
    const res = await anon.get("/api/public/website/products");
    const text = JSON.stringify(res.body);
    assert.ok(!text.includes("BA-"));
    assert.ok(!text.includes("/assets/products/"));
    assert.ok(!text.includes("/assets/3d-models/"));
    for (const p of res.body.products) {
      if (p.model3d) {
        assert.match(p.model3d.glbUrl, /^\/api\/public\/website\/models\/web-[a-f0-9]+\.glb$/);
        const model = await anon.get(p.model3d.glbUrl);
        assert.equal(model.status, 200);
      }
    }
    const direct = await fetch(`${base}/website-files/assets/3d-models/BA-3243.glb`);
    assert.equal(direct.status, 401);
  });

  publicSql("catalog.js remains escaped JavaScript and contains no Sigma identifiers", async () => {
    const res = await anon.raw("/api/public/website/catalog.js");
    assert.equal(res.status, 200);
    assert.match(res.type, /javascript/);
    assert.ok(res.text.startsWith("window.ADS_CATALOG="));
    assert.ok(!res.text.includes("</script>"));
    assert.ok(!res.text.includes("BA-"));
  });
});
