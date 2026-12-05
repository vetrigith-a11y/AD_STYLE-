# AD STYLE Admin

The protected admin dashboard for the AD STYLE men's wear and footwear store. It is a separate app that shares the storefront's MongoDB database (`ad_style`) and its `products` collection, so changes made here appear on the storefront (`../AD-STYLE-2`).

- `server/`: Express + Mongoose API on port **5000** (`/api/admin/*` needs a sign-in; `/api/public/*` is for the storefront)
- `client/`: React 19 + Vite + Tailwind CSS 4 + Framer Motion + Recharts + Lucide, on port **5174**
- `tests/`: end-to-end API tests against a throwaway database

## First-time setup

```sh
npm install

# 1. API config: copy the example and set a long random JWT_SECRET
cp server/.env.example server/.env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # paste into JWT_SECRET

# 2. Load the existing catalogue into MongoDB (storefront's own seed, run once).
#    In ../AD-STYLE-2: copy server/.env.example to server/.env (MONGODB_URI=mongodb://127.0.0.1:27017/ad_style), then
cd ../AD-STYLE-2 && npm run seed && cd -

# 3. Create the store categories (idempotent)
npm run seed:categories

# 4. Create the owner account (the password is prompted, hidden). Sign in with the username (any case) or the email.
npm run create-admin -- --username ezhil --name "Ezhil" [--email you@adstyle.in]

# 5. Run
npm run dev        # API :5000 + admin :5174, then open http://localhost:5174
```

`npm run create-admin` with an existing username or email resets that account's password and signs out its sessions.

Password rules come from `PASSWORD_POLICY` in `server/.env`:
- `strict` (the default): at least 10 characters, with letters and a number.
- `basic`: at least 4 characters. This is weaker, so switch back to `strict` before the dashboard is reachable from the internet.

## What's included

| Module | Notes |
| --- | --- |
| Dashboard | Revenue, orders, products, customers, pending and low-stock cards. The % change compares the last 30 days with the 30 before, and is hidden when there's no earlier data. Also: revenue and order charts (daily/weekly/monthly/yearly), recent orders, low-stock alerts, best sellers, sales by category, revenue breakdown. |
| Products | Search, filter and sort. Add/edit with multiple images per colour, regular and sale price, brand, SKU, apparel/waist/footwear/custom sizes, stock per colour × size, featured/new-arrival flags, publish/unpublish. Delete asks for confirmation. |
| Categories | Add, edit and delete, with images, visibility and display order. A category that still has products can't be deleted. |
| Orders | Search, status/payment/date filters and CSV export. Order detail has items, address, payment, shipping and tracking, a timeline and internal notes. Status moves pending → confirmed → processing → shipped → delivered. Shipping needs a courier and tracking number. Cancelling needs a reason and is only possible before shipping. Includes manual order creation and a print/PDF invoice. |
| Customers | Search, segments and registration-date filter. Each profile shows lifetime orders, spend, average order value, addresses and order history. Customers can be blocked. |
| Inventory | Stock per variant, low/out-of-stock filters, increase/decrease/set adjustments (a reason is required), and the full movement history. |
| Coupons | Percentage or fixed discounts, minimum order, maximum discount, start/end dates, usage limit, on/off. |
| Banners | Upload, title, description, button and link, display order, on/off, live preview. |
| Reviews | Moderation: approve, hide, reply, delete. |
| Reports | CSV exports: sales by day, orders, product performance, inventory, stock movements, customers. |
| Settings | Store info, logo, contact details, GSTIN, shipping fee, invoice footer, dashboard background, profile, password change, notification preferences, team members and roles (owner only). |

### How stock works

- Stock is tracked per colour/size **variant**. Products imported from the storefront start untracked: open the product and switch on **Track stock** to enter quantities.
- Placing an order deducts stock atomically and refuses anything not in stock. Cancelling restores the stock once, and frees the coupon use.
- Product-form stock edits are applied as differences, so a sale made while the form is open is not overwritten.
- Each change is written to the stock history. The storefront's `unavailableSizes` field is kept in sync.

### Roles

