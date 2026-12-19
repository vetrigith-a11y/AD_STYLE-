# Admin authentication on SQL Server

Admin identities are stored only in the dedicated `AD_STYLE_ADMIN_AUTH` SQL Server database. MongoDB Atlas is intended only for customer authentication, Google customer sign-in, and delivery addresses. Other legacy MongoDB business-data paths still require migration; this Admin-auth change does not complete that work. The existing MongoDB `admin_users` collection is not deleted or modified by this code.

## Separate connection settings

Set these variables in the backend environment, independently from `SQL_*` (Sigma read-only) and `WEB_SQL_*` (website product database):

| Variable | Purpose |
| --- | --- |
| `ADMIN_AUTH_SQL_SERVER` | Private SQL Server hostname/address reachable from the backend |
| `ADMIN_AUTH_SQL_PORT` | Optional fixed TCP port; use instead of `ADMIN_AUTH_SQL_INSTANCE` |
| `ADMIN_AUTH_SQL_INSTANCE` | Optional named SQL instance when no fixed port is used |
| `ADMIN_AUTH_SQL_DATABASE` | Must be `AD_STYLE_ADMIN_AUTH` |
| `ADMIN_AUTH_SQL_USER` | Dedicated least-privilege app login |
| `ADMIN_AUTH_SQL_PASSWORD` | Secret managed in Railway or local secret storage |
| `ADMIN_AUTH_SQL_ENCRYPT` | TLS; defaults to `true` |
| `ADMIN_AUTH_SQL_TRUST_SERVER_CERTIFICATE` | Certificate trust bypass; defaults to `false` |

Do not reuse `SQL_*` or `WEB_SQL_*` credentials. No MongoDB fallback exists for admin login or authorization. If the dedicated SQL configuration, schema, or network is unavailable, admin auth fails closed with a service-unavailable response; customer MongoDB flows remain separate.

Admin login identifiers are trimmed and normalized to lowercase. Username and email are checked against both identifier columns in a serializable transaction, so one account cannot claim another account's email as its username (or vice versa). Existing ambiguous records fail login rather than selecting an arbitrary account.

Logging out revokes the presented JWT by incrementing that account's `TokenVersion` in SQL. This invalidates every session for that account, including copied tokens; it is intentionally account-wide rather than per-device. The cookie is cleared even if SQL revocation fails, but the logout request reports an error and a copied token may remain valid until SQL is reachable and revocation succeeds.

The backend must reach the SQL host over the planned private network. Do not expose SQL Server directly to the public internet. Railway-to-shop private connectivity has not been verified; deployment must wait for an independent connection check.

## Schema and least privilege

The scripts under `sql/admin-auth/` are local preparation only; none has been executed:

1. `000-create-database.sql` creates the dedicated database only if missing.
2. `001-create-schema.sql` creates the admin account, role, and role-permission tables and idempotently adds the current role/permission baseline. It does not insert accounts or update/delete existing rows.
3. Create a dedicated SQL Server login using the approved credential process; do not put its password in scripts or source control.
4. `002-grant-app-access.sql` grants the application SELECT/INSERT/UPDATE on admin users and SELECT on role/permission tables. It explicitly denies account deletion and any role/permission writes.
5. `003-verify-schema.sql` is read-only and reports schema counts and granted capabilities, not account identifiers or password hashes.

Before any production schema change, verify a current SQL backup and restore-test it to a separate database. Review and run the scripts manually only after the private-network path and dedicated SQL login have been independently confirmed.

## Owner account provisioning

Provisioning is a separate, explicitly approved database write. First confirm the dedicated database and schema are ready, the app login has only the documented permissions, the Railway private route is verified, and a recoverable backup exists. Do not create an Admin account in MongoDB.

After those checks and approval, run the utility in a trusted environment configured only for `AD_STYLE_ADMIN_AUTH`:

```text
npm run create-admin --workspace server -- --username <approved-owner-username> --name "<owner-name>" --role owner
```

The utility prompts for the password without echoing it; do not put a password in the command, source code, or chat. **Important:** if the selected username or email already matches a SQL account, this utility resets that account's password and reactivates it. Verify the target identity and obtain explicit approval for that reset before running it. The utility reports the resulting role and login identifier, not the password or hash. It has not been run against production.

## Account/hash migration

The local owner account has not yet been freshly verified: the prior read-only lookup failed, so its existence, exact owner status, active state, and locally stored hash are unknown. Production MongoDB `ad_style.admin_users` was previously reported empty, but current production state has not been rechecked for this implementation. Do not infer either account's state.

If a later approved migration selects an existing account, copy its exact 24-character ID, name, normalized username/email, bcrypt hash, role, active state, token version, notification preferences, lockout state, and timestamps into one SQL row. The bcrypt hash is copied byte-for-byte; never transfer or log the plaintext password or hash. The existing bcryptjs verifier checks the copied hash without rehashing. IDs remain 24-character hex strings so existing MongoDB notification references remain compatible.

Use an explicit, read-only source verification first, then a guarded insert that:

- checks for username/email conflicts before writing;
- refuses to update or overwrite an existing SQL account;
- runs in one transaction and inserts exactly one selected account;
- reports only inserted row count and non-sensitive identity metadata;
- verifies login and role permissions locally before any production cutover.

This migration has not been performed and requires separate approval. The `create-admin` utility provisions or resets an account in SQL when intentionally run; it has not been run as part of this migration.

