/*
 * Grants the dedicated app login only the operations required for auth.
 * Provision the SQL Server login separately using your approved credential process.
 * This script does not create logins, users, passwords, or admin accounts.
 */
USE [AD_STYLE_ADMIN_AUTH];
GO

IF DB_NAME() <> N'AD_STYLE_ADMIN_AUTH'
    THROW 51000, 'Refusing to grant admin-auth access outside AD_STYLE_ADMIN_AUTH.', 1;
GO

IF SUSER_ID(N'adstyle_admin_auth_app') IS NULL
    THROW 51001, 'Create the dedicated SQL login before applying these database grants.', 1;
GO

IF DATABASE_PRINCIPAL_ID(N'adstyle_admin_auth_app') IS NULL
    CREATE USER [adstyle_admin_auth_app] FOR LOGIN [adstyle_admin_auth_app];
GO

GRANT SELECT, INSERT, UPDATE ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_app];
DENY UPDATE (Id, CreatedAt) ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_app];
GRANT SELECT ON OBJECT::dbo.AdminRoles TO [adstyle_admin_auth_app];
GRANT SELECT ON OBJECT::dbo.AdminRolePermissions TO [adstyle_admin_auth_app];
DENY DELETE ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_app];
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.AdminRoles TO [adstyle_admin_auth_app];
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.AdminRolePermissions TO [adstyle_admin_auth_app];
GO
