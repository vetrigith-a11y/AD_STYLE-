/* =====================================================================================
   AD STYLE website: create the dedicated READ-ONLY login  [adstyle_web_ro]
   Target: SQL Server 2025 at 100.99.201.49,51535, database [AD_STYLES2026]
   Run manually in SSMS as a sysadmin (e.g. FOOTWEAR\intel).

   CREATES EXACTLY TWO THINGS
     - SQL login       [adstyle_web_ro]   (server level, default database AD_STYLES2026)
     - database user   [adstyle_web_ro]   (in AD_STYLES2026 only)
   and sets permissions on that user only:
     - GRANT SELECT on the 7 integration tables (nothing else)
     - GRANT VIEW DEFINITION (table/trigger/procedure definitions, no data; revoke after Phase 2)
     - DENY every write, schema-change, ownership and backup permission
     - DENY EXECUTE on every user schema (all Sigma procedures/functions); sys.sp_executesql stays
       usable, so the website can run parameterised SELECT queries

   HOW TO RUN
     1. Paste the password from server/.env into @Password below (never save the file).
     2. Run with @Commit = 0 (DRY RUN): every step and check runs inside one transaction that is
        then ROLLED BACK. Nothing is saved.
     3. Only if the dry run ends with "DRY RUN OK": set @Commit = 1 and run again.
     4. Close the tab WITHOUT saving. Then run sql/verify-adstyle-web-ro.sql.

   SAFETY
     - Pre-flight checks (read-only) stop the script before any change if: wrong database, SQL Server
       authentication disabled, password not pasted, login or database user already exists, any of
       the 7 tables missing or ambiguous, or the built-in "public" role holds permissions that every
       new user would inherit (IMPERSONATE, or data rights on a whole schema/database).
     - All changes run in ONE transaction with TRY/CATCH and XACT_ABORT: any error rolls back
       everything, including the login. LOCK_TIMEOUT stops it waiting on a busy server.
     - Before COMMIT (and in the dry run) the script impersonates the new user and checks what it
       can EFFECTIVELY do, including anything inherited from "public". Any access beyond SELECT on
       the 7 tables rolls the whole transaction back.
     - Never creates, alters or drops any other login, user, role, table, trigger, procedure or data.
     - The password is never printed (no PRINT/SELECT of it; SQL Server redacts it in traces).
   ===================================================================================== */

SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 15000;   -- give up (and roll back) after 15 s instead of waiting on a busy server
GO
USE [AD_STYLES2026];
GO

DECLARE @Commit   bit           = 1;   -- 0 = DRY RUN (rolls back). Set to 1 only after a clean dry run.
DECLARE @Password nvarchar(128) = N'<<PASTE_PASSWORD_FROM_ENV>>';

/* ---- the 7 integration tables ---- */
DECLARE @Required TABLE (name sysname PRIMARY KEY);
INSERT @Required (name) VALUES
    (N'Master_Inventory_Product'), (N'Master_Inventory_Product_Qty'), (N'Trans_Inventory_Finance'),
    (N'Trans_Inventory_SOM'), (N'Online_Sales'), (N'Online_SalesOrder'), (N'Online_Product');

DECLARE @Found TABLE (name sysname, object_id int PRIMARY KEY, qname nvarchar(300));
DECLARE @Violations TABLE (problem nvarchar(500));
DECLARE @msg nvarchar(2048), @stmt nvarchar(max), @impersonating bit = 0;

