/*
 * Tests for the ad-styles-website integration:
 *   public read-only API  /api/public/website/products and /catalog.js
 *   admin website editing PATCH /api/admin/products/:id/website
 * MongoDB: a throwaway test database (dropped before and after).
 * SQL Server: the REAL Sigma database, read-only, for live stock checks (skipped if unreachable, never faked).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";

process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/ad_style_admin_website_test";
process.env.JWT_SECRET = "website-test-secret-".padEnd(64, "x");
process.env.PASSWORD_POLICY = "strict";

const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../server/src/app.js");
const { default: AdminUser } = await import("../server/src/models/AdminUser.js");
const { default: Product } = await import("../server/src/models/Product.js");
const { readSiteStore, toProduct } = await import("../server/src/scripts/importWebsiteProducts.js");
const sigma = await import("../server/src/services/sigma.js");
const { websiteCatalog } = await import("../server/src/services/websiteCatalog.js");
const sqlServer = await import("../server/src/services/sqlServer.js");
const { sqlEnv } = await import("../server/src/config/sql.js");
const { readQuery } = sqlServer;

let server;
let base;
let sqlAvailable = false;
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
    put: (p, b) => call("PUT", p, b),
    patch: (p, b) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
  };
}
const owner = client();
const staff = client();
const anon = client();
const ids = {};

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
    const user = new AdminUser({ username, name: role, role });
    await user.setPassword(PASSWORD);
    await user.save();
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
    await sigma.health();
    sqlAvailable = true;
  } catch (error) {
    console.warn(`Sigma SQL Server unreachable (${error.code}); live stock tests will be skipped.`);
  }
});

after(async () => {
  await sqlServer.closePool();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (server) await new Promise((resolve) => server.close(resolve));
});

const live = (name, fn) => it(name, async (t) => {
  if (!sqlAvailable) return t.skip("Sigma SQL Server unreachable");
  return fn();
});

describe("Website: hidden by default", () => {
  it("imported products are hidden, price-unconfirmed drafts, and the public API shows none", async () => {
    const docs = await Product.find({ _id: { $in: [ids.shirt, ids.pant] } }).lean();
    assert.ok(docs.every((d) => d.websiteVisible === false && d.priceConfirmed === false && d.status === "draft"));
    assert.deepEqual(docs.map((d) => d.unavailableSizes), [[], []], "sample sold-out sizes are not imported as stock");
    const res = await anon.get("/api/public/website/products");
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0);
    assert.deepEqual(res.body.products, []);
  });
});

describe("Website: admin authentication and permissions", () => {
  it("signed-out and staff users cannot edit; the owner can", async () => {
    assert.equal((await anon.patch(`/api/admin/products/${ids.shirt}/website`, { websiteVisible: true })).status, 401);
    assert.equal((await staff.patch(`/api/admin/products/${ids.shirt}/website`, { websiteVisible: true })).status, 403);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { displayName: "Owner edit" })).status, 200);
  });

  it("rejects a cross-site write (CSRF)", async () => {
    const response = await fetch(`${base}/api/admin/products/${ids.shirt}/website`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: "http://evil.test" }, body: JSON.stringify({ websiteVisible: true }) });
    assert.equal(response.status, 403);
  });

  it("accepts only website fields: stock, status and SKU cannot be changed here", async () => {
    for (const body of [{ variants: [] }, { status: "published" }, { sku: "HACK" }, { inventoryTracked: false }]) {
      const res = await owner.patch(`/api/admin/products/${ids.stocked}/website`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    const ok = await owner.patch(`/api/admin/products/${ids.stocked}/website`, { websiteCategory: "shirts", description: "Edited text", websiteSizes: [{ size: "M", stock: 3 }] });
    assert.equal(ok.status, 200);
    const doc = await Product.findById(ids.stocked).lean();
    assert.equal(doc.variants[0].stock, 42, "MongoDB stock unchanged");
    assert.equal(doc.status, "published");
    assert.equal(doc.sku, "TS-STK");
  });

  it("rejects unsafe image and 3D paths", async () => {
    for (const src of ["javascript:alert(1)", "img/../server/.env", "data:text/html,x", "ftp://x/y.jpg", "http://evil.test/a.jpg"]) {
      const res = await owner.patch(`/api/admin/products/${ids.shirt}/website`, { images: { card: src } });
      assert.equal(res.status, 400, src);
    }
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { model3d: { glbUrl: "javascript:x", kind: "tryon" } })).status, 400);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { images: { card: "img/a.webp", gallery: ["https://cdn.example.com/x.jpg", "/uploads/abc.webp"] } })).status, 200);
  });
});

describe("Website: visibility and prices", () => {
  it("a product needs a website category to be shown; only visible products appear", async () => {
    const noCat = await Product.create({ id: "t-nocat", sku: "TN-01", category: "x", name: "No category", description: "x", price: 100 });
    const res = await owner.patch(`/api/admin/products/${noCat._id}/website`, { websiteVisible: true });
    assert.equal(res.status, 400);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { websiteVisible: true })).status, 200);
    const pub = await anon.get("/api/public/website/products");
    assert.deepEqual(pub.body.products.map((p) => p.id), ["t-shirt-a"]);
  });

  it("never sends an unconfirmed price", async () => {
    const pub = await anon.get("/api/public/website/products");
    const p = pub.body.products[0];
    assert.equal(p.priceConfirmed, false);
    assert.equal(p.price, null);
    assert.equal(p.mrp, null);
    assert.equal(p.priceLabel, ASK);
    assert.equal(p.purchasable, false);
    const text = JSON.stringify(pub.body);
    assert.ok(!text.includes("999") && !text.includes("1499"), "the sample price must not appear anywhere");
  });

  it("confirming shows the price; changing the price un-confirms it", async () => {
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { priceConfirmed: true, price: 1099, mrp: 1599 })).status, 200);
    let p = (await anon.get("/api/public/website/products")).body.products[0];
    assert.equal(p.price, 1099);
    assert.equal(p.mrp, 1599);
    assert.equal(p.priceLabel, null);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { price: 1199 })).status, 200);
    p = (await anon.get("/api/public/website/products")).body.products[0];
    assert.equal(p.price, null, "a changed price must be confirmed again");
    assert.equal((await Product.findById(ids.shirt).lean()).priceConfirmed, false);
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { mrp: 900, price: 1000 })).status, 400, "MRP below price is rejected");
    assert.equal((await owner.patch(`/api/admin/products/${ids.shirt}/website`, { priceConfirmed: true })).status, 200);
  });

  it("hiding a product removes it from the website", async () => {
    await owner.patch(`/api/admin/products/${ids.pant}/website`, { websiteVisible: true });
    assert.equal((await anon.get("/api/public/website/products")).body.total, 2);
    await owner.patch(`/api/admin/products/${ids.pant}/website`, { websiteVisible: false });
    assert.deepEqual((await anon.get("/api/public/website/products")).body.products.map((p) => p.id), ["t-shirt-a"]);
  });
});

describe("Website: public API is read-only and leaks nothing", () => {
  it("only GET exists; writes are refused and change nothing", async () => {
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

  it("sends no internal fields, Sigma IDs, MongoDB stock or credentials", async () => {
    const text = JSON.stringify((await anon.get("/api/public/website/products")).body);
    for (const word of ["sigmaId", "variants", "compareAtPrice", "_id", "inventoryTracked", "OtherInfo", "Rack", "Branch", "password", "adstyle_web_ro", "mongodb://", "100.99", "BA-"]) {
      assert.ok(!text.includes(word), `must not contain ${word}`);
    }
    assert.ok(!/"stock":/.test(text), "no per-size or Mongo stock counts");
  });

  it("catalog.js is JavaScript and cannot be broken out of", async () => {
    await owner.patch(`/api/admin/products/${ids.shirt}/website`, { description: "Bad </script><script>alert(1)</script> text" });
    const res = await anon.raw("/api/public/website/catalog.js");
    assert.equal(res.status, 200);
    assert.match(res.type, /javascript/);
    assert.ok(res.text.startsWith("window.ADS_CATALOG="));
    assert.ok(!res.text.includes("</script>"), "the closing tag must be escaped");
    const sandbox = {};
    new Function("window", res.text)(sandbox);
    assert.equal(sandbox.ADS_CATALOG.products[0].description, "Bad </script><script>alert(1)</script> text");
  });
});

describe("Website: stock comes only from Sigma", () => {
  it("without a Sigma link, stock is unknown and the product cannot be bought (Mongo stock is not used)", async () => {
    await owner.patch(`/api/admin/products/${ids.stocked}/website`, { websiteVisible: true, priceConfirmed: true });
    const p = (await anon.get("/api/public/website/products")).body.products.find((x) => x.id === "t-stock");
    assert.equal(p.availability.status, "unknown");
    assert.equal(p.stockSource, "not-linked");
    assert.equal(p.purchasable, false, "MongoDB stock (42) must not make it purchasable");
  });

  live("a linked product shows live Sigma stock; several designs may share one Sigma lot", async () => {
    const [plenty] = await readQuery("SELECT TOP 1 ID, Stock FROM dbo.Master_Inventory_Product WHERE Status = 1 AND Stock > 50 ORDER BY ID");
    const [low] = await readQuery("SELECT TOP 1 ID, Stock FROM dbo.Master_Inventory_Product WHERE Status = 1 AND Stock BETWEEN 1 AND 5 ORDER BY ID");
    assert.equal((await owner.put(`/api/admin/sigma/mapping/${ids.shirt}`, { sigmaId: plenty.ID })).status, 200);
    const shared = await owner.put(`/api/admin/sigma/mapping/${ids.stocked}`, { sigmaId: plenty.ID });
    assert.equal(shared.status, 200, "a Sigma lot can back several website products");
    assert.equal(shared.body.link.sharedWith, 1);
    let list = (await anon.get("/api/public/website/products")).body.products;
    for (const id of ["t-shirt-a", "t-stock"]) {
      const p = list.find((x) => x.id === id);
      assert.equal(p.stockSource, "sigma-live");
      assert.equal(p.availability.status, "in_stock");
      assert.equal(p.availability.quantity, null, "exact counts above the low-stock level are not disclosed");
    }
    assert.equal(list.find((x) => x.id === "t-shirt-a").purchasable, true);
    assert.ok(!JSON.stringify(list).includes(plenty.ID), "the Sigma ID itself is never sent to the website");

    assert.equal((await owner.put(`/api/admin/sigma/mapping/${ids.stocked}`, { sigmaId: low.ID })).status, 200);
    list = (await anon.get("/api/public/website/products")).body.products;
    const lowItem = list.find((x) => x.id === "t-stock");
    assert.equal(lowItem.availability.status, "low_stock");
    assert.equal(lowItem.availability.quantity, low.Stock);
    assert.equal(lowItem.availability.label, `Only ${low.Stock} left`);
    assert.equal((await Product.findById(ids.stocked).lean()).variants[0].stock, 42, "MongoDB stock untouched");
  });

  live("an ID that does not match Sigma exactly is refused", async () => {
    const [row] = await readQuery("SELECT TOP 1 ID FROM dbo.Master_Inventory_Product ORDER BY ID");
    for (const wrong of [row.ID.toLowerCase(), ` ${row.ID}`, `${row.ID}X`]) {
      assert.equal((await owner.put(`/api/admin/sigma/mapping/${ids.pant}`, { sigmaId: wrong })).status, 400, wrong);
    }
  });

  it("if Sigma is unreachable the website still loads, with stock shown as unknown", async () => {
    // Make sure at least one visible product is linked, so Sigma is actually queried.
    await mongoose.connection.db.collection("sigma_product_links").updateOne(
      { websiteProduct: new mongoose.Types.ObjectId(ids.shirt) },
      { $setOnInsert: { sigmaId: "BA-3220", linkedBy: "test", createdAt: new Date(), updatedAt: new Date() } },
      { upsert: true },
    );
    const realPort = sqlEnv.port;
    await sqlServer.closePool();
    sqlEnv.port = 1;
    try {
      const res = await anon.get("/api/public/website/products");
      assert.equal(res.status, 200);
      assert.equal(res.body.stockLive, false);
      for (const p of res.body.products) {
        assert.equal(p.availability.status, "unknown");
        assert.equal(p.purchasable, false);
      }
      assert.ok(!/100\.99|adstyle_web_ro|password/i.test(JSON.stringify(res.body)));
    } finally {
      await sqlServer.closePool();
      sqlEnv.port = realPort;
    }
  });
});

describe("Website: inactive Sigma products (simulated, Sigma is not changed)", () => {
  it("a product linked to an inactive Sigma product is not shown; active ones are", async () => {
    const db = mongoose.connection.db.collection("sigma_product_links");
    await db.updateOne({ websiteProduct: new mongoose.Types.ObjectId(ids.shirt) }, { $set: { sigmaId: "SIM-ACTIVE", linkedBy: "test" } }, { upsert: true });
    await db.updateOne({ websiteProduct: new mongoose.Types.ObjectId(ids.stocked) }, { $set: { sigmaId: "SIM-INACTIVE", linkedBy: "test" } }, { upsert: true });
    const asked = [];
    const fakeSigma = async (idsAsked) => {
      asked.push(...idsAsked);
      return [
        { id: "SIM-ACTIVE", name: "Sim", shortName: "", stock: 12, status: true },
        { id: "SIM-INACTIVE", name: "Sim off", shortName: "", stock: 30, status: false },
      ].filter((r) => idsAsked.includes(r.id));
    };
    const result = await websiteCatalog({ lookup: fakeSigma });
    assert.deepEqual([...new Set(asked)].sort(), ["SIM-ACTIVE", "SIM-INACTIVE"]);
    const shown = result.products.map((p) => p.id);
    assert.ok(shown.includes("t-shirt-a"), "active Sigma product is shown");
    assert.ok(!shown.includes("t-stock"), "inactive Sigma product must not be shown");
    assert.equal(result.products.find((p) => p.id === "t-shirt-a").availability.status, "in_stock");
    // An ID Sigma no longer has: shown, but stock unknown and not purchasable.
    const gone = await websiteCatalog({ lookup: async () => [] });
    const shirt = gone.products.find((p) => p.id === "t-shirt-a");
    assert.equal(shirt.availability.status, "unknown");
    assert.equal(shirt.purchasable, false);
  });
});
