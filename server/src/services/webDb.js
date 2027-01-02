import { createHash } from "node:crypto";
import sql from "mssql";
import { webSqlConfigured, webSqlConnectionConfig, webSqlEnv } from "../config/webSql.js";
import { badRequest, conflict, HttpError, notFound } from "../utils/http.js";
import { assertTestSqlIdentity, isTestRuntime } from "../utils/testSqlIdentity.js";
import { createManagedSqlPool, safeRollback } from "./sqlPoolLifecycle.js";
import { tailscaleStatus } from "./tailscaleStatus.js";

/*
 * Website products in SQL Server: database AD_STYLE_WEBSITE (login adstyle_website_app).
 *
 *  - The only store for ad-styles-website products (replaces the MongoDB website fields for new work).
 *  - Every product is tied to exactly one original Sigma product (SigmaProductId = Master_Inventory_Product.ID).
 *    Stock is NEVER stored here: it is read live from Sigma (read-only) whenever it is shown.
 *  - Photos and 3D files are files in the website folder; only their paths are stored here.
 *  - Every create / update / delete also appends a row to ProductChangeLog (the app cannot edit or delete that log).
 *  - All statements are parameterised. Child rows (colours, photos, sizes, details) are replaced as a set inside the
 *    same transaction as the product row, so a product is never left half-saved.
 */

export const WEBSITE_CATEGORIES = ["shirts", "tshirts", "trousers", "jeans", "shoes"];

const webPoolManager = createManagedSqlPool({
  name: "Website",
  createPool: () => new sql.ConnectionPool(webSqlConnectionConfig()),
  onConnect: (connected) => assertTestSqlIdentity(connected, "AD_STYLE_COMMERCE_TEST"),
  onSuccess: () => tailscaleStatus.recordSqlSuccess(),
  onFatalError: (error) => tailscaleStatus.recordSqlFailure(error),
});

function assertTestWebSqlTarget() {
  if (!isTestRuntime()) return;
  const validPort = Number.isInteger(webSqlEnv.port) && webSqlEnv.port > 0 && webSqlEnv.port <= 65535;
  if (
    process.env.WEBSITE_SQL_INTEGRATION !== "1"
    || process.env.WEBSITE_SQL_DISPOSABLE !== "YES"
    || webSqlEnv.server !== "127.0.0.1"
    || webSqlEnv.database !== "AD_STYLE_COMMERCE_TEST"
    || !validPort
    || webSqlEnv.instanceName
  ) {
    const error = new Error("Website SQL integration is disabled unless it targets the approved loopback test database.");
    error.code = "WEB_SQL_NOT_CONFIGURED";
    throw error;
  }
}

export function getWebPool() {
  assertTestWebSqlTarget();
  if (!webSqlConfigured()) {
    const error = new Error("The website database is not configured. Set WEB_SQL_USER and WEB_SQL_PASSWORD (and WEB_SQL_SERVER / WEB_SQL_PORT) in server/.env.");
    error.code = "WEB_SQL_NOT_CONFIGURED";
    throw error;
  }
  return webPoolManager.get();
}

export async function closeWebPool() {
  return webPoolManager.close();
}

/** Reserve one free-tier Vision Web Detection unit; queries are capped and audited in the existing log. */
export async function reserveImageDiscoveryUnit({ productId, by }) {
  const pid = Number(productId);
  if (!Number.isInteger(pid) || pid <= 0) throw notFound("Product");
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const month = start.toISOString().slice(0, 7);
  const limit = 1000;

  return inTransaction(async (tx) => {
    const [row] = await q(tx, `SELECT COUNT_BIG(*) AS used
      FROM dbo.ProductChangeLog WITH (UPDLOCK, HOLDLOCK)
      WHERE ChangeAction = 'update'
        AND JSON_VALUE(DetailsJson, '$.imageDiscoveryUsage.provider') = @provider
        AND ChangedAt >= @start AND ChangedAt < @end`, {
      provider: [sql.VarChar(40), "google-web-detection"],
      start: [sql.DateTime2(0), start],
      end: [sql.DateTime2(0), end],
    });
    const used = Number(row?.used || 0);
    if (used >= limit) {
      throw new HttpError(429, "The free Google Web Detection monthly limit has been reached. No paid requests were made.");
    }

    await q(tx, `INSERT dbo.ProductChangeLog (ProductId, ChangeAction, ChangedBy, DetailsJson)
      VALUES (@pid, 'update', @by, @details)`, {
      pid: [sql.Int, pid],
      by: [sql.NVarChar(80), who(by)],
      details: [sql.NVarChar(sql.MAX), JSON.stringify({
        fields: ["imageDiscoverySearch"],
        imageDiscoveryUsage: { provider: "google-web-detection", month, units: 1 },
      })],
    });
    return { used: used + 1, limit, resetAt: end.toISOString() };
  });
}

/** Connection problems (not query errors): the routes answer 503 for these. */
export function isWebDbUnavailable(error) {
  if (!error) return false;
  if (error.code === "WEB_SQL_NOT_CONFIGURED") return true;
  if (error.name === "ConnectionError") return true;
  return ["ESOCKET", "ETIMEOUT", "ELOGIN", "ECONNCLOSED", "EINSTLOOKUP", "ENOTOPEN"].includes(error.code);
}

const isUniqueViolation = (error) => error?.number === 2627 || error?.number === 2601;

function bind(request, params) {
  for (const [name, [type, value]] of Object.entries(params)) request.input(name, type, value);
  return request;
}
async function q(runner, text, params = {}) {
  try {
    const result = await bind(new sql.Request(runner), params).query(text);
    tailscaleStatus.recordSqlSuccess();
    return result.recordset || [];
  } catch (error) {
    webPoolManager.invalidate(error);
    throw error;
  }
}

async function inTransaction(fn) {
  const pool = await getWebPool();
  const tx = new sql.Transaction(pool);
  let originalError = null;
  let begun = false;
  try {
    await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
    begun = true;
    const out = await fn(tx);
    await tx.commit();
    begun = false;
    tailscaleStatus.recordSqlSuccess();
    return out;
  } catch (error) {
    originalError = error;
    webPoolManager.invalidate(error);
    throw error;
  } finally {
    if (begun) {
      await safeRollback(tx, { label: "Website SQL", originalError, onWarn: () => {} });
    }
  }
}

