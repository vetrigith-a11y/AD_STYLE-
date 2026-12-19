# Railway owner setup: website catalog SQL and Sigma

This guide is for the owner configuring the existing Railway service. It contains no credentials and does not authorize or perform SQL schema changes, data changes, or a new backend deployment.

## Existing service

- Railway project: `motivated-healing`
- Environment: `production`
- Service: `@ad-style-admin/server`
- Repository: `vetrigith-a11y/AD_STYLE-`
- Service root: `/server`
- Start command: `npm start`
- Existing backend origin: `https://ad-style-adminserver-production.up.railway.app`

Use this service only. Do not create a second backend or expose SQL Server publicly.

As of 2026-12-19, the last read-only variables inspection found only the custom variable names `JWT_SECRET` and `MONGODB_URI`. No `WEB_SQL_*`, `SQL_*`, `WEBSITE_DIR`, or commerce flags were present. Values were not viewed. Recheck the service before configuring it.

## Why configuration is needed

The Storefront requests `GET /api/public/website/products`. The backend reads website-visible products from `AD_STYLE_WEBSITE`, then looks up linked stock from Sigma. The SQL catalog query includes only products with `WebsiteVisible = 1` and a non-null `SigmaProductId`.

Without the required website SQL connection settings, the endpoint fails closed with HTTP 503. The public response is intentionally generic:

```text
{"error":"The product list is temporarily unavailable."}
```

Products, colours, image paths, and validated GLB paths are not copied from MongoDB. Sigma stock is read-only.

## Railway variables

Enter values only in the existing Railway service's Variables UI, using owner-verified values. Never paste passwords, connection strings, or tokens into chat, source control, or this guide.

### Sigma: strictly read-only

| Variable | Required value or behavior |
| --- | --- |
| `SQL_SERVER` | Owner-verified private SQL Server hostname/address; required. |
| `SQL_PORT` | Verified fixed TCP port, if used. When set, it takes precedence over `SQL_INSTANCE`. |
| `SQL_INSTANCE` | Verified named instance, only when no fixed port is used and SQL Browser is reachable on the private route. |
| `SQL_DATABASE` | `AD_STYLES2026`. |
| `SQL_USER` | Dedicated Sigma reader `adstyle_web_ro`. |
| `SQL_PASSWORD` | Secret for that dedicated login; enter only in Railway. |
| `SQL_ENCRYPT` | `true` (the source default). |
| `SQL_TRUST_SERVER_CERTIFICATE` | `false` (the source default); use a valid trusted certificate. |

`server/src/scripts/sqlVerifyLogin.js` defines the required Sigma permission boundary. It expects explicit `SELECT` access to these tables only:

- `dbo.Master_Inventory_Product`
- `dbo.Master_Inventory_Product_Qty`
- `dbo.Trans_Inventory_Finance`
- `dbo.Trans_Inventory_SOM`
- `dbo.Online_Sales`
- `dbo.Online_SalesOrder`
- `dbo.Online_Product`

The verifier requires metadata visibility (`VIEW DEFINITION` and `VIEW ANY DATABASE`) so it can check effective permissions, then rejects data writes, DDL, `EXECUTE`, access to other user objects, and fixed database/server roles. Do not use the shop's `sigma` application login or add the broad `db_datareader` role. Run `npm run sql:verify` from an owner-controlled trusted environment after setting the variables securely; inspect its output locally and do not share server names or credentials.

The application additionally guards Sigma queries to a single parameterized `SELECT` and rolls the transaction back. Do not grant any Sigma write permissions.

### Website catalog: `AD_STYLE_WEBSITE`

The source identifies the separate website application login as `adstyle_website_app`. It must be confined to `AD_STYLE_WEBSITE`, separate from Sigma and `AD_STYLE_ADMIN_AUTH`.

| Variable | Required value or behavior |
| --- | --- |
| `WEB_SQL_SERVER` | Optional host override. If omitted, the application uses `SQL_SERVER`. |
| `WEB_SQL_PORT` | Optional fixed-port override. If omitted, the application uses `SQL_PORT`. |
| `WEB_SQL_INSTANCE` | Optional instance override. If omitted, the application uses `SQL_INSTANCE`. |
| `WEB_SQL_DATABASE` | `AD_STYLE_WEBSITE`. |
| `WEB_SQL_USER` | Required dedicated website-catalog login; verify it is scoped only to this database. |
| `WEB_SQL_PASSWORD` | Secret for that dedicated login; enter only in Railway. |
| `WEB_SQL_ENCRYPT` | Optional TLS override; otherwise uses `SQL_ENCRYPT` (default `true`). |
| `WEB_SQL_TRUST_SERVER_CERTIFICATE` | Optional certificate override; otherwise uses `SQL_TRUST_SERVER_CERTIFICATE` (default `false`). |

