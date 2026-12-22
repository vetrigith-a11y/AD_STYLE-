/*
 * AD STYLE commerce schema draft.
 *
 * TEST ONLY: the exact database name must be AD_STYLE_COMMERCE_TEST.
 * Requires the existing website catalogue schema version 1 (dbo.Products,
 * dbo.ProductColours, dbo.ProductSizes and dbo.SchemaVersion) in this same
 * isolated database. Do not copy production catalogue rows into the test DB.
 *
 * This file has not been executed or validated by SQL Server.
 */
IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_COMMERCE_TEST')
BEGIN
    RAISERROR(N'Refusing installation: current database must be exactly AD_STYLE_COMMERCE_TEST.', 16, 1);
    RETURN;
END;

SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.SchemaVersion', N'U') IS NULL
   OR NOT EXISTS (SELECT 1 FROM dbo.SchemaVersion WHERE Version = 1)
BEGIN
    RAISERROR(N'Refusing installation: the expected website catalogue schema version 1 is required.', 16, 1);
    RETURN;
END;

IF OBJECT_ID(N'dbo.Products', N'U') IS NULL
   OR COL_LENGTH(N'dbo.Products', N'ProductId') IS NULL
   OR COL_LENGTH(N'dbo.Products', N'WebsiteId') IS NULL
   OR COL_LENGTH(N'dbo.Products', N'SigmaProductId') IS NULL
   OR OBJECT_ID(N'dbo.ProductColours', N'U') IS NULL
   OR COL_LENGTH(N'dbo.ProductColours', N'ColourId') IS NULL
   OR COL_LENGTH(N'dbo.ProductColours', N'ProductId') IS NULL
   OR OBJECT_ID(N'dbo.ProductSizes', N'U') IS NULL
   OR COL_LENGTH(N'dbo.ProductSizes', N'ProductId') IS NULL
   OR COL_LENGTH(N'dbo.ProductSizes', N'Size') IS NULL
   OR NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE object_id = OBJECT_ID(N'dbo.Products')
         AND name = N'UQ_Products_WebsiteId' AND is_unique = 1
   )
   OR NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE object_id = OBJECT_ID(N'dbo.ProductColours')
         AND name = N'UQ_ProductColours_IdProduct' AND is_unique = 1
   )
   OR NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE object_id = OBJECT_ID(N'dbo.ProductSizes')
         AND name = N'PK_ProductSizes' AND is_unique = 1
   )
   OR NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE object_id = OBJECT_ID(N'dbo.Products')
         AND name = N'UX_Products_SigmaProductId' AND is_unique = 1
   )
BEGIN
    RAISERROR(N'Refusing installation: the expected website product identity and variant keys are missing.', 16, 1);
    RETURN;
END;

IF EXISTS (SELECT 1 FROM dbo.SchemaVersion WHERE Version = 2)
BEGIN
    IF NOT EXISTS (
           SELECT 1 FROM dbo.SchemaVersion
           WHERE Version = 2 AND Description = N'Customer commerce, coupon and website inventory schema'
       )
       OR OBJECT_ID(N'dbo.CustomerCarts', N'U') IS NULL
       OR OBJECT_ID(N'dbo.CustomerBusinessProfiles', N'U') IS NULL
       OR OBJECT_ID(N'dbo.Coupons', N'U') IS NULL
       OR OBJECT_ID(N'dbo.CouponRedemptions', N'U') IS NULL
       OR OBJECT_ID(N'dbo.ProductVariantInventory', N'U') IS NULL
       OR OBJECT_ID(N'dbo.InventoryAdjustments', N'U') IS NULL
       OR OBJECT_ID(N'dbo.StockMovements', N'U') IS NULL
       OR OBJECT_ID(N'dbo.Orders', N'U') IS NULL
       OR OBJECT_ID(N'dbo.CartItems', N'U') IS NULL
       OR OBJECT_ID(N'dbo.OrderItems', N'U') IS NULL
       OR OBJECT_ID(N'dbo.PaymentTransactions', N'U') IS NULL
       OR OBJECT_ID(N'dbo.PaymentWebhookEvents', N'U') IS NULL
       OR OBJECT_ID(N'dbo.CheckoutLocks', N'U') IS NULL
       OR OBJECT_ID(N'dbo.OrderReservations', N'U') IS NULL
       OR OBJECT_ID(N'dbo.OrderNumberSequence', N'U') IS NULL
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.Orders')
             AND name = N'UQ_CustomerOrders_OrderNumber' AND is_unique = 1
       )
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.Orders')
             AND name = N'UQ_Orders_CouponOrder' AND is_unique = 1
       )
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.PaymentTransactions')
             AND name = N'UX_PaymentTransactions_ProviderOrder' AND is_unique = 1
       )
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.PaymentTransactions')
             AND name = N'UX_PaymentTransactions_ProviderPayment' AND is_unique = 1
       )
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.CouponRedemptions')
             AND name = N'UQ_CouponRedemptions_Order' AND is_unique = 1
       )
       OR NOT EXISTS (
           SELECT 1 FROM sys.indexes
           WHERE object_id = OBJECT_ID(N'dbo.OrderReservations')
             AND name = N'IX_OrderReservations_VariantActive'
       )
       OR OBJECT_ID(N'dbo.FK_Orders_CurrentPaymentTransaction', N'F') IS NULL
       OR OBJECT_ID(N'dbo.FK_OrderReservations_OrderItemVariant', N'F') IS NULL
    BEGIN
        RAISERROR(N'Commerce schema version 2 is marked applied but its expected objects are missing or inconsistent. Stop for manual review; this script will not repair drift.', 16, 1);
        RETURN;
    END;

    RETURN;