BEGIN TRY
    /* ================= PRE-FLIGHT (read-only; any failure stops before changes) ================= */
    IF DB_NAME() <> N'AD_STYLES2026'
        THROW 50001, N'STOP: run this script in database AD_STYLES2026. Nothing was changed.', 1;

    IF CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int) = 1
        THROW 50002, N'STOP: SQL Server authentication is disabled (Windows-only mode). Nothing was changed. Enabling mixed mode needs a service restart; decide that separately.', 1;

    IF @Password IS NULL OR @Password LIKE N'<<%' OR LEN(@Password) < 16
        THROW 50003, N'STOP: paste the password from server/.env into @Password first. Nothing was changed.', 1;

    IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'adstyle_web_ro')
        THROW 50004, N'STOP: login adstyle_web_ro already exists. It was NOT modified. Nothing was changed.', 1;

    IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'adstyle_web_ro')
        THROW 50005, N'STOP: a database user named adstyle_web_ro already exists in AD_STYLES2026. It was NOT modified. Nothing was changed.', 1;

    INSERT @Found (name, object_id, qname)
    SELECT t.name, t.object_id, QUOTENAME(s.name) + N'.' + QUOTENAME(t.name)
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
    WHERE t.name IN (SELECT name FROM @Required);

    SET @msg = STUFF((SELECT N', ' + r.name FROM @Required r WHERE r.name NOT IN (SELECT name FROM @Found) FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');
    IF @msg IS NOT NULL
    BEGIN
        SET @msg = N'STOP: required table(s) not found in AD_STYLES2026: ' + @msg + N'. Nothing was changed.';
        THROW 50006, @msg, 1;
    END;

    IF EXISTS (SELECT name FROM @Found GROUP BY name HAVING COUNT(*) > 1)
        THROW 50007, N'STOP: a required table name exists in more than one schema, so the target is ambiguous. Nothing was changed.', 1;

    -- The "public" role (principal_id 0) is inherited by EVERY database user.
    IF EXISTS (SELECT 1 FROM sys.database_permissions WHERE grantee_principal_id = 0 AND state IN ('G', 'W') AND permission_name = N'IMPERSONATE')
        THROW 50008, N'STOP: the public role holds IMPERSONATE, which would let any user act as another user. Review that grant with the Sigma vendor first. Nothing was changed.', 1;

    IF EXISTS (SELECT 1 FROM sys.database_permissions WHERE grantee_principal_id = 0 AND state IN ('G', 'W')
               AND class IN (0, 3) AND permission_name IN (N'SELECT', N'INSERT', N'UPDATE', N'DELETE', N'EXECUTE', N'ALTER', N'CONTROL'))
        THROW 50009, N'STOP: the public role holds database- or schema-wide data permissions, which every user inherits. Review them with the Sigma vendor first. Nothing was changed.', 1;

    SELECT N'Pre-flight passed. SELECT will be granted on:' AS step, N'[AD_STYLES2026].' + qname AS [table] FROM @Found ORDER BY name;

    /* ================= CHANGES (one transaction) ================= */
    BEGIN TRANSACTION;

    -- 1. Server login. Dynamic SQL so the password is never printed; single quotes are doubled.
    SET @stmt = N'CREATE LOGIN [adstyle_web_ro] WITH PASSWORD = N''' + REPLACE(@Password, N'''', N'''''')
              + N''', DEFAULT_DATABASE = [AD_STYLES2026], CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;';
    EXEC sys.sp_executesql @stmt;
    SET @stmt = NULL;

    -- 2. Database user, in AD_STYLES2026 only. No database roles are created or joined.
    EXEC (N'CREATE USER [adstyle_web_ro] FOR LOGIN [adstyle_web_ro] WITH DEFAULT_SCHEMA = [dbo];');

    -- 3. SELECT on exactly the 7 tables, granted directly to the user.
    SET @stmt = N'';
    SELECT @stmt += N'GRANT SELECT ON ' + qname + N' TO [adstyle_web_ro];' FROM @Found;
    EXEC sys.sp_executesql @stmt;

    -- 4. Metadata only (definitions, no data). Revoke after Phase 2: REVOKE VIEW DEFINITION TO [adstyle_web_ro];
    EXEC (N'GRANT VIEW DEFINITION TO [adstyle_web_ro];');

    -- 5. Explicit DENY (beats any GRANT, including grants to public). Not "DENY CONTROL": CONTROL covers
    --    every permission, so denying it would also deny SELECT.
    --    EXECUTE is NOT denied at database level: that would also cover the system schema [sys] and
    --    block sys.sp_executesql, which the website's driver uses for every parameterised SELECT.
    --    EXECUTE is denied per schema instead (step 5b), which covers every Sigma procedure/function.
    EXEC (N'DENY INSERT, UPDATE, DELETE, ALTER, TAKE OWNERSHIP TO [adstyle_web_ro];
            DENY CREATE TABLE, CREATE VIEW, CREATE PROCEDURE, CREATE FUNCTION, CREATE SCHEMA, CREATE TYPE, CREATE SYNONYM TO [adstyle_web_ro];
            DENY ALTER ANY USER, ALTER ANY ROLE, ALTER ANY SCHEMA TO [adstyle_web_ro];
            DENY BACKUP DATABASE, BACKUP LOG TO [adstyle_web_ro];');

    -- 5b. DENY EXECUTE on every user schema (dbo and any other), i.e. on all Sigma stored procedures and
    --     functions, present and future, in those schemas. The system schemas sys and INFORMATION_SCHEMA
    --     are excluded so that sys.sp_executesql (parameterised queries) keeps working.
    SET @stmt = N'';
    SELECT @stmt += N'DENY EXECUTE ON SCHEMA::' + QUOTENAME(s.name) + N' TO [adstyle_web_ro];'
    FROM sys.schemas s
    WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA');
    EXEC sys.sp_executesql @stmt;

    -- 6. If public has SELECT on any OTHER table/view, deny it for this user only (public itself is untouched).
    SET @stmt = N'';
    SELECT @stmt += N'DENY SELECT ON ' + QUOTENAME(OBJECT_SCHEMA_NAME(x.major_id)) + N'.' + QUOTENAME(OBJECT_NAME(x.major_id)) + N' TO [adstyle_web_ro];'
    FROM (SELECT DISTINCT major_id FROM sys.database_permissions
          WHERE grantee_principal_id = 0 AND class = 1 AND state IN ('G', 'W') AND permission_name = N'SELECT'
            AND major_id NOT IN (SELECT object_id FROM @Found) AND OBJECTPROPERTY(major_id, 'IsMSShipped') = 0) x;
    IF @stmt <> N'' EXEC sys.sp_executesql @stmt;

    /* ================= SELF-CHECK before commit ================= */
    -- 7a. Declared GRANTs on the user: exactly SELECT on the 7 tables + CONNECT + VIEW DEFINITION.
    IF (SELECT COUNT(*) FROM sys.database_permissions p JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
        WHERE u.name = N'adstyle_web_ro' AND p.state = 'G' AND p.class = 1 AND p.permission_name = N'SELECT'
          AND p.major_id IN (SELECT object_id FROM @Found)) <> 7
        INSERT @Violations VALUES (N'The user does not hold SELECT on all 7 tables.');

    INSERT @Violations
    SELECT N'Unexpected grant to adstyle_web_ro: ' + p.permission_name + ISNULL(N' on ' + OBJECT_NAME(p.major_id), N'')
    FROM sys.database_permissions p JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
    WHERE u.name = N'adstyle_web_ro' AND p.state IN ('G', 'W')
      AND NOT (p.class = 1 AND p.permission_name = N'SELECT' AND p.major_id IN (SELECT object_id FROM @Found))
      AND NOT (p.class = 0 AND p.permission_name IN (N'CONNECT', N'VIEW DEFINITION'));

    -- 7b. Role membership: none (every user is implicitly in public, which is not listed). Server roles: none.
    INSERT @Violations
    SELECT N'Unexpected database role: ' + r.name
    FROM sys.database_role_members m
    JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
    JOIN sys.database_principals u ON u.principal_id = m.member_principal_id
    WHERE u.name = N'adstyle_web_ro';

    INSERT @Violations
    SELECT N'Unexpected server role: ' + r.name
    FROM sys.server_role_members m
    JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
    JOIN sys.server_principals l ON l.principal_id = m.member_principal_id
    WHERE l.name = N'adstyle_web_ro';

    -- 7c. EFFECTIVE permissions as the new user (includes everything inherited from public).
    EXECUTE AS USER = N'adstyle_web_ro';
    SET @impersonating = 1;

    INSERT @Violations
    SELECT N'Effective access too broad: ' + v.perm + N' on ' + obj.qname
    FROM (
        SELECT o.object_id, QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name) AS qname, o.type
        FROM sys.objects o WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'X', 'PC', 'FS', 'FT')
    ) obj
    CROSS APPLY (VALUES
        (N'SELECT',  CASE WHEN obj.type IN ('U', 'V', 'IF', 'TF', 'FT') AND obj.object_id NOT IN (SELECT object_id FROM @Found) THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'SELECT') END),
        (N'INSERT',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'INSERT') END),
        (N'UPDATE',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'UPDATE') END),
        (N'DELETE',  CASE WHEN obj.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'DELETE') END),
        (N'ALTER',   HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'ALTER')),
        (N'CONTROL', HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'CONTROL')),
        (N'EXECUTE', CASE WHEN obj.type IN ('P', 'FN', 'X', 'PC', 'FS') THEN HAS_PERMS_BY_NAME(obj.qname, 'OBJECT', 'EXECUTE') END)
    ) v(perm, allowed)
    WHERE v.allowed = 1;

    INSERT @Violations
    SELECT N'Missing SELECT on required table ' + f.qname FROM @Found f WHERE ISNULL(HAS_PERMS_BY_NAME(f.qname, 'OBJECT', 'SELECT'), 0) <> 1;

    -- The website's driver sends every parameterised query through sys.sp_executesql. Prove that a
    -- parameterised SELECT really works for this user (a functional check, not just a permission flag).
    BEGIN TRY
        DECLARE @probe bigint;
        EXEC sys.sp_executesql N'SELECT @n = COUNT_BIG(*) FROM dbo.Master_Inventory_Product WHERE 1 = @one;',
                               N'@one int, @n bigint OUTPUT', @one = 1, @n = @probe OUTPUT;
    END TRY
    BEGIN CATCH
        INSERT @Violations VALUES (N'Parameterised read test failed (website queries would not work): ' + ERROR_MESSAGE());
    END CATCH;

    -- EXECUTE on each user schema must be denied (covers every Sigma procedure/function).
    INSERT @Violations
    SELECT N'EXECUTE allowed on schema ' + QUOTENAME(s.name)
    FROM sys.schemas s
    WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA')
      AND HAS_PERMS_BY_NAME(QUOTENAME(s.name), 'SCHEMA', 'EXECUTE') = 1;

    INSERT @Violations
    SELECT N'Database-level permission allowed: ' + d.perm
    FROM (VALUES (N'INSERT'), (N'UPDATE'), (N'DELETE'), (N'EXECUTE'), (N'ALTER'), (N'CONTROL'), (N'TAKE OWNERSHIP'),
                 (N'CREATE TABLE'), (N'CREATE PROCEDURE'), (N'CREATE FUNCTION'), (N'CREATE VIEW'), (N'CREATE SCHEMA'),
                 (N'ALTER ANY USER'), (N'ALTER ANY ROLE'), (N'BACKUP DATABASE')) d(perm)
    WHERE HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', d.perm) = 1;

    INSERT @Violations
    SELECT N'Member of fixed role ' + f.role FROM (VALUES (N'db_owner'), (N'db_datawriter'), (N'db_ddladmin'), (N'db_securityadmin'), (N'db_accessadmin'), (N'db_backupoperator'), (N'db_datareader')) f(role)
    WHERE IS_ROLEMEMBER(f.role) = 1;

    REVERT;
    SET @impersonating = 0;

    IF EXISTS (SELECT 1 FROM @Violations)
    BEGIN
        SELECT problem AS [SELF-CHECK FAILED: everything will be rolled back] FROM @Violations;
        THROW 50010, N'STOP: the self-check found permissions beyond read-only SELECT on the 7 tables. Everything was rolled back.', 1;
    END;

    /* ================= RESULT ================= */
    SELECT N'Self-check passed' AS result,
           N'Login + user adstyle_web_ro: SELECT on the 7 tables, VIEW DEFINITION, CONNECT, parameterised queries via sys.sp_executesql. Writes, ALTER, CREATE, ownership and backups denied; EXECUTE denied on all user schemas. No database or server roles.' AS detail;

    IF @Commit = 1
    BEGIN
        COMMIT TRANSACTION;
        SELECT N'COMMITTED: login and user adstyle_web_ro created. Close this tab WITHOUT saving, then run sql/verify-adstyle-web-ro.sql.' AS result;
    END
    ELSE
    BEGIN
        ROLLBACK TRANSACTION;
        SELECT N'DRY RUN OK: everything above was rolled back, nothing was saved. Set @Commit = 1 and run again to create the login.' AS result;
    END;
END TRY
BEGIN CATCH
    IF @impersonating = 1 REVERT;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    SET @Password = NULL;
    SET @stmt = NULL;
    THROW;   -- re-raise the original error (it never contains the password)
END CATCH;

SET @Password = NULL;
GO
