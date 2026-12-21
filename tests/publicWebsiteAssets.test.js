import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";

import publicWebsiteRouter from "../server/src/routes/publicWebsite.js";
import { errorHandler } from "../server/src/middleware/errors.js";

const root = join(import.meta.dirname, "..");

describe("Phase 2 public website asset handling & admin endpoint wiring", () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use("/api/public/website", publicWebsiteRouter);
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it("rejects malformed model IDs with 404 without hitting SQL or exposing paths", async () => {
    for (const bad of ["../secret.glb", "BA-3243.glb", "not-valid!.glb"]) {
      const res = await fetch(`${base}/api/public/website/models/${encodeURIComponent(bad)}`);
      assert.equal(res.status, 404, bad);
      const body = await res.text();
      assert.ok(!body.includes(":\\") && !body.includes("/app/"));
    }
  });

  it("checks file existence and handles ENOENT as 404 in publicWebsite.js", async () => {
    const source = await readFile(join(root, "server/src/routes/publicWebsite.js"), "utf8");
    const existsMatches = source.match(/!absolute\s*\|\|\s*!existsSync\(absolute\)/g) || [];
    assert.equal(existsMatches.length, 2, "both image and model handlers must check existsSync before sendFile");
    const enoentMatches = source.match(/error\.code === "ENOENT"/g) || [];
    assert.equal(enoentMatches.length, 2, "both image and model handlers must map ENOENT to 404");
  });

  it("rewires WebsiteProducts.jsx and SigmaProducts.jsx away from disabled 503 routes", async () => {
    const websitePage = await readFile(join(root, "client/src/pages/WebsiteProducts.jsx"), "utf8");
    const sigmaPage = await readFile(join(root, "client/src/pages/SigmaProducts.jsx"), "utf8");

    assert.ok(websitePage.includes('"/website-products"'));
    assert.ok(websitePage.includes("/website-products/from-sigma/"));
    assert.ok(websitePage.includes("/website-products/files/"));
    assert.ok(websitePage.includes("previewSrc"));
    assert.ok(websitePage.includes("\\/assets\\/(products|3d-models)\\/"));
    assert.ok(!websitePage.includes("/sigma/mapping"));
    assert.ok(!websitePage.includes("`/products/${"));
    assert.ok(!websitePage.includes('"/products"'));
    assert.ok(!websitePage.includes("websiteCategory: f.websiteCategory || null"));

    assert.ok(sigmaPage.includes("p.reactWebsite"));
    assert.ok(!sigmaPage.includes("/sigma/mapping"));
    assert.ok(!sigmaPage.includes("/sigma/listings"));
    assert.ok(!sigmaPage.includes("website: filters.website"));
  });
});