END;

IF OBJECT_ID(N'dbo.CustomerCarts', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.CustomerBusinessProfiles', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.Coupons', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.CouponRedemptions', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.ProductVariantInventory', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.InventoryAdjustments', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.StockMovements', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.Orders', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.CartItems', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.OrderItems', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.PaymentTransactions', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.PaymentWebhookEvents', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.CheckoutLocks', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.OrderReservations', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.OrderNumberSequence', N'U') IS NOT NULL
BEGIN
    RAISERROR(N'Commerce objects exist without schema version 2. Stop for manual review; partial schemas are not automatically reconciled.', 16, 1);
    RETURN;
END;

BEGIN TRY
    BEGIN TRANSACTION;

    CREATE TABLE dbo.CustomerCarts (
        CustomerId char(24) NOT NULL CONSTRAINT PK_CustomerCarts PRIMARY KEY,
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_CustomerCarts_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        RowVer rowversion NOT NULL,
        CONSTRAINT CK_CustomerCarts_CustomerId CHECK (
            LEN(CustomerId) = 24 AND CustomerId NOT LIKE '%[^0-9a-fA-F]%'
        )
    );

    CREATE TABLE dbo.CustomerBusinessProfiles (
        CustomerId char(24) NOT NULL CONSTRAINT PK_CustomerBusinessProfiles PRIMARY KEY,
        Notes nvarchar(1000) NOT NULL CONSTRAINT DF_CustomerBusinessProfiles_Notes DEFAULT (N''),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_CustomerBusinessProfiles_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedBy nvarchar(80) NOT NULL CONSTRAINT DF_CustomerBusinessProfiles_UpdatedBy DEFAULT (N''),
        RowVer rowversion NOT NULL,
        CONSTRAINT CK_CustomerBusinessProfiles_CustomerId CHECK (
            LEN(CustomerId) = 24 AND CustomerId NOT LIKE '%[^0-9a-fA-F]%'
        )
    );

    CREATE TABLE dbo.Coupons (
        CouponId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Coupons PRIMARY KEY,
        LegacyCouponId char(24) NULL,
        Code nvarchar(32) NOT NULL,
        Description nvarchar(300) NOT NULL CONSTRAINT DF_Coupons_Description DEFAULT (N''),
        DiscountType varchar(12) NOT NULL,
        Value decimal(12,2) NOT NULL,
        MinOrderAmount decimal(12,2) NOT NULL CONSTRAINT DF_Coupons_MinOrderAmount DEFAULT (0),
        MaxDiscount decimal(12,2) NOT NULL CONSTRAINT DF_Coupons_MaxDiscount DEFAULT (0),
        StartsAt datetime2(3) NOT NULL,
        ExpiresAt datetime2(3) NOT NULL,
        UsageLimit bigint NOT NULL CONSTRAINT DF_Coupons_UsageLimit DEFAULT (0),
        IsActive bit NOT NULL CONSTRAINT DF_Coupons_IsActive DEFAULT (1),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_Coupons_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_Coupons_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        RowVer rowversion NOT NULL,
        CONSTRAINT UQ_Coupons_Code UNIQUE (Code),
        CONSTRAINT CK_Coupons_LegacyId CHECK (
            LegacyCouponId IS NULL OR
            (LEN(LegacyCouponId) = 24 AND LegacyCouponId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_Coupons_Code CHECK (
            LEN(Code) > 0 AND DATALENGTH(Code) = DATALENGTH(LTRIM(RTRIM(Code)))
        ),
        CONSTRAINT CK_Coupons_Type CHECK (DiscountType IN ('percentage', 'fixed')),
        CONSTRAINT CK_Coupons_Value CHECK (
            Value >= 0 AND (DiscountType <> 'percentage' OR Value <= 100)
        ),
        CONSTRAINT CK_Coupons_Amounts CHECK (
            MinOrderAmount >= 0 AND MaxDiscount >= 0
        ),
        CONSTRAINT CK_Coupons_Dates CHECK (StartsAt < ExpiresAt),
        CONSTRAINT CK_Coupons_UsageLimit CHECK (UsageLimit >= 0)
    );
    CREATE UNIQUE INDEX UX_Coupons_LegacyId ON dbo.Coupons (LegacyCouponId)
        WHERE LegacyCouponId IS NOT NULL;

    CREATE TABLE dbo.CheckoutLocks (
        ResourceType varchar(12) NOT NULL,
        ResourceKey nvarchar(80) NOT NULL,
        TouchedAt datetime2(3) NOT NULL CONSTRAINT DF_CheckoutLocks_TouchedAt DEFAULT (SYSUTCDATETIME()),
        LockVersion rowversion NOT NULL,
        CONSTRAINT PK_CheckoutLocks PRIMARY KEY (ResourceType, ResourceKey),
        CONSTRAINT CK_CheckoutLocks_Type CHECK (ResourceType IN ('sigma', 'variant')),
        CONSTRAINT CK_CheckoutLocks_Key CHECK (
            LEN(ResourceKey) > 0 AND DATALENGTH(ResourceKey) = DATALENGTH(LTRIM(RTRIM(ResourceKey)))
        )
    );

    CREATE TABLE dbo.ProductVariantInventory (
        VariantId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductVariantInventory PRIMARY KEY,
        LegacyVariantId char(24) NULL,
        ProductId int NOT NULL,
        ColourId int NOT NULL,
        Size nvarchar(12) NOT NULL,
        OnHandQty int NOT NULL CONSTRAINT DF_ProductVariantInventory_OnHand DEFAULT (0),
        IsActive bit NOT NULL CONSTRAINT DF_ProductVariantInventory_IsActive DEFAULT (1),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_ProductVariantInventory_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        RowVer rowversion NOT NULL,
        CONSTRAINT UQ_ProductVariantInventory_ProductColourSize UNIQUE (ProductId, ColourId, Size),
        CONSTRAINT UQ_ProductVariantInventory_IdProduct UNIQUE (VariantId, ProductId),
        CONSTRAINT FK_ProductVariantInventory_Product FOREIGN KEY (ProductId)
            REFERENCES dbo.Products (ProductId),
        CONSTRAINT FK_ProductVariantInventory_Colour FOREIGN KEY (ColourId, ProductId)
            REFERENCES dbo.ProductColours (ColourId, ProductId),
        CONSTRAINT FK_ProductVariantInventory_Size FOREIGN KEY (ProductId, Size)
            REFERENCES dbo.ProductSizes (ProductId, Size),
        CONSTRAINT CK_ProductVariantInventory_LegacyId CHECK (
            LegacyVariantId IS NULL OR
            (LEN(LegacyVariantId) = 24 AND LegacyVariantId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_ProductVariantInventory_Size CHECK (
            LEN(Size) > 0 AND DATALENGTH(Size) = DATALENGTH(LTRIM(RTRIM(Size)))
        ),
        CONSTRAINT CK_ProductVariantInventory_OnHand CHECK (OnHandQty >= 0)
    );
    CREATE UNIQUE INDEX UX_ProductVariantInventory_LegacyId
        ON dbo.ProductVariantInventory (LegacyVariantId)
        WHERE LegacyVariantId IS NOT NULL;
    CREATE INDEX IX_ProductVariantInventory_Product
        ON dbo.ProductVariantInventory (ProductId, IsActive)
        INCLUDE (ColourId, Size, OnHandQty);

    CREATE TABLE dbo.Orders (
        OrderId char(24) NOT NULL CONSTRAINT PK_CustomerOrders PRIMARY KEY,
        OrderNumber nvarchar(32) NOT NULL CONSTRAINT UQ_CustomerOrders_OrderNumber UNIQUE,
        CustomerId char(24) NOT NULL,
        CustomerName nvarchar(120) NOT NULL,
        CustomerEmail nvarchar(160) NOT NULL,
        CustomerPhone nvarchar(20) NOT NULL CONSTRAINT DF_CustomerOrders_Phone DEFAULT (N''),
        Subtotal decimal(12,2) NOT NULL,
        Discount decimal(12,2) NOT NULL CONSTRAINT DF_CustomerOrders_Discount DEFAULT (0),
        CouponId int NULL,
        CouponCode nvarchar(32) NOT NULL CONSTRAINT DF_CustomerOrders_Coupon DEFAULT (N''),
        ShippingFee decimal(12,2) NOT NULL CONSTRAINT DF_CustomerOrders_Shipping DEFAULT (0),
        Total decimal(12,2) NOT NULL,
        Currency char(3) NOT NULL CONSTRAINT DF_CustomerOrders_Currency DEFAULT ('INR'),
        PaymentMethod nvarchar(20) NOT NULL,
        PaymentStatus nvarchar(20) NOT NULL,
        CurrentPaymentTransactionId bigint NULL,
        PaidAt datetime2(3) NULL,
        ShippingAddressJson nvarchar(max) NOT NULL,
        Status nvarchar(20) NOT NULL,
        StatusHistoryJson nvarchar(max) NOT NULL CONSTRAINT DF_CustomerOrders_History DEFAULT (N'[]'),
        ShippingJson nvarchar(max) NOT NULL CONSTRAINT DF_CustomerOrders_ShippingJson DEFAULT (N'{}'),
        CancelReason nvarchar(500) NOT NULL CONSTRAINT DF_CustomerOrders_CancelReason DEFAULT (N''),
        TestMode bit NOT NULL CONSTRAINT DF_CustomerOrders_TestMode DEFAULT (0),
        Source nvarchar(20) NOT NULL CONSTRAINT DF_CustomerOrders_Source DEFAULT (N'storefront'),
        Notes nvarchar(1000) NOT NULL CONSTRAINT DF_CustomerOrders_Notes DEFAULT (N''),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_CustomerOrders_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_CustomerOrders_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        RowVer rowversion NOT NULL,
        CONSTRAINT FK_Orders_Coupon FOREIGN KEY (CouponId) REFERENCES dbo.Coupons (CouponId),
        CONSTRAINT UQ_Orders_CouponOrder UNIQUE (CouponId, OrderId),
        CONSTRAINT CK_CustomerOrders_Id CHECK (
            LEN(OrderId) = 24 AND OrderId NOT LIKE '%[^0-9a-fA-F]%'
        ),
        CONSTRAINT CK_CustomerOrders_CustomerId CHECK (
            LEN(CustomerId) = 24 AND CustomerId NOT LIKE '%[^0-9a-fA-F]%'
        ),
        CONSTRAINT CK_CustomerOrders_OrderNumber CHECK (
            LEN(OrderNumber) > 0 AND DATALENGTH(OrderNumber) = DATALENGTH(LTRIM(RTRIM(OrderNumber)))
        ),
        CONSTRAINT CK_CustomerOrders_Money CHECK (
            Subtotal >= 0 AND Discount BETWEEN 0 AND Subtotal
            AND ShippingFee >= 0 AND Total = Subtotal - Discount + ShippingFee
        ),
        CONSTRAINT CK_CustomerOrders_Currency CHECK (LEN(Currency) = 3),
        CONSTRAINT CK_CustomerOrders_PaymentMethod CHECK (
            PaymentMethod IN (N'cod', N'upi', N'card', N'netbanking', N'wallet', N'razorpay')
        ),
        CONSTRAINT CK_CustomerOrders_PaymentStatus CHECK (
            PaymentStatus IN (N'pending', N'paid', N'failed', N'refunded')
        ),
        CONSTRAINT CK_CustomerOrders_Status CHECK (
            Status IN (N'pending', N'confirmed', N'processing', N'shipped', N'delivered', N'cancelled')
        ),
        CONSTRAINT CK_CustomerOrders_Source CHECK (Source IN (N'storefront', N'admin')),
        CONSTRAINT CK_CustomerOrders_PaidAt CHECK (
            PaidAt IS NULL OR PaymentStatus IN (N'paid', N'refunded')
        ),
        CONSTRAINT CK_CustomerOrders_AddressJson CHECK (ISJSON(ShippingAddressJson) = 1),
        CONSTRAINT CK_CustomerOrders_HistoryJson CHECK (ISJSON(StatusHistoryJson) = 1),
        CONSTRAINT CK_CustomerOrders_ShippingJson CHECK (ISJSON(ShippingJson) = 1)
    );
    CREATE INDEX IX_CustomerOrders_Customer ON dbo.Orders (CustomerId, CreatedAt DESC);
    CREATE INDEX IX_CustomerOrders_StatusDate ON dbo.Orders (Status, CreatedAt DESC);
    CREATE INDEX IX_CustomerOrders_PaymentStatus ON dbo.Orders (PaymentStatus, CreatedAt DESC);

    CREATE TABLE dbo.CartItems (
        CustomerId char(24) NOT NULL,
        [LineNo] int NOT NULL,
        VariantId bigint NOT NULL,
        Quantity smallint NOT NULL,
        CONSTRAINT PK_CartItems PRIMARY KEY (CustomerId, [LineNo]),
        CONSTRAINT UQ_CartItems_CustomerVariant UNIQUE (CustomerId, VariantId),
        CONSTRAINT FK_CartItems_Cart FOREIGN KEY (CustomerId) REFERENCES dbo.CustomerCarts (CustomerId),
        CONSTRAINT FK_CartItems_Variant FOREIGN KEY (VariantId)
            REFERENCES dbo.ProductVariantInventory (VariantId),
        CONSTRAINT CK_CartItems_Line CHECK ([LineNo] >= 0),
        CONSTRAINT CK_CartItems_Quantity CHECK (Quantity BETWEEN 1 AND 9)
    );
    CREATE INDEX IX_CartItems_Variant ON dbo.CartItems (VariantId);

    CREATE TABLE dbo.OrderItems (
        OrderId char(24) NOT NULL,
        [LineNo] int NOT NULL,
        ProductId int NULL,
        WebsiteId nvarchar(80) NOT NULL,
        VariantId bigint NULL,
        SigmaProductId nvarchar(16) NULL,
        Name nvarchar(160) NOT NULL,
        Sku nvarchar(40) NOT NULL,
        Image nvarchar(500) NOT NULL CONSTRAINT DF_OrderItems_Image DEFAULT (N''),
        ColourName nvarchar(80) NOT NULL,
        Size nvarchar(12) NOT NULL,
        Quantity int NOT NULL,
        UnitPrice decimal(12,2) NOT NULL,
        LineTotal decimal(12,2) NOT NULL,
        Category nvarchar(60) NOT NULL CONSTRAINT DF_OrderItems_Category DEFAULT (N''),
        CONSTRAINT PK_OrderItems PRIMARY KEY (OrderId, [LineNo]),
        CONSTRAINT UQ_OrderItems_ReservationReference UNIQUE (OrderId, [LineNo], VariantId),
        CONSTRAINT FK_OrderItems_Order FOREIGN KEY (OrderId) REFERENCES dbo.Orders (OrderId),
        CONSTRAINT FK_OrderItems_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
        CONSTRAINT FK_OrderItems_Size FOREIGN KEY (ProductId, Size)
            REFERENCES dbo.ProductSizes (ProductId, Size),
        CONSTRAINT FK_OrderItems_VariantProduct FOREIGN KEY (VariantId, ProductId)
            REFERENCES dbo.ProductVariantInventory (VariantId, ProductId),
        CONSTRAINT CK_OrderItems_Line CHECK ([LineNo] >= 0 AND LEN(WebsiteId) > 0),
        CONSTRAINT CK_OrderItems_VariantNeedsProduct CHECK (VariantId IS NULL OR ProductId IS NOT NULL),
        CONSTRAINT CK_OrderItems_SigmaId CHECK (
            SigmaProductId IS NULL OR
            (LEN(SigmaProductId) > 0
             AND DATALENGTH(SigmaProductId) = DATALENGTH(LTRIM(RTRIM(SigmaProductId))))
        ),
        CONSTRAINT CK_OrderItems_Amounts CHECK (
            Quantity > 0 AND UnitPrice >= 0 AND LineTotal >= 0
            AND LineTotal = Quantity * UnitPrice
        )
    );
    CREATE INDEX IX_OrderItems_Product ON dbo.OrderItems (ProductId, OrderId);
    CREATE INDEX IX_OrderItems_Sigma ON dbo.OrderItems (SigmaProductId, OrderId)
        WHERE SigmaProductId IS NOT NULL;

    CREATE TABLE dbo.CouponRedemptions (
        CouponId int NOT NULL,
        OrderId char(24) NOT NULL,
        RedemptionState varchar(12) NOT NULL,
        ClaimedAt datetime2(3) NOT NULL CONSTRAINT DF_CouponRedemptions_ClaimedAt DEFAULT (SYSUTCDATETIME()),
        RedeemedAt datetime2(3) NULL,
        ReleasedAt datetime2(3) NULL,
        CONSTRAINT PK_CouponRedemptions PRIMARY KEY (CouponId, OrderId),
        CONSTRAINT UQ_CouponRedemptions_Order UNIQUE (OrderId),
        CONSTRAINT FK_CouponRedemptions_OrderCoupon FOREIGN KEY (CouponId, OrderId)
            REFERENCES dbo.Orders (CouponId, OrderId),
        CONSTRAINT CK_CouponRedemptions_State CHECK (
            (RedemptionState = 'reserved' AND RedeemedAt IS NULL AND ReleasedAt IS NULL)
            OR (RedemptionState = 'redeemed' AND RedeemedAt IS NOT NULL AND ReleasedAt IS NULL)
            OR (RedemptionState = 'released' AND RedeemedAt IS NULL AND ReleasedAt IS NOT NULL)
        )
    );
    CREATE INDEX IX_CouponRedemptions_CouponState
        ON dbo.CouponRedemptions (CouponId, RedemptionState, ClaimedAt);

    CREATE TABLE dbo.PaymentTransactions (
        PaymentTransactionId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_PaymentTransactions PRIMARY KEY,
        OrderId char(24) NOT NULL,
        AttemptNo int NOT NULL,
        Provider nvarchar(32) NOT NULL,
        ProviderOrderId nvarchar(100) NULL,
        ProviderPaymentId nvarchar(100) NULL,
        IdempotencyKey nvarchar(160) NOT NULL,
        Status nvarchar(20) NOT NULL,
        Amount decimal(12,2) NOT NULL,
        Currency char(3) NOT NULL,
        FailureCode nvarchar(80) NOT NULL CONSTRAINT DF_PaymentTransactions_Failure DEFAULT (N''),
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_PaymentTransactions_CreatedAt DEFAULT (SYSUTCDATETIME()),
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_PaymentTransactions_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT UQ_PaymentTransactions_IdOrder UNIQUE (PaymentTransactionId, OrderId),
        CONSTRAINT UQ_PaymentTransactions_OrderAttempt UNIQUE (OrderId, AttemptNo),
        CONSTRAINT UQ_PaymentTransactions_Idempotency UNIQUE (Provider, IdempotencyKey),
        CONSTRAINT FK_PaymentTransactions_Order FOREIGN KEY (OrderId) REFERENCES dbo.Orders (OrderId),
        CONSTRAINT CK_PaymentTransactions_Provider CHECK (LEN(Provider) > 0),
        CONSTRAINT CK_PaymentTransactions_Idempotency CHECK (LEN(IdempotencyKey) > 0),
        CONSTRAINT CK_PaymentTransactions_Attempt CHECK (AttemptNo > 0),
        CONSTRAINT CK_PaymentTransactions_Status CHECK (
            Status IN (N'created', N'pending', N'paid', N'failed', N'refunded')
        ),
        CONSTRAINT CK_PaymentTransactions_Amount CHECK (Amount >= 0),
        CONSTRAINT CK_PaymentTransactions_Currency CHECK (LEN(Currency) = 3)
    );
    CREATE UNIQUE INDEX UX_PaymentTransactions_ProviderOrder
        ON dbo.PaymentTransactions (Provider, ProviderOrderId)
        WHERE ProviderOrderId IS NOT NULL;
    CREATE UNIQUE INDEX UX_PaymentTransactions_ProviderPayment
        ON dbo.PaymentTransactions (Provider, ProviderPaymentId)
        WHERE ProviderPaymentId IS NOT NULL;
    CREATE INDEX IX_PaymentTransactions_Order ON dbo.PaymentTransactions (OrderId, AttemptNo DESC);

    ALTER TABLE dbo.Orders ADD CONSTRAINT FK_Orders_CurrentPaymentTransaction
        FOREIGN KEY (CurrentPaymentTransactionId, OrderId)
        REFERENCES dbo.PaymentTransactions (PaymentTransactionId, OrderId);

    CREATE TABLE dbo.PaymentWebhookEvents (
        Provider nvarchar(32) NOT NULL,
        EventId nvarchar(150) NOT NULL,
        EventType nvarchar(100) NOT NULL,
        PayloadSha256 char(64) NULL,
        PayloadHashState varchar(16) NOT NULL,
        ProcessingState nvarchar(24) NOT NULL,
        AttemptCount int NOT NULL CONSTRAINT DF_PaymentWebhookEvents_AttemptCount DEFAULT (0),
        OrderId char(24) NULL,
        PaymentTransactionId bigint NULL,
        ReceivedAt datetime2(3) NOT NULL CONSTRAINT DF_PaymentWebhookEvents_ReceivedAt DEFAULT (SYSUTCDATETIME()),
        LegacySourceAt datetime2(3) NULL,
        NextAttemptAt datetime2(3) NULL,
        ProcessedAt datetime2(3) NULL,
        FailureCode nvarchar(80) NOT NULL CONSTRAINT DF_PaymentWebhookEvents_Failure DEFAULT (N''),
        CONSTRAINT PK_PaymentWebhookEvents PRIMARY KEY (Provider, EventId),
        CONSTRAINT FK_PaymentWebhookEvents_Order FOREIGN KEY (OrderId) REFERENCES dbo.Orders (OrderId),
        CONSTRAINT FK_PaymentWebhookEvents_TransactionOrder
            FOREIGN KEY (PaymentTransactionId, OrderId)
            REFERENCES dbo.PaymentTransactions (PaymentTransactionId, OrderId),
        CONSTRAINT CK_PaymentWebhookEvents_Provider CHECK (LEN(Provider) > 0),
        CONSTRAINT CK_PaymentWebhookEvents_EventId CHECK (LEN(EventId) > 0),
        CONSTRAINT CK_PaymentWebhookEvents_Hash CHECK (
            (PayloadHashState = 'verified' AND PayloadSha256 IS NOT NULL
                AND LEN(PayloadSha256) = 64 AND PayloadSha256 NOT LIKE '%[^0-9a-fA-F]%')
            OR (PayloadHashState = 'legacy_missing' AND PayloadSha256 IS NULL)
        ),
        CONSTRAINT CK_PaymentWebhookEvents_Attempts CHECK (AttemptCount >= 0),
        CONSTRAINT CK_PaymentWebhookEvents_State CHECK (
            ProcessingState IN (N'received', N'processed', N'retryable', N'rejected', N'legacy_unverified')
        ),
        CONSTRAINT CK_PaymentWebhookEvents_StateHash CHECK (
            (ProcessingState = N'legacy_unverified' AND PayloadHashState = 'legacy_missing')
            OR (ProcessingState <> N'legacy_unverified' AND PayloadHashState = 'verified')
        ),
        CONSTRAINT CK_PaymentWebhookEvents_ProcessedAt CHECK (
            (ProcessingState IN (N'processed', N'rejected') AND ProcessedAt IS NOT NULL)
            OR (ProcessingState IN (N'received', N'retryable', N'legacy_unverified') AND ProcessedAt IS NULL)
        ),
        CONSTRAINT CK_PaymentWebhookEvents_OrderTransaction CHECK (
            PaymentTransactionId IS NULL OR OrderId IS NOT NULL
        ),
        CONSTRAINT CK_PaymentWebhookEvents_LegacyState CHECK (
            ProcessingState <> N'legacy_unverified'
            OR (PayloadHashState = 'legacy_missing' AND OrderId IS NULL AND PaymentTransactionId IS NULL)
        )
    );
    CREATE INDEX IX_PaymentWebhookEvents_Retry
        ON dbo.PaymentWebhookEvents (ProcessingState, NextAttemptAt, ReceivedAt);

    CREATE TABLE dbo.InventoryAdjustments (
        AdjustmentId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_InventoryAdjustments PRIMARY KEY,
        IdempotencyKey nvarchar(160) NOT NULL,
        Reason nvarchar(500) NOT NULL,
        ChangedBy nvarchar(80) NOT NULL,
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_InventoryAdjustments_CreatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT UQ_InventoryAdjustments_Idempotency UNIQUE (IdempotencyKey),
        CONSTRAINT CK_InventoryAdjustments_Reason CHECK (LEN(LTRIM(RTRIM(Reason))) > 0),
        CONSTRAINT CK_InventoryAdjustments_Actor CHECK (LEN(LTRIM(RTRIM(ChangedBy))) > 0)
    );

    CREATE TABLE dbo.StockMovements (
        MovementId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_StockMovements PRIMARY KEY,
        LegacyMovementId char(24) NULL,
        VariantId bigint NOT NULL,
        MovementType nvarchar(24) NOT NULL,
        AdjustmentId bigint NULL,
        OrderId char(24) NULL,
        [LineNo] int NULL,
        IdempotencyKey nvarchar(160) NOT NULL,
        WebsiteId nvarchar(80) NOT NULL,
        ProductName nvarchar(160) NOT NULL,
        VariantSku nvarchar(40) NOT NULL,
        ColourName nvarchar(80) NOT NULL,
        Size nvarchar(12) NOT NULL,
        QuantityDelta int NOT NULL,
        BeforeQty int NOT NULL,
        AfterQty int NOT NULL,
        Reason nvarchar(500) NOT NULL CONSTRAINT DF_StockMovements_Reason DEFAULT (N''),
        ChangedBy nvarchar(80) NOT NULL,
        CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_StockMovements_CreatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_StockMovements_Variant FOREIGN KEY (VariantId)
            REFERENCES dbo.ProductVariantInventory (VariantId),
        CONSTRAINT FK_StockMovements_Adjustment FOREIGN KEY (AdjustmentId)
            REFERENCES dbo.InventoryAdjustments (AdjustmentId),
        CONSTRAINT FK_StockMovements_OrderItem FOREIGN KEY (OrderId, [LineNo])
            REFERENCES dbo.OrderItems (OrderId, [LineNo]),
        CONSTRAINT CK_StockMovements_LegacyId CHECK (
            LegacyMovementId IS NULL OR
            (LEN(LegacyMovementId) = 24 AND LegacyMovementId NOT LIKE '%[^0-9a-fA-F]%')
        ),
        CONSTRAINT CK_StockMovements_Type CHECK (
            MovementType IN (N'initial', N'adjustment', N'sale', N'cancellation', N'variant-removed', N'return')
        ),
        CONSTRAINT CK_StockMovements_Amounts CHECK (
            QuantityDelta <> 0 AND BeforeQty >= 0 AND AfterQty >= 0
            AND CONVERT(bigint, BeforeQty) + QuantityDelta = AfterQty
        ),
        CONSTRAINT CK_StockMovements_Snapshot CHECK (
            LEN(WebsiteId) > 0 AND LEN(ProductName) > 0 AND LEN(VariantSku) > 0
            AND LEN(ColourName) > 0 AND LEN(Size) > 0
        ),
        CONSTRAINT CK_StockMovements_Source CHECK (
            (MovementType IN (N'initial', N'adjustment', N'variant-removed')
                AND AdjustmentId IS NOT NULL AND OrderId IS NULL AND [LineNo] IS NULL)
            OR
            (MovementType IN (N'sale', N'cancellation', N'return')
                AND AdjustmentId IS NULL AND OrderId IS NOT NULL AND [LineNo] IS NOT NULL)
        )
    );
    CREATE UNIQUE INDEX UX_StockMovements_LegacyId
        ON dbo.StockMovements (LegacyMovementId)
        WHERE LegacyMovementId IS NOT NULL;
    CREATE UNIQUE INDEX UX_StockMovements_Idempotency
        ON dbo.StockMovements (IdempotencyKey);
    CREATE INDEX IX_StockMovements_VariantDate
        ON dbo.StockMovements (VariantId, CreatedAt DESC);
    CREATE INDEX IX_StockMovements_Order
        ON dbo.StockMovements (OrderId, [LineNo])
        WHERE OrderId IS NOT NULL;

    CREATE TABLE dbo.OrderReservations (
        OrderId char(24) NOT NULL,
        [LineNo] int NOT NULL,
        VariantId bigint NOT NULL,
        SigmaProductId nvarchar(16) NULL,
        Quantity int NOT NULL,
        ReservationState nvarchar(12) NOT NULL,
        ReservedAt datetime2(3) NOT NULL CONSTRAINT DF_OrderReservations_ReservedAt DEFAULT (SYSUTCDATETIME()),
        ExpiresAt datetime2(3) NOT NULL,
        ResolvedAt datetime2(3) NULL,
        ResolutionCode nvarchar(40) NOT NULL CONSTRAINT DF_OrderReservations_Resolution DEFAULT (N''),
        CONSTRAINT PK_OrderReservations PRIMARY KEY (OrderId, [LineNo]),
        CONSTRAINT FK_OrderReservations_OrderItemVariant
            FOREIGN KEY (OrderId, [LineNo], VariantId)
            REFERENCES dbo.OrderItems (OrderId, [LineNo], VariantId),
        CONSTRAINT FK_OrderReservations_Variant FOREIGN KEY (VariantId)
            REFERENCES dbo.ProductVariantInventory (VariantId),
        CONSTRAINT CK_OrderReservations_Quantity CHECK (Quantity > 0),
        CONSTRAINT CK_OrderReservations_SigmaId CHECK (
            SigmaProductId IS NULL OR
            (LEN(SigmaProductId) > 0
             AND DATALENGTH(SigmaProductId) = DATALENGTH(LTRIM(RTRIM(SigmaProductId))))
        ),
        CONSTRAINT CK_OrderReservations_State CHECK (
            (ReservationState = N'active' AND ResolvedAt IS NULL AND ExpiresAt > ReservedAt)
            OR (ReservationState IN (N'committed', N'released', N'expired')
                AND ResolvedAt IS NOT NULL AND ResolvedAt >= ReservedAt)
        )
    );
    CREATE INDEX IX_OrderReservations_VariantActive
        ON dbo.OrderReservations (VariantId, ExpiresAt, OrderId, [LineNo])
        INCLUDE (Quantity)
        WHERE ReservationState = N'active';
    CREATE INDEX IX_OrderReservations_SigmaActive
        ON dbo.OrderReservations (SigmaProductId, ExpiresAt, OrderId, [LineNo])
        INCLUDE (Quantity, VariantId)
        WHERE ReservationState = N'active' AND SigmaProductId IS NOT NULL;

    CREATE TABLE dbo.OrderNumberSequence (
        SequenceName nvarchar(32) NOT NULL CONSTRAINT PK_OrderNumberSequence PRIMARY KEY,
        LastValue bigint NOT NULL,
        UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_OrderNumberSequence_UpdatedAt DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT CK_OrderNumberSequence_LastValue CHECK (LastValue >= 0)
    );

    INSERT dbo.CheckoutLocks (ResourceType, ResourceKey)
    SELECT 'sigma', p.SigmaProductId
    FROM dbo.Products AS p
    WHERE p.SigmaProductId IS NOT NULL
      AND NOT EXISTS (
          SELECT 1
          FROM dbo.CheckoutLocks AS l
          WHERE l.ResourceType = 'sigma' AND l.ResourceKey = p.SigmaProductId
      )
    GROUP BY p.SigmaProductId;

    INSERT dbo.CheckoutLocks (ResourceType, ResourceKey)
    SELECT 'variant', CONVERT(nvarchar(80), v.VariantId)
    FROM dbo.ProductVariantInventory AS v
    WHERE NOT EXISTS (
        SELECT 1
        FROM dbo.CheckoutLocks AS l
        WHERE l.ResourceType = 'variant'
          AND l.ResourceKey = CONVERT(nvarchar(80), v.VariantId)
    );

    INSERT dbo.OrderNumberSequence (SequenceName, LastValue)
    SELECT N'orders',
           COALESCE(MAX(TRY_CONVERT(bigint, RTRIM(SUBSTRING(OrderNumber, 5, 28)))), 0)
    FROM dbo.Orders
    WHERE LEFT(OrderNumber, 4) = N'ADS-';

    INSERT dbo.SchemaVersion (Version, Description)
    VALUES (2, N'Customer commerce, coupon and website inventory schema');

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