const S = (v, max) => String(v ?? "").trim().slice(0, max);
const who = (by) => S(by || "admin", 80);

/** Stable website ID for a Sigma product (the same rule the MongoDB version used). */
export function websiteIdFor(sigmaId) {
  return `web-${createHash("sha256").update(`ad-style-website:${sigmaId}`).digest("hex").slice(24, 48)}`;
}

/* ---------------- reading ---------------- */

const PRODUCT_COLUMNS = `ProductId, WebsiteId, Sku, SigmaProductId, WebsiteCategory, Kind, ProductType, Subcategory, Name, DisplayName,
  Brand, Description, Fabric, Fit, Colour, Badge, Price, Mrp, Currency, PriceConfirmed, Status, WebsiteVisible, Featured, NewArrival,
  FeaturedOnRail, RailOrder, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy`;

async function qBatch(runner, text, params = {}) {
  const result = await bind(new sql.Request(runner), params).query(text);
  return result.recordsets || [];
}

/** Short-lived in-memory cache for read-only listProducts/listVisibleProducts queries; cleared immediately on every write. */
const LIST_CACHE_TTL_MS = 10_000;
const VISIBLE_CACHE_TTL_MS = 15_000;
const listCache = new Map();
let visibleCache = null;
let visibleInFlight = null;
function clearListCache() {
  listCache.clear();
  visibleCache = null;
}

/** Full products (with colours, photos, sizes, details, 3D model) loaded in ONE multi-result-set SQL round-trip. */
async function loadFull(runner, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.ProductId).join(",");
  const idList = { ids: [sql.VarChar(sql.MAX), ids] };
  const inIds = "ProductId IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@ids, ','))";
  const recordsets = await qBatch(runner, `
    SELECT ColourId, ProductId, Name, Hex, RackImage, GarmentModelUrl, SortOrder FROM dbo.ProductColours WHERE ${inIds} ORDER BY ProductId, SortOrder, ColourId;
    SELECT ImageId, ProductId, ColourId, ImageRole, Src, Label, IsCutout, SortOrder FROM dbo.ProductImages WHERE ${inIds} ORDER BY ProductId, SortOrder, ImageId;
    SELECT ProductId, Size, SortOrder FROM dbo.ProductSizes WHERE ${inIds} ORDER BY ProductId, SortOrder;
    SELECT ProductId, Label, Value, SortOrder FROM dbo.ProductDetails WHERE ${inIds} ORDER BY ProductId, SortOrder, DetailId;
    SELECT ProductId, GlbUrl, ModelKind, Validated, UpdatedAt FROM dbo.ProductModels3D WHERE ${inIds};
  `, idList);
  const [colours = [], images = [], sizes = [], details = [], models = []] = recordsets;
  const by = (list) => list.reduce((m, r) => m.set(r.ProductId, [...(m.get(r.ProductId) || []), r]), new Map());
  const cMap = by(colours), iMap = by(images), sMap = by(sizes), dMap = by(details);
  const mMap = new Map(models.map((m) => [m.ProductId, m]));
  return rows.map((r) => {
    const imgs = iMap.get(r.ProductId) || [];
    const role = (name) => imgs.filter((i) => i.ImageRole === name);
    const model = mMap.get(r.ProductId);
    return {
      _id: r.ProductId,
      id: r.WebsiteId,
      sku: r.Sku,
      sigmaId: r.SigmaProductId,
      websiteCategory: r.WebsiteCategory,
      category: r.WebsiteCategory,
      kind: r.Kind,
      type: r.ProductType,
      subcategory: r.Subcategory,
      name: r.Name,
      displayName: r.DisplayName,
      brand: r.Brand,
      description: r.Description,
      fabric: r.Fabric,
      fit: r.Fit,
      colour: r.Colour,
      badge: r.Badge,
      price: Number(r.Price),
      compareAtPrice: Number(r.Mrp),
      currency: r.Currency,
      priceConfirmed: Boolean(r.PriceConfirmed),
      status: r.Status,
      websiteVisible: Boolean(r.WebsiteVisible),
      featured: Boolean(r.Featured),
      newArrival: Boolean(r.NewArrival),
      featuredOnRail: Boolean(r.FeaturedOnRail),
      railOrder: r.RailOrder,
      websiteSizes: (sMap.get(r.ProductId) || []).map((s) => ({ size: s.Size })),
      sizes: (sMap.get(r.ProductId) || []).map((s) => s.Size),
      details: (dMap.get(r.ProductId) || []).map((d) => ({ label: d.Label, value: d.Value })),
      colors: (cMap.get(r.ProductId) || []).map((c) => ({
        name: c.Name,
        hex: c.Hex,
        rackImage: c.RackImage,
        garmentModelUrl: c.GarmentModelUrl,
        images: imgs.filter((i) => i.ImageRole === "colour" && i.ColourId === c.ColourId).map((i) => ({ src: i.Src, label: i.Label, fit: Boolean(i.IsCutout) })),
      })),
      images: {
        card: role("card")[0]?.Src || "",
        gallery: role("gallery").map((i) => i.Src),
        railCutout: role("railCutout")[0]?.Src || "",
        detail: role("detail")[0]?.Src || "",
      },
      model3d: model && model.GlbUrl ? { glbUrl: model.GlbUrl, kind: model.ModelKind, validated: Boolean(model.Validated), updatedAt: model.UpdatedAt } : null,
      createdAt: r.CreatedAt,
      createdBy: r.CreatedBy,
      updatedAt: r.UpdatedAt,
      updatedBy: r.UpdatedBy,
    };
  });
}

export async function getProduct(id, runner = null) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const db = runner || (await getWebPool());
  const rows = await q(db, `SELECT ${PRODUCT_COLUMNS} FROM dbo.Products WHERE ProductId = @id`, { id: [sql.Int, pid] });
  return (await loadFull(db, rows))[0] || null;
}

