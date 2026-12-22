/*
 * AD STYLE admin/business data schema draft.
 * NOT EXECUTED. Replace the placeholder database name only after separate approval
 * and independent verification of a disposable database. Never target shop SQL or Sigma.
 */
IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'REPLACE_WITH_APPROVED_DISPOSABLE_DATABASE')
BEGIN
    RAISERROR(N'Refusing installation: replace the database guard only after disposable-target approval.', 16, 1);
    RETURN;
END;

SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.SchemaVersion', N'U') IS NULL
   OR NOT EXISTS (
       SELECT 1 FROM dbo.SchemaVersion
       WHERE Version = 3 AND Description = N'Commerce settings and admin notifications'
   )
BEGIN
    RAISERROR(N'Refusing installation: commerce schema version 3 is required.', 16, 1);
    RETURN;
END;

IF EXISTS (SELECT 1 FROM dbo.SchemaVersion WHERE Version = 4)
BEGIN
    IF NOT EXISTS (
           SELECT 1 FROM dbo.SchemaVersion
           WHERE Version = 4 AND Description = N'Admin business data and SQL inventory identity'
       )
       OR COL_LENGTH(N'dbo.Products', N'LegacyProductId') IS NULL
       OR COL_LENGTH(N'dbo.Products', N'LowStockThreshold') IS NULL
       OR COALESCE(COL_LENGTH(N'dbo.ProductVariantInventory', N'VariantSku'), -1) <> 120
       OR COALESCE(COL_LENGTH(N'dbo.OrderItems', N'Sku'), -1) <> 120
       OR COALESCE(COL_LENGTH(N'dbo.StockMovements', N'VariantSku'), -1) <> 120
       OR COALESCE(COL_LENGTH(N'dbo.PaymentTransactions', N'ProviderPaymentId'), -1) <> 240
       OR OBJECT_ID(N'dbo.StoreSettings', N'U') IS NULL
       OR OBJECT_ID(N'dbo.WebsiteCategories', N'U') IS NULL
       OR OBJECT_ID(N'dbo.StoreBanners', N'U') IS NULL
       OR OBJECT_ID(N'dbo.ProductReviews', N'U') IS NULL
    BEGIN
        RAISERROR(N'Business data schema version 4 is inconsistent. Stop for manual review.', 16, 1);
        RETURN;
    END;

    RETURN;
END;

