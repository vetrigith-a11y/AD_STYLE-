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
    '<link rel="canonical" href="https://www.adstyles.in/">',
    '<link rel="canonical" href="https://www.adstyles.in/shoes">',
  )
  .replace(
    '<meta property="og:url" content="https://www.adstyles.in/">',
    '<meta property="og:url" content="https://www.adstyles.in/shoes">',
  )
  .replace(
    '<meta property="og:title" content="AD STYLES — Men\'s Dress Shop in Tennur, Trichy">',
    '<meta property="og:title" content="Men\'s Shoes in Trichy — AD STYLES Footwear">',
  )
  .replace(
    "<h1>AD STYLES — Men's Dress Shop in Tennur, Trichy</h1>",
    "<h1>Men's Shoes &amp; Footwear in Tennur, Trichy — AD STYLES</h1>",
  )
  .replace(
    /<p>AD STYLES \(adstyles\.in\) is a men's clothing and footwear store[\s\S]*?<\/p>/,
    "<p>AD STYLES (adstyles.in) stocks men's sneakers, court shoes, street shoes, leather shoes, and derbies in UK sizes 6 to 11 at our store in Tennur, Tiruchirappalli (Trichy), Tamil Nadu (updated December 2026). Every pair connects to live store inventory and supports interactive 360-degree 3D inspection before you order online via Razorpay (UPI, cards, net banking) or visit us in Tennur. Serving Tennur, Thillai Nagar, Woraiyur, Srirangam, and Tiruchirappalli district with pan-India delivery available on request. For sizing help or instant stock checks, call or WhatsApp +91 89735 45849.</p>",
  );

mkdirSync(shoesDir, { recursive: true });
writeFileSync(shoesHtmlPath, html, "utf8");
console.log("Generated dist/shoes/index.html with canonical https://www.adstyles.in/shoes");
