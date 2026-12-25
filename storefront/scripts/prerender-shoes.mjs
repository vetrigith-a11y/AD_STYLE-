import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distHtmlPath = resolve(root, "dist/index.html");
const shoesDir = resolve(root, "dist/shoes");
const shoesHtmlPath = resolve(shoesDir, "index.html");

let html = readFileSync(distHtmlPath, "utf8");
html = html
  .replace(
    /<title>[^<]*<\/title>/,
    "<title>Men's Shoes in Trichy — AD STYLES Footwear Collection</title>",
  )
  .replace(
    /<meta name="description" content="[^"]*">/,
    '<meta name="description" content="Browse men\'s sneakers, street shoes, leather shoes &amp; derbies at AD STYLES, Tennur, Trichy. Try in 3D online or WhatsApp +91 89735 45849.">',
  )
  .replace(
    '<link rel="canonical" href="https://www.adstyletrichy.com/">',
    '<link rel="canonical" href="https://www.adstyletrichy.com/shoes">',
  )
  .replace(
    '<meta property="og:url" content="https://www.adstyletrichy.com/">',
    '<meta property="og:url" content="https://www.adstyletrichy.com/shoes">',
  )
  .replace(
    '<meta property="og:title" content="AD STYLES — Men\'s Dress Shop in Tennur, Trichy">',
    '<meta property="og:title" content="Men\'s Shoes in Trichy — AD STYLES Footwear">',
  )
  .replace(
    "<h1>AD STYLES — Men's Dress Shop in Tennur, Trichy</h1>",
    "<h1>Men's Shoes &amp; Footwear in Tennur, Trichy — AD STYLES</h1>",
  );

mkdirSync(shoesDir, { recursive: true });
writeFileSync(shoesHtmlPath, html, "utf8");
console.log("Generated dist/shoes/index.html with canonical https://www.adstyletrichy.com/shoes");
