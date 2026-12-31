/* =====================================================================================
   AD STYLE — PHASE 2B: DEDICATED LEAST-PRIVILEGE CUSTOMER READ-ONLY LOGIN [adstyle_customer_ro]
   STATUS: DRAFT FOR REVIEW — DO NOT EXECUTE WITH @Commit = 1 WITHOUT EXPLICIT APPROVAL.

   Target:  SQL Server 2025 (<SHOP_PC_TAILSCALE_IP>,<SQL_TCP_PORT>), database [AD_STYLES2026]
   Run as:  sysadmin in SSMS (e.g. FOOTWEAR\intel), ONLY inside [AD_STYLES2026].

   WHY A DEDICATED LOGIN [adstyle_customer_ro]?
     - [adstyle_web_ro] remains strictly ZERO-PII for normal storefront/dashboard queries.
     - [adstyle_customer_ro] holds COLUMN-LEVEL SELECT ONLY on dbo.Trans_Inventory_Finance:
         * Header/billing columns needed to link bills (ID, VNo, FormName, Type, Date, SaveDate,
           BillType, NetAmount, DiscountAmount1, DiscountAmount2, PointsDiscount, OtherCharge,
           ReturnNetAmount, NetInvoiceAmount, InvoiceAmount, RoundedOff, Cash, Card, GPay, Paytm,
           PhonePay, Cheque, SwipeAmount, LoanAmount)
         * Customer fields: ONLY Remarks1 (Name) and Remarks2 (Mobile)
     - Explicitly DENIES Remarks3..20, Account, Master_Accounts, cost columns, ALL other tables,
       ALL writes, DDL, ownership, backups, and EXECUTE on all user schemas (sys.sp_executesql
       stays usable for parameterised SELECT queries).
     - Verifies EFFECTIVE permissions via EXECUTE AS USER before committing — including anything
       inherited from the built-in [public] role. ANY unexpected access rolls back everything.

   HOW TO RUN (AFTER OWNER APPROVAL):
     1. Confirm SSMS database dropdown is exactly [AD_STYLES2026].
     2. Generate a strong password (20+ chars, never commit or save):
          -join ((48..57)+(65..90)+(97..122)+(35..38) | Get-Random -Count 24 | % {[char]$_})
     3. Replace <<PASTE_STRONG_PASSWORD_IN_SSMS_ONLY>> in SSMS ONLY.
     4. Keep @Commit = 0 first (DRY RUN — rolls back everything, saves nothing).
     5. Only if dry run returns "DRY RUN OK" with 0 violations, set @Commit = 1 and run once.
     6. Close the tab WITHOUT saving.
   ===================================================================================== */

SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 15000;
GO
USE [AD_STYLES2026];
GO

DECLARE @Commit   bit           = 0;   -- 0 = DRY RUN (rolls back). Set to 1 ONLY after explicit approval + clean dry run.
DECLARE @Password nvarchar(128) = N'<<PASTE_STRONG_PASSWORD_IN_SSMS_ONLY>>';
DECLARE @Login    sysname       = N'adstyle_customer_ro';

DECLARE @msg nvarchar(2048), @stmt nvarchar(max), @impersonateDepth int = 0;
DECLARE @Violations TABLE (problem nvarchar(500));
DECLARE @AllFinanceCols TABLE (col sysname PRIMARY KEY);
DECLARE @AllObjects TABLE (object_id int PRIMARY KEY, qname nvarchar(520) NOT NULL, type char(2) NOT NULL);
DECLARE @ProtectedDbs TABLE (name sysname PRIMARY KEY);

INSERT @ProtectedDbs (name) VALUES
    (N'AD_STYLE_WEBSITE'),
    (N'AD_STYLE_COMMERCE_STAGING'),
    (N'AD_STYLE_COMMERCE_TEST'),
    (N'AD_STYLE_ADMIN_AUTH'),
    (N'AD_SS');