If both databases use the same verified SQL host, the `WEB_SQL_SERVER`/port/instance overrides may be omitted. The website login and database remain separate. The admin catalog manager needs only the data operations required on the website catalog tables and its change log; grant no server-level privileges, `db_owner`, schema/DDL rights, or access to Sigma. Have the DBA review permissions against the already-approved schema. This guide contains no SQL grants or migration scripts; do not create or alter production databases as part of this setup.

### Commerce safety flags

Set both variables explicitly in Railway:

```text
COMMERCE_SQL_ENABLED=NO
CUSTOMER_COMMERCE_SQL_ENABLED=NO
```

Do not enable checkout, order submission, payment, or commerce writes.

## Private networking

Railway must be able to reach the shop SQL Server over an owner-approved private route (for example, an established VPN or private tunnel). Verify the route from the Railway service's network to the owner-confirmed private hostname and TCP port.

- Do not add a public SQL endpoint or open SQL Server to `0.0.0.0/0`.
- Restrict the firewall to the private route and required TCP port.
- Prefer a fixed TCP port. Use `SQL_INSTANCE` only if the private route also supports SQL Browser discovery.
- Keep TLS encryption enabled and validate the SQL Server certificate; do not set trust-server-certificate to `true` to bypass certificate validation.
- Use separate SQL logins and credentials for `AD_STYLE_WEBSITE` and Sigma.

## Preserve product images and GLB files

The database stores paths; product files live on the backend filesystem. The source reads `WEBSITE_DIR` and uses:

- `WEBSITE_DIR/public/assets/products/<SigmaID>/...` for product photos.
- `WEBSITE_DIR/public/assets/3d-models/<SigmaID>.glb` for 3D models.

`WEBSITE_DIR` is optional in code and currently defaults to `../ad-styles-website` relative to the server root. The integrated repository's active Storefront is under `storefront`; if the deployed checkout contains the repository root, `../storefront` is a candidate path, not a verified production value. The owner must verify the actual Railway checkout and persistent-volume mount before setting `WEBSITE_DIR`. Do not assume a path or attach an empty volume over existing assets.

Keep the existing `UPLOAD_DIR` and `STOREFRONT_PUBLIC_DIR` settings and volume mappings unchanged unless the owner has verified the current paths and contents. Do not move, overwrite, or delete image/model assets during SQL setup.

## Verification after owner configuration

After the owner confirms the settings are saved—without sharing their values—verify the existing service and read-only endpoints:

1. Confirm Railway shows an active deployment of the intended approved branch/commit, the service starts with `npm start`, and its runtime satisfies the source requirement (Node.js 22 or newer).
2. Check `GET /api/health` returns HTTP 200. This endpoint reports MongoDB status; it does **not** prove SQL or Sigma connectivity.
3. Run `npm run sql:verify` from an owner-controlled trusted environment. It performs read-only checks for the Sigma login and permissions.
4. Request `GET https://ad-style-client.vercel.app/api/public/website/products`. Expect HTTP 200 and a nonzero `total` when published catalog rows exist. A `stockLive: false` response means SQL products loaded but Sigma is unavailable; products should remain visible with unknown stock.
5. If HTTP 200 returns `total: 0`, verify existing `AD_STYLE_WEBSITE.dbo.Products` rows are website-visible and linked to existing Sigma IDs. Do not insert or edit rows as part of verification.
6. For returned products, verify their colour/gallery image URLs and any validated `model3d.glbUrl` return successfully. Confirm the persistent volume resolves the same `WEBSITE_DIR`; do not upload replacement or synthetic assets.
7. Confirm both commerce flags remain `NO`. Do not test by submitting checkout, orders, payments, or admin writes.

Interpret errors without exposing secrets:

- HTTP 503 with “The product list is temporarily unavailable.”: check `WEB_SQL_*`/fallback `SQL_*`, private network reachability, and login availability in Railway logs.
- HTTP 200 with products but `stockLive: false`: website SQL is serving products; investigate Sigma connectivity and the read-only login.
- HTTP 200 with `total: 0`: the SQL query succeeded but no rows passed the visibility/Sigma-link filters.
- HTTP 500: inspect the server-side query error in restricted Railway logs; do not include connection values in shared logs or chat.

No production SQL or Sigma connection has been verified by this document. Once the owner has completed the setup, the backend and product API can be rechecked without changing production data.
