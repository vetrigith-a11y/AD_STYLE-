/*
 * DRAFT ONLY — DO NOT EXECUTE WITHOUT SEPARATE OWNER APPROVAL.
 * Non-destructive schema creation for STAGING admin authentication only.
 * Exact table/index/role/permission parity with sql/admin-auth/001-create-schema.sql.
 * Never touches AD_STYLE_ADMIN_AUTH or any other database.
 */
USE [AD_STYLE_ADMIN_AUTH_STAGING];
GO

IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_ADMIN_AUTH_STAGING')
    THROW 51000, 'Refusing to create staging admin-auth schema outside AD_STYLE_ADMIN_AUTH_STAGING.', 1;
GO

IF OBJECT_ID(N'dbo.AdminRoles', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AdminRoles (
        Role nvarchar(20) NOT NULL CONSTRAINT PK_AdminRoles PRIMARY KEY,
        DisplayName nvarchar(40) NOT NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.AdminUsers', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AdminUsers (
        Id char(24) NOT NULL CONSTRAINT PK_AdminUsers PRIMARY KEY,
        Name nvarchar(80) NOT NULL,
        Username nvarchar(40) COLLATE Latin1_General_100_CI_AS NULL,
        Email nvarchar(160) COLLATE Latin1_General_100_CI_AS NULL,
        PasswordHash nvarchar(255) NOT NULL,
        Role nvarchar(20) NOT NULL,
        Active bit NOT NULL CONSTRAINT DF_AdminUsers_Active DEFAULT (1),
        Avatar nvarchar(500) NOT NULL CONSTRAINT DF_AdminUsers_Avatar DEFAULT (N''),
        TokenVersion int NOT NULL CONSTRAINT DF_AdminUsers_TokenVersion DEFAULT (0),
        NewOrderNotifications bit NOT NULL CONSTRAINT DF_AdminUsers_NewOrderNotifications DEFAULT (1),
        LowStockNotifications bit NOT NULL CONSTRAINT DF_AdminUsers_LowStockNotifications DEFAULT (1),
        ReviewNotifications bit NOT NULL CONSTRAINT DF_AdminUsers_ReviewNotifications DEFAULT (1),
        LastLoginAt datetime2(3) NULL,
        FailedLogins int NOT NULL CONSTRAINT DF_AdminUsers_FailedLogins DEFAULT (0),
        LockUntil datetime2(3) NULL,
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_AdminUsers_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_AdminUsers_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_AdminUsers_AdminRoles FOREIGN KEY (Role) REFERENCES dbo.AdminRoles(Role),
        CONSTRAINT CK_AdminUsers_Id CHECK (Id NOT LIKE '%[^0-9a-f]%'),
        CONSTRAINT CK_AdminUsers_SignInId CHECK (Username IS NOT NULL OR Email IS NOT NULL),
        CONSTRAINT CK_AdminUsers_TokenVersion CHECK (TokenVersion >= 0),
        CONSTRAINT CK_AdminUsers_FailedLogins CHECK (FailedLogins BETWEEN 0 AND 4)
    );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.AdminUsers') AND name = N'UX_AdminUsers_Username')
    CREATE UNIQUE INDEX UX_AdminUsers_Username ON dbo.AdminUsers(Username) WHERE Username IS NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.AdminUsers') AND name = N'UX_AdminUsers_Email')
    CREATE UNIQUE INDEX UX_AdminUsers_Email ON dbo.AdminUsers(Email) WHERE Email IS NOT NULL;
GO

IF OBJECT_ID(N'dbo.AdminRolePermissions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AdminRolePermissions (
        Role nvarchar(20) NOT NULL,
        PermissionKey nvarchar(40) NOT NULL,
        CONSTRAINT PK_AdminRolePermissions PRIMARY KEY (Role, PermissionKey),
        CONSTRAINT FK_AdminRolePermissions_AdminRoles FOREIGN KEY (Role) REFERENCES dbo.AdminRoles(Role)
    );
END;
GO

INSERT dbo.AdminRoles (Role, DisplayName)
SELECT expected.Role, expected.DisplayName
FROM (VALUES
    (N'owner', N'Owner'),
    (N'manager', N'Manager'),
    (N'staff', N'Staff')
) AS expected(Role, DisplayName)
WHERE NOT EXISTS (SELECT 1 FROM dbo.AdminRoles currentRole WHERE currentRole.Role = expected.Role);
GO

INSERT dbo.AdminRolePermissions (Role, PermissionKey)
SELECT expected.Role, expected.PermissionKey
FROM (VALUES
    (N'owner', N'catalog:write'),
    (N'manager', N'catalog:write'),
    (N'owner', N'catalog:delete'),
    (N'manager', N'catalog:delete'),
    (N'owner', N'orders:write'),
    (N'manager', N'orders:write'),
    (N'staff', N'orders:write'),
    (N'owner', N'customers:write'),
    (N'manager', N'customers:write'),
    (N'owner', N'inventory:write'),
    (N'manager', N'inventory:write'),
    (N'staff', N'inventory:write'),
    (N'owner', N'marketing:write'),
    (N'manager', N'marketing:write'),
    (N'owner', N'reviews:write'),
    (N'manager', N'reviews:write'),
    (N'staff', N'reviews:write'),
    (N'owner', N'reports:read'),
    (N'manager', N'reports:read'),
    (N'owner', N'settings:write'),
    (N'owner', N'users:manage')
) AS expected(Role, PermissionKey)
WHERE NOT EXISTS (
    SELECT 1
    FROM dbo.AdminRolePermissions currentPermission
    WHERE currentPermission.Role = expected.Role
      AND currentPermission.PermissionKey = expected.PermissionKey
);
GO