DECLARE @AllowedCols TABLE (col sysname PRIMARY KEY);
INSERT @AllowedCols (col) VALUES
    (N'ID'), (N'VNo'), (N'FormName'), (N'Type'), (N'Date'), (N'SaveDate'), (N'BillType'),
    (N'NetAmount'), (N'DiscountAmount1'), (N'DiscountAmount2'), (N'PointsDiscount'),
    (N'OtherCharge'), (N'ReturnNetAmount'), (N'NetInvoiceAmount'), (N'InvoiceAmount'),
    (N'RoundedOff'), (N'Cash'), (N'Card'), (N'GPay'), (N'Paytm'), (N'PhonePay'),
    (N'Cheque'), (N'SwipeAmount'), (N'LoanAmount'),
    (N'Remarks1'),   -- Verified Customer Name (96.1% populated)
    (N'Remarks2');   -- Verified Customer Mobile (95.0% valid 10-digit Indian mobile)

DECLARE @DeniedCols TABLE (col sysname PRIMARY KEY);
INSERT @DeniedCols (col) VALUES
    (N'Remarks3'), (N'Remarks4'), (N'Remarks5'), (N'Remarks6'), (N'Remarks7'), (N'Remarks8'),
    (N'Remarks9'), (N'Remarks10'), (N'Remarks11'), (N'Remarks12'), (N'Remarks13'), (N'Remarks14'),
    (N'Remarks15'), (N'Remarks16'), (N'Remarks17'), (N'Remarks18'), (N'Remarks19'), (N'Remarks20'),
    (N'Account');

