/*
 * Read-only verification. Run as the dedicated app login after schema/grants setup.
 * Deliberately excludes account identifiers and password hashes.
 */
USE [AD_STYLE_ADMIN_AUTH];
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

SELECT Role, PermissionKey
FROM dbo.AdminRolePermissions
ORDER BY Role, PermissionKey;
GO