/** Admin list. visible: "any" | "visible" | "hidden". Cached for 10s, cleared immediately on writes. */
export async function listProducts({ visible = "any", category = "", search = "", limit = 200 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const cacheKey = `${visible}|${category}|${search}|${safeLimit}`;
  const hit = listCache.get(cacheKey);
  if (hit && Date.now() - hit.at < LIST_CACHE_TTL_MS) return hit.data;

  const pool = await getWebPool();
  const where = ["1 = 1"];
  const params = { limit: [sql.Int, safeLimit] };
  if (visible === "visible") where.push("WebsiteVisible = 1");
  if (visible === "hidden") where.push("WebsiteVisible = 0");
  if (category) { where.push("WebsiteCategory = @category"); params.category = [sql.VarChar(20), S(category, 20)]; }
  if (search) {
    where.push("(Name LIKE @search ESCAPE '\\' OR DisplayName LIKE @search ESCAPE '\\' OR Sku LIKE @search ESCAPE '\\' OR SigmaProductId LIKE @search ESCAPE '\\')");
    params.search = [sql.NVarChar(200), `%${S(search, 100).replace(/[\\%_[]/g, (c) => `\\${c}`)}%`];
  }
  const rows = await q(pool, `SELECT TOP (@limit) ${PRODUCT_COLUMNS} FROM dbo.Products WHERE ${where.join(" AND ")} ORDER BY DisplayName, Name, ProductId`, params);
  const data = await loadFull(pool, rows);
  listCache.set(cacheKey, { data, at: Date.now() });
  return data;
}

/** Everything the public website may show: visible, categorised, linked to Sigma.
 * Cached for 15s with in-flight deduplication; cleared immediately on every write. */
export async function listVisibleProducts() {
  if (visibleCache && Date.now() - visibleCache.at < VISIBLE_CACHE_TTL_MS) return visibleCache.data;
  if (visibleInFlight) return visibleInFlight;
  visibleInFlight = (async () => {
    const pool = await getWebPool();
    const rows = await q(pool, `SELECT ${PRODUCT_COLUMNS} FROM dbo.Products
      WHERE WebsiteVisible = 1 AND SigmaProductId IS NOT NULL ORDER BY WebsiteCategory, RailOrder, DisplayName, Name`);
    const data = await loadFull(pool, rows);
    visibleCache = { data, at: Date.now() };
    return data;
  })().finally(() => {
    visibleInFlight = null;
  });
  return visibleInFlight;
}

/** Website products for these Sigma IDs: Map(sigmaId -> { productId, name, sku, visible, category }). */
export async function productsBySigmaIds(sigmaIds) {
  const ids = [...new Set((sigmaIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const pool = await getWebPool();
  const rows = await q(pool, `SELECT ProductId, SigmaProductId, Name, DisplayName, Sku, WebsiteVisible, WebsiteCategory FROM dbo.Products
    WHERE SigmaProductId IN (SELECT value FROM OPENJSON(@ids))`, { ids: [sql.NVarChar(sql.MAX), JSON.stringify(ids)] });
  return new Map(rows.map((r) => [r.SigmaProductId, {
    productId: r.ProductId, name: r.DisplayName || r.Name, sku: r.Sku, visible: Boolean(r.WebsiteVisible), category: r.WebsiteCategory,
  }]));
}

/* ---------------- writing ---------------- */

async function log(tx, productId, action, by, details) {
  await q(tx, `INSERT dbo.ProductChangeLog (ProductId, ChangeAction, ChangedBy, DetailsJson) VALUES (@pid, @action, @by, @json)`, {
    pid: [sql.Int, productId ?? null], action: [sql.VarChar(20), action], by: [sql.NVarChar(80), who(by)],
    json: [sql.NVarChar(sql.MAX), details ? JSON.stringify(details) : null],
  });
}

async function replaceChildren(tx, pid, body) {
  const P = { pid: [sql.Int, pid] };
  if (body.colours !== undefined || body.images !== undefined) {
    // photos reference colours, so photos go first
    if (body.colours !== undefined && body.images !== undefined) await q(tx, "DELETE dbo.ProductImages WHERE ProductId = @pid", P);
    else if (body.colours !== undefined) await q(tx, "DELETE dbo.ProductImages WHERE ProductId = @pid AND ImageRole = 'colour'", P);
    else await q(tx, "DELETE dbo.ProductImages WHERE ProductId = @pid AND ImageRole <> 'colour'", P);
  }
  if (body.colours !== undefined) {
    await q(tx, "DELETE dbo.ProductColours WHERE ProductId = @pid", P);
    let order = 0;
    for (const c of body.colours || []) {
      const [row] = await q(tx, `INSERT dbo.ProductColours (ProductId, Name, Hex, RackImage, GarmentModelUrl, SortOrder)
        OUTPUT INSERTED.ColourId VALUES (@pid, @name, @hex, @rack, @garment, @order)`, {
        ...P, name: [sql.NVarChar(60), S(c.name, 60)], hex: [sql.Char(7), String(c.hex).toLowerCase()], rack: [sql.NVarChar(500), S(c.rack, 500)],
        garment: [sql.NVarChar(500), S(c.garmentModelUrl, 500)], order: [sql.Int, order++],
      });
      let k = 0;
      for (const img of c.images || []) {
        await q(tx, `INSERT dbo.ProductImages (ProductId, ColourId, ImageRole, Src, Label, IsCutout, SortOrder)
          VALUES (@pid, @cid, 'colour', @src, @label, @cut, @order)`, {
          ...P, cid: [sql.Int, row.ColourId], src: [sql.NVarChar(500), S(img.src, 500)], label: [sql.NVarChar(80), S(img.label, 80)],
          cut: [sql.Bit, img.fit === true], order: [sql.Int, k++],
        });
      }
    }
  }
  if (body.images !== undefined) {
    const imgs = body.images || {};
    const rows = [
      ["card", imgs.card], ["detail", imgs.detail], ["railCutout", imgs.railCutout],
      ...(imgs.gallery || []).map((src) => ["gallery", src]),
    ].filter(([, src]) => S(src, 500));
    let order = 0;
    for (const [role, src] of rows) {
      await q(tx, `INSERT dbo.ProductImages (ProductId, ColourId, ImageRole, Src, IsCutout, SortOrder) VALUES (@pid, NULL, @role, @src, @cut, @order)`, {
        ...P, role: [sql.VarChar(12), role], src: [sql.NVarChar(500), S(src, 500)], cut: [sql.Bit, role === "railCutout"], order: [sql.Int, order++],
      });
    }
  }
  if (body.websiteSizes !== undefined) {
    await q(tx, "DELETE dbo.ProductSizes WHERE ProductId = @pid", P);
    let order = 0;
    for (const s of body.websiteSizes || []) {
      await q(tx, "INSERT dbo.ProductSizes (ProductId, Size, SortOrder) VALUES (@pid, @size, @order)", { ...P, size: [sql.NVarChar(12), S(s.size, 12)], order: [sql.Int, order++] });
    }
  }
  if (body.details !== undefined) {
    await q(tx, "DELETE dbo.ProductDetails WHERE ProductId = @pid", P);
    let order = 0;
    for (const d of body.details || []) {
      await q(tx, "INSERT dbo.ProductDetails (ProductId, Label, Value, SortOrder) VALUES (@pid, @label, @value, @order)", {
        ...P, label: [sql.NVarChar(40), S(d.label, 40)], value: [sql.NVarChar(200), S(d.value, 200)], order: [sql.Int, order++],
      });
    }
  }
  if (body.model3d !== undefined) await setModelRow(tx, pid, body.model3d);
}

async function setModelRow(tx, pid, model) {
  const P = { pid: [sql.Int, pid] };
  if (!model || !S(model.glbUrl, 500)) {
    await q(tx, "DELETE dbo.ProductModels3D WHERE ProductId = @pid", P);
    return;
  }
  await q(tx, `MERGE dbo.ProductModels3D WITH (HOLDLOCK) AS t
    USING (SELECT @pid AS ProductId) AS s ON t.ProductId = s.ProductId
    WHEN MATCHED THEN UPDATE SET GlbUrl = @url, ModelKind = @kind, Validated = @ok, UpdatedAt = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN INSERT (ProductId, GlbUrl, ModelKind, Validated) VALUES (@pid, @url, @kind, @ok);`, {
    ...P, url: [sql.NVarChar(500), S(model.glbUrl, 500)], kind: [sql.VarChar(10), model.kind === "display" ? "display" : "tryon"], ok: [sql.Bit, model.validated === true],
  });
}

/** Creates the website product for one Sigma product (one website product per Sigma ID). */
export async function createProduct({ sigmaId, body, by }) {
  const name = S(body.displayName, 160);
  if (!name) throw badRequest("Enter a website product name.");
  const sku = S(body.sku, 40).toUpperCase();
  const visible = body.websiteVisible === true;
  const confirmed = body.priceConfirmed === true;
  if (confirmed && !(Number(body.price) > 0)) throw badRequest("Enter a price above 0 before confirming it.", { price: "Enter a price." });
  try {
    const pid = await inTransaction(async (tx) => {
      const taken = await q(tx, "SELECT ProductId, DisplayName, Name FROM dbo.Products WITH (UPDLOCK, HOLDLOCK) WHERE SigmaProductId = @sid", { sid: [sql.NVarChar(16), sigmaId] });
      if (taken.length) throw conflict(`Sigma product "${sigmaId}" is already on the website as "${taken[0].DisplayName || taken[0].Name}".`);
      const skuUsed = await q(tx, "SELECT 1 AS x FROM dbo.Products WITH (UPDLOCK, HOLDLOCK) WHERE Sku = @sku", { sku: [sql.NVarChar(40), sku] });
      if (skuUsed.length) throw conflict(`SKU ${sku} is already used by another product.`, { sku: "Already used." });
      const [row] = await q(tx, `INSERT dbo.Products (WebsiteId, Sku, SigmaProductId, WebsiteCategory, Name, DisplayName, Brand, Description, Fabric, Fit, Colour, Badge,
          Price, Mrp, PriceConfirmed, Status, WebsiteVisible, FeaturedOnRail, RailOrder, CreatedBy, UpdatedBy)
        OUTPUT INSERTED.ProductId
        VALUES (@wid, @sku, @sid, @cat, @name, @name, @brand, @desc, @fabric, @fit, @colour, @badge, @price, @mrp, @confirmed, @status, @visible, @rail, @railOrder, @by, @by)`, {
        wid: [sql.NVarChar(80), websiteIdFor(sigmaId)], sku: [sql.NVarChar(40), sku], sid: [sql.NVarChar(16), sigmaId],
        cat: [sql.VarChar(20), body.websiteCategory], name: [sql.NVarChar(160), name], brand: [sql.NVarChar(80), S(body.brand, 80)],
        desc: [sql.NVarChar(2000), S(body.description, 2000)], fabric: [sql.NVarChar(120), S(body.fabric, 120)], fit: [sql.NVarChar(60), S(body.fit, 60)],
        colour: [sql.NVarChar(60), S(body.colour, 60)], badge: [sql.NVarChar(40), S(body.badge, 40)],
        price: [sql.Decimal(10, 2), Number(body.price) || 0], mrp: [sql.Decimal(10, 2), Number(body.mrp) || 0], confirmed: [sql.Bit, confirmed],
        status: [sql.VarChar(10), visible ? "published" : "draft"], visible: [sql.Bit, visible], rail: [sql.Bit, body.featuredOnRail === true],
        railOrder: [sql.Int, Number(body.railOrder) || 0], by: [sql.NVarChar(80), who(by)],
      });
      await replaceChildren(tx, row.ProductId, {
        colours: body.colours || [], images: body.images || {}, websiteSizes: body.websiteSizes || [], details: body.details || [],
        ...(body.model3d ? { model3d: body.model3d } : {}),
      });
      await log(tx, row.ProductId, "create", by, { sigmaId, sku, name, visible });
      return row.ProductId;
    });
    clearListCache();
    return getProduct(pid);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`Sigma product "${sigmaId}" or SKU ${sku} is already used by another website product.`);
    throw error;
  }
}

const SCALARS = {
  websiteCategory: ["WebsiteCategory", sql.VarChar(20), (v) => v],
  displayName: ["DisplayName", sql.NVarChar(160), (v) => S(v, 160)],
  colour: ["Colour", sql.NVarChar(60), (v) => S(v, 60)],
  brand: ["Brand", sql.NVarChar(80), (v) => S(v, 80)],
  description: ["Description", sql.NVarChar(2000), (v) => S(v, 2000)],
  fabric: ["Fabric", sql.NVarChar(120), (v) => S(v, 120)],
  fit: ["Fit", sql.NVarChar(60), (v) => S(v, 60)],
  badge: ["Badge", sql.NVarChar(40), (v) => S(v, 40)],
  featuredOnRail: ["FeaturedOnRail", sql.Bit, (v) => v === true],
  railOrder: ["RailOrder", sql.Int, (v) => Number(v) || 0],
};

/** Partial update. Prices: changing price or MRP un-confirms the price unless the same request confirms it. */
export async function updateProduct({ id, body, by }) {
  const current = await getProduct(id);
  if (!current) throw notFound("Product");
  const pid = current._id;
  const set = [];
  const params = { pid: [sql.Int, pid], by: [sql.NVarChar(80), who(by)] };
  for (const [key, [col, type, conv]] of Object.entries(SCALARS)) {
    if (!(key in body)) continue;
    if (key === "websiteCategory" && !body[key]) throw badRequest("Choose a website category.", { websiteCategory: "Choose a category." });
    set.push(`${col} = @${key}`);
    params[key] = [type, conv(body[key])];
  }
  if ("displayName" in body) { set.push("Name = @displayName"); }
  if (body.sku !== undefined) {
    const sku = S(body.sku, 40).toUpperCase();
    set.push("Sku = @sku");
    params.sku = [sql.NVarChar(40), sku];
  }
  const price = "price" in body ? (body.price ?? 0) : current.price;
  const mrp = "mrp" in body ? (body.mrp || 0) : current.compareAtPrice;
  const priceChanged = ("price" in body && Number(body.price ?? 0) !== current.price) || ("mrp" in body && Number(body.mrp || 0) !== current.compareAtPrice);
  if ("price" in body) { set.push("Price = @price"); params.price = [sql.Decimal(10, 2), Number(price) || 0]; }
  if ("mrp" in body) { set.push("Mrp = @mrp"); params.mrp = [sql.Decimal(10, 2), Number(mrp) || 0]; }
  if (mrp && price && mrp < price) throw badRequest("The MRP cannot be lower than the selling price.", { mrp: "MRP must be at least the price." });
  let confirmed = current.priceConfirmed;
  if ("priceConfirmed" in body) confirmed = body.priceConfirmed === true;
  else if (priceChanged) confirmed = false;
  if (confirmed && !(Number(price) > 0)) throw badRequest("Enter a price above 0 before confirming it.", { price: "Enter a price." });
  if (confirmed !== current.priceConfirmed || "priceConfirmed" in body) { set.push("PriceConfirmed = @confirmed"); params.confirmed = [sql.Bit, confirmed]; }
  const visible = "websiteVisible" in body ? body.websiteVisible === true : current.websiteVisible;
  if (visible && !current.sigmaId) throw badRequest("This product has no Sigma product, so it cannot be shown on the website.", { websiteVisible: "No Sigma product." });
  if ("websiteVisible" in body) {
    set.push("WebsiteVisible = @visible", "Status = @status");
    params.visible = [sql.Bit, visible];
    params.status = [sql.VarChar(10), visible ? "published" : "draft"];
  }
  const children = ["colours", "images", "websiteSizes", "details", "model3d"].filter((k) => k in body);
  if (!set.length && !children.length) throw badRequest("Nothing to update.");
  try {
    await inTransaction(async (tx) => {
      if (body.sku !== undefined) {
        const used = await q(tx, "SELECT 1 AS x FROM dbo.Products WITH (UPDLOCK, HOLDLOCK) WHERE Sku = @sku AND ProductId <> @pid", { sku: params.sku, pid: params.pid });
        if (used.length) throw conflict(`SKU ${params.sku[1]} is already used by another product.`, { sku: "Already used." });
      }
      set.push("UpdatedAt = SYSUTCDATETIME()", "UpdatedBy = @by");
      await q(tx, `UPDATE dbo.Products SET ${set.join(", ")} WHERE ProductId = @pid`, params);
      if (children.length) await replaceChildren(tx, pid, Object.fromEntries(children.map((k) => [k, body[k]])));
      const action = "websiteVisible" in body && visible !== current.websiteVisible ? (visible ? "publish" : "unpublish") : "update";
      await log(tx, pid, action, by, { fields: Object.keys(body) });
    });
    clearListCache();
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict("That SKU is already used by another product.", { sku: "Already used." });
    throw error;
  }
  return getProduct(pid);
}

/** Sets (or clears, with null) only the 3D model row. */
export async function setModel3d({ id, model, by }) {
  const current = await getProduct(id);
  if (!current) throw notFound("Product");
  await inTransaction(async (tx) => {
    await setModelRow(tx, current._id, model);
    await q(tx, "UPDATE dbo.Products SET UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @by WHERE ProductId = @pid", { pid: [sql.Int, current._id], by: [sql.NVarChar(80), who(by)] });
    await log(tx, current._id, "update", by, { model3d: model ? model.glbUrl : null });
  });
  clearListCache();
  return getProduct(current._id);
}

/** Deletes the product rows (the change log keeps a copy). Returns the deleted product so its files can be moved aside. */
export async function deleteProduct({ id, by }) {
  const current = await getProduct(id);
  if (!current) throw notFound("Product");
  const P = { pid: [sql.Int, current._id] };
  await inTransaction(async (tx) => {
    await q(tx, "UPDATE dbo.SigmaLinkImport SET ResolvedProductId = NULL WHERE ResolvedProductId = @pid", P);
    for (const table of ["ProductImages", "ProductColours", "ProductSizes", "ProductDetails", "ProductModels3D"]) {
      await q(tx, `DELETE dbo.${table} WHERE ProductId = @pid`, P);
    }
    await q(tx, "DELETE dbo.Products WHERE ProductId = @pid", P);
    await log(tx, current._id, "delete", by, { snapshot: current });
  });
  clearListCache();
  return current;
}

/** Staging copy of a MongoDB Sigma link (e.g. the orphaned BA-3598 link). Idempotent. */
export async function importSigmaLink({ sourceCollection, sourceRecordId, sourceProductRef, sigmaId, linkedBy, linkedAt, notes }) {
  return inTransaction(async (tx) => {
    const exists = await q(tx, "SELECT ImportId FROM dbo.SigmaLinkImport WHERE SourceSystem = 'mongodb' AND SourceCollection = @c AND SourceRecordId = @r", {
      c: [sql.NVarChar(64), sourceCollection], r: [sql.NVarChar(64), sourceRecordId],
    });
    if (exists.length) return { importId: exists[0].ImportId, created: false };
    const [row] = await q(tx, `INSERT dbo.SigmaLinkImport (SourceCollection, SourceRecordId, SourceProductRef, SigmaProductId, LinkedBy, LinkedAt, Notes)
      OUTPUT INSERTED.ImportId VALUES (@c, @r, @ref, @sid, @by, @at, @notes)`, {
      c: [sql.NVarChar(64), sourceCollection], r: [sql.NVarChar(64), sourceRecordId], ref: [sql.NVarChar(64), sourceProductRef || null],
      sid: [sql.NVarChar(16), sigmaId], by: [sql.NVarChar(80), who(linkedBy)], at: [sql.DateTime2(0), linkedAt || null], notes: [sql.NVarChar(400), S(notes, 400)],
    });
    await log(tx, null, "import", "migration", { sourceCollection, sourceRecordId, sigmaId });
    return { importId: row.ImportId, created: true };
  });
}

/* ---------------- other codes (e.g. the executive's number 7994 for Sigma BA-3598) ---------------- */

/** Sigma IDs whose other code equals this text exactly (trimmed, case ignored). [{ sigmaId, code }] */
export async function sigmaIdsForCode(text) {
  const code = S(text, 40);
  if (!code) return [];
  const pool = await getWebPool();
  const rows = await q(pool, "SELECT SigmaProductId, Code FROM dbo.SigmaOtherCodes WHERE Code = @code", { code: [sql.NVarChar(40), code] });
  return rows.map((r) => ({ sigmaId: r.SigmaProductId, code: r.Code }));
}

/** Other codes of these Sigma products: Map(sigmaId -> [{ id, code, label }]). */
export async function codesForSigmaIds(sigmaIds) {
  const ids = [...new Set((sigmaIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const pool = await getWebPool();
  const rows = await q(pool, `SELECT CodeId, Code, Label, SigmaProductId, CreatedBy, CreatedAt FROM dbo.SigmaOtherCodes
    WHERE SigmaProductId IN (SELECT value FROM OPENJSON(@ids)) ORDER BY CodeId`, { ids: [sql.NVarChar(sql.MAX), JSON.stringify(ids)] });
  const out = new Map();
  for (const r of rows) out.set(r.SigmaProductId, [...(out.get(r.SigmaProductId) || []), { id: r.CodeId, code: r.Code, label: r.Label, createdBy: r.CreatedBy, createdAt: r.CreatedAt }]);
  return out;
}

export async function addCode({ sigmaId, code, label, by }) {
  const c = S(code, 40);
  if (!c) throw badRequest("Enter the other code.", { code: "Enter a code." });
  const pool = await getWebPool();
  const [used] = await q(pool, "SELECT SigmaProductId FROM dbo.SigmaOtherCodes WHERE Code = @code", { code: [sql.NVarChar(40), c] });
  if (used) throw conflict(used.SigmaProductId === sigmaId ? `Code ${c} is already saved for ${sigmaId}.` : `Code ${c} is already used for Sigma product ${used.SigmaProductId}.`);
  try {
    const [row] = await q(pool, `INSERT dbo.SigmaOtherCodes (Code, SigmaProductId, Label, CreatedBy) OUTPUT INSERTED.CodeId VALUES (@code, @sid, @label, @by)`, {
      code: [sql.NVarChar(40), c], sid: [sql.NVarChar(16), sigmaId], label: [sql.NVarChar(60), S(label, 60)], by: [sql.NVarChar(80), who(by)],
    });
    return { id: row.CodeId, code: c, label: S(label, 60), sigmaId };
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`Code ${c} is already used for another Sigma product.`);
    throw error;
  }
}

export async function deleteCode({ id }) {
  const cid = Number(id);
  if (!Number.isInteger(cid) || cid <= 0) throw notFound("Code");
  const pool = await getWebPool();
  const rows = await q(pool, "DELETE dbo.SigmaOtherCodes OUTPUT DELETED.Code, DELETED.SigmaProductId WHERE CodeId = @id", { id: [sql.Int, cid] });
  if (!rows.length) throw notFound("Code");
  return { code: rows[0].Code, sigmaId: rows[0].SigmaProductId };
}

/** True when the table is missing (the add-other-codes.sql script has not been run yet). */
export const isMissingCodesTable = (error) => error?.number === 208 && /SigmaOtherCodes/i.test(error.message || "");

/**
 * Returns true ONLY when WEB_SQL_DATABASE and COMMERCE_SQL_DATABASE are both explicitly set
 * and match exactly (case-insensitive). Fails closed on Staging where WEB_SQL_DATABASE is
 * AD_STYLE_WEBSITE and COMMERCE_SQL_DATABASE is AD_STYLE_COMMERCE_STAGING, preventing any
 * commerce auto-seed writes into the shared live website database.
 */
export function isWebDbSameAsCommerceDb(source = process.env) {
  const webDb = String(source?.WEB_SQL_DATABASE || "AD_STYLE_WEBSITE").trim().toUpperCase();
  const commerceDb = String(source?.COMMERCE_SQL_DATABASE || "").trim().toUpperCase();
  return Boolean(webDb && commerceDb && webDb === commerceDb);
}

function allowWebDbAutoSeed(operation, source = process.env) {
  if (isWebDbSameAsCommerceDb(source)) return true;
  console.warn(`[webDb] Refused cross-database auto-seed (${operation}): WEB_SQL_DATABASE (${String(source?.WEB_SQL_DATABASE || "AD_STYLE_WEBSITE").trim()}) !== COMMERCE_SQL_DATABASE (${String(source?.COMMERCE_SQL_DATABASE || "").trim() || "unset"}).`);
  return false;
}

/** Idempotently ensure a single empty default colour row exists for a website product that has none. */
export async function ensureDefaultProductColour(productId, { envSource = process.env, getPool = getWebPool, queryFn = q } = {}) {
  if (!allowWebDbAutoSeed("ensureDefaultProductColour", envSource)) return null;
  const pid = Number(productId);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const pool = await getPool();
  const existing = await queryFn(pool, "SELECT TOP (2) ColourId, Name FROM dbo.ProductColours WHERE ProductId = @pid ORDER BY SortOrder, ColourId", {
    pid: [sql.Int, pid],
  });
  if (existing.length) return existing.find((row) => String(row.Name ?? "").trim() === "") || null;
  const inserted = await queryFn(pool, `INSERT dbo.ProductColours (ProductId, Name, Hex, RackImage, GarmentModelUrl, SortOrder)
    OUTPUT INSERTED.ColourId, INSERTED.Name
    VALUES (@pid, N'', N'#cccccc', N'', N'', 0)`, {
    pid: [sql.Int, pid],
  });
  return inserted[0] || null;
}

/** Idempotently insert a missing ProductVariantInventory row using adstyle_website_app (db_datawriter). */
export async function ensureProductVariantInventory({ productId, colourId, size, onHandQty, variantSku }, { envSource = process.env, getPool = getWebPool, queryFn = q } = {}) {
  if (!allowWebDbAutoSeed("ensureProductVariantInventory", envSource)) return null;
  const pid = Number(productId);
  const cid = Number(colourId);
  const qty = Number(onHandQty);
  const sz = S(size, 12);
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(cid) || cid <= 0 || !sz || !Number.isSafeInteger(qty) || qty < 0) {
    return null;
  }
  const pool = await getPool();
  const existing = await queryFn(pool, `SELECT TOP (1) VariantId, IsActive
    FROM dbo.ProductVariantInventory
    WHERE ProductId = @pid AND ColourId = @cid AND Size = @sz`, {
    pid: [sql.Int, pid],
    cid: [sql.Int, cid],
    sz: [sql.NVarChar(12), sz],
  });
  if (existing.length) return existing[0];
  const colCheck = await queryFn(pool, "SELECT COL_LENGTH(N'dbo.ProductVariantInventory', N'VariantSku') AS Len");
  const hasSkuCol = colCheck[0]?.Len != null;
  const safeSku = S(variantSku || `WEB-${pid}-${sz}`, 60) || `WEB-${pid}-${sz}`;
  try {
    const inserted = hasSkuCol
      ? await queryFn(pool, `INSERT dbo.ProductVariantInventory (ProductId, ColourId, Size, OnHandQty, IsActive, VariantSku)
          OUTPUT INSERTED.VariantId, INSERTED.IsActive
          VALUES (@pid, @cid, @sz, @qty, 1, @sku)`, {
        pid: [sql.Int, pid],
        cid: [sql.Int, cid],
        sz: [sql.NVarChar(12), sz],
        qty: [sql.Int, qty],
        sku: [sql.NVarChar(60), safeSku],
      })
      : await queryFn(pool, `INSERT dbo.ProductVariantInventory (ProductId, ColourId, Size, OnHandQty, IsActive)
          OUTPUT INSERTED.VariantId, INSERTED.IsActive
          VALUES (@pid, @cid, @sz, @qty, 1)`, {
        pid: [sql.Int, pid],
        cid: [sql.Int, cid],
        sz: [sql.NVarChar(12), sz],
        qty: [sql.Int, qty],
      });
    return inserted[0] || null;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const retry = await queryFn(pool, `SELECT TOP (1) VariantId, IsActive
        FROM dbo.ProductVariantInventory
        WHERE ProductId = @pid AND ColourId = @cid AND Size = @sz`, {
        pid: [sql.Int, pid],
        cid: [sql.Int, cid],
        sz: [sql.NVarChar(12), sz],
      });
      return retry[0] || null;
    }
    throw error;
  }
}

/** Idempotently insert a requested size only when the product has zero configured ProductSizes rows. */
export async function ensureProductSizeWhenEmpty({ productId, size }, { envSource = process.env, getPool = getWebPool, queryFn = q } = {}) {
  if (!allowWebDbAutoSeed("ensureProductSizeWhenEmpty", envSource)) return null;
  const pid = Number(productId);
  const sz = S(size, 12);
  if (!Number.isInteger(pid) || pid <= 0 || !sz) return null;
  const pool = await getPool();
  const exact = await queryFn(pool, "SELECT TOP (1) Size FROM dbo.ProductSizes WHERE ProductId = @pid AND Size = @sz", {
    pid: [sql.Int, pid],
    sz: [sql.NVarChar(12), sz],
  });
  if (exact.length) return exact[0].Size;
  const count = await queryFn(pool, "SELECT COUNT_BIG(*) AS Cnt FROM dbo.ProductSizes WHERE ProductId = @pid", {
    pid: [sql.Int, pid],
  });
  if (Number(count[0]?.Cnt || 0) > 0) return null; // respect explicit admin-configured sizes
  try {
    await queryFn(pool, "INSERT dbo.ProductSizes (ProductId, Size) VALUES (@pid, @sz)", {
      pid: [sql.Int, pid],
      sz: [sql.NVarChar(12), sz],
    });
    return sz;
  } catch (error) {
    if (isUniqueViolation(error)) return sz;
    throw error;
  }
}

/** Idempotently ensure CheckoutLocks rows exist for the given { resourceType, resourceKey } pairs. */
export async function ensureCheckoutLocks(resources, { envSource = process.env, getPool = getWebPool, queryFn = q } = {}) {
  if (!allowWebDbAutoSeed("ensureCheckoutLocks", envSource)) return;
  const list = Array.isArray(resources) ? resources : [];
  if (!list.length) return;
  const pool = await getPool();
  for (const r of list) {
    const rType = S(r?.resourceType, 12);
    const rKey = S(r?.resourceKey, 80);
    if (!rType || !rKey) continue;
    try {
      await queryFn(pool, `IF NOT EXISTS (SELECT 1 FROM dbo.CheckoutLocks WHERE ResourceType = @rt AND ResourceKey = @rk)
        INSERT dbo.CheckoutLocks (ResourceType, ResourceKey, TouchedAt) VALUES (@rt, @rk, SYSUTCDATETIME())`, {
        rt: [sql.VarChar(12), rType],
        rk: [sql.NVarChar(80), rKey],
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
}

/* ---------------- store banners (dbo.StoreBanners) ---------------- */

const BANNER_COLUMNS = `BannerId, Title, Description, Image, ButtonText, Link, SortOrder, IsActive, CreatedAt, UpdatedAt`;

const mapBannerRow = (r) => ({
  _id: String(r.BannerId),
  id: r.BannerId,
  title: r.Title || "",
  description: r.Description || "",
  image: r.Image || "",
  buttonText: r.ButtonText || "",
  link: r.Link || "",
  sortOrder: Number(r.SortOrder || 0),
  active: Boolean(r.IsActive),
  createdAt: r.CreatedAt,
  updatedAt: r.UpdatedAt,
});

const parseBannerId = (raw) => {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const id = Number(s);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** List homepage hero banners from dbo.StoreBanners in display order. */
export async function listBanners({ activeOnly = false, getPool = getWebPool, queryFn = q } = {}) {
  const pool = await getPool();
  const where = activeOnly ? "WHERE IsActive = 1" : "";
  const rows = await queryFn(pool, `SELECT ${BANNER_COLUMNS} FROM dbo.StoreBanners ${where} ORDER BY SortOrder ASC, CreatedAt ASC, BannerId ASC`);
  return rows.map(mapBannerRow);
}

/** Insert a new banner at the end of the display order. */
export async function createBanner(input, { getPool = getWebPool, queryFn = q } = {}) {
  const pool = await getPool();
  const [maxRow] = await queryFn(pool, `SELECT ISNULL(MAX(SortOrder), -1) AS maxOrder FROM dbo.StoreBanners`);
  const nextOrder = Number(maxRow?.maxOrder ?? -1) + 1;
  const rows = await queryFn(pool, `
    INSERT dbo.StoreBanners (Title, Description, Image, ButtonText, Link, SortOrder, IsActive, CreatedAt, UpdatedAt)
    OUTPUT INSERTED.${BANNER_COLUMNS.split(", ").join(", INSERTED.")}
    VALUES (@title, @description, @image, @buttonText, @link, @sortOrder, @isActive, SYSUTCDATETIME(), SYSUTCDATETIME())`, {
    title: [sql.NVarChar(120), S(input.title, 120)],
    description: [sql.NVarChar(400), S(input.description, 400)],
    image: [sql.NVarChar(500), S(input.image, 500)],
    buttonText: [sql.NVarChar(40), S(input.buttonText, 40)],
    link: [sql.NVarChar(500), S(input.link, 500)],
    sortOrder: [sql.Int, nextOrder],
    isActive: [sql.Bit, input.active ? 1 : 0],
  });
  return rows[0] ? mapBannerRow(rows[0]) : null;
}

/** Update an existing banner by integer BannerId. Returns null if not found. */
export async function updateBanner(rawId, input, { getPool = getWebPool, queryFn = q } = {}) {
  const id = parseBannerId(rawId);
  if (!id) return null;
  const pool = await getPool();
  const rows = await queryFn(pool, `
    UPDATE dbo.StoreBanners
    SET Title = @title,
        Description = @description,
        Image = @image,
        ButtonText = @buttonText,
        Link = @link,
        IsActive = @isActive,
        UpdatedAt = SYSUTCDATETIME()
    OUTPUT INSERTED.${BANNER_COLUMNS.split(", ").join(", INSERTED.")}
    WHERE BannerId = @id`, {
    id: [sql.Int, id],
    title: [sql.NVarChar(120), S(input.title, 120)],
    description: [sql.NVarChar(400), S(input.description, 400)],
    image: [sql.NVarChar(500), S(input.image, 500)],
    buttonText: [sql.NVarChar(40), S(input.buttonText, 40)],
    link: [sql.NVarChar(500), S(input.link, 500)],
    isActive: [sql.Bit, input.active ? 1 : 0],
  });
  return rows[0] ? mapBannerRow(rows[0]) : null;
}

/** Toggle active status on a banner. Returns null if not found. */
export async function setBannerActive(rawId, active, { getPool = getWebPool, queryFn = q } = {}) {
  const id = parseBannerId(rawId);
  if (!id) return null;
  const pool = await getPool();
  const rows = await queryFn(pool, `
    UPDATE dbo.StoreBanners
    SET IsActive = @isActive,
        UpdatedAt = SYSUTCDATETIME()
    OUTPUT INSERTED.${BANNER_COLUMNS.split(", ").join(", INSERTED.")}
    WHERE BannerId = @id`, {
    id: [sql.Int, id],
    isActive: [sql.Bit, active ? 1 : 0],
  });
  return rows[0] ? mapBannerRow(rows[0]) : null;
}

/** Atomically reorder all banners in dbo.StoreBanners. Throws badRequest if ID list mismatches. */
export async function reorderBanners(rawIds, { runTx = inTransaction, queryFn = q } = {}) {
  const ids = (Array.isArray(rawIds) ? rawIds : []).map(parseBannerId);
  if (!ids.length || ids.some((id) => !id) || new Set(ids).size !== ids.length) {
    throw new HttpError(400, "Send every banner exactly once.");
  }
  return runTx(async (tx) => {
    const [countRow] = await queryFn(tx, `SELECT COUNT(*) AS cnt FROM dbo.StoreBanners WITH (UPDLOCK, HOLDLOCK)`);
    if (Number(countRow?.cnt || 0) !== ids.length) {
      throw new HttpError(400, "Send every banner exactly once.");
    }
    for (let index = 0; index < ids.length; index += 1) {
      await queryFn(tx, `UPDATE dbo.StoreBanners SET SortOrder = @sortOrder, UpdatedAt = SYSUTCDATETIME() WHERE BannerId = @id`, {
        id: [sql.Int, ids[index]],
        sortOrder: [sql.Int, index],
      });
    }
    const rows = await queryFn(tx, `SELECT ${BANNER_COLUMNS} FROM dbo.StoreBanners ORDER BY SortOrder ASC, CreatedAt ASC, BannerId ASC`);
    return rows.map(mapBannerRow);
  });
}

/** Delete a banner by integer BannerId. Returns true if deleted, false if not found. */
export async function deleteBanner(rawId, { getPool = getWebPool, queryFn = q } = {}) {
  const id = parseBannerId(rawId);
  if (!id) return false;
  const pool = await getPool();
  const rows = await queryFn(pool, `DELETE FROM dbo.StoreBanners OUTPUT DELETED.BannerId WHERE BannerId = @id`, {
    id: [sql.Int, id],
  });
  return rows.length > 0;
}

export { sql };