| | Owner | Manager | Staff |
| --- | :-: | :-: | :-: |
| View everything | ✓ | ✓ | ✓ |
| Orders, stock adjustments, review moderation | ✓ | ✓ | ✓ |
| Products, categories, customers, coupons, banners, reports | ✓ | ✓ | |
| Store settings, admin team | ✓ | | |

The API enforces every permission. The UI only hides actions a role can't take.

### Security

- Passwords are hashed with bcrypt. The session is an httpOnly, `SameSite=Strict` cookie holding a JWT, and changing a password signs out every other session.
- An account locks for 15 minutes after 5 wrong passwords, and failed sign-ins are rate-limited per IP.
- Admin writes must come from the same origin (CSRF defence). Every request body is validated with zod.
- Uploads are checked by their file contents (JPG/PNG/WebP/AVIF only, 5 MB maximum) and given random names.
- CSV exports are protected against spreadsheet formula injection.
- No secrets reach the frontend.

## Storefront integration (`/api/public`, CORS for `CLIENT_ORIGIN`)

| Endpoint | Purpose |
| --- | --- |
| `GET /api/public/store` | Store name, logo, contact details, shipping fee |
| `GET /api/public/banners` | Active banners, in order |
| `GET /api/public/categories` | Active categories |
| `GET /api/public/products/:id/availability` | In stock / low stock per variant (no counts exposed) |
| `GET/POST /api/public/products/:id/reviews` | Approved reviews / submit a review for moderation |
| `POST /api/public/coupons/validate` | Check a coupon against a subtotal |
| `POST /api/public/orders` | Checkout (cash on delivery only, rate-limited; prices come from the database) |

The storefront doesn't call these yet: its bag lives in the browser and it has no checkout. They're ready for when it does. Online payments need a payment gateway, which isn't configured, so the public checkout accepts cash on delivery only.

The one storefront change made: `AD-STYLE-2/server/src/controllers/productsController.js` now hides products whose `status` is `draft`.

## Sigma billing database (SQL Server)

The dashboard reads the shop's Sigma billing database (`AD_STYLES2026`) **read-only**. It connects from the backend only, over Tailscale, as the login `adstyle_web_ro`, which can `SELECT` exactly 7 tables and nothing else. The schema evidence and the decisions behind this are in [docs/SIGMA-INSPECTION-REPORT.md](docs/SIGMA-INSPECTION-REPORT.md).

**Setup:** fill in the `SQL_*` variables in `server/.env` (see `server/.env.example`; the password lives only in `.env`). Tailscale must be connected.

| Command | What it does |
| --- | --- |
| `npm run sql:verify` | One connection as `adstyle_web_ro`: checks the login, SELECT-only on the 7 tables, that writes and procedures are blocked, and `sp_executesql`. Prints PASS/FAIL. |
| `npm run sql:inspect` | Schema inspection report into `server/sql-inspection/` (git-ignored; customer details masked). |
| `npm run sigma:validate-ids` | Checks that every product ID the API returns equals `Master_Inventory_Product.ID` exactly. |
| `npm test` | Includes live Sigma API tests (`tests/sigma.test.js`); they're skipped if SQL Server is unreachable. |

**Admin API (`/api/admin/sigma/*`):** sign-in required, read-only, `503` when SQL Server is unreachable.

| Endpoint | Purpose |
| --- | --- |
| `GET /sigma/health` | Connection status and server version. |
| `GET /sigma/products?search=&category=&stock=all\|in\|low\|out\|negative&sort=&page=&limit=` | Paginated products. Search matches the exact Sigma ID first, then name and short name. |
| `GET /sigma/products/:id` | One product by **exact** ID, plus a ledger check and its last 50 stock movements. |
| `GET /sigma/categories` | Category list with counts. |
| `GET /sigma/stock/summary` | In/low/out/negative counts, using the **Sigma low-stock threshold** setting (default 5), plus a live check that Stock equals the ledger. |
| `GET /sigma/sales/channels?from=&to=` | Offline (Sigma bills) and online (website orders) **separately**. The combined total is withheld until cancellation and duplicate rules are verified. |
| `GET /sigma/sales/daily` · `GET /sigma/sales/top-products` | Offline sales per day, and best sellers by units. |
| `GET /sigma/mapping` · `PUT/DELETE /sigma/mapping/:productId` | Website product ↔ Sigma ID links. Only exact existing IDs are accepted; unlinked products show as "unmatched". |

