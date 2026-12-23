import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { z } from "zod";

// Point WEBSITE_DIR at a standalone temp folder with NO public/assets subfolder (simulates Railway container!).
const standaloneDir = await mkdtemp(join(tmpdir(), "ad-style-standalone-site-"));
process.env.WEBSITE_DIR = standaloneDir;

const files = await import("../server/src/services/websiteFiles.js");
const sigma = await import("../server/src/services/sigma.js");
const webDb = await import("../server/src/services/webDb.js");

const webPath = z.string().trim().max(500).refine(
  (v) => v === "" || (!v.includes("..") && /^(https:\/\/[^\s"'<>]+|\/assets\/(products|3d-models|images|models)\/[\w./-]+|\/uploads\/[\w.-]+|img\/[\w./-]+|models\/[\w./-]+)$/.test(v)),
  "Use an uploaded file, an https:// link, or a file in the website's folders.",
);

// Minimal valid 1×1 PNG buffer
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

// Minimal valid GLB header (version 2, declared length = 20, chunk type JSON)
function tinyGlb() {
  const buf = Buffer.alloc(20);
  buf.write("glTF", 0, "ascii");
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(20, 8);
  buf.writeUInt32LE(0, 12);
  buf.write("JSON", 16, "ascii");
  return buf;
}

after(async () => {
  await rm(standaloneDir, { recursive: true, force: true });
});

describe("Canonical upload paths without public/assets (Railway container simulation)", () => {
  it("always emits /assets/products/... for uploaded images and passes Zod webPath validation", async () => {
    assert.equal(files.websiteSite.webPrefix, "/assets");
    const saved = await files.saveProductImages("BA-3615", [
      { originalname: "card-photo.png", buffer: TINY_PNG, size: TINY_PNG.length },
    ]);
    assert.equal(saved.length, 1);
    assert.match(saved[0].url, /^\/assets\/products\/BA-3615\/card-photo-[a-f0-9]{6}\.png$/);
    assert.equal(webPath.safeParse(saved[0].url).success, true);
    assert.equal(files.isProductPhotoPath("BA-3615", saved[0].url), true);
    assert.equal(files.isProductPhotoPath("8556647", saved[0].url), false);
    const abs = files.fileOfWebPath(saved[0].url);
    assert.ok(abs);
    assert.deepEqual(await readFile(abs), TINY_PNG);
  });

  it("always emits /assets/3d-models/... for uploaded GLB models and passes Zod webPath validation", async () => {
    const saved = await files.saveProductModel("8556647", tinyGlb());
    assert.equal(saved.url, "/assets/3d-models/8556647.glb");
    assert.equal(webPath.safeParse(saved.url).success, true);
    assert.ok(files.fileOfWebPath(saved.url));
  });

  it("accepts valid website-folder paths and https:// links, and rejects unsafe paths", () => {
    for (const ok of [
      "",
      "/assets/products/BA-3615/front.webp",
      "/assets/3d-models/BA-3615.glb",
      "/assets/images/hero.webp",
      "/assets/models/avatar.glb",
      "/uploads/legacy.png",
      "img/shirt-black.webp",
      "models/tee.glb",
      "https://cdn.example.com/photo.webp",
    ]) {
      assert.equal(webPath.safeParse(ok).success, true, `expected valid: ${ok}`);
    }
    for (const bad of [
      "/products/BA-3615/front.png",
      "/3d-models/BA-3615.glb",
      "../secret.png",
      "/assets/products/../secret.png",
      "http://insecure.example.com/a.jpg",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "C:\\Windows\\win.ini",
    ]) {
      assert.equal(webPath.safeParse(bad).success, false, `expected rejected: ${bad}`);
    }
  });

  it("blocks path traversal in fileOfWebPath and rejects non-image uploads", async () => {
    assert.equal(files.fileOfWebPath("/assets/products/../../etc/passwd"), null);
    assert.equal(files.fileOfWebPath("/products/BA-3615/front.png"), null);
    assert.equal(files.fileOfWebPath("/assets/images/foo.png"), null);
    await assert.rejects(
      files.saveProductImages("BA-3615", [
        { originalname: "fake.png", buffer: Buffer.from("not an image at all"), size: 19 },
      ]),
      /not a JPG, PNG, WebP or AVIF image/,
    );
  });

  it("lists and moves removed product files to _deleted-files without destroying them", async () => {
    const listed = await files.listProductFiles("BA-3615");
    assert.equal(listed.photos.length, 1);
    assert.match(listed.photos[0].url, /^\/assets\/products\/BA-3615\//);
    const moved = await files.removeWebFile(listed.photos[0].url);
    assert.ok(moved && moved.includes("_deleted-files"));
    const afterList = await files.listProductFiles("BA-3615");
    assert.equal(afterList.photos.length, 0);
  });
});

describe("Sigma colour + size stock separation & fallback honesty", () => {
  it("groups sizesInStock strictly by (colour, size) — never merges stock across colours", () => {
    const rows = [
      { ProductName: "BA-3615", BatchNo: "B1", inQty: 5, outQty: 1, ledgerSize: "M", ledgerColour: "Black" },
      { ProductName: "BA-3615", BatchNo: "B2", inQty: 3, outQty: 0, ledgerSize: "M", ledgerColour: "White" },
      { ProductName: "BA-3615", BatchNo: "B3", inQty: 2, outQty: 0, ledgerSize: "M", ledgerColour: "Black" },
      { ProductName: "BA-3615", BatchNo: "B4", inQty: 4, outQty: 4, ledgerSize: "L", ledgerColour: "Black" }, // 0 stock excluded
      { ProductName: "8556647", BatchNo: "B5", inQty: 7, outQty: 2, ledgerSize: "8", ledgerColour: "Brown" },
      { ProductName: "OTHER-ID", BatchNo: "B6", inQty: 9, outQty: 0, ledgerSize: "S", ledgerColour: "Blue" },
    ];
    const grouped = sigma.groupSizesInStockByProduct(rows, new Map(), ["BA-3615", "8556647"]);
    assert.deepEqual(grouped.get("BA-3615"), [
      { colour: "Black", size: "M", stock: 6, source: "bill lines" },
      { colour: "White", size: "M", stock: 3, source: "bill lines" },
    ]);
    assert.deepEqual(grouped.get("8556647"), [
      { colour: "Brown", size: "8", stock: 5, source: "bill lines" },
    ]);
    assert.equal(grouped.has("OTHER-ID"), false);
  });

  it("prefers Master_Batch over bill-line fallbacks and reports missing size/colour honestly", () => {
    const rows = [
      { ProductName: "BA-3615", BatchNo: "B1", inQty: 4, outQty: 1, soldQty: 1, ledgerSize: "M", ledgerColour: "Old", firstDate: "2026-06-01", lastDate: "2026-08-01" },
      { ProductName: "BA-3615", BatchNo: "B2", inQty: 5, outQty: 0, soldQty: 0, ledgerSize: "", ledgerColour: "", firstDate: "2026-03-31", lastDate: "2026-03-31" },
      { ProductName: "BA-3615", BatchNo: "B3", inQty: 2, outQty: 0, soldQty: 0, ledgerSize: "L", ledgerColour: "Navy", firstDate: "2026-07-01", lastDate: "2026-09-01" },
    ];
    const master = new Map([["B1", { ID: "B1", Size: "XL", Colour: "Charcoal", Stock: 3 }]]);
    const summary = sigma.buildBatchSummary(rows, master, true);
    assert.equal(summary.source, "Master_Batch");
    assert.equal(summary.total, 10);
    assert.equal(summary.withoutSize, 1);
    assert.equal(summary.withoutColour, 1);
    const b1 = summary.batches.find((b) => b.batchNo === "B1");
    assert.equal(b1.size, "XL");
    assert.equal(b1.colour, "Charcoal");
    assert.equal(b1.sizeFrom, "Master_Batch");
    assert.equal(b1.colourFrom, "Master_Batch");
    assert.equal(b1.sold, 1);
    assert.equal(b1.firstDate, "2026-06-01");
    assert.equal(b1.lastDate, "2026-08-01");
    const b3 = summary.batches.find((b) => b.batchNo === "B3");
    assert.equal(b3.sizeFrom, "bill lines");
    assert.equal(b3.colourFrom, "bill lines");
    const b2 = summary.batches.find((b) => b.batchNo === "B2");
    assert.equal(b2.size, "");
    assert.equal(b2.colour, "");
    assert.equal(b2.sizeFrom, null);
    assert.equal(b2.colourFrom, null);
  });

  it("supports all product categories and keeps sizes sorted across shirts, trousers, jeans, and shoes", () => {
    assert.deepEqual(webDb.WEBSITE_CATEGORIES, ["shirts", "tshirts", "trousers", "jeans", "shoes"]);
    assert.deepEqual(["XL", "S", "M", "XXL", "L"].sort(sigma.compareSizes), ["S", "M", "L", "XL", "XXL"]);
    assert.deepEqual(["10", "7", "9", "8", "6"].sort(sigma.compareSizes), ["6", "7", "8", "9", "10"]);
    assert.deepEqual(["34", "30", "32", "28"].sort(sigma.compareSizes), ["28", "30", "32", "34"]);
  });

  it("treats Sigma price reference as tentative, excludes cost (OtherInfo4), and never marks confirmed", () => {
    const ref = sigma.buildPriceReference(
      { mrp: "1499.00", rate: "999.00", OtherInfo4: "550.00" },
      { Date: "2026-12-20", VNO: "SIB-900", InclusivePrice: "950.00", MRP: "1499.00" },
    );
    assert.equal(ref.confirmed, false);
    assert.equal(ref.mrp, 1499);
    assert.equal(ref.sellingRate, 999);
    assert.equal(ref.lastSale.price, 950);
    assert.equal(ref.lastSale.billNo, "SIB-900");
    assert.match(ref.sources.mrp, /OtherInfo3.*tentative/i);
    assert.match(ref.sources.sellingRate, /OtherInfo5.*tentative/i);
    assert.ok(!JSON.stringify(ref).includes("550"));
    assert.ok(!("OtherInfo4" in ref));
    assert.ok(!("cost" in ref));
  });
});

describe("Frontend workflow wiring & Vercel preview rewrite", () => {
  const root = join(import.meta.dirname, "..");

  it("restores rich WebsiteEditor, ProductAddFromSigma, SigmaProducts, api.js, ImageUploader, and vercel.json", async () => {
    const [wp, add, sp, appJsx, apiJs, uploader, vercel] = await Promise.all([
      readFile(join(root, "client/src/pages/WebsiteProducts.jsx"), "utf8"),
      readFile(join(root, "client/src/pages/ProductAddFromSigma.jsx"), "utf8"),
      readFile(join(root, "client/src/pages/SigmaProducts.jsx"), "utf8"),
      readFile(join(root, "client/src/App.jsx"), "utf8"),
      readFile(join(root, "client/src/lib/api.js"), "utf8"),
      readFile(join(root, "client/src/components/ui/ImageUploader.jsx"), "utf8"),
      readFile(join(root, "client/vercel.json"), "utf8"),
    ]);

    // WebsiteEditor safety & features
    assert.ok(wp.includes("SigmaPriceBox"));
    assert.ok(wp.includes("Model3DField"));
    assert.ok(wp.includes("selectedColourTab"));
    assert.ok(wp.includes("priceConfirmed: false"));
    assert.ok(!wp.includes("patch.priceConfirmed = true"), "must never silently confirm unverified Sigma prices");
    assert.ok(wp.includes("Already linked"));
    assert.ok(wp.includes("Edit existing product"));

    // ProductAddFromSigma
    assert.ok(add.includes("/sigma/products"));
    assert.ok(add.includes("Edit existing"));
    assert.ok(add.includes("matchedBatchInfo"));
    assert.ok(add.includes("sizesInStock"));

    // SigmaProducts: zero legacy 503 calls
    assert.ok(sp.includes("BatchSizes"));
    assert.ok(sp.includes("Tentative Sigma reference prices"));
    assert.ok(sp.includes("websiteLink"));
    assert.ok(!sp.includes("/sigma/mapping"));
    assert.ok(!sp.includes("/sigma/listings"));

    // Routing, api.js, ImageUploader, vercel.json
    assert.ok(appJsx.includes("ProductAddFromSigma"));
    assert.ok(apiJs.includes("uploadFile"));
    assert.ok(apiJs.includes('path = "/uploads"'));
    assert.ok(uploader.includes('uploadPath = "/uploads"'));
    const parsedVercel = JSON.parse(vercel);
    assert.ok(parsedVercel.rewrites.some((r) => r.source === "/website-files/:path*"));
  });

  it("keeps distinct handling for 8556647 and BA-3615 and enforces exact Sigma ID matching contract", async () => {
    const sigmaSrc = await readFile(join(root, "server/src/services/sigma.js"), "utf8");
    const routeSrc = await readFile(join(root, "server/src/routes/websiteProducts.js"), "utf8");
    assert.ok(sigmaSrc.includes("CAST(p.ID AS varbinary(64)) = CAST(@id AS varbinary(64))"));
    assert.ok(routeSrc.includes("requireSigmaProduct"));
    assert.ok(!sigmaSrc.includes("8556647"), "must not hardcode 8556647");
    assert.ok(!sigmaSrc.includes("BA-3615"), "must not hardcode BA-3615");
    // Ensure websiteIdFor produces distinct IDs for 8556647 vs BA-3615
    assert.notEqual(webDb.websiteIdFor("8556647"), webDb.websiteIdFor("BA-3615"));
  });

  it("saves and verifies separate standalone photo files without overwriting", async () => {
    const a = await files.saveProductImages("8556647", [{ originalname: "front.png", buffer: TINY_PNG, size: TINY_PNG.length }]);
    const b = await files.saveProductImages("8556647", [{ originalname: "front.png", buffer: TINY_PNG, size: TINY_PNG.length }]);
    assert.notEqual(a[0].url, b[0].url);
    assert.ok(a[0].url.startsWith("/assets/products/8556647/"));
    assert.ok(b[0].url.startsWith("/assets/products/8556647/"));
    // Keep dummy check that file persistence path is configurable via WEBSITE_DIR
    assert.ok(files.websiteSite.siteRoot.startsWith(standaloneDir));
  });
});

// Sanity helper unused-import guard
void writeFile;
