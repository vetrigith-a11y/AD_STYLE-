# AD STYLES website

This is the latest optimised build, the same as the private preview (version 3, "Performance pass"). It is a static site with no build step.

- `index.html`: the whole site, with its HTML, CSS and JavaScript in one file.
- `img/`: product photographs.
- `models/`: 3D files (`avatar.glb`, `avatar-mobile.glb`, `garments/`, `manifest.json`).
- `vercel.json`: headers for the 3D files and images, used if you deploy on Vercel.

Libraries load from cdn.jsdelivr.net at exact versions:
- Three.js r147
- GSAP 3.12.5 with ScrollTrigger
- Lenis 1.1.13

You need an internet connection the first time you open the site.

## Open and run in VS Code
1. Unzip, then in VS Code choose **File → Open Folder…** and pick `ad-styles-website`.
2. Install the recommended extension **Live Server** (VS Code offers it from `.vscode/extensions.json`).
3. Right-click `index.html` and choose **Open with Live Server**. The site opens at `http://127.0.0.1:5500`.

If you don't want Live Server, open a terminal in this folder and run either:
- `npx serve .`
- `python3 -m http.server 5500`

Do not double-click `index.html`. Opened as a `file://` page, the browser blocks the 3D files, so the rack, the rail and the Studio cannot load.

## Where the shop data lives (for the backend)
- **Products:** the catalogue is the `STORE` object in `index.html` (search `var STORE={`). It holds the shirts, T-shirts, trousers, jeans and shoes: id, code, name, price, MRP, sizes, stock flags and photos.
- **Draft data:** all prices are sample data. The Black Oversized Tee (TS-10) also has placeholder text (search `PH_TS10`).
- **Orders:** the bag and saved items are kept in the browser. Orders go out as a WhatsApp message.

A backend would normally:
1. Serve this product list from a database, for example `GET /api/products`.
2. Have the page fetch it instead of using the built-in `STORE`.
3. Add an admin dashboard to edit products, prices, stock and photos.

## Do not commit
`node_modules/`, `.env` and any keys or passwords (see `.gitignore`).
