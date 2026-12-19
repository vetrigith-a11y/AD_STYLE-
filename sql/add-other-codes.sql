/* =====================================================================================
   AD_STYLE_WEBSITE: add the "Other codes" table.

   Lets the admin save other numbers for a Sigma product (for example the number the executive's software
   uses, such as 7994 for BA-3598), so searching that number shows the same Sigma product.

   Changes:   creates ONE new table dbo.SigmaOtherCodes in AD_STYLE_WEBSITE. Nothing else.
   Not touched: Sigma (AD_STYLES2026), AD_SS, and every existing table.
   The website app login can already read/write it (db_datareader / db_datawriter).
   Undo:      DROP TABLE dbo.SigmaOtherCodes;  (only while it is still empty or not needed)

   Run as sanjay_admin. @Commit = 0 = dry run (checks only); 1 = create.
   ===================================================================================== */
USE AD_STYLE_WEBSITE;
SET NOCOUNT ON;
DECLARE @Commit bit = 0;   -- 0 = DRY RUN, 1 = create

IF DB_NAME() <> N'AD_STYLE_WEBSITE' BEGIN RAISERROR(N'Wrong database. Stop.', 16, 1); RETURN; END;

IF OBJECT_ID(N'dbo.SigmaOtherCodes', N'U') IS NOT NULL
BEGIN
    SELECT N'ALREADY DONE: dbo.SigmaOtherCodes exists. Nothing to do.' AS Outcome;
    RETURN;
END;

IF @Commit = 0
BEGIN
    SELECT N'DRY RUN OK: dbo.SigmaOtherCodes does not exist yet and will be created when @Commit = 1.' AS Outcome;
    RETURN;
END;

CREATE TABLE dbo.SigmaOtherCodes (
    CodeId          int            IDENTITY(1,1) NOT NULL CONSTRAINT PK_SigmaOtherCodes PRIMARY KEY,
    Code            nvarchar(40)   NOT NULL,   -- the other number, e.g. 7994 (stored trimmed)
    SigmaProductId  nvarchar(16)   NOT NULL,   -- exact Master_Inventory_Product.ID, e.g. BA-3598
    Label           nvarchar(60)   NOT NULL CONSTRAINT DF_SigmaOtherCodes_Label DEFAULT (N''),   -- e.g. "Executive code"
    CreatedBy       nvarchar(80)   NOT NULL CONSTRAINT DF_SigmaOtherCodes_CreatedBy DEFAULT (N''),
    CreatedAt       datetime2(0)   NOT NULL CONSTRAINT DF_SigmaOtherCodes_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_SigmaOtherCodes_Code UNIQUE (Code),   -- one code can point to only one Sigma product
    CONSTRAINT CK_SigmaOtherCodes_Code CHECK (LEN(Code) > 0 AND DATALENGTH(Code) = DATALENGTH(LTRIM(RTRIM(Code)))),
    CONSTRAINT CK_SigmaOtherCodes_SigmaId CHECK (LEN(SigmaProductId) > 0
               AND DATALENGTH(SigmaProductId) = DATALENGTH(LTRIM(RTRIM(SigmaProductId))))
);
CREATE INDEX IX_SigmaOtherCodes_Sigma ON dbo.SigmaOtherCodes (SigmaProductId);

SELECT N'COMPLETE: dbo.SigmaOtherCodes created in AD_STYLE_WEBSITE.' AS Outcome,
       HAS_PERMS_BY_NAME(N'dbo.SigmaOtherCodes', N'OBJECT', N'SELECT') AS CanRead;