**Storefront catalogue (all Sigma categories).** Admins choose which Sigma products customers see:
- **Review & publish:** in **Sigma Products**, use **Review** for one product, or tick several and click **Publish on website**. Nothing is published by default.
- **What the admin sets:** the name shown to customers, the brand (pre-filled from Sigma `Kind`), an optional category override (e.g. "Accessories" for belts and wallets), a description, and **photos** (existing upload storage). Products without photos show "Photo coming soon".
- **Where it's stored:** these decisions are in MongoDB `sigma_listings`, keyed by the exact Sigma ID. Stock, category and type always come live from Sigma.
- **Public API, read-only, CORS for `CLIENT_ORIGIN`:**
  - `GET /api/public/catalog/categories`: categories from Sigma `Category`, types from `Variety`, case-normalised.
  - `GET /api/public/catalog/products?category=&subcategory=&search=&availability=all|in_stock&sort=&page=`
  - `GET /api/public/catalog/products/:sigmaId` (exact ID)
- **Never sent to customers:** cost, rack, branch, company, stock counts above the low-stock level, or customer data. Prices are sent only when the owner turns on **Settings → Show Sigma prices** (off by default).
- **Storefront (`AD-STYLE-2`):** a new **"Shop all"** section (`#shop-all`) with category tabs, type chips, search (name/brand/exact ID), an in-stock filter, a detail view, and WhatsApp enquiry. Set `VITE_ADMIN_API_URL` to this API's URL (default `http://localhost:5000`).

**Not shown yet (unverified):** prices (`OtherInfo3`/`OtherInfo5` still need checking against Sigma), purchase cost (never shown), per-size stock (`Master_Batch` isn't granted). Nothing writes to Sigma, and MongoDB stock is never changed by this integration.

## AD STYLES website (`ad-styles-website/`)

The 3D website loads its products from this API. It has no product list of its own any more.

- **Admin → Website:** shows every website product. Each one can have:
  - a category, name, description, fabric, fit, details and sizes;
  - colours with photos, a card, detail and rail cut-out photo;
  - an optional 3D model;
  - a featured-on-rail setting and rail order;
  - a price and MRP with a **Price confirmed** switch;
  - a **Show on the website** switch;
  - a link to its exact Sigma ID.
- **Hidden by default:** a product appears only after you switch on **Show on the website**.
- **Prices:** shown only when confirmed. Otherwise the site says "Ask for price on WhatsApp" and the product can't be added to the bag. Changing a price switches confirmation off again.
- **Stock:** comes only from the linked Sigma product, read live. With no link, or if Sigma is offline, the site says "Ask in store for stock". MongoDB stock is never used for the website. Several designs may share one Sigma lot.
- **Public API (read-only, GET only):**
  - `GET /api/public/website/products` (JSON)
  - `GET /api/public/website/catalog.js`: the same data as a script the site loads.
- **What the API never sends:** Sigma IDs, exact stock above the low-stock level, cost or internal fields.
- **API address:** the site uses the same computer on port 5000. For a live site, set `window.ADS_API` (see the comment near the bottom of `index.html`).
- **Admin photo previews:** the API serves the site's `img/` and `models/` folders read-only at `/website-files/`.
- **Data migration:** `npm run migrate:website-fields` and `npm run import:website-products -- --from <old index.html>`. Both are dry runs unless you add `--apply`, and both are already done.

## Production

```sh
npm run build                    # builds client/dist
NODE_ENV=production npm start    # the API also serves the built admin app
```

Behind HTTPS, set `COOKIE_SECURE=true`. Set `PUBLIC_URL` to the API's public address, so uploaded image URLs work on the storefront.

## Tests

```sh
npm test
```

This runs the end-to-end API tests (68, including the live Sigma and website tests) against `mongodb://127.0.0.1:27017/ad_style_admin_test`, which is created and dropped by the tests. The store database is never touched. Covered: auth, roles, CSRF, CRUD, overselling, the order status flow, cancellation restoring stock, coupon limits, concurrent stock edits, reports and the public endpoints.

## Charts

Chart colours were checked for colour-blind separation, lightness and contrast on the dark glass surface: series 1 `#e0661a`, series 2 `#3987e5`. Every chart has a table view.