BEGIN TRY
    /* ================= PRE-FLIGHT (read-only; aborts before any changes) ================= */
    IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLES2026')
        THROW 50101, N'STOP: current database MUST be exactly AD_STYLES2026. Nothing changed.', 1;

    IF CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int) = 1
        THROW 50102, N'STOP: SQL Server mixed-mode auth is disabled. Nothing changed.', 1;

    IF @Password IS NULL OR @Password LIKE N'<<%' OR LEN(@Password) < 16 OR LEN(@Password) > 128
       OR CHARINDEX(@Login, @Password) > 0
        THROW 50103, N'STOP: replace password placeholder with a strong 16-128 char password not containing the login name.', 1;

    IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = @Login)
        THROW 50104, N'STOP: login adstyle_customer_ro already exists. Nothing changed.', 1;

    IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @Login)
        THROW 50105, N'STOP: database user adstyle_customer_ro already exists in AD_STYLES2026. Nothing changed.', 1;

    IF OBJECT_ID(N'dbo.Trans_Inventory_Finance', N'U') IS NULL
        THROW 50106, N'STOP: dbo.Trans_Inventory_Finance not found. Nothing changed.', 1;

    -- Confirm every allowed column exists in dbo.Trans_Inventory_Finance
    SET @msg = STUFF((
        SELECT N', ' + a.col FROM @AllowedCols a
        WHERE COL_LENGTH(N'dbo.Trans_Inventory_Finance', a.col) IS NULL
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)'), 1, 2, N'');
    IF @msg IS NOT NULL
    BEGIN
        SET @msg = N'STOP: missing expected column(s) on dbo.Trans_Inventory_Finance: ' + @msg;
        THROW 50107, @msg, 1;
    END;

    -- Check public role does NOT grant broad data/impersonation permissions that every user inherits
    IF EXISTS (SELECT 1 FROM sys.database_permissions WHERE grantee_principal_id = 0 AND state IN ('G', 'W')
               AND permission_name = N'IMPERSONATE')
        THROW 50108, N'STOP: [public] role holds IMPERSONATE. Resolve with vendor before creating login.', 1;

    IF EXISTS (SELECT 1 FROM sys.database_permissions WHERE grantee_principal_id = 0 AND state IN ('G', 'W')
               AND class IN (0, 3) AND permission_name IN (N'SELECT', N'INSERT', N'UPDATE', N'DELETE', N'EXECUTE', N'ALTER', N'CONTROL'))
        THROW 50109, N'STOP: [public] role holds broad database/schema permissions. Resolve first.', 1;

    -- Advisory audit: confirm no guest CONNECT on protected sibling databases
    DECLARE @ProtDb sysname, @GuestSql nvarchar(max), @GuestCount int;
    DECLARE prot_dbs CURSOR LOCAL FAST_FORWARD FOR
        SELECT d.name FROM sys.databases d
        JOIN @ProtectedDbs p ON p.name = d.name
        WHERE d.state = 0;
    OPEN prot_dbs;
    FETCH NEXT FROM prot_dbs INTO @ProtDb;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @GuestCount = 0;
        SET @GuestSql = N'SELECT @g = COUNT(*) FROM ' + QUOTENAME(@ProtDb) + N'.sys.database_permissions p
            JOIN ' + QUOTENAME(@ProtDb) + N'.sys.database_principals u ON u.principal_id = p.grantee_principal_id
            WHERE u.name = N''guest'' AND p.class = 0 AND p.permission_name = N''CONNECT'' AND p.state IN (''G'', ''W'');';
        EXEC sys.sp_executesql @GuestSql, N'@g int OUTPUT', @g = @GuestCount OUTPUT;
        IF @GuestCount > 0
        BEGIN
            CLOSE prot_dbs; DEALLOCATE prot_dbs;
            RAISERROR(N'STOP: guest CONNECT is enabled in protected DB %s.', 16, 1, @ProtDb);
            RETURN;
        END;
        FETCH NEXT FROM prot_dbs INTO @ProtDb;
    END;
    CLOSE prot_dbs; DEALLOCATE prot_dbs;

    -- Advisory output (read-only): note whether [adstyle_web_ro] currently has table-level SELECT on Finance
    SELECT
        N'ADVISORY' AS level,
        CASE WHEN EXISTS (
            SELECT 1 FROM sys.database_permissions p
            JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
            WHERE u.name = N'adstyle_web_ro' AND p.class = 1 AND p.minor_id = 0
              AND p.major_id = OBJECT_ID(N'dbo.Trans_Inventory_Finance')
              AND p.permission_name = N'SELECT' AND p.state IN ('G', 'W')
        )
        THEN N'Note: existing [adstyle_web_ro] holds table-level SELECT on Trans_Inventory_Finance (kept strictly zero-PII in app code). Review separately if you want column-level DENY on Remarks1..20 for adstyle_web_ro too.'
        ELSE N'OK: [adstyle_web_ro] does not hold table-level SELECT on Trans_Inventory_Finance.'
        END AS note;

    /* ================= CHANGES (atomic transaction) ================= */
    BEGIN TRANSACTION;

    -- 1. Create dedicated server login (no server roles)
    SET @stmt = N'CREATE LOGIN ' + QUOTENAME(@Login) + N' WITH PASSWORD = N''' + REPLACE(@Password, N'''', N'''''')
              + N''', DEFAULT_DATABASE = [AD_STYLES2026], CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;';
    EXEC sys.sp_executesql @stmt;
    SET @stmt = NULL;

    -- 2. Create database user in AD_STYLES2026 only (no database roles)
    SET @stmt = N'CREATE USER ' + QUOTENAME(@Login) + N' FOR LOGIN ' + QUOTENAME(@Login) + N' WITH DEFAULT_SCHEMA = [dbo];';
    EXEC sys.sp_executesql @stmt;

    -- 3. Grant COLUMN-LEVEL SELECT ONLY on the 26 approved columns (24 billing + Remarks1 + Remarks2)
    DECLARE @ColList nvarchar(max) = STUFF((
        SELECT N', ' + QUOTENAME(col) FROM @AllowedCols ORDER BY col
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)'), 1, 2, N'');
    SET @stmt = N'GRANT SELECT ON dbo.Trans_Inventory_Finance (' + @ColList + N') TO ' + QUOTENAME(@Login) + N';';
    EXEC sys.sp_executesql @stmt;

    -- 4. Explicit defense-in-depth DENY on Remarks3..20 and Account (only if column exists)
    DECLARE @DenyList nvarchar(max) = STUFF((
        SELECT N', ' + QUOTENAME(d.col) FROM @DeniedCols d
        WHERE COL_LENGTH(N'dbo.Trans_Inventory_Finance', d.col) IS NOT NULL
        ORDER BY d.col
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)'), 1, 2, N'');
    IF @DenyList IS NOT NULL
    BEGIN
        SET @stmt = N'DENY SELECT ON dbo.Trans_Inventory_Finance (' + @DenyList + N') TO ' + QUOTENAME(@Login) + N';';
        EXEC sys.sp_executesql @stmt;
    END;

    -- 5. Explicit DENY on all writes, DDL, ownership, backups
    SET @stmt = N'
        DENY INSERT, UPDATE, DELETE, ALTER, TAKE OWNERSHIP TO ' + QUOTENAME(@Login) + N';
        DENY CREATE TABLE, CREATE VIEW, CREATE PROCEDURE, CREATE FUNCTION, CREATE SCHEMA, CREATE TYPE, CREATE SYNONYM TO ' + QUOTENAME(@Login) + N';
        DENY ALTER ANY USER, ALTER ANY ROLE, ALTER ANY SCHEMA TO ' + QUOTENAME(@Login) + N';
        DENY BACKUP DATABASE, BACKUP LOG TO ' + QUOTENAME(@Login) + N';';
    EXEC sys.sp_executesql @stmt;

    -- 6. DENY EXECUTE on every user schema (sys.sp_executesql remains usable for parameterised SELECTs)
    SET @stmt = N'';
    SELECT @stmt += N'DENY EXECUTE ON SCHEMA::' + QUOTENAME(s.name) + N' TO ' + QUOTENAME(@Login) + N';'
    FROM sys.schemas s
    WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA');
    EXEC sys.sp_executesql @stmt;

    -- 7. DENY SELECT on any OTHER user table/view if [public] ever grants SELECT on it
    SET @stmt = N'';
    SELECT @stmt += N'DENY SELECT ON ' + QUOTENAME(OBJECT_SCHEMA_NAME(x.major_id)) + N'.' + QUOTENAME(OBJECT_NAME(x.major_id)) + N' TO ' + QUOTENAME(@Login) + N';'
    FROM (
        SELECT DISTINCT major_id FROM sys.database_permissions
        WHERE grantee_principal_id = 0 AND class = 1 AND state IN ('G', 'W')
          AND permission_name = N'SELECT'
          AND major_id <> OBJECT_ID(N'dbo.Trans_Inventory_Finance')
          AND OBJECTPROPERTY(major_id, 'IsMSShipped') = 0
    ) x;
    IF @stmt <> N'' EXEC sys.sp_executesql @stmt;

    /* ================= SELF-CHECK (pre-collect metadata as sysadmin, then impersonate) ================= */
    -- Pre-collect ALL Trans_Inventory_Finance columns & ALL user objects BEFORE impersonation
    -- so metadata visibility limits (no VIEW DEFINITION) cannot hide restricted columns/objects.
    INSERT @AllFinanceCols (col)
    SELECT c.name
    FROM sys.columns c
    WHERE c.object_id = OBJECT_ID(N'dbo.Trans_Inventory_Finance');

    INSERT @AllObjects (object_id, qname, type)
    SELECT o.object_id,
           QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name),
           o.type
    FROM sys.objects o
    WHERE o.is_ms_shipped = 0
      AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'X', 'PC', 'FS', 'FT');

    -- Check no unexpected database/server role memberships
    INSERT @Violations
    SELECT N'Unexpected database role: ' + r.name
    FROM sys.database_role_members m
    JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
    JOIN sys.database_principals u ON u.principal_id = m.member_principal_id
    WHERE u.name = @Login;

    INSERT @Violations
    SELECT N'Unexpected server role: ' + r.name
    FROM sys.server_role_members m
    JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
    JOIN sys.server_principals l ON l.principal_id = m.member_principal_id
    WHERE l.name = @Login;

    -- Confirm as sysadmin that NO protected sibling database contains a principal mapped to this login SID
    DECLARE @SiblingDb sysname, @SidSql nvarchar(max), @SidCount int;
    DECLARE @NewSid varbinary(85) = SUSER_SID(@Login);
    DECLARE sib_dbs CURSOR LOCAL FAST_FORWARD FOR
        SELECT d.name FROM sys.databases d
        JOIN @ProtectedDbs p ON p.name = d.name
        WHERE d.state = 0;
    OPEN sib_dbs;
    FETCH NEXT FROM sib_dbs INTO @SiblingDb;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @SidCount = 0;
        SET @SidSql = N'SELECT @c = COUNT(*) FROM ' + QUOTENAME(@SiblingDb) + N'.sys.database_principals WHERE sid = @sid;';
        EXEC sys.sp_executesql @SidSql, N'@sid varbinary(85), @c int OUTPUT', @sid = @NewSid, @c = @SidCount OUTPUT;
        IF @SidCount > 0
            INSERT @Violations VALUES (N'Unexpected user mapping in protected DB: ' + @SiblingDb);
        FETCH NEXT FROM sib_dbs INTO @SiblingDb;
    END;
    CLOSE sib_dbs; DEALLOCATE sib_dbs;

    -- Impersonate directly in the outer batch (NOT inside sp_executesql, which auto-reverts)
    -- and verify EFFECTIVE column/object/database permissions against the pre-collected lists.
    EXECUTE AS USER = N'adstyle_customer_ro';
    SET @impersonateDepth += 1;

    -- Every allowed column (including Remarks1 & Remarks2) MUST be readable
    INSERT @Violations
    SELECT N'Missing SELECT on allowed column: ' + a.col
    FROM @AllowedCols a
    WHERE ISNULL(HAS_PERMS_BY_NAME(N'dbo.Trans_Inventory_Finance', N'OBJECT', N'SELECT', a.col, N'COLUMN'), 0) <> 1;

    -- EVERY OTHER column on Trans_Inventory_Finance (including Remarks3..20, Account, etc.) MUST NOT be readable
    -- Uses pre-collected @AllFinanceCols so hidden metadata cannot create a false-negative blind spot.
    INSERT @Violations
    SELECT N'Exposed restricted column on Trans_Inventory_Finance: ' + c.col
    FROM @AllFinanceCols c
    WHERE c.col NOT IN (SELECT col FROM @AllowedCols)
      AND HAS_PERMS_BY_NAME(N'dbo.Trans_Inventory_Finance', N'OBJECT', N'SELECT', c.col, N'COLUMN') = 1;

    -- NO other user table/view/procedure may have SELECT/INSERT/UPDATE/DELETE/ALTER/CONTROL/EXECUTE
    -- Uses pre-collected @AllObjects so hidden metadata cannot create a false-negative blind spot.
    INSERT @Violations
    SELECT N'Effective access too broad: ' + v.perm + N' on ' + obj.qname
    FROM @AllObjects obj
    CROSS APPLY (VALUES
        (N'SELECT',  CASE WHEN obj.type IN ('U', 'V', 'IF', 'TF', 'FT') AND obj.object_id <> OBJECT_ID(N'dbo.Trans_Inventory_Finance') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'SELECT') END),
        (N'INSERT',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'INSERT') END),
        (N'UPDATE',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'UPDATE') END),
        (N'DELETE',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'DELETE') END),
        (N'ALTER',   HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'ALTER')),
        (N'CONTROL', HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'CONTROL')),
        (N'EXECUTE', CASE WHEN obj.type IN ('P', 'FN', 'X', 'PC', 'FS') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'EXECUTE') END)
    ) v(perm, allowed)
    WHERE v.allowed = 1;

    -- Database-level permissions must all be denied
    INSERT @Violations
    SELECT N'Database-level permission allowed: ' + d.perm
    FROM (VALUES (N'INSERT'), (N'UPDATE'), (N'DELETE'), (N'EXECUTE'), (N'ALTER'), (N'CONTROL'), (N'TAKE OWNERSHIP'),
                 (N'CREATE TABLE'), (N'CREATE PROCEDURE'), (N'CREATE FUNCTION'), (N'CREATE VIEW'), (N'CREATE SCHEMA'),
                 (N'ALTER ANY USER'), (N'ALTER ANY ROLE'), (N'BACKUP DATABASE')) d(perm)
    WHERE HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', d.perm) = 1;

    -- Functional probe: parameterised SELECT via sys.sp_executesql on Remarks1/Remarks2 ONLY (count only, zero PII!)
    BEGIN TRY
        DECLARE @probe bigint;
        EXEC sys.sp_executesql
            N'SELECT @n = COUNT_BIG(*) FROM dbo.Trans_Inventory_Finance WHERE FormName = @f AND Type = @t AND Remarks1 IS NOT NULL AND Remarks2 IS NOT NULL;',
            N'@f nvarchar(20), @t nvarchar(20), @n bigint OUTPUT',
            @f = N'Sales', @t = N'Bill', @n = @probe OUTPUT;
    END TRY
    BEGIN CATCH
        INSERT @Violations VALUES (N'Parameterised Remarks1/Remarks2 read probe failed: ' + ERROR_MESSAGE());
    END CATCH;

    REVERT;
    SET @impersonateDepth -= 1;

    -- Verify cross-database access under true SERVER/LOGIN-level context (not database-scoped EXECUTE AS USER)
    -- against the pre-collected @ProtectedDbs list.
    EXECUTE AS LOGIN = N'adstyle_customer_ro';
    SET @impersonateDepth += 1;

    INSERT @Violations
    SELECT N'Unexpected login-level database access: ' + p.name
    FROM @ProtectedDbs p
    WHERE DB_ID(p.name) IS NOT NULL
      AND HAS_DBACCESS(p.name) = 1;

    REVERT;
    SET @impersonateDepth -= 1;

    IF EXISTS (SELECT 1 FROM @Violations)
    BEGIN
        SELECT problem AS [SELF-CHECK FAILED — EVERYTHING ROLLED BACK] FROM @Violations;
        THROW 50110, N'STOP: effective permission self-check failed. Everything was rolled back.', 1;
    END;

    /* ================= RESULT ================= */
    SELECT N'Self-check passed' AS result,
           N'Dedicated [adstyle_customer_ro]: COLUMN-LEVEL SELECT on 24 billing cols + Remarks1 + Remarks2 ONLY. Remarks3..20, Account, Master_Accounts, all other tables, writes, DDL, EXECUTE, and sibling DBs are 100% blocked.' AS detail;

    IF @Commit = 1
    BEGIN
        COMMIT TRANSACTION;
        SELECT N'COMMITTED: [adstyle_customer_ro] created cleanly. Close this tab WITHOUT saving.' AS result;
    END
    ELSE
    BEGIN
        ROLLBACK TRANSACTION;
        SELECT N'DRY RUN OK: everything above was rolled back; nothing saved. Set @Commit = 1 only after explicit approval.' AS result;
    END;
END TRY
BEGIN CATCH
    WHILE @impersonateDepth > 0
    BEGIN
        REVERT;
        SET @impersonateDepth -= 1;
    END;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    SET @Password = NULL;
    SET @stmt = NULL;
    THROW;
END CATCH;

SET @Password = NULL;
GO

/* =====================================================================================
   UNDO / ROLLBACK (run manually in SSMS only if you ever want to remove this login):
     USE [AD_STYLES2026];
     DROP USER [adstyle_customer_ro];
     DROP LOGIN [adstyle_customer_ro];
   ===================================================================================== */
