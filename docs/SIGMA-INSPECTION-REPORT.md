# Sigma database: inspection report and implementation plan

**Date:** 1 Dec 2026 · **Database:** `AD_STYLES2026` on SQL Server 2025 (17.0.1155.3), reached over Tailscale at `100.99.201.49:51535`
**Login used:** `adstyle_web_ro`, read-only. `npm run sql:verify` passed 23 of 23 checks just before the inspection.
**Method:** `npm run sql:inspect` plus a few extra SELECT queries. Every query ran in a transaction that was rolled back. Nothing was written. The full evidence is in `server/sql-inspection/2026-12-01T09-59-10/` (git-ignored; customer details are masked).

Status markers: **Verified** = proven from the schema or the data. **Likely** = strong evidence, not yet confirmed by Sigma or the shop. **Unverified** = unknown.

---

## 1. Tables and columns

### `dbo.Master_Inventory_Product`: 878 products (one row per product)
| Column | Type | What it holds | Status |
| --- | --- | --- | --- |
| `ID` | nvarchar(16), **primary key** | Sigma product number, e.g. `BA-3220`…`BA-4124`. All 878 are 7 characters starting `BA-`, with no spaces. | **Verified** |
| `Name` | nvarchar(2000), **unique index** | Model code, e.g. `WALKER152`, `BULLET-236`. 276 are all digits; none has a leading zero. | **Verified** that it's unique. **Not** a barcode: no transaction uses it. |
| `ShortName` | nvarchar(2000) | Display name, e.g. `ACTION-WALKER152-NAVY` (brand-model-colour). Set on 812 products. | Likely |
| `Category` | nvarchar(64) | `Footwear` (747), `MENS WEAR` (131). Upper/lower case varies (`FOOTWEAR`). | **Verified** |
| `Company` | nvarchar(32) | Empty for 815. Other values look like style codes (`S/F`, `F/S`, `Belt`). | Unverified meaning |
| `Rack` | nvarchar(32) | Shelf, e.g. `D-5`. | Likely |
| `Variety`, `Model`, `Kind` | nvarchar(32) | e.g. `Mens` / `Sneaker` / `ACTION` (gender / type / brand). | Likely |
| `Branch` | smallint → `Master_Base_Branch.ID` | `1` for all products. | **Verified** |
| `Status` | bit | `true` for all 878. | **Verified** values; meaning likely "active" |
| `Stock` | int | Current quantity: see §4. | **Verified** |
| `PMRP`, `Rate1`…`Rate4`, `PPurchaseRate` | money | **0 for every product.** Sigma doesn't keep prices here. | **Verified** |
| `OtherInfo3` | nvarchar(64) | Matches the MRP on recent sale lines (e.g. 469, 170). | **Likely MRP** |
| `OtherInfo4` | nvarchar(64) | Matches the cost rate on sale lines (e.g. 268, 113). | **Likely purchase cost: confidential, never shown on the website** |
| `OtherInfo5` | nvarchar(64) | Equals the price charged on recent sales (e.g. 549.00, 229.00). | **Likely selling price** |
| `Minimum`, `Maximum`, `Reorder` | int | **0 for every product.** Sigma has no reorder levels set. | **Verified** |

The other ~70 columns are tax slabs, flags and settings, not needed for the dashboard.

### `dbo.Trans_Inventory_SOM`: 7,649 bill lines (one row per product per bill)
Key columns: `AID` (primary key), `VNO` (bill number), `FormName`, `Type`, `Date`, `ProductName`, `BatchNo`, `Qty`, `InputQty`, `OutputQty`, `Price`, `InclusivePrice`, `MRP`, `NetAmount`, `CostRate`, `Profit`, `Comments1…20` (copies of product attributes such as brand, colour and size), `Branch`, `Location`.

### `dbo.Trans_Inventory_Finance`: 1,409 bill headers (one row per bill)
Key columns: `ID` (primary key), `VNo` (bill number, **unique: 1,409 distinct values**), `FormName`, `Type`, `Date`, `BillType`, `NetAmount`, `ReturnNetAmount`, `NetInvoiceAmount`, `InvoiceAmount`, `Cash`, `Card`, `GPay`, `Paytm`, `PhonePay`, `Branch`.
⚠ `Remarks1…20` and some other columns hold **customer phone numbers and details**. The website will never read or show them.

