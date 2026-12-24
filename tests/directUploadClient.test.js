/*
 * Mocked Gate 2.1 tests for the browser-direct Cloudflare R2 upload helper
 * and client wiring (zero real network calls, zero R2 secrets in frontend).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  normalizeUploadContentType,
  sha256File,
  uploadAssetDirect,
  uploadAssetWithFallback,
} from "../client/src/lib/directUpload.js";

const root = join(import.meta.dirname, "..");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const TINY_PNG_SHA = createHash("sha256").update(TINY_PNG).digest("hex");

function fakeFile(buffer, name, type) {
  return {
    name,
    type,
    size: buffer.length,
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  };
}

describe("Gate 2.1 directUpload client helper", () => {
  it("normalizes image/model MIME types and computes exact SHA-256", async () => {
    const png = fakeFile(TINY_PNG, "front.png", "image/png");
    assert.equal(normalizeUploadContentType(png, "photo"), "image/png");
    assert.equal(normalizeUploadContentType(fakeFile(TINY_PNG, "old.jpg", "image/jpg"), "photo"), "image/jpeg");
    assert.equal(normalizeUploadContentType(fakeFile(TINY_PNG, "fit.webp", ""), "photo"), "image/webp");
    assert.equal(normalizeUploadContentType(fakeFile(TINY_PNG, "shoe.glb", ""), "model"), "model/gltf-binary");
    assert.equal(await sha256File(png), TINY_PNG_SHA);
  });

  it("executes upload-url -> direct PUT (credentials: omit) -> verify", async () => {
    const apiCalls = [];
    const putCalls = [];
    const apiClient = {
      post: async (path, body) => {
        apiCalls.push({ path, body });
        if (path.endsWith("/upload-url")) {
          return {
            uploadUrl: "https://acct.r2.cloudflarestorage.com/bucket/assets/products/BA-3615/front-deadbeef.png?X-Amz-Signature=mock",
            method: "PUT",
            headers: { "content-type": "image/png", "x-amz-meta-sha256": body.sha256 },
            key: "assets/products/BA-3615/front-deadbeef.png",
          };
        }
        return {
          verified: true,
          safeToDeleteLocalTemp: true,
          file: {
            url: "https://assets.example.com/assets/products/BA-3615/front-deadbeef.png",
            verified: true,
            sha256: body.sha256,
            syncStatus: "pending_shop_pc",
          },
          product: null,
        };
      },
    };
    const fetchImpl = async (url, opts) => {
      putCalls.push({ url, opts });
      return new Response(null, { status: 200 });
    };

    const result = await uploadAssetDirect({
      sigmaId: "BA-3615",
      kind: "photo",
      file: fakeFile(TINY_PNG, "front.png", "image/png"),
      apiClient,
      fetchImpl,
    });

    assert.equal(result.mode, "direct_r2");
    assert.equal(result.verified, true);
    assert.equal(result.safeToDeleteLocalTemp, true);
    assert.equal(result.file.syncStatus, "pending_shop_pc");
    assert.equal(apiCalls.length, 2);
    assert.equal(apiCalls[0].path, "/website-products/files/BA-3615/upload-url");
    assert.equal(apiCalls[0].body.sha256, TINY_PNG_SHA);
    assert.equal(apiCalls[1].path, "/website-products/files/BA-3615/verify");
    assert.equal(putCalls.length, 1);
    assert.equal(putCalls[0].opts.method, "PUT");
    assert.equal(putCalls[0].opts.credentials, "omit");
  });

  it("falls back to multipart proxy ONLY on HTTP 503 from upload-url", async () => {
    let fallbackCalled = false;
    const err503 = Object.assign(new Error("Direct R2 uploads are not enabled right now."), { status: 503 });
    const res = await uploadAssetWithFallback({
      sigmaId: "BA-3615",
      kind: "photo",
      file: fakeFile(TINY_PNG, "front.png", "image/png"),
      apiClient: { post: async () => { throw err503; } },
      fetchImpl: async () => { throw new Error("should not call R2 PUT"); },
      fallbackUpload: async () => {
        fallbackCalled = true;
        return { file: { url: "/assets/products/BA-3615/front-abc123.png" } };
      },
    });
    assert.equal(fallbackCalled, true);
    assert.equal(res.mode, "proxy_fallback");
    assert.equal(res.file.url, "/assets/products/BA-3615/front-abc123.png");
  });

  it("does NOT fall back on auth (403), conflict (409), or R2 PUT failures", async () => {
    let fallbackCalled = false;
    const err403 = Object.assign(new Error("Forbidden"), { status: 403 });
    await assert.rejects(
      uploadAssetWithFallback({
        sigmaId: "BA-3615",
        kind: "photo",
        file: fakeFile(TINY_PNG, "front.png", "image/png"),
        apiClient: { post: async () => { throw err403; } },
        fallbackUpload: async () => { fallbackCalled = true; },
      }),
      /Forbidden/,
    );
    assert.equal(fallbackCalled, false);

    await assert.rejects(
      uploadAssetWithFallback({
        sigmaId: "BA-3615",
        kind: "photo",
        file: fakeFile(TINY_PNG, "front.png", "image/png"),
        apiClient: {
          post: async () => ({
            uploadUrl: "https://acct.r2.cloudflarestorage.com/bucket/k",
            key: "assets/products/BA-3615/front-12345678.png",
            headers: { "content-type": "image/png" },
          }),
        },
        fetchImpl: async () => new Response(null, { status: 500 }),
        fallbackUpload: async () => { fallbackCalled = true; },
      }),
      /HTTP 500/,
    );
    assert.equal(fallbackCalled, false);
  });

  it("rejects oversized files before calling the backend", async () => {
    const bigPhoto = { name: "huge.png", type: "image/png", size: 6 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) };
    await assert.rejects(
      uploadAssetDirect({ sigmaId: "BA-3615", kind: "photo", file: bigPhoto, apiClient: { post: async () => { throw new Error("must not call"); } } }),
      /5 MB/,
    );
  });

  it("skips PUT and returns 'You already stored it.' when backend detects a duplicate SHA-256", async () => {
    let putCalled = false;
    const result = await uploadAssetDirect({
      sigmaId: "BA-3615",
      kind: "photo",
      file: fakeFile(TINY_PNG, "renamed-copy.png", "image/png"),
      apiClient: {
        post: async (path) => {
          assert.ok(path.endsWith("/upload-url"));
          return {
            alreadyStored: true,
            duplicate: true,
            message: "You already stored it.",
            file: {
              url: "https://assets.example.com/assets/products/BA-3615/front-deadbeef.png",
              duplicate: true,
              alreadyStored: true,
              verified: true,
            },
          };
        },
      },
      fetchImpl: async () => {
        putCalled = true;
        throw new Error("must not PUT duplicate");
      },
    });
    assert.equal(putCalled, false);
    assert.equal(result.mode, "already_stored");
    assert.equal(result.alreadyStored, true);
    assert.equal(result.duplicate, true);
    assert.equal(result.message, "You already stored it.");
  });

  it("wires ImageUploader and WebsiteProducts cleanly with zero R2 secrets", async () => {
    const [directSrc, uploaderSrc, wpSrc] = await Promise.all([
      readFile(join(root, "client/src/lib/directUpload.js"), "utf8"),
      readFile(join(root, "client/src/components/ui/ImageUploader.jsx"), "utf8"),
      readFile(join(root, "client/src/pages/WebsiteProducts.jsx"), "utf8"),
    ]);
    for (const src of [directSrc, uploaderSrc, wpSrc]) {
      assert.ok(!src.includes("R2_SECRET_ACCESS_KEY"));
      assert.ok(!src.includes("R2_ACCESS_KEY_ID"));
      assert.ok(!src.includes("R2_ACCOUNT_ID"));
    }
    assert.ok(uploaderSrc.includes("uploadAssetWithFallback"));
    assert.ok(uploaderSrc.includes('uploadPath = "/uploads"'));
    assert.ok(wpSrc.includes("uploadAssetWithFallback"));
    assert.ok(wpSrc.includes("sigmaId={sigmaId}"));
  });
});
