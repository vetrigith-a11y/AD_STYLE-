/*
 * DRAFT ONLY — READ-ONLY VERIFICATION.
 * Run after provisioning AD_STYLE_ADMIN_AUTH_STAGING and [adstyle_admin_auth_staging].
 * Verifies exact least-privilege permissions inside AD_STYLE_ADMIN_AUTH_STAGING AND
 * zero cross-database access to every protected sibling database.
 * Deliberately excludes account identifiers and password hashes.
 */
USE [AD_STYLE_ADMIN_AUTH_STAGING];
GO

IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_ADMIN_AUTH_STAGING')
    THROW 51000, 'Run this verification only inside AD_STYLE_ADMIN_AUTH_STAGING.', 1;
GO

SELECT
    DB_NAME() AS DatabaseName,
    HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'SELECT') AS CanSelectUsers,
    HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'INSERT') AS CanInsertUsers,
    HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'UPDATE') AS CanUpdateUsers,
    HAS_PERMS_BY_NAME(N'dbo.AdminUsers', N'OBJECT', N'DELETE') AS CanDeleteUsers,
    HAS_PERMS_BY_NAME(N'dbo.AdminRolePermissions', N'OBJECT', N'SELECT') AS CanSelectPermissions,
    (SELECT COUNT_BIG(*) FROM dbo.AdminRoles) AS RoleCount,
    (SELECT COUNT_BIG(*) FROM dbo.AdminRolePermissions) AS RolePermissionCount,
    (SELECT COUNT_BIG(*) FROM dbo.AdminUsers) AS AdminUserCount;
GO

/* Cross-database isolation check (run as sysadmin; automatically REVERTs) */
IF IS_SRVROLEMEMBER('sysadmin') = 1 AND SUSER_ID(N'adstyle_admin_auth_staging') IS NOT NULL
BEGIN
    DECLARE @Protected TABLE (name sysname PRIMARY KEY);
    INSERT @Protected (name) VALUES
        (N'AD_STYLE_ADMIN_AUTH'),
        (N'AD_STYLE_WEBSITE'),
        (N'AD_STYLE_WEBSITE_STAGING'),
        (N'AD_STYLE_COMMERCE_STAGING'),
        (N'AD_STYLE_COMMERCE_TEST'),
        (N'AD_STYLES2026'),
        (N'AD_SS');

    BEGIN TRY
        EXECUTE AS LOGIN = N'adstyle_admin_auth_staging';
        SELECT
            p.name AS ProtectedDatabase,
            HAS_DBACCESS(p.name) AS CanAccess,
            CASE WHEN ISNULL(HAS_DBACCESS(p.name), 0) = 0 THEN N'PASS' ELSE N'FAIL' END AS Status
        FROM @Protected p
        ORDER BY p.name;
        REVERT;
    END TRY
    BEGIN CATCH
        IF SUSER_SNAME() = N'adstyle_admin_auth_staging' REVERT;
        THROW;
    END CATCH;
END;
GO