### Online tables
| Table | Rows | Note |
| --- | --- | --- |
| `Online_Sales` | **0** | Empty: Sigma has no online sales. |
| `Online_SalesOrder` | **0** | Empty. |
| `Online_Product` | 1 | One test-like row (`BA-140`, status `Insert`). It's read by the view `Online_Product_View`. |
| `Master_Inventory_Product_Qty` | 0 | Empty. It's a quantity-based price table, not stock. |

## 2. Keys and relationships (declared foreign keys: **Verified**)
- `Trans_Inventory_SOM.ProductName` → `Master_Inventory_Product.ID`
- `Trans_Inventory_SOM.VNO` → `Trans_Header.vno`, and `Trans_Inventory_Finance.VNo` → `Trans_Header.vno`
- `Trans_Inventory_SOM.BatchNo` → **`Master_Batch.ID`** (batch table; **not** among the 7 granted tables)
- `Master_Inventory_Product_Qty.ProductName` → `Master_Inventory_Product.ID`
- `Branch` columns → `Master_Base_Branch.ID`; `Account` columns → `Master_Accounts.ID`

**Line ↔ header join:** joining on `(VNO, FormName)` matches **100%** of Sales (2,845), Purchase (1,962) and OpeningStock (2,834) lines. The 8 `PhysicalStock` lines have no header; they're stock counts, not bills.

## 3. Product ID check
- `Master_Inventory_Product.ID` is the primary key: 878 unique IDs.
- **877 of 877** distinct product references in the transaction lines are product IDs; **0** are product `Name`s. `ID` is the real product reference, and the database enforces it with a foreign key.
- One product (`BA-3811`) has no transactions (stock 0).
- IDs will be handled as strings, exactly as stored (`nvarchar(16)`). They're never trimmed, re-cased or converted to numbers.

## 4. How stock is stored and updated
**Verified from the data:** for **all 877** products that have transactions, `Master_Inventory_Product.Stock` equals **SUM(InputQty) − SUM(OutputQty)** in `Trans_Inventory_SOM`, exactly. So `Stock` is the live total of the transaction ledger, and the website can show it directly.

**Verified from Sigma's database code:**
1. The Sigma application writes a bill line into a staging table (`Trans_Inventory_SOM2`).
2. It calls the stored procedure `Trans_Inventory_SOM_Insert_SP`. That procedure:
   - converts units;
   - works out `InputQty`/`OutputQty` from the form type (OpeningStock, SalesReturn and Excess add stock; Sales, PurchaseReturn, Shortages and InternalConsumption remove it);
   - posts accounting journal entries;
   - writes the line to `Trans_Inventory_SOM`;
   - writes a row to `Trans_Stock_Triger`.
3. A trigger on `Trans_Stock_Triger` updates **both** `Master_Inventory_Product.Stock` **and** `Master_Batch.Stock` (and stock weight).

**Consequence:** a correct stock change touches at least five tables plus the accounts. Writing to `Stock` or to `Trans_Inventory_SOM` from the website would be **unsafe and is not planned**. Shared stock for website orders must go through a Sigma-supported route (§7).

Other stock facts: **1 product has negative stock**, **40 have zero**. Size and colour are not separate columns: colour is part of `ShortName`, and size is probably per **batch** (`Master_Batch`). Unverified, because that table isn't granted.

## 5. Sales: online vs offline
| Form / Type (lines) | Lines | Units | Meaning |
| --- | --- | --- | --- |
| Sales / Bill | 2,810 | 2,943 out | Shop sales |
| Sales / Return | 35 | 35 back in | Returns, booked **inside** a sales bill (exchange) |
| Purchase / Bill | 1,962 | 12,094 in | Stock received |
| OpeningStock / Bill | 2,834 | 2,834 in | Opening stock, 31 Mar 2026 |
| PhysicalStock | 8 | +45 / −14 | Stock count corrections |

**Sales bill headers (22 May – 1 Dec 2026):** 1,222 bills.
- **Gross (`NetAmount`):** ₹14,77,612.71.
- **Returns (`ReturnNetAmount`):** −₹24,360.82, on 25 bills.
- **Net invoiced (`InvoiceAmount`):** **₹14,31,937**, the net figure after returns, and the one to report.
- **Paid by:** cash ₹4,60,885, card ₹2,07,863, GPay ₹7,63,189. Every bill is `BillType = 'Cash Bill'`.

**Offline sales** = Sigma `Sales/Bill` headers, all of them (**Verified**: Sigma has no online records).
**Online sales** = website orders, which are in MongoDB (none real yet). Sigma's `Online_*` tables are empty.
**Double counting:** none today. Website orders never enter Sigma. If a future integration sends them into Sigma, they'll have to be tagged so they aren't counted twice (§7).

