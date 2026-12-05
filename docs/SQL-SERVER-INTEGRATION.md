# Sigma SQL Server integration: Phase 1 report

**Status (1 Dec 2026):** Phase 1 is partly done. The project side is inspected. The SQL Server side is **blocked**: the database can't be reached from this computer, and no read-only login has been provided. Phases 2–7 depend on that inspection, so nothing has been read from or written to `AD_STYLES2026`.

What is ready: a read-only connection layer and an inspection script. Once access exists, `npm run sql:inspect` produces the evidence Phases 2–3 need.

---

## 1. What I found in the project

| Area | Finding | Consequence for the integration |
| --- | --- | --- |
| Storefront (`AD-STYLE-2`) | React/Vite with an Express/Mongoose API. Products come from MongoDB (or `shared/catalog.js`), with ids like `sh-striped` and SKUs like `SH-01`. | No link to Sigma products exists yet. |
| Storefront checkout | **None.** The bag and saved items live in the browser. There is no order creation, no payment flow and no customer login. | There is no existing online-order flow to connect. One must be built, or Sigma's own online module used (see §4). |
| Admin dashboard (this project) | Express + MongoDB. Orders, customers, coupons and reports are real. Stock is kept **in MongoDB** (`products.variants[].stock`) and is deducted by admin-created orders and the public `POST /api/public/orders`. | This is a second, independent stock. Under the "one common stock" rule it must not be used alongside Sigma. Once Sigma is connected it must become read-only, mirroring Sigma, or be switched off (a decision for you, §6). |
| Authentication | Admin login with roles (owner / manager / staff), httpOnly session cookie, rate-limited sign-in. | Reused for the SQL reporting APIs: they will be admin-only. |
| SQL Server driver | Not used before. Now `mssql` 11 is installed (server only). | — |

## 2. What I found about the SQL Server

- **No SQL Server runs on this computer.** Only SQL Server Management Studio and client tools are installed.
- SSMS has a registered server **`136.185.1.212\SQLEXPRESS`**, using SQL login **`sigma`** with a saved encrypted password. I did **not** decrypt or use that password: it is Sigma's application login, and you didn't provide it for this work.
- `136.185.1.212` is a **public internet address**. From here it answers ping, but TCP 1433 is closed and the SQL Browser service (UDP 1434) doesn't reply. A `SQLEXPRESS` named instance normally listens on a *dynamic* port, so the actual port is unknown.

  > ⚠ **Security check for the shop's IT person.** If SQL Server is reachable from the internet on any port (for example the dynamic port, or a router port-forward), anyone can attempt to log in as `sigma` or `sa`. Your brief already rules this out ("do not expose SQL Server port 1433 publicly"). Please confirm that the router and Windows Firewall allow SQL Server **only** from the shop LAN or a VPN.

### Connectivity test, 1 Dec 2026 (confirmed address `192.168.1.3:51535`)

`server/.env` now holds `SQL_SERVER=192.168.1.3`, `SQL_PORT=51535`, `SQL_DATABASE=AD_STYLES2026` and `SQL_ENCRYPT=true`. `SQL_USER` and `SQL_PASSWORD` are empty placeholders.

| Check | Result |
| --- | --- |
| This PC's network | Wi-Fi `10.15.139.189`, network `10.15.128.0/20`, gateway `10.15.128.10`. Not the shop LAN (`192.168.1.x`). |
| Route to `192.168.1.3` | None. The traffic leaves via the default gateway and is dropped after the first hop. No VPN to the shop is connected (the only VPN adapter, VeePN, is a consumer VPN and is disconnected). |
| Ping `192.168.1.3` | No reply |
| TCP `192.168.1.3:51535` | Not reachable |
| SQL driver (`mssql`) | `ETIMEOUT: Failed to connect to 192.168.1.3:51535 in 15000ms`. It never reached the server, so **no login was attempted**. |
| Authentication | Not tested: no read-only login has been provided, and the server can't be reached. |

Run the test from a PC on the shop LAN, or connect this PC to the shop network through a VPN, then re-run `npm run sql:inspect`.

### Connectivity test over Tailscale, 1 Dec 2026

`SQL_SERVER` is now `100.99.201.49` (the shop SQL Server PC on Tailscale). Port `51535`, database `AD_STYLES2026`, encryption on.

| Check | Result |
| --- | --- |
| Network (Tailscale) | ✅ `100.125.161.107` → `100.99.201.49:51535`, TCP connection succeeds |
| SQL Server service | ✅ Answers the opening TDS handshake (PRELOGIN only: no login, no queries): **SQL Server 2025, version 17.0.1155** |
| Encryption | ✅ The server agreed to encrypt (`ENCRYPT_ON`). Not yet checked: whether its TLS certificate is trusted. A default SQL Server certificate is self-signed, which would fail while `SQL_TRUST_SERVER_CERTIFICATE=false`. |
| Authentication | ⏸ Not tested. `SQL_USER` and `SQL_PASSWORD` are empty in `server/.env` and not set as environment variables, so no login was attempted. |
| `npm run sql:inspect` | ⏸ Stopped before connecting: `SQL Server is not configured. Set SQL_SERVER, SQL_USER and SQL_PASSWORD in server/.env.` No report produced. |

## 3. What I need before Phase 2 can start

