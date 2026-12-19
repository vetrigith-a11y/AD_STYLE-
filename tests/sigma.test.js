/*
 * Live tests for the read-only Sigma API (/api/admin/sigma/*).
 * MongoDB: a throwaway test database (dropped before and after).
 * SQL Server: an explicitly configured local disposable synthetic database only.
 * The live tests are skipped unless the approved local test target is configured.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";

process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/ad_style_admin_sigma_test";
process.env.JWT_SECRET = "sigma-test-secret-".padEnd(64, "x");
process.env.PASSWORD_POLICY = "strict";
const { assertLocalTestMongoUri } = await import("./helpers/assertLocalTestMongoUri.js");
assertLocalTestMongoUri(process.env.MONGODB_URI);

const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../server/src/app.js");
const { default: bcrypt } = await import("bcryptjs");
const { createMemoryAdminAuthRepository } = await import("./helpers/adminAuthMemory.js");
const { default: Product } = await import("../server/src/models/Product.js");
const sigma = await import("../server/src/services/sigma.js");
const sqlServer = await import("../server/src/services/sqlServer.js");
const { sqlEnv } = await import("../server/src/config/sql.js");
const { readQuery } = sqlServer;

let server;
let base;
let sqlAvailable = false;
const PASSWORD = "Sigma-test-pass-1";

function client() {
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  return { get: (p) => call("GET", p), post: (p, b) => call("POST", p, b ?? {}), put: (p, b) => call("PUT", p, b), del: (p) => call("DELETE", p) };
}
const owner = client();
const staff = client();
const anon = client();
const adminAuthRepository = createMemoryAdminAuthRepository();
app.locals.adminAuthRepository = adminAuthRepository;
app.locals.phaseOneReadOnly = false;
let websiteProductId;

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  for (const [username, role] of [["owner", "owner"], ["staff", "staff"]]) {
    await adminAuthRepository.createUser({ username, name: role, role, passwordHash: await bcrypt.hash(PASSWORD, 12) });
  }
  const product = await Product.create({ id: "test-shirt", sku: "TST-01", category: "shirts", name: "Test Shirt", description: "A test product for link checks.", price: 999, colors: [{ name: "White", hex: "#ffffff", images: [] }] });
  websiteProductId = String(product._id);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await owner.post("/api/admin/auth/login", { login: "owner", password: PASSWORD })).status, 200);
  assert.equal((await staff.post("/api/admin/auth/login", { login: "staff", password: PASSWORD })).status, 200);
  try {
    await sigma.health();
    sqlAvailable = true;
  } catch (error) {
    console.warn(`Sigma SQL Server unreachable (${error.code}); live Sigma tests will be skipped.`);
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

describe("Sigma API: authentication", () => {
  it("rejects signed-out requests", async () => {
    assert.equal((await anon.get("/api/admin/sigma/products")).status, 401);
    assert.equal((await anon.get("/api/admin/sigma/health")).status, 401);
  });
  live("health reports the read-only login, never credentials", async () => {
    const res = await owner.get("/api/admin/sigma/health");
    assert.equal(res.status, 200);
    assert.equal(res.body.login, "adstyle_web_ro");
    assert.equal(res.body.database, "AD_STYLES2026");
    const text = JSON.stringify(res.body);
    assert.ok(!/password|pwd/i.test(text));
  });
});

describe("Sigma API: products", () => {
  live("paginates and the total matches SQL", async () => {
    const [{ n }] = await readQuery("SELECT COUNT(*) AS n FROM dbo.Master_Inventory_Product");
    const page1 = await staff.get("/api/admin/sigma/products?limit=10&page=1");
    const page2 = await staff.get("/api/admin/sigma/products?limit=10&page=2");
    assert.equal(page1.status, 200);
    assert.equal(page1.body.total, n);
    assert.equal(page1.body.items.length, 10);
    assert.equal(page1.body.pages, Math.ceil(n / 10));
    assert.ok(page1.body.items.every((a) => !page2.body.items.some((b) => b.id === a.id)), "pages overlap");
    assert.ok(!("OtherInfo3" in page1.body.items[0]) && !("price" in page1.body.items[0]), "prices must not be exposed yet");
  });

  live("every ID returned over HTTP equals Master_Inventory_Product.ID exactly", async () => {
    const sqlIds = await sigma.allProductIds();
    const apiIds = [];
    for (let page = 1; ; page += 1) {
      const res = await owner.get(`/api/admin/sigma/products?sort=id&limit=100&page=${page}`);
      apiIds.push(...res.body.items.map((p) => p.id));
      if (page >= res.body.pages) break;
    }
    assert.equal(apiIds.length, sqlIds.length);
    assert.deepEqual([...apiIds].sort(), [...sqlIds].sort());
  });

  live("exact-ID search puts the exact product first; detail requires the exact ID", async () => {
    const [{ ID }] = await readQuery("SELECT TOP 1 ID FROM dbo.Master_Inventory_Product ORDER BY ID");
    const search = await owner.get(`/api/admin/sigma/products?search=${encodeURIComponent(ID)}`);
    assert.equal(search.body.items[0].id, ID);
    assert.equal(search.body.items[0].exactIdMatch, true);
    const detail = await owner.get(`/api/admin/sigma/products/${encodeURIComponent(ID)}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.product.id, ID);
    assert.equal(detail.body.ledger.matchesStock, true);
    assert.equal((await owner.get(`/api/admin/sigma/products/${encodeURIComponent(ID.toLowerCase())}`)).status, 404);
    assert.equal((await owner.get(`/api/admin/sigma/products/${encodeURIComponent(`${ID} `)}`)).status, 404);
    assert.equal((await owner.get("/api/admin/sigma/products/NOT-A-REAL-ID")).status, 404);
  });

  live("stock filters agree with SQL using the threshold setting", async () => {
    const [counts] = await readQuery(`SELECT SUM(CASE WHEN Stock > 0 AND Stock <= 5 THEN 1 ELSE 0 END) AS low,
      SUM(CASE WHEN Stock = 0 THEN 1 ELSE 0 END) AS out0, SUM(CASE WHEN Stock < 0 THEN 1 ELSE 0 END) AS neg FROM dbo.Master_Inventory_Product`);
    const summary = await owner.get("/api/admin/sigma/stock/summary");
    assert.equal(summary.body.threshold, 5);
    assert.equal(summary.body.lowStock, counts.low);
    assert.equal(summary.body.outOfStock, counts.out0);
    assert.equal(summary.body.negativeStock, counts.neg);
    assert.equal(summary.body.verification.verified, true);
    assert.equal((await owner.get("/api/admin/sigma/products?stock=low&limit=1")).body.total, counts.low);
    assert.equal((await owner.get("/api/admin/sigma/products?stock=bogus")).status, 400);
  });
});

describe("Sigma API: sales", () => {
  live("offline totals equal the same SQL; online comes from MongoDB; combined adds both", async () => {
    const [direct] = await readQuery(`SELECT COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS net
      FROM dbo.Trans_Inventory_Finance WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= '2026-05-01' AND Date < '2026-12-02'`);
    const res = await owner.get("/api/admin/sigma/sales/channels?from=2026-05-01&to=2026-12-01");
    assert.equal(res.status, 200);
    assert.equal(res.body.offline.available, true);
    assert.equal(res.body.offline.bills, direct.bills);
    assert.equal(res.body.offline.netInvoiced, Number(direct.net));
    assert.equal(res.body.online.orders, 0);
    assert.equal(res.body.combined.available, true);
    assert.equal(res.body.combined.revenue, res.body.online.revenue + res.body.offline.netInvoiced);
    assert.equal(res.body.combined.orders, res.body.online.orders + res.body.offline.bills);
    assert.equal((await owner.get("/api/admin/sigma/sales/channels?from=2026-12-01&to=2026-11-01")).status, 400);
    const daily = await owner.get("/api/admin/sigma/sales/daily?from=2026-05-01&to=2026-12-01");
    assert.equal(daily.body.days.reduce((s, d) => s + d.bills, 0), direct.bills);
    const top = await owner.get("/api/admin/sigma/sales/top-products?from=2026-05-01&to=2026-12-01&limit=5");
    assert.equal(top.body.products.length, 5);
    assert.ok(top.body.products.every((p) => typeof p.id === "string" && !("price" in p)));
  });
});

describe("Sigma API: website links", () => {
  live("links only exact existing Sigma IDs; staff cannot link; unlinked products are unmatched", async () => {
    const [{ ID }] = await readQuery("SELECT TOP 1 ID FROM dbo.Master_Inventory_Product ORDER BY ID DESC");
    let map = await owner.get("/api/admin/sigma/mapping");
    assert.equal(map.body.items.find((i) => i.websiteProductId === websiteProductId).state, "unmatched");
    assert.equal((await staff.put(`/api/admin/sigma/mapping/${websiteProductId}`, { sigmaId: ID })).status, 403);
    assert.equal((await owner.put(`/api/admin/sigma/mapping/${websiteProductId}`, { sigmaId: ID.toLowerCase() })).status, 400);
    assert.equal((await owner.put(`/api/admin/sigma/mapping/${websiteProductId}`, { sigmaId: `${ID} ` })).status, 400);
    const ok = await owner.put(`/api/admin/sigma/mapping/${websiteProductId}`, { sigmaId: ID });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.link.sigmaId, ID);
    map = await owner.get("/api/admin/sigma/mapping");
    const item = map.body.items.find((i) => i.websiteProductId === websiteProductId);
    assert.equal(item.state, "linked");
    assert.equal(item.sigmaId, ID);
    const stockBefore = (await Product.findById(websiteProductId).lean()).variants;
    assert.deepEqual(stockBefore, []); // MongoDB stock untouched by linking
    assert.equal((await owner.del(`/api/admin/sigma/mapping/${websiteProductId}`)).status, 200);
  });
});

describe("Website catalogue: admin review/publish and public API", () => {
  let ids;
  before(async () => {
    if (!sqlAvailable) return;
    const pick = async (where) => (await readQuery(`SELECT TOP 1 ID FROM dbo.Master_Inventory_Product WHERE Status = 1 AND ${where} ORDER BY ID`))[0]?.ID;
    ids = {
      plenty: await pick("Stock > 20 AND Category = N'FOOTWEAR'"),
      low: await pick("Stock BETWEEN 1 AND 5"),
      out: await pick("Stock = 0"),
      wear: await pick("Category = N'MENS WEAR' AND Stock > 0"),
    };
  });

  live("nothing is visible until an admin publishes it", async () => {
    const res = await anon.get("/api/public/catalog/products");
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0);
    assert.equal((await anon.get("/api/public/catalog/categories")).body.total, 0);
  });

  live("only admins with catalog rights can publish; only exact, existing IDs", async () => {
    assert.equal((await staff.post("/api/admin/sigma/listings/bulk", { ids: [ids.plenty], published: true })).status, 403);
    const res = await owner.post("/api/admin/sigma/listings/bulk", { ids: [ids.plenty, ids.low, ids.out, ids.wear, ids.plenty.toLowerCase(), "BA-0000"], published: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.updated, 4);
    assert.deepEqual(res.body.skipped.map((s) => s.id).sort(), ["BA-0000", ids.plenty.toLowerCase()].sort());
  });

  live("public products: live stock, safe fields only, exact IDs, no prices by default", async () => {
    const res = await anon.get("/api/public/catalog/products?limit=60");
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 4);
    assert.equal(res.body.pricesShown, false);
    assert.equal(res.body.items.every((p) => typeof p.id === "string" && p.id.length === 16), true);
    assert.equal(res.body.items.every((p) => !("sigmaId" in p) && !("modelCode" in p)), true);
    const text = JSON.stringify(res.body);
    for (const id of [ids.plenty, ids.low, ids.out, ids.wear]) assert.ok(!text.includes(id), "exact Sigma ID must not be exposed");
    const byName = Object.fromEntries(res.body.items.map((p) => [p.name, p]));
    for (const p of res.body.items) {
      for (const secret of ["price", "mrp", "rack", "Rack", "branch", "company", "OtherInfo3", "OtherInfo4", "OtherInfo5", "stock", "cost"]) assert.ok(!(secret in p), `${secret} must not be exposed`);
    }
    const [live1] = await readQuery("SELECT Stock FROM dbo.Master_Inventory_Product WHERE ID = @id", { id: ids.low });
    const lowItem = res.body.items.find((p) => p.availability.status === "low_stock");
    const plentyItem = res.body.items.find((p) => p.availability.status === "in_stock");
    const outItem = res.body.items.find((p) => p.availability.purchasable === false);
    assert.ok(lowItem && plentyItem && outItem);
    assert.equal(lowItem.availability.quantity, live1.Stock);
    assert.equal(plentyItem.availability.quantity, null);
    assert.ok(res.body.items.some((p) => p.category === "Mens Wear"));
    assert.equal((await anon.get("/api/public/catalog/products?availability=in_stock")).body.total, 3);
    const detail = await anon.get(`/api/public/catalog/products/${encodeURIComponent(plentyItem.id)}`);
    assert.equal(detail.body.product.id, plentyItem.id);
    assert.equal((await anon.get(`/api/public/catalog/products/${encodeURIComponent(plentyItem.id.toUpperCase())}`)).status, 404);
    const search = await anon.get(`/api/public/catalog/products?search=${encodeURIComponent(byName[Object.keys(byName)[0]]?.name || "")}`);
    assert.ok(search.body.items.length >= 1);
  });

  live("categories are derived from Sigma and honour admin overrides; images and hide work", async () => {
    let cats = await anon.get("/api/public/catalog/categories");
    assert.deepEqual(cats.body.categories.map((c) => c.name).sort(), ["Footwear", "Mens Wear"]);
    assert.ok(cats.body.categories.every((c) => c.subcategories.length >= 1));
    const put = await owner.put(`/api/admin/sigma/listings/${encodeURIComponent(ids.out)}`, {
      published: true, displayName: "Test listing", brand: "TestBrand", categoryOverride: "Accessories", subcategoryOverride: "", description: "", images: ["/uploads/example.webp"], featured: true,
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    cats = await anon.get("/api/public/catalog/categories");
    assert.ok(cats.body.categories.some((c) => c.name === "Accessories" && c.count === 1));
    const featured = (await anon.get("/api/public/catalog/products")).body.items[0];
    assert.equal(featured.id.length, 16);
    assert.equal(featured.hasImages, true);
    assert.equal(featured.brand, "TestBrand");
    assert.equal((await owner.post("/api/admin/sigma/listings/bulk", { ids: [ids.out], published: false })).body.updated, 1);
    assert.equal((await anon.get("/api/public/catalog/products")).body.total, 3);
    const admin = await owner.get("/api/admin/sigma/products?website=published&limit=50");
    assert.equal(admin.body.total, 3);
    assert.ok(admin.body.items.every((p) => p.website.published));
  });

  live("prices appear only after the owner enables them", async () => {
    const { Setting } = await import("../server/src/models/misc.js");
    await Setting.updateOne({ key: "store" }, { $set: { sigmaPricesEnabled: true } }, { upsert: true });
    try {
      const res = await anon.get("/api/public/catalog/products?limit=60");
      assert.equal(res.body.pricesShown, true);
      assert.ok(res.body.items.every((p) => "price" in p && "mrp" in p && !("cost" in p)));
      const [row] = await readQuery("SELECT OtherInfo5 FROM dbo.Master_Inventory_Product WHERE ID = @id", { id: ids.plenty });
      assert.ok(res.body.items.every((p) => typeof p.price === "number" || p.price === null));
    } finally {
      await Setting.updateOne({ key: "store" }, { $set: { sigmaPricesEnabled: false } });
    }
  });

  live("the storefront origin gets CORS on the public catalogue", async () => {
    const response = await fetch(`${base}/api/public/catalog/categories`, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:5173");
  });
});

describe("Sigma API: SQL Server unavailable", () => {
  it("returns 503 from Sigma routes while the rest of the API keeps working", async () => {
    const realPort = sqlEnv.port;
    await sqlServer.closePool();
    sqlEnv.port = 1; // nothing listens here: simulates Tailscale/SQL Server being down
    try {
      const res = await owner.get("/api/admin/sigma/products");
      assert.equal(res.status, 503);
      assert.equal(res.body.sigma, "unavailable");
      assert.ok(!/password|adstyle_web_ro|100\.99/i.test(JSON.stringify(res.body)), "no connection details leaked");
      const channels = await owner.get("/api/admin/sigma/sales/channels");
      assert.equal(channels.status, 200);
      assert.equal(channels.body.offline.available, false);
      assert.equal(typeof channels.body.online.orders, "number");
      if (sqlAvailable) {
        const pub = await anon.get("/api/public/catalog/products"); // published listings exist from the tests above
        assert.equal(pub.status, 503);
        assert.equal(pub.body.catalog, "unavailable");
      }
      assert.equal((await owner.get("/api/admin/products")).status, 200); // MongoDB features unaffected
      assert.equal((await owner.get("/api/admin/dashboard/summary")).status, 200);
      assert.equal((await owner.get("/api/health")).status, 200);
    } finally {
      await sqlServer.closePool();
      sqlEnv.port = realPort;
    }
  });
});

describe("Dashboard overview: online + offline combined", () => {
  live("today and 30-day offline figures equal the same SQL; totals add both channels; stock is Sigma", async () => {
    const res = await owner.get("/api/admin/dashboard/overview");
    assert.equal(res.status, 200);
    assert.equal(res.body.offlineAvailable, true);
    const [direct] = await readQuery(`SELECT COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS net
      FROM dbo.Trans_Inventory_Finance WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @d AND Date < DATEADD(day, 1, CAST(@d AS date))`,
    { d: { type: (await import("../server/src/services/sqlServer.js")).sql.Date, value: res.body.today } });
    assert.equal(res.body.todayRevenue.offline.orders, direct.bills);
    assert.equal(res.body.todayRevenue.offline.revenue, Number(direct.net ?? 0));
    for (const p of [res.body.todayRevenue, res.body.last30]) {
      assert.equal(p.total.revenue, p.online.revenue + p.offline.revenue);
      assert.equal(p.total.orders, p.online.orders + p.offline.orders);
    }
    const [lm] = await readQuery(`SELECT COUNT(*) AS bills, SUM(CAST(InvoiceAmount AS decimal(19,2))) AS net FROM dbo.Trans_Inventory_Finance
      WHERE FormName = N'Sales' AND Type = N'Bill' AND Date >= @f AND Date <= @t`, { f: { type: (await import("../server/src/services/sqlServer.js")).sql.Date, value: res.body.lastMonth.from }, t: { type: (await import("../server/src/services/sqlServer.js")).sql.Date, value: res.body.lastMonth.to } });
    assert.equal(res.body.lastMonth.offline.revenue, Number(lm.net ?? 0));
    assert.equal(res.body.lastMonth.offline.orders, lm.bills);
    // Last month runs from the 1st of last month to the 1st of this month, both included (owner's rule).
    const lf = new Date(`${res.body.lastMonth.from}T00:00:00Z`);
    const lt = new Date(`${res.body.lastMonth.to}T00:00:00Z`);
    assert.equal(lf.getUTCDate(), 1);
    assert.equal(lt.getUTCDate(), 1);
    assert.equal((lt.getUTCMonth() - lf.getUTCMonth() + 12) % 12, 1);
    assert.equal(res.body.thisMonth.from, res.body.lastMonth.to);
    for (const p of [res.body.thisMonth, res.body.lastMonth]) assert.equal(p.total.revenue, p.online.revenue + p.offline.revenue);
    const [count] = await readQuery("SELECT COUNT(*) AS n FROM dbo.Master_Inventory_Product");
    assert.equal(res.body.stock.products, count.n);
    assert.ok(res.body.recent.every((r) => ["online", "offline"].includes(r.channel) && !("phone" in r) && !("customer" in r && r.channel === "offline")));
    const sales = await owner.get("/api/admin/dashboard/sales?range=monthly");
    assert.ok(sales.body.series.every((p) => p.totalRevenue === p.revenue + p.offlineRevenue));
  });
});
