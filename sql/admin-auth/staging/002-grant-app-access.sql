/*
 * DRAFT ONLY — DO NOT EXECUTE WITHOUT SEPARATE OWNER APPROVAL.
 * Grants the dedicated STAGING login [adstyle_admin_auth_staging] only the minimum
 * operations required for admin auth inside AD_STYLE_ADMIN_AUTH_STAGING ONLY.
 * Provision the SQL Server login separately with a strong unique password in SSMS:
 *   CREATE LOGIN [adstyle_admin_auth_staging]
 *     WITH PASSWORD = N'<STRONG_UNIQUE_PASSWORD_IN_SSMS_ONLY>',
 *          DEFAULT_DATABASE = [AD_STYLE_ADMIN_AUTH_STAGING],
 *          CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
 * This script does not create logins, passwords, or admin accounts.
 * Never grants access to AD_STYLE_ADMIN_AUTH, AD_STYLE_WEBSITE*, AD_STYLE_COMMERCE_*, AD_STYLES2026, or AD_SS.
 */
USE [AD_STYLE_ADMIN_AUTH_STAGING];
GO

IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_ADMIN_AUTH_STAGING')
    THROW 51000, 'Refusing to grant staging admin-auth access outside AD_STYLE_ADMIN_AUTH_STAGING.', 1;
GO

IF SUSER_ID(N'adstyle_admin_auth_staging') IS NULL
    THROW 51001, 'Create the dedicated SQL login [adstyle_admin_auth_staging] before applying these database grants.', 1;
GO

/* Refuse if the staging login carries any server role or unexpected default DB */
IF EXISTS (
    SELECT 1
    FROM sys.sql_logins l
    WHERE l.name = N'adstyle_admin_auth_staging'
      AND l.default_database_name <> N'AD_STYLE_ADMIN_AUTH_STAGING'
)
    THROW 51002, 'Staging login default database must be AD_STYLE_ADMIN_AUTH_STAGING.', 1;
GO

IF EXISTS (
    SELECT 1
    FROM sys.server_role_members m
    JOIN sys.sql_logins l ON l.principal_id = m.member_principal_id
    WHERE l.name = N'adstyle_admin_auth_staging'
)
    THROW 51003, 'Staging login must have zero server role memberships.', 1;
GO

IF DATABASE_PRINCIPAL_ID(N'adstyle_admin_auth_staging') IS NULL
    CREATE USER [adstyle_admin_auth_staging] FOR LOGIN [adstyle_admin_auth_staging];
GO

GRANT SELECT, INSERT, UPDATE ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_staging];
DENY UPDATE (Id, CreatedAt) ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_staging];
GRANT SELECT ON OBJECT::dbo.AdminRoles TO [adstyle_admin_auth_staging];
GRANT SELECT ON OBJECT::dbo.AdminRolePermissions TO [adstyle_admin_auth_staging];
DENY DELETE ON OBJECT::dbo.AdminUsers TO [adstyle_admin_auth_staging];
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.AdminRoles TO [adstyle_admin_auth_staging];
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.AdminRolePermissions TO [adstyle_admin_auth_staging];
GO