## Rollback

Code rollback restores the previous application version, but it does not move SQL account data back to MongoDB. Keep the existing Mongo collection untouched. Before a production cutover, verify its backup and the SQL backup/restore. If rollback is needed, first roll back application code and verify the prior Mongo auth path against its existing data. If Mongo has no usable owner account, restoring or copying account data back is a separate database write and requires separate approval. Do not drop the SQL database or Mongo collection as part of rollback.

## Validation and release gate

Local tests use an in-memory SQL-auth repository and a throwaway Mongo test database. They do not prove live SQL connectivity. Before deployment, separately verify:

- encrypted backup restore for the SQL database and backup readiness for the Mongo auth collection;
- SQL permissions, schema version, and Railway-to-shop private connectivity using a non-production test;
- admin login, inactive-account rejection, role permissions, session invalidation, and logout;
- customer password login, Google login, and customer addresses still use MongoDB;
- no frontend/storefront, product, Sigma, order, checkout, or payment behavior changed.

Production schema setup, account provisioning/hash transfer, Railway variables, and deployment remain gated until their backups, connectivity checks, and required approvals are complete.

## Isolated SQL integration test

The SQL integration test is skipped by default. It requires the `AD_STYLE_ADMIN_AUTH` schema on an owner-approved, disposable local SQL Server instance and explicit opt-in. It refuses non-loopback hosts, unexpected database/instance identity, and non-empty account tables. Use `adstyle_admin_auth_app` only for application operations; provide separate cleanup-login credentials through `ADMIN_AUTH_TEST_CLEANUP_USER` and `ADMIN_AUTH_TEST_CLEANUP_PASSWORD`. That cleanup login needs `SELECT` and `DELETE` only on `dbo.AdminUsers`; never grant DELETE to the application login. The test verifies both permission sets and the actual SQL machine/instance before touching account rows. It removes any leftover rows bearing its reserved `sqltest-` username/email prefix before asserting the table is otherwise empty, then deletes and verifies its own synthetic rows in `finally`. Never point it at Railway, a shop SQL Server, `AD_STYLE_COMMERCE_TEST`, or any database containing real accounts.

From PowerShell, after provisioning a separate local disposable SQL Server instance and creating the exact dedicated SQL login expected by `002-grant-app-access.sql` through your local SQL administration tool, initialize the schema on that loopback instance only:

```powershell
sqlcmd -S "localhost" -E -Q "IF DB_ID(N'AD_STYLE_ADMIN_AUTH') IS NULL CREATE DATABASE [AD_STYLE_ADMIN_AUTH];"
sqlcmd -S "localhost" -E -i ".\sql\admin-auth\001-create-schema.sql"
sqlcmd -S "localhost" -E -i ".\sql\admin-auth\002-grant-app-access.sql"
```

Do not run these commands against Railway, a shop SQL Server, or any instance that contains production or other valuable data. `002-grant-app-access.sql` expects the local login `adstyle_admin_auth_app`; provision it securely outside shell history. Then set the process-only, test-namespaced configuration and run the gated test through the isolation bootstrap:

```powershell
$env:ADMIN_AUTH_SQL_INTEGRATION = "1"
$env:ADMIN_AUTH_TEST_SQL_SERVER = "127.0.0.1"
$env:ADMIN_AUTH_TEST_SQL_PORT = "14331"
$env:ADMIN_AUTH_TEST_SQL_DATABASE = "AD_STYLE_ADMIN_AUTH"
$env:ADMIN_AUTH_TEST_SQL_USER = "adstyle_admin_auth_app"
$secure = Read-Host "Local disposable SQL password" -AsSecureString
$secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $env:ADMIN_AUTH_TEST_SQL_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
}
$env:ADMIN_AUTH_TEST_CLEANUP_USER = Read-Host "Separate disposable cleanup login"
$cleanupSecure = Read-Host "Disposable cleanup password" -AsSecureString
$cleanupPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($cleanupSecure)
try {
    $env:ADMIN_AUTH_TEST_CLEANUP_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($cleanupPointer)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($cleanupPointer)
}
$env:ADMIN_AUTH_TEST_SQL_DISPOSABLE = "YES"
try {
    node --require ./tests/testBootstrap.cjs --test --test-concurrency=1 tests/adminAuthSqlIntegration.test.js
} finally {
    Remove-Item Env:ADMIN_AUTH_TEST_SQL_SERVER, Env:ADMIN_AUTH_TEST_SQL_PORT, Env:ADMIN_AUTH_TEST_SQL_DATABASE, Env:ADMIN_AUTH_TEST_SQL_USER, Env:ADMIN_AUTH_TEST_SQL_PASSWORD, Env:ADMIN_AUTH_TEST_SQL_DISPOSABLE, Env:ADMIN_AUTH_TEST_CLEANUP_USER, Env:ADMIN_AUTH_TEST_CLEANUP_PASSWORD, Env:ADMIN_AUTH_SQL_INTEGRATION -ErrorAction SilentlyContinue
}
```

The SQL client requires both passwords in the child process environment, so this converts each prompt value in memory and clears the temporary BSTR; the environment variables remain only in that PowerShell process. Do not save them in shell history or `.env` files. The test does not print connection settings, account credentials, or password hashes. The ordinary `npm test` run also includes a separate unreachable-loopback SQL test to verify fail-closed behavior; it connects only to `127.0.0.1:1` with synthetic credentials.
