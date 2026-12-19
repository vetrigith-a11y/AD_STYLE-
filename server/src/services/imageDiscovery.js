import { createHash } from "node:crypto";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http.js";
import * as files from "./websiteFiles.js";

const REQUIRED_MATCH_FIELDS = ["brand", "model", "design", "colour"];
const MAX_RESULTS = 24;
const REQUEST_TIMEOUT_MS = 15000;

const text = (value) => (typeof value === "string" ? value.trim() : "");
const normalize = (value) => text(value).normalize("NFKC").replace(/\s+/g, " ").toLocaleLowerCase();

function detailValue(details, labels) {
  const match = (details || []).find((item) => labels.test(text(item.label)));
  return text(match?.value);
}

export function productIdentity(product) {
  const savedColours = (product.colors || []).map((item) => text(item.name)).filter(Boolean);
  const identity = {
    productId: product._id,
    sigmaId: product.sigmaId,
    sku: text(product.sku),
    name: text(product.displayName || product.name),
    brand: text(product.brand),
    model: detailValue(product.details, /^(model|model\s*(?:no|number|#)|style\s*code|article\s*(?:no|number))$/i) || text(product.model),
    category: text(product.websiteCategory || product.category || product.type || product.kind),
    colour: text(product.colour || (savedColours.length === 1 ? savedColours[0] : "")),
    design: detailValue(product.details, /^(design|pattern|print|graphic|motif)$/i),
  };
  identity.missingFields = REQUIRED_MATCH_FIELDS.filter((field) => !identity[field]);
  return identity;
}

/** Match only exact structured evidence; visual similarity or a provider score cannot verify identity. */
export function classifyCandidate(identity, candidate) {
  const mismatches = REQUIRED_MATCH_FIELDS.filter((field) =>
    identity[field] && candidate[field] && normalize(identity[field]) !== normalize(candidate[field]));
  if (mismatches.length) return { status: "rejected", mismatches };

  const missingFields = REQUIRED_MATCH_FIELDS.filter((field) => !identity[field] || !candidate[field]);
  if (missingFields.length) return { status: "insufficient_information", missingFields };

  if (candidate.authoritativeProductEvidence !== true) return { status: "possible", missingFields: [] };
  return { status: "verified_exact", missingFields: [] };
}

function secureUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function normalizeWebDetectionResults(payload) {
  const detection = payload?.responses?.[0]?.webDetection;
  const candidates = new Map();
  const add = (result, page, matchType) => {
    const imageUrl = secureUrl(result?.url);
    if (!imageUrl) return;
    const pageUrl = secureUrl(page?.url);
    const key = imageUrl.href;
    const current = candidates.get(key);
    const candidate = {
      id: createHash("sha256").update(key).digest("hex").slice(0, 20),
      imageUrl: key,
      sourceUrl: pageUrl?.href || key,
      sourceWebsite: pageUrl?.hostname || imageUrl.hostname,
      sourceTitle: text(page?.pageTitle),
      matchType,
      matchStatus: "possible",
      brand: "",
      model: "",
      design: "",
      colour: "",
      confidence: null,
      imageQuality: "not_reported",
      usagePermission: "unknown",
      importAllowed: false,
    };
    if (!current || (current.matchType === "visually_similar" && matchType !== "visually_similar")) {
      candidates.set(key, candidate);
    } else if (!current.sourceTitle && candidate.sourceTitle) {
      candidates.set(key, { ...current, sourceUrl: candidate.sourceUrl, sourceWebsite: candidate.sourceWebsite, sourceTitle: candidate.sourceTitle });
    }
  };

  for (const page of detection?.pagesWithMatchingImages || []) {
    for (const image of page.fullMatchingImages || []) add(image, page, "full_image_match");
    for (const image of page.partialMatchingImages || []) add(image, page, "partial_image_match");
  }
  for (const image of detection?.visuallySimilarImages || []) add(image, null, "visually_similar");

  return [...candidates.values()].slice(0, MAX_RESULTS);
}

export function assertImageDiscoveryEnabled({
  apiKey = env.googleVisionApiKey,
  enabled = env.googleVisionWebDetectionEnabled,
} = {}) {
  if (!enabled) throw new HttpError(503, "Google Web Detection is disabled. No image search was made.");
  if (!apiKey) throw new HttpError(503, "Google Web Detection is approved for preview-only use but is not configured on the server.");
}

export async function searchGoogleWebDetection({
  product,
  referenceImageSrc,
  reserveUsage,
  apiKey = env.googleVisionApiKey,
  enabled = env.googleVisionWebDetectionEnabled,
  fetchImpl = fetch,
}) {
  assertImageDiscoveryEnabled({ apiKey, enabled });

  const image = await files.readReferenceImage(product.sigmaId, referenceImageSrc);
  const usage = await reserveUsage();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl("https://vision.googleapis.com/v1/images:annotate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        requests: [{
          image: image.content ? { content: image.content } : { source: { imageUri: image.imageUri } },
          features: [{ type: "WEB_DETECTION", maxResults: MAX_RESULTS }],
        }],
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw new HttpError(504, "Google Web Detection timed out. No image was imported.");
    throw new HttpError(502, "Google Web Detection could not be reached. No image was imported.");
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) throw new HttpError(502, `Google Web Detection returned HTTP ${response.status}. No image was imported.`);
  const payload = await response.json();
  if (payload?.responses?.[0]?.error) throw new HttpError(502, "Google Web Detection could not analyze the reference image.");

  return {
    provider: "Google Cloud Vision Web Detection",
    target: productIdentity(product),
    exactMatches: [],
    possibleMatches: normalizeWebDetectionResults(payload),
    usage,
    usagePermission: "unknown",
    notice: "Visual results are leads only. Web Detection does not verify the exact model, design, colour or reuse rights; these images are preview-only.",
  };
}