1. **A private network path** from the computer running the admin backend to the shop's SQL Server. One of:
   - a VPN into the shop network (WireGuard, Tailscale, or the router's VPN);
   - an SSH tunnel to a shop PC;
   - or run the admin backend on a PC inside the shop.

   Also the instance's **TCP port**. In *SQL Server Configuration Manager → SQL Server Network Configuration → Protocols for SQLEXPRESS → TCP/IP → IP Addresses → IPAll*, set a fixed **TCP Port** (e.g. 1433) and restart the service.
2. **A dedicated read-only login.** Not `sigma`, and not `sa`. Run [`sql/create-adstyle-web-ro.sql`](../sql/create-adstyle-web-ro.sql) manually in SSMS as a sysadmin. It creates `adstyle_web_ro` with:
   - `SELECT` on only the 7 integration tables, granted directly to the user (only the login and its database user are created);
   - `VIEW DEFINITION`, for metadata;
   - explicit denies on writes, execution and schema changes.

   It changes no Sigma object or data, and stops before changing anything if the login already exists. Then check the result with [`sql/verify-adstyle-web-ro.sql`](../sql/verify-adstyle-web-ro.sql), which uses only permission checks and SELECTs. The password lives only in `server/.env` (`SQL_PASSWORD`); never commit it or send it in chat.
3. **Then run** `npm run sql:inspect` and share the generated folder (`server/sql-inspection/<date>/`). It contains product names and sales totals but no customer contact details, so treat it as internal.
4. **From the shop:** screenshots of Sigma's stock screen for 5–10 products, taken at the same time as the inspection. They're needed to verify which stock figure is the real one.

## 4. Questions only the Sigma vendor can answer (needed before any stock write, Phase 5)

These decide whether the website can ever safely reduce stock. I won't guess them:

1. How does Sigma calculate stock? Is `Master_Inventory_Product.Stock` updated by the application when a bill is saved, by a trigger, or recalculated from `Trans_Inventory_SOM`? Does Sigma ever recalculate it from the ledger, overwriting edits made outside Sigma?
2. Which `FormName` / `Type` values are completed sales, sales returns, purchases, purchase returns, stock transfers, physical-stock adjustments, quotations and orders? How are cancelled or edited bills marked?
3. How do `Branch`, `Location`/`ToLocation` and `BatchNo` affect stock? Is stock per branch, per location, per batch?
4. Do size and colour exist in Sigma, i.e. is each size a separate product row (e.g. `BA-3220` = one size)? Is the barcode `Master_Inventory_Product.Name`, or another column?
5. **What are `Online_Sales`, `Online_SalesOrder` and `Online_Product` for?** They suggest Sigma already has an online-order feature. If Sigma can import online orders from `Online_SalesOrder` and bill them itself, that is the **safest** shared-stock design: the website only inserts an order request, and Sigma deducts stock with its own logic. No website code would touch `Stock` or the ledger.
6. Is there a supported API, import format or stored procedure for creating bills or orders from outside Sigma? Would editing tables directly void the support contract?

## 5. Plan once access exists

| Phase | Work | Writes to SQL Server? |
| --- | --- | --- |
| 2 | Run the inspection. Identify the product key (ID vs Name/barcode), the header↔line join, the sale/return/transfer types, and whether `Stock` matches the ledger. The script already tests these as hypotheses. | No |
| 3 | Written report: how Sigma updates stock, and the proposed safe design for online orders. | No |
| 4 | Read-only, admin-only APIs: product list/search by product number or barcode (exact string, leading zeros kept), product detail, live stock, offline sales, online sales, combined totals, low stock. Parameterised queries, pagination, rate limits; short caching only for report totals, never for stock. | No |
| 5 | Shared-stock write path, **only after you approve the verified design** and a verified full backup exists. Preferably via Sigma's own online-order mechanism (§4.5). | Only after approval |
| 6 | Dashboard: separate Online / Offline / Total panels, product-wise stock and sales, using the same Sigma stock. | No |
| 7 | Tests: offline sale shows on the website, online order reduces shared stock exactly once, concurrent orders, cancellation, returns, payment failure. Run on a **restored copy** of the database, never the live one. | Copy only |

## 6. Decisions for you

- **MongoDB stock in the admin dashboard.** After Sigma is connected, should the dashboard's own stock (and the "Track stock" product setting) be switched off, so Sigma is the only stock? I recommend yes; otherwise there are two stocks.
- **Website checkout.** The storefront has none. Should online orders be captured by the website (and passed to Sigma), or entered directly in Sigma? This decides what "online sales" means in the reports.
- **Product mapping.** The website's 22 products (`SH-01`…) are not Sigma products (`BA-3220`…). Each website product or size needs to be linked to its Sigma product ID, preserved exactly. Who maintains that mapping?

## 7. What was added in this phase

- `server/src/config/sql.js`: connection settings, server-side only, from `server/.env`.
- `server/src/services/sqlServer.js`: connection pool plus `readQuery()`. `readQuery()` accepts **only** a single SELECT/WITH statement, and runs it in a transaction that is **always rolled back**.
- `server/src/scripts/sqlInspect.js` (`npm run sql:inspect`): the Phase 1–2 inspection. It covers:
  - the login's permissions, warning if it can write;
  - every table, column, key and index;
  - the source of every trigger, procedure, function and view, and which of them touch stock;
  - `FormName`/`Type` breakdowns, branch and location values;
  - product-identifier matching;
  - the `Stock` vs ledger comparison;
  - `Online_*` tables;
  - redacted sample rows.
- `tests/sql-guard.test.js`: proves writes are refused, and that every inspection query passes the read-only guard.
- No change to the storefront or to any database.
