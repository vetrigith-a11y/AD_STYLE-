import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchRemoteAsset, safeAssetUrl } from "../server/src/services/websiteAssetProxy.js";

describe("websiteAssetProxy", () => {
  it("builds allowlisted HTTPS URLs only for valid product/model asset paths", () => {
    assert.equal(
      safeAssetUrl("/assets/products/BA-4169/photo.webp"),
      "https://ad-style-client.vercel.app/assets/products/BA-4169/photo.webp",
    );
    assert.equal(
      safeAssetUrl("/assets/3d-models/BA-4169.glb"),
      "https://ad-style-client.vercel.app/assets/3d-models/BA-4169.glb",
    );
    assert.equal(safeAssetUrl("/assets/products/../secret.env"), null);
    assert.equal(safeAssetUrl("/assets/other/file.png"), null);
    assert.equal(safeAssetUrl("/api/admin/diagnostics"), null);
    assert.equal(safeAssetUrl("https://evil.example/assets/products/x.png"), null);
    assert.equal(safeAssetUrl("/assets/products/BA-4169/photo.png?x=1"), null);
  });

  it("falls back from missing webp to original and enforces redirect:error", async () => {
    const requested = [];
    const fetchImpl = async (url, options) => {
      requested.push({ url, redirect: options.redirect });
      if (url.endsWith(".webp")) return new Response("not found", { status: 404 });
      return new Response("png-bytes", { status: 200, headers: { "content-type": "image/png" } });
    };
    const res = await fetchRemoteAsset(
      ["/assets/products/BA-4169/test.webp", "/assets/products/BA-4169/test.png", "/assets/products/BA-4169/test.png"],
      { fetchImpl },
    );
    assert.ok(res);
    assert.equal(res.status, 200);
    assert.equal(requested.length, 2);
    assert.ok(requested.every((r) => r.redirect === "error"));
    await res.body.cancel();
  });

  it("returns null when all candidates fail or are rejected", async () => {
    const fetchImpl = async () => new Response("missing", { status: 404 });
    assert.equal(
      await fetchRemoteAsset(["/assets/../bad.png", "/assets/products/BA-9999/missing.webp"], { fetchImpl }),
      null,
    );
  });
});
