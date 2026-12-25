import assert from "node:assert/strict";
import test from "node:test";
import { buildBatchSummary, isRealSize } from "../src/services/sigma.js";

test("isRealSize accepts valid garment, pant waist, and shoe sizes", () => {
  for (const size of ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "FREE", "Free Size", "M-XL", "28", "30", "32", "34", "36", "38", "40", "42", "6", "7", "8", "9", "10", "11", "8.5", "UK 8", "EU 42"]) {
    assert.equal(isRealSize(size), true, `Expected valid size: ${size}`);
  }
});

test("isRealSize rejects prices and non-size Sigma codes like 950", () => {
  for (const bad of ["", "-", "ALL", "NONE", "950", "799", "1499", "950.00", "₹950", "Rs 950", "0", "1", "2", "100", "250"]) {
    assert.equal(isRealSize(bad), false, `Expected rejected size: ${bad}`);
  }
});

test("buildBatchSummary drops price-like ledger fallback size 950", () => {
  const rows = [
    { BatchNo: "B1", inQty: 4, outQty: 0, soldQty: 0, ledgerSize: "950", ledgerColour: "" },
    { BatchNo: "B2", inQty: 2, outQty: 0, soldQty: 0, ledgerSize: "XL", ledgerColour: "BLACK" },
  ];
  const summary = buildBatchSummary(rows, new Map(), false);
  assert.equal(summary.withoutSize, 1);
  assert.deepEqual(
    summary.sizes.map((s) => s.size),
    ["", "XL"],
  );
});
