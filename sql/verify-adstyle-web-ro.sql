/* =====================================================================================
   Verify the AD STYLE read-only login [adstyle_web_ro].   Run in SSMS as sysadmin.

   Checks EFFECTIVE permissions by impersonating the login (EXECUTE AS LOGIN), so everything it
   inherits is included: the public database role, the public server role and the guest user in
   other databases. Expected setup: login + user only, SELECT granted directly on the 7 tables.
   Uses only permission functions, catalog views and SELECT COUNT(*). It never attempts a real
   INSERT/UPDATE/DELETE on a live Sigma table, so it is safe on the production database.
   Run it while VIEW DEFINITION is still granted: without it the login cannot see every object,
   and the per-object checks would be incomplete (the script reports that as FAIL).
   Result: one PASS/FAIL table at the end, plus detail grids.
   ===================================================================================== */
SET NOCOUNT ON;
GO
USE [AD_STYLES2026];
GO

DECLARE @Results TABLE (seq int IDENTITY, [check] nvarchar(200), expected nvarchar(300), actual nvarchar(max), result AS (CASE WHEN expected = actual THEN N'PASS' ELSE N'FAIL' END));
DECLARE @Required TABLE (name sysname PRIMARY KEY);
INSERT @Required VALUES (N'Master_Inventory_Product'), (N'Master_Inventory_Product_Qty'), (N'Trans_Inventory_Finance'),
                        (N'Trans_Inventory_SOM'), (N'Online_Sales'), (N'Online_SalesOrder'), (N'Online_Product');
DECLARE @Effective TABLE (qname nvarchar(300), type char(2), required bit, can_select int, can_insert int, can_update int, can_delete int, can_alter int, can_control int, can_execute int);
DECLARE @DbAccess TABLE (db sysname);
DECLARE @ServerPerms TABLE (permission_name nvarchar(128));
DECLARE @DbPerms TABLE (permission_name nvarchar(128));
DECLARE @x nvarchar(max);
DECLARE @adminObjects int = (SELECT COUNT(*) FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'X', 'PC', 'FS', 'FT'));

IF SUSER_ID(N'adstyle_web_ro') IS NULL
BEGIN
    RAISERROR('Login adstyle_web_ro does not exist. Run sql/create-adstyle-web-ro.sql first.', 16, 1);
    RETURN;
END;

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'adstyle_web_ro')
BEGIN
    RAISERROR('Database user adstyle_web_ro does not exist in AD_STYLES2026. The create script did not complete; nothing else to verify.', 16, 1);
    RETURN;
END;

/* ---------- 1. Declared configuration (as sysadmin) ---------- */
INSERT @Results ([check], expected, actual)
SELECT N'Login type / enabled / password policy / expiration / default database',
       N'SQL_LOGIN, enabled, policy on, expiration off, AD_STYLES2026',
       l.type_desc + N', ' + CASE WHEN l.is_disabled = 0 THEN N'enabled' ELSE N'DISABLED' END
       + N', policy ' + CASE WHEN l.is_policy_checked = 1 THEN N'on' ELSE N'OFF' END
       + N', expiration ' + CASE WHEN l.is_expiration_checked = 1 THEN N'ON' ELSE N'off' END
       + N', ' + ISNULL(l.default_database_name, N'(none)')
FROM sys.sql_logins l WHERE l.name = N'adstyle_web_ro';

INSERT @Results ([check], expected, actual)
SELECT N'Database user: type / mapped to the login (SID) / default schema',
       N'SQL_USER, mapped to login adstyle_web_ro, default schema dbo',
       u.type_desc + N', '
       + CASE WHEN u.sid = SUSER_SID(N'adstyle_web_ro') THEN N'mapped to login adstyle_web_ro' ELSE N'NOT mapped to login adstyle_web_ro' END
       + N', default schema ' + ISNULL(u.default_schema_name, N'(none)')
FROM sys.database_principals u WHERE u.name = N'adstyle_web_ro';

