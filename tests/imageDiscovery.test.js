import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyCandidate, normalizeWebDetectionResults, productIdentity, searchGoogleWebDetection } from "../server/src/services/imageDiscovery.js";
import { HttpError } from "../server/src/utils/http.js";

const target = { brand: "Acme", model: "Runner 42", design: "Panelled", colour: "Black / White" };

describe("exact product image evidence", () => {
  it("does not promote visually similar web results to verified exact matches", () => {
    const result = classifyCandidate(target, {
      ...target,
      authoritativeProductEvidence: false,
    });
    assert.equal(result.status, "possible");
  });

  it("rejects known model, design, or colour mismatches", () => {
    for (const candidate of [
      { ...target, brand: "Other brand" },
      { ...target, model: "Runner 43" },
      { ...target, design: "Smooth" },
      { ...target, colour: "All black" },
    ]) {
      assert.equal(classifyCandidate(target, candidate).status, "rejected");
    }
  });

  it("requires complete target and candidate attributes before verification", () => {
    assert.deepEqual(classifyCandidate({ ...target, model: "" }, target), {
      status: "insufficient_information",
      missingFields: ["model"],
    });
    assert.equal(classifyCandidate(target, { ...target, authoritativeProductEvidence: true }).status, "verified_exact");
  });

  it("does not infer model or design from SKU and free-form description", () => {
    const identity = productIdentity({
      _id: 12,
      sigmaId: "BA-1234",
      sku: "MODEL-42",
      name: "Acme Runner",
      brand: "Acme",
      websiteCategory: "shoes",
      colour: "",
      colors: [{ name: "Black" }, { name: "White" }],
      description: "Panelled running shoe",
      details: [],
    });
    assert.equal(identity.model, "");
    assert.equal(identity.design, "");
    assert.deepEqual(identity.missingFields, ["model", "design", "colour"]);
  });

  it("uses explicit Sigma model data and saved product details as identity fields", () => {
    const identity = productIdentity({
      _id: 12,
      sigmaId: "BA-1234",
      name: "Acme Runner",
      brand: "Acme",
      model: "Runner 42",
      colour: "Black / White",
      details: [{ label: "Design", value: "Panelled" }],
      colors: [],
    });
    assert.equal(identity.brand, "Acme");
    assert.equal(identity.model, "Runner 42");
    assert.equal(identity.design, "Panelled");
    assert.deepEqual(identity.missingFields, []);
  });

  it("normalizes secure image previews as possible-only with unknown usage rights", () => {
    const candidates = normalizeWebDetectionResults({
      responses: [{
        webDetection: {
          pagesWithMatchingImages: [{
            url: "https://shop.example/products/item",
            pageTitle: "Product image",
            fullMatchingImages: [{ url: "https://cdn.example/image.jpg" }],
          }],
          visuallySimilarImages: [
            { url: "https://cdn.example/image.jpg" },
            { url: "http://insecure.example/image.jpg" },
          ],
        },
      }],
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].matchStatus, "possible");
    assert.equal(candidates[0].usagePermission, "unknown");
    assert.equal(candidates[0].importAllowed, false);
    assert.equal(candidates[0].confidence, null);
    assert.equal(candidates[0].sourceWebsite, "shop.example");
  });

  it("does not reserve usage or make a provider request when discovery is disabled or unconfigured", async () => {
    let reservations = 0;
    let requests = 0;
    const options = {
      product: {},
      referenceImageSrc: "",
      reserveUsage: async () => { reservations += 1; },
      fetchImpl: async () => { requests += 1; },
    };

    await assert.rejects(
      searchGoogleWebDetection({ ...options, enabled: false, apiKey: "configured" }),
      (error) => error instanceof HttpError && error.status === 503 && /disabled/.test(error.message),
    );
    await assert.rejects(
      searchGoogleWebDetection({ ...options, enabled: true, apiKey: "" }),
      (error) => error instanceof HttpError && error.status === 503 && /not configured/.test(error.message),
    );
    assert.equal(reservations, 0);
    assert.equal(requests, 0);
  });
});
