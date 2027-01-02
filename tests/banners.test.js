import assert from "node:assert/strict";
import test from "node:test";
import {
  createBanner,
  deleteBanner,
  listBanners,
  reorderBanners,
  setBannerActive,
  updateBanner,
} from "../server/src/services/webDb.js";

test("StoreBanners SQL repository maps rows, enforces integer IDs, and handles CRUD cleanly", async () => {
  const sampleRow = {
    BannerId: 7,
    Title: "Festive Drop",
    Description: "Up to 50% off",
    Image: "https://cdn.example.com/hero.webp",
    ButtonText: "Shop now",
    Link: "/collections/footwear",
    SortOrder: 0,
    IsActive: 1,
    CreatedAt: new Date("2027-01-02T00:00:00Z"),
    UpdatedAt: new Date("2027-01-02T00:00:00Z"),
  };

  const calls = [];
  const fakePool = {};
  const fakeQuery = async (_runner, text, params) => {
    calls.push({ text, params });
    if (text.includes("MAX(SortOrder)")) return [{ maxOrder: 2 }];
    if (text.includes("SELECT COUNT(*)")) return [{ cnt: 2 }];
    if (text.includes("DELETE FROM dbo.StoreBanners")) return [{ BannerId: 7 }];
    return [sampleRow];
  };
  const opts = { getPool: async () => fakePool, queryFn: fakeQuery };

  const listed = await listBanners({ activeOnly: true, ...opts });
  assert.equal(listed.length, 1);
  assert.equal(listed[0]._id, "7");
  assert.equal(listed[0].id, 7);
  assert.equal(listed[0].active, true);
  assert.ok(calls.at(-1).text.includes("WHERE IsActive = 1"));

  const created = await createBanner({
    title: "Festive Drop",
    description: "Up to 50% off",
    image: "https://cdn.example.com/hero.webp",
    buttonText: "Shop now",
    link: "/collections/footwear",
    active: true,
  }, opts);
  assert.equal(created._id, "7");
  assert.equal(calls.at(-1).params.sortOrder[1], 3); // maxOrder(2) + 1

  assert.equal(await updateBanner("bad-id", { title: "x", image: "x" }, opts), null);
  assert.equal(await setBannerActive("not-int", true, opts), null);
  assert.equal(await deleteBanner("0", opts), false);

  const updated = await updateBanner("7", { title: "Festive Drop", description: "", image: "https://cdn.example.com/hero.webp", buttonText: "", link: "", active: false }, opts);
  assert.equal(updated._id, "7");

  const toggled = await setBannerActive("7", false, opts);
  assert.equal(toggled._id, "7");

  const deleted = await deleteBanner("7", opts);
  assert.equal(deleted, true);

  await assert.rejects(
    () => reorderBanners(["1", "1"], { runTx: async (fn) => fn(fakePool), queryFn: fakeQuery }),
    /every banner exactly once/,
  );
  const reordered = await reorderBanners(["2", "1"], { runTx: async (fn) => fn(fakePool), queryFn: fakeQuery });
  assert.equal(reordered.length, 1);
});