## 6. Still unverified (needs the shop or the Sigma vendor)
1. **Prices:** whether `OtherInfo3` = MRP, `OtherInfo5` = selling price and `OtherInfo4` = cost. Check by opening 2–3 products in Sigma's product screen and comparing. Their labels are probably set in a Sigma settings table we can't read.
2. **Bill number prefixes** `SIB` (841), `SIDB` (309), `SI` (68), `SID` (4): different counters or terminals? (Probably all shop sales.)
3. **Size and batch stock:** is each size a batch in `Master_Batch`? Per-size stock on the website needs read access to `Master_Batch` (a new grant, your decision).
4. **Cancelled or edited bills:** how Sigma marks them. No cancel flag appears in the data so far.
5. **`Company` column meaning** (mostly empty, sometimes style codes).
6. **Online order route into Sigma:** whether `Online_SalesOrder` is imported by Sigma, or what supported way exists to bring website orders into Sigma's stock.

---

## 7. Implementation plan (for your approval). Read-only throughout.

### Backend: new admin-only API `/api/admin/sigma/*`
Same sign-in and roles as the rest of the dashboard. All queries are fixed, parameterised SELECTs through `readQuery()`, and there's no free-text SQL from the browser.

| Endpoint | Returns |
| --- | --- |
| `GET /sigma/health` | Connected or unreachable, plus server version. Never credentials. |
| `GET /sigma/products?search=&category=&stock=all\|in\|low\|out&page=&limit=` | Paginated products: `ID` (exact string), `Name`, `ShortName`, `Category`, `Company`, `Rack`, `Variety`/`Model`/`Kind`, `Branch`, `Stock`, `Status`. Search matches exact `ID`, or partial `Name`/`ShortName`. |
| `GET /sigma/products/:id` | One product by **exact ID**, plus its last 50 stock movements (date, form, bill number, in/out quantity). No customer data. |
| `GET /sigma/stock/summary` | Product count, total units, low / zero / negative stock counts. |
| `GET /sigma/sales/summary?from=&to=` | Offline sales: bills, gross, returns, net invoiced, payment split, units sold. |
| `GET /sigma/sales/daily?from=&to=` | Net sales per day, for the chart. |
| `GET /sigma/sales/top-products?from=&to=` | Best sellers by units, net of returns. |
| `GET /sigma/mapping` · `PUT /sigma/mapping/:mongoProductId` | Links between website products and Sigma IDs (see below). |

- **Prices:** shown only after you confirm the column meanings. **Cost (`OtherInfo4`) is never sent to the browser.**
- **Low stock:** Sigma has no reorder levels set, so the threshold comes from the dashboard settings (default 5) and is applied to Sigma's real `Stock`. The UI labels it as the shop's chosen threshold.
- **No caching of stock:** every request reads live. Sales summaries may be cached for 60 seconds.
- **If SQL Server is unreachable:**
  - Sigma endpoints answer `503 "Sigma database unavailable"`;
  - the dashboard shows a banner;
  - everything in MongoDB keeps working;
  - the server starts without SQL.

### Dashboard
- **New "Sigma Products" page:** search, category filter, stock filter, pagination, and a product detail panel with the movement history. The Sigma ID is shown exactly as stored, with a copy button.
- **Dashboard and Sales Analytics:** separate **Offline (Sigma)** and **Online (website)** panels, plus **Total**, each labelled with its source.
- The existing MongoDB products, orders and inventory are **unchanged**.

### Linking website products to Sigma IDs
- A new MongoDB collection holds `{ websiteProductId, sigmaId, linkedBy, linkedAt }`. **Nothing is generated or guessed:** an admin picks the Sigma product, and the backend checks that the ID exists in Sigma (exact match) before saving.
- Any website product without a valid link is listed as **"unmatched"**. No MongoDB stock is overwritten.

### Tests (before I report success)
- Live: health check; products and pagination; exact-ID search; detail; sales summary.
- Sign-in and roles: signed-out → 401; staff vs owner.
- **ID check:** every ID returned by the API compared character by character with the IDs read directly from SQL.
- Totals from the API compared with the same SQL run directly.
- Simulated outage (wrong port): API returns 503, website stays up, MongoDB features keep working.
- Existing 36 tests still pass.

### Not in this phase
- Any write to Sigma (stock, bills, `Online_*` tables).
- Per-size stock (needs `Master_Batch` access).
- Prices, until you confirm the columns.
