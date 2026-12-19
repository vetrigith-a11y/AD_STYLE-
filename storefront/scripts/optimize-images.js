import { readdir, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import sharp from "sharp";

const roots = [
  resolve("public/assets/images"),
  resolve("public/assets/products"),
];
const imageExtensions = new Set([".jpg", ".jpeg", ".png"]);

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const results = [];
for (const root of roots) {
  let files = [];
  try {
    files = await walk(root);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const file of files) {
    if (!imageExtensions.has(extname(file).toLowerCase())) continue;
    const output = file.replace(/\.(jpg|jpeg|png)$/i, ".webp");
    const before = (await stat(file)).size;
    await sharp(file)
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 5 })
      .toFile(output);
    const after = (await stat(output)).size;
    results.push({
      file: file.replaceAll("\\", "/"),
      before,
      after,
      bytesSaved: before - after,
    });
  }
}

const before = results.reduce((sum, item) => sum + item.before, 0);
const after = results.reduce((sum, item) => sum + item.after, 0);
console.log(JSON.stringify({
  converted: results.length,
  beforeBytes: before,
  afterBytes: after,
  bytesSaved: before - after,
  results,
}, null, 2));