IF COL_LENGTH(N'dbo.Products', N'LegacyProductId') IS NOT NULL
   OR COL_LENGTH(N'dbo.Products', N'LowStockThreshold') IS NOT NULL
   OR COL_LENGTH(N'dbo.ProductVariantInventory', N'VariantSku') IS NOT NULL
   OR OBJECT_ID(N'dbo.StoreSettings', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.WebsiteCategories', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.StoreBanners', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.ProductReviews', N'U') IS NOT NULL
BEGIN
    RAISERROR(N'Business data objects exist without schema version 4. Stop for manual review.', 16, 1);
    RETURN;
END;

BEGIN TRY
    BEGIN TRANSACTION;

    ALTER TABLE dbo.Products ADD
        LegacyProductId char(24) NULL,
        LowStockThreshold int NOT NULL
            CONSTRAINT DF_Products_LowStockThreshold DEFAULT (5);

    -- Defer compilation of statements referencing newly added dbo.Products columns
    -- inside the same atomic transaction (prevents SQL Server Msg 207 without GO).
    EXEC sys.sp_executesql N'
        ALTER TABLE dbo.Products ADD CONSTRAINT CK_Products_LegacyProductId CHECK (
            LegacyProductId IS NULL OR
            (LEN(LegacyProductId) = 24 AND LegacyProductId NOT LIKE ''%[^0-9a-fA-F]%'')
        );
        CREATE UNIQUE INDEX UX_Products_LegacyProductId
            ON dbo.Products (LegacyProductId)
            WHERE LegacyProductId IS NOT NULL;
        ALTER TABLE dbo.Products ADD CONSTRAINT CK_Products_LowStockThreshold
            CHECK (LowStockThreshold >= 0);';

    ALTER TABLE dbo.ProductVariantInventory ADD VariantSku nvarchar(60) NOT NULL
        CONSTRAINT DF_ProductVariantInventory_VariantSku DEFAULT (N'');

    -- Defer compilation of statements referencing newly added VariantSku column
    -- inside the same atomic transaction (prevents SQL Server Msg 207 without GO).
    EXEC sys.sp_executesql N'
        UPDATE v
        SET VariantSku = LEFT(CONCAT(COALESCE(NULLIF(p.Sku, N''''), p.WebsiteId), N''-'', c.Name, N''-'', v.Size), 60)
        FROM dbo.ProductVariantInventory AS v
        INNER JOIN dbo.Products AS p ON p.ProductId = v.ProductId
        INNER JOIN dbo.ProductColours AS c ON c.ColourId = v.ColourId AND c.ProductId = v.ProductId;
        ALTER TABLE dbo.ProductVariantInventory ADD CONSTRAINT CK_ProductVariantInventory_VariantSku
            CHECK (LEN(LTRIM(RTRIM(VariantSku))) > 0);';

    ALTER TABLE dbo.OrderItems ALTER COLUMN Sku nvarchar(60) NOT NULL;
    ALTER TABLE dbo.StockMovements DROP CONSTRAINT CK_StockMovements_Snapshot;
    DROP INDEX UX_PaymentTransactions_ProviderPayment ON dbo.PaymentTransactions;
    ALTER TABLE dbo.StockMovements ALTER COLUMN VariantSku nvarchar(60) NOT NULL;
    ALTER TABLE dbo.PaymentTransactions ALTER COLUMN ProviderPaymentId nvarchar(120) NULL;
    ALTER TABLE dbo.StockMovements ADD CONSTRAINT CK_StockMovements_Snapshot CHECK (
        LEN(WebsiteId) > 0 AND LEN(ProductName) > 0 AND LEN(VariantSku) > 0
        AND LEN(ColourName) > 0 AND LEN(Size) > 0
    );
    CREATE UNIQUE INDEX UX_PaymentTransactions_ProviderPayment
        ON dbo.PaymentTransactions (Provider, ProviderPaymentId)
        WHERE ProviderPaymentId IS NOT NULL;

    ALTER TABLE dbo.CouponRedemptions DROP CONSTRAINT CK_CouponRedemptions_State;
    ALTER TABLE dbo.CouponRedemptions ADD CONSTRAINT CK_CouponRedemptions_State CHECK (
        (RedemptionState = 'reserved' AND RedeemedAt IS NULL AND ReleasedAt IS NULL)
        OR (RedemptionState = 'redeemed' AND RedeemedAt IS NOT NULL AND ReleasedAt IS NULL)
        OR (RedemptionState = 'released' AND ReleasedAt IS NOT NULL)
    );

    CREATE TABLE dbo.StoreSettings (
        SettingsKey nvarchar(32) NOT NULL CONSTRAINT PK_StoreSettings PRIMARY KEY,
        SettingsJson nvarchar(max) NOT NULL,
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_StoreSettings_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_StoreSettings_Key CHECK (SettingsKey = N'store'),
        CONSTRAINT CK_StoreSettings_Json CHECK (ISJSON(SettingsJson) = 1)
    );

    CREATE TABLE dbo.WebsiteCategories (
        CategoryId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_WebsiteCategories PRIMARY KEY,
        LegacyCategoryId char(24) NULL,
        Name nvarchar(80) NOT NULL,
        Slug varchar(80) NOT NULL,
        Description nvarchar(500) NOT NULL CONSTRAINT DF_WebsiteCategories_Description DEFAULT (N''),
        Image nvarchar(500) NOT NULL CONSTRAINT DF_WebsiteCategories_Image DEFAULT (N''),
        IsActive bit NOT NULL CONSTRAINT DF_WebsiteCategories_IsActive DEFAULT (1),
        SortOrder int NOT NULL CONSTRAINT DF_WebsiteCategories_SortOrder DEFAULT (0),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_WebsiteCategories_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_WebsiteCategories_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_WebsiteCategories_LegacyId CHECK (
            LegacyCategoryId IS NULL OR
            (LEN(LegacyCategoryId) = 24 AND LegacyCategoryId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_WebsiteCategories_Name CHECK (LEN(LTRIM(RTRIM(Name))) BETWEEN 2 AND 80),
        CONSTRAINT CK_WebsiteCategories_Slug CHECK (LEN(LTRIM(RTRIM(Slug))) BETWEEN 1 AND 80)
    );
    CREATE UNIQUE INDEX UX_WebsiteCategories_LegacyId
        ON dbo.WebsiteCategories (LegacyCategoryId) WHERE LegacyCategoryId IS NOT NULL;
    CREATE UNIQUE INDEX UX_WebsiteCategories_Slug ON dbo.WebsiteCategories (Slug);

    CREATE TABLE dbo.StoreBanners (
        BannerId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_StoreBanners PRIMARY KEY,
        LegacyBannerId char(24) NULL,
        Title nvarchar(120) NOT NULL,
        Description nvarchar(400) NOT NULL CONSTRAINT DF_StoreBanners_Description DEFAULT (N''),
        Image nvarchar(500) NOT NULL,
        ButtonText nvarchar(40) NOT NULL CONSTRAINT DF_StoreBanners_ButtonText DEFAULT (N''),
        Link nvarchar(500) NOT NULL CONSTRAINT DF_StoreBanners_Link DEFAULT (N''),
        SortOrder int NOT NULL CONSTRAINT DF_StoreBanners_SortOrder DEFAULT (0),
        IsActive bit NOT NULL CONSTRAINT DF_StoreBanners_IsActive DEFAULT (0),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_StoreBanners_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_StoreBanners_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_StoreBanners_LegacyId CHECK (
            LegacyBannerId IS NULL OR
            (LEN(LegacyBannerId) = 24 AND LegacyBannerId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_StoreBanners_Title CHECK (LEN(LTRIM(RTRIM(Title))) BETWEEN 2 AND 120),
        CONSTRAINT CK_StoreBanners_Image CHECK (LEN(LTRIM(RTRIM(Image))) > 0)
    );
    CREATE UNIQUE INDEX UX_StoreBanners_LegacyId
        ON dbo.StoreBanners (LegacyBannerId) WHERE LegacyBannerId IS NOT NULL;
    CREATE INDEX IX_StoreBanners_Order ON dbo.StoreBanners (SortOrder, CreatedAt);

    CREATE TABLE dbo.ProductReviews (
        ReviewId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductReviews PRIMARY KEY,
        LegacyReviewId char(24) NULL,
        ProductId int NOT NULL,
        CustomerName nvarchar(80) NOT NULL,
        Email nvarchar(160) NOT NULL CONSTRAINT DF_ProductReviews_Email DEFAULT (N''),
        Rating tinyint NOT NULL,
        Title nvarchar(120) NOT NULL CONSTRAINT DF_ProductReviews_Title DEFAULT (N''),
        Body nvarchar(2000) NOT NULL,
        ReviewStatus nvarchar(12) NOT NULL CONSTRAINT DF_ProductReviews_Status DEFAULT (N'pending'),
        Reply nvarchar(1000) NOT NULL CONSTRAINT DF_ProductReviews_Reply DEFAULT (N''),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_ProductReviews_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_ProductReviews_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_ProductReviews_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
        CONSTRAINT CK_ProductReviews_LegacyId CHECK (
            LegacyReviewId IS NULL OR
            (LEN(LegacyReviewId) = 24 AND LegacyReviewId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_ProductReviews_Rating CHECK (Rating BETWEEN 1 AND 5),
        CONSTRAINT CK_ProductReviews_Status CHECK (ReviewStatus IN (N'pending', N'approved', N'hidden')),
        CONSTRAINT CK_ProductReviews_Body CHECK (LEN(LTRIM(RTRIM(Body))) >= 10)
    );
    CREATE UNIQUE INDEX UX_ProductReviews_LegacyId
        ON dbo.ProductReviews (LegacyReviewId) WHERE LegacyReviewId IS NOT NULL;
    CREATE INDEX IX_ProductReviews_ProductStatusCreated
        ON dbo.ProductReviews (ProductId, ReviewStatus, CreatedAt DESC);

    INSERT dbo.SchemaVersion (Version, Description)
    VALUES (4, N'Admin business data and SQL inventory identity');

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
