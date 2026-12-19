/*
 * AD STYLE commerce support schema draft.
 * NOT EXECUTED. Apply only after separate approval and a verified disposable database.
 */
IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_COMMERCE_TEST')
BEGIN
    RAISERROR(N'Refusing installation: current database must be exactly AD_STYLE_COMMERCE_TEST.', 16, 1);
    RETURN;
END;

SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.SchemaVersion', N'U') IS NULL
   OR NOT EXISTS (
       SELECT 1 FROM dbo.SchemaVersion
       WHERE Version = 2 AND Description = N'Customer commerce, coupon and website inventory schema'
   )
BEGIN
    RAISERROR(N'Refusing installation: commerce schema version 2 is required.', 16, 1);
    RETURN;
END;

IF EXISTS (SELECT 1 FROM dbo.SchemaVersion WHERE Version = 3)
BEGIN
    IF NOT EXISTS (
           SELECT 1 FROM dbo.SchemaVersion
           WHERE Version = 3 AND Description = N'Commerce settings and admin notifications'
       )
       OR OBJECT_ID(N'dbo.CommerceSettings', N'U') IS NULL
       OR OBJECT_ID(N'dbo.AdminNotifications', N'U') IS NULL
       OR OBJECT_ID(N'dbo.AdminNotificationReads', N'U') IS NULL
       OR COL_LENGTH(N'dbo.CommerceSettings', N'ShippingFee') IS NULL
       OR COL_LENGTH(N'dbo.CommerceSettings', N'FreeShippingThreshold') IS NULL
       OR COL_LENGTH(N'dbo.AdminNotifications', N'NotificationId') IS NULL
       OR COL_LENGTH(N'dbo.AdminNotifications', N'Type') IS NULL
       OR COL_LENGTH(N'dbo.AdminNotifications', N'CreatedAt') IS NULL
       OR COL_LENGTH(N'dbo.AdminNotificationReads', N'NotificationId') IS NULL
       OR COL_LENGTH(N'dbo.AdminNotificationReads', N'AdminUserId') IS NULL
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.AdminNotificationReads')
             AND name = N'PK_AdminNotificationReads' AND is_primary_key = 1
       )
    BEGIN
        RAISERROR(N'Commerce schema version 3 is inconsistent. Stop for manual review.', 16, 1);
        RETURN;
    END;

    RETURN;
END;

IF OBJECT_ID(N'dbo.CommerceSettings', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.AdminNotifications', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.AdminNotificationReads', N'U') IS NOT NULL
BEGIN
    RAISERROR(N'Commerce support objects exist without schema version 3. Stop for manual review.', 16, 1);
    RETURN;
END;

BEGIN TRY
    BEGIN TRANSACTION;

    CREATE TABLE dbo.CommerceSettings (
        SettingKey nvarchar(32) NOT NULL CONSTRAINT PK_CommerceSettings PRIMARY KEY,
        ShippingFee decimal(12,2) NOT NULL,
        FreeShippingThreshold decimal(12,2) NOT NULL,
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_CommerceSettings_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_CommerceSettings_Key CHECK (SettingKey = N'checkout'),
        CONSTRAINT CK_CommerceSettings_Amounts CHECK (ShippingFee >= 0 AND FreeShippingThreshold >= 0)
    );

    CREATE TABLE dbo.AdminNotifications (
        NotificationId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_AdminNotifications PRIMARY KEY,
        Type nvarchar(20) NOT NULL,
        Title nvarchar(120) NOT NULL,
        Message nvarchar(1000) NOT NULL CONSTRAINT DF_AdminNotifications_Message DEFAULT (N''),
        Link nvarchar(500) NOT NULL CONSTRAINT DF_AdminNotifications_Link DEFAULT (N''),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_AdminNotifications_CreatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_AdminNotifications_Type CHECK (
            Type IN (N'order', N'low-stock', N'out-of-stock', N'review')
        )
    );
    CREATE INDEX IX_AdminNotifications_TypeCreated
        ON dbo.AdminNotifications (Type, CreatedAt DESC, NotificationId DESC);

    CREATE TABLE dbo.AdminNotificationReads (
        NotificationId bigint NOT NULL,
        AdminUserId char(24) NOT NULL,
        ReadAt datetime2(3) NOT NULL CONSTRAINT DF_AdminNotificationReads_ReadAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT PK_AdminNotificationReads PRIMARY KEY (NotificationId, AdminUserId),
        CONSTRAINT FK_AdminNotificationReads_Notification FOREIGN KEY (NotificationId)
            REFERENCES dbo.AdminNotifications (NotificationId),
        CONSTRAINT CK_AdminNotificationReads_AdminId CHECK (
            LEN(AdminUserId) = 24 AND AdminUserId NOT LIKE '%[^0-9a-fA-F]%'
        )
    );
    CREATE INDEX IX_AdminNotificationReads_Admin
        ON dbo.AdminNotificationReads (AdminUserId, NotificationId);

    INSERT dbo.SchemaVersion (Version, Description)
    VALUES (3, N'Commerce settings and admin notifications');

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
