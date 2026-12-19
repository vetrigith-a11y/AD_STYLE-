# AD STYLES website (React + Vite)

The AD STYLES shop site, converted from a single `index.html` (HTML, CSS and JavaScript in one file) to React + Vite.
The design and behaviour are unchanged: the React version renders the same markup, uses the same CSS, and runs the
same 3D and shop code. The untouched original is kept next to this folder in `ad-styles-website-original-backup/`.

## Run it
Needs Node.js 18 or newer.

```
npm install
npm run dev        # development server, http://localhost:5173
npm run build      # production build into dist/
npm run preview    # serve the production build, http://localhost:4173
```

On Windows you can also double-click `START-WEBSITE.bat`. It installs the packages on first run, then starts the dev server.

Do not open `index.html` directly from the folder: the site has to be served (by Vite in development, or by your host).

Libraries that load from cdn.jsdelivr.net at pinned versions, exactly as before:
- Three.js r147 (with GLTFLoader and OrbitControls), loaded only when a 3D section comes near the screen
- GSAP 3.12.5 with ScrollTrigger
- Lenis 1.1.13 (smooth wheel scrolling on computers)

An internet connection is needed for these and for the Google Fonts.

## Project structure
```
index.html                    page shell (fonts, the critical inline style), mounts React into #root
public/assets/images/         product photographs (served as /assets/images/...)
public/assets/models/         3D files: avatar.glb, avatar-mobile.glb, garments/*.glb, manifest.json
src/main.jsx                  React entry, imports all styles
src/App.jsx                   page layout; starts the site scripts once after the first render
src/components/
  LogoDefs.jsx                shared SVG logo, gradients and clip paths
  ScrollProgress.jsx          top progress bar
  Navbar.jsx                  top bar, section links, saved items, bag, phone menu
  Homepage.jsx                <main>: all sections in order
  Header.jsx                  hero: the logo assembles as you scroll
  Marquee.jsx                 scrolling word strip
  Rack3D.jsx                  the rack: 3D garment on a hanger (drag to turn, zoom, front/back)
  ProductListing.jsx          hosts for the shirt/T-shirt rooms, trouser/jeans grids and the shoe wall
  Studio3D.jsx                3D Studio: rigged avatar wearing 3D garments (views, zoom, 360°)
  ProductDetails.jsx          product page and quick view
  BagDrawer.jsx               bag / saved drawer
  Contact.jsx, Footer.jsx     contact section and footer
  Toast.jsx                   status messages
src/styles/                   the original stylesheet split into 17 files, imported in the original order by index.css
src/data/store.js             STORE/ITEMS (filled from the admin API), sizes, care text, photo geometry
src/data/catalog.js           loads the published products from the admin API
src/scripts/
  site.js                     starts everything in the original order
  core/                       utils, smooth scrolling (GSAP + Lenis), #perf frame meter
  shop/                       product helpers, wishlist, bag, product page, cards and grids, showrooms, rooms, shoe wall
  three/                      rack3D.js, studio3D.js, tshirtRail3D.js (Three.js scenes)
  hero.js, nav.js, marquee.js, contact.js
```

### How React and the original scripts fit together
React renders the markup once. After that, `initSite()` (in `src/App.jsx`) runs the site's original scripts, which
work directly on those elements: they build the product rooms and grids, the 3D scenes, the bag and the product page.
`App` holds no React state, so React never re-renders and never overwrites what those scripts draw. `<StrictMode>` is
not used because in development it mounts everything twice, which would start each WebGL scene twice.

## Where the shop data lives
- **Products:** loaded at startup from the AD STYLE admin API, `GET /api/public/website/products`
  (`src/data/catalog.js`). Local development uses the backend on port 5000.
  Only products published in the admin appear: switched on for the website **and** linked to their original Sigma
  product ID. Nothing is typed into the site any more, and nothing is shown if the API cannot be reached.
- **Stock:** live from the shop's billing system (Sigma) on every page load. Out-of-stock products are shown but
  cannot be added to the bag; low stock shows "Only N left".
- **Prices:** shown only when confirmed in the admin; otherwise "Ask for price on WhatsApp".
- **Photos:** paths saved in the admin as `img/...` and `models/...` point to `public/assets/images/` and
  `public/assets/models/`; photos uploaded in the admin are served by the admin API.
- **Product gallery:** saved gallery photos from the admin are included in the product viewer alongside the existing colour photos.
- **CORS:** the site's address must be in `CLIENT_ORIGIN` in the admin's `server/.env`.
- **Production API routing:** production API requests use same-origin `/api` and `/uploads` paths, routed by `vercel.json` to the shared Railway backend. Do not set `VITE_API_BASE_URL` in Vercel.
- **3D models:** `public/assets/models/manifest.json` lists the avatar and the garment models. See
  `public/assets/models/README.txt` for the model rules.
- **Orders:** the bag and saved items are kept in the browser (localStorage). Orders go out as a WhatsApp message.

## Deploying
`vercel.json` keeps the original cache headers for `.glb` files and product photos. On Vercel, choose the Vite preset
(build command `npm run build`, output folder `dist`).

## Do not commit
`node_modules/`, `dist/`, `.env` and any keys or passwords (see `.gitignore`).
