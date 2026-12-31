/*
 * AD STYLE Customer 360 — Additive Migration DRAFT (NOT EXECUTED).
 *
 * Creates dbo.OfflineBillCustomerLinks inside AD_STYLE_COMMERCE to store
 * verified read-only Sigma bill number (VNo, e.g. SIB-965) <-> MongoDB CustomerId links.
 * NEVER run against Sigma (AD_STYLES2026) or AD_STYLE_WEBSITE.
 *
 * Replace the database guard ONLY after separate approval and test-DB verification.
 */
IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'REPLACE_WITH_APPROVED_COMMERCE_DATABASE')
BEGIN
    RAISERROR(N'Refusing installation: replace the database guard only after target approval.', 16, 1);
    RETURN;
END;

SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.OfflineBillCustomerLinks', N'U') IS NULL
BEGIN
    BEGIN TRY
        BEGIN TRANSACTION;

        CREATE TABLE dbo.OfflineBillCustomerLinks (
            LinkId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_OfflineBillCustomerLinks PRIMARY KEY,
            VNo nvarchar(40) NOT NULL,
            CustomerId char(24) NOT NULL,
            MatchType varchar(20) NOT NULL,
            MatchedPhoneNormalized varchar(15) NOT NULL CONSTRAINT DF_OfflineBillLinks_Phone DEFAULT (''),
            LinkedBy nvarchar(80) NOT NULL,
            Notes nvarchar(500) NOT NULL CONSTRAINT DF_OfflineBillLinks_Notes DEFAULT (N''),
            LinkedAt datetime2(3) NOT NULL CONSTRAINT DF_OfflineBillLinks_LinkedAt DEFAULT (SYSUTCDATETIME()),
            CONSTRAINT UQ_OfflineBillCustomerLinks_VNo UNIQUE (VNo),
            CONSTRAINT CK_OfflineBillLinks_VNo CHECK (
                LEN(VNo) > 0 AND DATALENGTH(VNo) = DATALENGTH(LTRIM(RTRIM(VNo)))
            ),
            CONSTRAINT CK_OfflineBillLinks_CustomerId CHECK (
                LEN(CustomerId) = 24 AND CustomerId NOT LIKE '%[^0-9a-fA-F]%'
            ),
            CONSTRAINT CK_OfflineBillLinks_MatchType CHECK (
                MatchType IN ('auto_phone', 'manual_admin')
            )
        );

        CREATE INDEX IX_OfflineBillCustomerLinks_Customer
            ON dbo.OfflineBillCustomerLinks (CustomerId, LinkedAt DESC);

        CREATE INDEX IX_OfflineBillCustomerLinks_Phone
            ON dbo.OfflineBillCustomerLinks (MatchedPhoneNormalized)
            WHERE MatchedPhoneNormalized <> '';

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