SET @x = STUFF((SELECT N', ' + r.name FROM sys.server_role_members m
                JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
                JOIN sys.server_principals l ON l.principal_id = m.member_principal_id
                WHERE l.name = N'adstyle_web_ro' ORDER BY r.name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');
INSERT @Results ([check], expected, actual) VALUES (N'Server roles', N'(none)', ISNULL(@x, N'(none)'));

SET @x = STUFF((SELECT N', ' + r.name FROM sys.database_role_members m
                JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
                JOIN sys.database_principals u ON u.principal_id = m.member_principal_id
                WHERE u.name = N'adstyle_web_ro' ORDER BY r.name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');
INSERT @Results ([check], expected, actual) VALUES (N'Database roles (explicit; public is implicit and not listed)', N'(none)', ISNULL(@x, N'(none)'));

SET @x = STUFF((SELECT N', ' + p.permission_name FROM sys.database_permissions p
                JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
                WHERE u.name = N'adstyle_web_ro' AND p.state IN ('G', 'W') AND p.class = 0 ORDER BY p.permission_name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');
INSERT @Results ([check], expected, actual) VALUES (N'Database-level GRANTs to the user', N'CONNECT, VIEW DEFINITION', ISNULL(@x, N'(none)'));

SET @x = (SELECT CAST(COUNT(*) AS nvarchar(10)) FROM sys.database_permissions p
          JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
          WHERE u.name = N'adstyle_web_ro' AND p.state = 'G' AND p.class = 1 AND p.permission_name = N'SELECT'
            AND OBJECT_NAME(p.major_id) IN (SELECT name FROM @Required))
       + N' required SELECT, '
       + (SELECT CAST(COUNT(*) AS nvarchar(10)) FROM sys.database_permissions p
          JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
          WHERE u.name = N'adstyle_web_ro' AND p.state IN ('G', 'W') AND p.class <> 0
            AND NOT (p.class = 1 AND p.permission_name = N'SELECT' AND OBJECT_NAME(p.major_id) IN (SELECT name FROM @Required)))
       + N' other';
INSERT @Results ([check], expected, actual) VALUES (N'Object-level GRANTs to the user', N'7 required SELECT, 0 other', @x);

-- Sigma procedures/functions are blocked by DENY EXECUTE on each user schema (covers future ones too).
SET @x = STUFF((SELECT N', ' + s.name FROM sys.schemas s
                WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA')
                  AND NOT EXISTS (SELECT 1 FROM sys.database_permissions p
                                  WHERE p.class = 3 AND p.major_id = s.schema_id AND p.permission_name = N'EXECUTE'
                                    AND p.state = 'D' AND p.grantee_principal_id = DATABASE_PRINCIPAL_ID(N'adstyle_web_ro'))
                ORDER BY s.name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');
INSERT @Results ([check], expected, actual) VALUES (N'User schemas WITHOUT a DENY EXECUTE for the user', N'(none)', ISNULL(@x, N'(none)'));

/* ---------- 2. Effective permissions AS the login ---------- */
EXECUTE AS LOGIN = N'adstyle_web_ro';

    INSERT @ServerPerms SELECT permission_name FROM fn_my_permissions(NULL, 'SERVER');
    INSERT @DbAccess SELECT name FROM sys.databases WHERE HAS_DBACCESS(name) = 1;
    INSERT @DbPerms SELECT permission_name FROM fn_my_permissions(NULL, 'DATABASE');

    INSERT @Effective
    SELECT o.qname, o.type, CASE WHEN o.type = 'U' AND o.name IN (SELECT name FROM @Required) THEN 1 ELSE 0 END,
           CASE WHEN o.type IN ('U', 'V', 'IF', 'TF', 'FT') THEN HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'SELECT') END,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'INSERT') END,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'UPDATE') END,
           CASE WHEN o.type IN ('U', 'V') THEN HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'DELETE') END,
           HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'ALTER'),
           HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'CONTROL'),
           CASE WHEN o.type IN ('P', 'FN', 'X', 'PC', 'FS') THEN HAS_PERMS_BY_NAME(o.qname, 'OBJECT', 'EXECUTE') END
    FROM (SELECT QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) AS qname, name, type
          FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'X', 'PC', 'FS', 'FT')) o;

    INSERT @Results ([check], expected, actual)
    SELECT N'Database-level write/admin permissions (effective)', N'(none)',
           ISNULL(STUFF((SELECT N', ' + d.perm FROM (VALUES (N'INSERT'), (N'UPDATE'), (N'DELETE'), (N'EXECUTE'), (N'ALTER'), (N'CONTROL'), (N'TAKE OWNERSHIP'),
                         (N'CREATE TABLE'), (N'CREATE PROCEDURE'), (N'CREATE FUNCTION'), (N'CREATE VIEW'), (N'CREATE SCHEMA'),
                         (N'ALTER ANY USER'), (N'ALTER ANY ROLE'), (N'BACKUP DATABASE')) d(perm)
                         WHERE HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', d.perm) = 1 FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

    INSERT @Results ([check], expected, actual)
    SELECT N'EXECUTE allowed on any user schema (effective)', N'(none)',
           ISNULL(STUFF((SELECT N', ' + s.name FROM sys.schemas s
                         WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA')
                           AND HAS_PERMS_BY_NAME(QUOTENAME(s.name), 'SCHEMA', 'EXECUTE') = 1
                         ORDER BY s.name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

    INSERT @Results ([check], expected, actual)
    SELECT N'Fixed database roles (effective, incl. nested)', N'(none)',
           ISNULL(STUFF((SELECT N', ' + f.role FROM (VALUES (N'db_owner'), (N'db_datawriter'), (N'db_ddladmin'), (N'db_securityadmin'), (N'db_accessadmin'), (N'db_backupoperator'), (N'db_datareader')) f(role)
                         WHERE IS_ROLEMEMBER(f.role) = 1 FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

    INSERT @Results ([check], expected, actual)
    SELECT N'Server roles (effective)', N'(none)',
           ISNULL(STUFF((SELECT N', ' + r.role FROM (VALUES (N'sysadmin'), (N'securityadmin'), (N'serveradmin'), (N'setupadmin'), (N'processadmin'), (N'diskadmin'), (N'dbcreator'), (N'bulkadmin')) r(role)
                         WHERE IS_SRVROLEMEMBER(r.role) = 1 FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

    -- Reads work (counts only, no data shown), both directly and through sys.sp_executesql with a
    -- parameter, which is how the website's driver sends every query.
    DECLARE @n bigint;
    BEGIN TRY
        SELECT @n = COUNT_BIG(*) FROM dbo.Trans_Inventory_SOM;
        INSERT @Results ([check], expected, actual) VALUES (N'Can read (plain SELECT as the login)', N'OK', N'OK');
    END TRY
    BEGIN CATCH
        INSERT @Results ([check], expected, actual) VALUES (N'Can read (plain SELECT as the login)', N'OK', ERROR_MESSAGE());
    END CATCH;
    BEGIN TRY
        EXEC sys.sp_executesql N'SELECT @cnt = COUNT_BIG(*) FROM dbo.Master_Inventory_Product WHERE 1 = @one;',
                               N'@one int, @cnt bigint OUTPUT', @one = 1, @cnt = @n OUTPUT;
        INSERT @Results ([check], expected, actual) VALUES (N'Can read (parameterised, via sp_executesql, as the website does)', N'OK', N'OK');
    END TRY
    BEGIN CATCH
        INSERT @Results ([check], expected, actual) VALUES (N'Can read (parameterised, via sp_executesql, as the website does)', N'OK', ERROR_MESSAGE());
    END CATCH;

REVERT;

/* ---------- 3. Evaluate the effective results (as sysadmin again) ---------- */
INSERT @Results ([check], expected, actual) VALUES (N'Impersonation ended (REVERT)', N'yes', CASE WHEN SUSER_SNAME() <> N'adstyle_web_ro' THEN N'yes' ELSE N'NO: still running as adstyle_web_ro' END);

-- The per-object checks below only cover objects the login can see. If it sees fewer objects than an
-- admin (e.g. VIEW DEFINITION was revoked), those checks are incomplete: report FAIL, not a false PASS.
INSERT @Results ([check], expected, actual)
SELECT N'Per-object checks cover every object (objects visible to login vs admin)',
       CAST(@adminObjects AS nvarchar(10)), CAST(COUNT(*) AS nvarchar(10))
FROM @Effective;

INSERT @Results ([check], expected, actual)
SELECT N'SELECT on the 7 required tables (effective)', N'7 of 7',
       CAST(SUM(CASE WHEN can_select = 1 THEN 1 ELSE 0 END) AS nvarchar(10)) + N' of ' + CAST(COUNT(*) AS nvarchar(10))
FROM @Effective WHERE required = 1;

INSERT @Results ([check], expected, actual)
SELECT N'SELECT on any OTHER table/view/function (effective, incl. public)', N'(none)',
       ISNULL(STUFF((SELECT N', ' + qname FROM @Effective WHERE required = 0 AND can_select = 1 ORDER BY qname FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

INSERT @Results ([check], expected, actual)
SELECT N'INSERT/UPDATE/DELETE on any table or view (effective)', N'(none)',
       ISNULL(STUFF((SELECT N', ' + qname FROM @Effective WHERE 1 IN (can_insert, can_update, can_delete) ORDER BY qname FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

INSERT @Results ([check], expected, actual)
SELECT N'ALTER/CONTROL on any object (effective)', N'(none)',
       ISNULL(STUFF((SELECT N', ' + qname FROM @Effective WHERE 1 IN (can_alter, can_control) ORDER BY qname FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

INSERT @Results ([check], expected, actual)
SELECT N'EXECUTE on any procedure/function (effective)', N'(none)',
       ISNULL(STUFF((SELECT N', ' + qname FROM @Effective WHERE can_execute = 1 ORDER BY qname FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

-- Server permissions every login gets from the public server role: CONNECT SQL, VIEW ANY DATABASE.
INSERT @Results ([check], expected, actual)
SELECT N'Server permissions beyond the public defaults (effective)', N'(none)',
       ISNULL(STUFF((SELECT N', ' + permission_name FROM @ServerPerms WHERE permission_name NOT IN (N'CONNECT SQL', N'VIEW ANY DATABASE') ORDER BY permission_name FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

-- master and tempdb (and msdb) allow the guest user by default, which is normal and holds no business data.
INSERT @Results ([check], expected, actual)
SELECT N'Databases the login can enter (besides master/tempdb/msdb)', N'AD_STYLES2026',
       ISNULL(STUFF((SELECT N', ' + db FROM @DbAccess WHERE db NOT IN (N'master', N'tempdb', N'msdb') ORDER BY db FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N''), N'(none)');

/* ---------- 4. Output ---------- */
SELECT seq, result, [check], expected, actual FROM @Results ORDER BY CASE WHEN result = N'FAIL' THEN 0 ELSE 1 END, seq;

SELECT CASE WHEN EXISTS (SELECT 1 FROM @Results WHERE result = N'FAIL')
            THEN N'FAIL: review the FAIL rows above before connecting the website.'
            ELSE N'ALL CHECKS PASSED: adstyle_web_ro can SELECT the 7 tables and nothing else.' END AS overall;

-- Detail: everything the login holds in the database (incl. inherited), and grants to public (inherited by every user).
SELECT permission_name AS [effective database permissions of adstyle_web_ro] FROM @DbPerms ORDER BY permission_name;
SELECT p.state_desc, p.permission_name, p.class_desc,
       CASE WHEN p.class = 1 THEN OBJECT_SCHEMA_NAME(p.major_id) + N'.' + OBJECT_NAME(p.major_id) ELSE N'(database/schema)' END AS on_object
FROM sys.database_permissions p WHERE p.grantee_principal_id = 0  -- public
ORDER BY p.permission_name, on_object;
GO
