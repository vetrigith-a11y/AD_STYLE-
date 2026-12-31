/* =====================================================================================
   create-ad-style-website-staging.sql  :  DRAFT ONLY — STAGING WEBSITE product database on Footwear\SQLEXPRESS
   -------------------------------------------------------------------------------------
   DRAFT ONLY — DO NOT EXECUTE WITHOUT SEPARATE APPROVAL.
   Creates, on the EXISTING instance Footwear\SQLEXPRESS (no new server):
     - database  [AD_STYLE_WEBSITE_STAGING]     website product data only, default C: data folder
     - login     [adstyle_website_staging_app]  for the STAGING backend; a user in AD_STYLE_WEBSITE_STAGING ONLY
     - 9 tables  (products, colours, images, 3D models, sizes, details, Sigma link staging,
                  change log, schema version).  NO stock or quantity column anywhere:
                  Sigma (AD_STYLES2026) live stock is the only stock source.

   NEVER touches:
     - [AD_STYLES2026]  (Sigma):  no user, no permission, no change. Only its name/state is read.
     - [AD_SS]          (purpose not yet identified): no change. Only its name/state is read and
                        its guest permission is read (catalog SELECT) to prove the new login
                        cannot open it.
     - MongoDB, the BA-3598 link, images, GLB models: not touched by this script at all.
   NEVER drops or overwrites a database, login or file. There is no DROP statement in this file.

   STAGES (each one checks its precondition and reports PASS / FAIL with the SQL error)
     0  Preflight (read-only)  sysadmin, server name, no open transaction, SQL authentication,
                               target does not exist, C: data folder exists, target files do not
                               exist, free disk space, SQL Server service account + evidence it
                               can write in the data folder, login does not exist, no guest
                               access in other user databases, password rules, and the table
                               definitions are test-run in tempdb inside a transaction that is
                               ROLLED BACK.  A dry run stops here.
     1  CREATE DATABASE        runs OUTSIDE any transaction (SQL Server does not allow it inside
                               one), then writes a setup marker (database extended property).
     1b Database settings      SIMPLE recovery, CHECKSUM, AUTO_CLOSE/AUTO_SHRINK off,
                               READ_COMMITTED_SNAPSHOT on, owner sa.  Outside a transaction.
     2  Login                  CREATE LOGIN + marker update, in ONE transaction.
     3  Tables + permissions   all tables, the database user, its roles and DENYs + marker
                               update, in ONE transaction (all or nothing).
     4  Verification           impersonates the new login: can open AD_STYLE_WEBSITE_STAGING only,
                               cannot open AD_STYLE_WEBSITE / AD_STYLE_ADMIN_AUTH / AD_STYLE_COMMERCE_STAGING / AD_STYLE_COMMERCE_TEST / AD_STYLES2026 / AD_SS / any other user database,
                               has read/write but no schema rights, no stock columns exist.

   RESUME: the marker records the last finished stage. If a stage fails, fix the cause and run
   the script again: it continues from that stage. It refuses to continue on any database that
   does not carry this script's marker.

   HOW TO RUN (SSMS, connected to Footwear\SQLEXPRESS as a sysadmin, e.g. FOOTWEAR\intel)
     1. Open this file. Click on an EMPTY line first: F5 runs only the selected text otherwise.
     2. DRY RUN: leave @Commit = 0 and press F5. Nothing is created. Read the Messages tab and
        the result grid. Every row must be PASS or INFO (WARN = read the detail).
     3. CREATE (only after you approve the dry run): generate a strong password (16+ chars):
          -join ((48..57)+(65..90)+(97..122)+(35..38) | Get-Random -Count 24 | % {[char]$_})
        paste it over <<PASTE_APP_PASSWORD_IN_SSMS_ONLY>>, set @Commit = 1, press F5.
     4. Close the tab WITHOUT SAVING, so the password never lands in a file or in Git.
   ===================================================================================== */
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET IMPLICIT_TRANSACTIONS OFF;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
GO
USE [master];
GO

/* ---------- settings you may change ---------- */
DECLARE @Commit    bit           = 0;                                      -- 0 = DRY RUN, 1 = create
DECLARE @Password  nvarchar(256) = N'<<PASTE_APP_PASSWORD_IN_SSMS_ONLY>>'; -- replace in SSMS only; never save -- paste in SSMS only; never save
DECLARE @MinFreeMB bigint        = 2048;                                   -- stop if the volume has less free space

/* ---------- fixed names (do not change) ---------- */
DECLARE @ExpectedServer nvarchar(128) = N'FOOTWEAR\SQLEXPRESS';
DECLARE @Db          sysname = N'AD_STYLE_WEBSITE_STAGING';
DECLARE @Login       sysname = N'adstyle_website_staging_app';
DECLARE @Sigma       sysname = N'AD_STYLES2026';   -- read-only Sigma database: never changed
DECLARE @Unknown     sysname = N'AD_SS';           -- purpose unknown: never changed
DECLARE @RoLogin     sysname = N'adstyle_web_ro';  -- existing Sigma read-only login: never changed
DECLARE @ProdWebLogin sysname = N'adstyle_website_app';  -- existing Prod website login: never changed
DECLARE @Collation   sysname = N'SQL_Latin1_General_CP1_CI_AS';
DECLARE @DataSizeMB  int = 256, @LogSizeMB int = 64, @GrowthMB int = 64;
DECLARE @MarkerName  sysname = N'AdStyleWebsiteStagingSetup';
DECLARE @Placeholder nvarchar(64) = N'<<PASTE_APP_PASSWORD_IN_SSMS_ONLY>>';

DECLARE @Checks TABLE (Seq int IDENTITY(1,1) PRIMARY KEY, Stage nvarchar(14) NOT NULL, CheckName nvarchar(120) NOT NULL,
                       Result nvarchar(5) NOT NULL, Detail nvarchar(2000) NULL);
DECLARE @Expected TABLE (name sysname PRIMARY KEY);
INSERT @Expected VALUES (N'SchemaVersion'), (N'Products'), (N'ProductColours'), (N'ProductImages'), (N'ProductModels3D'),
                        (N'ProductSizes'), (N'ProductDetails'), (N'SigmaLinkImport'), (N'ProductChangeLog');
DECLARE @fx TABLE (FileExists int, IsDirectory int, ParentExists int);

DECLARE @sql nvarchar(max), @Ddl nvarchar(max), @Perms nvarchar(max), @proc nvarchar(400), @json nvarchar(max);
DECLARE @s nvarchar(2000), @s2 nvarchar(2000), @n int, @n2 int, @name sysname, @free bigint, @total bigint, @vol nvarchar(260);
DECLARE @Marker nvarchar(100) = NULL, @DbExists bit = 0, @DbState nvarchar(60) = NULL;
DECLARE @LoginExists bit = CASE WHEN SUSER_ID(@Login) IS NULL THEN 0 ELSE 1 END;
DECLARE @NeedLogin bit = 0, @FailedStage nvarchar(14) = NULL, @Step nvarchar(200) = N'', @Outcome nvarchar(20) = N'';
DECLARE @DataPath nvarchar(260) = CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(260));
DECLARE @LogPath  nvarchar(260) = CAST(SERVERPROPERTY('InstanceDefaultLogPath')  AS nvarchar(260));
IF @DataPath IS NOT NULL AND RIGHT(@DataPath, 1) <> N'\' SET @DataPath += N'\';
IF @LogPath  IS NOT NULL AND RIGHT(@LogPath, 1)  <> N'\' SET @LogPath  += N'\';
DECLARE @DataFile nvarchar(400) = @DataPath + @Db + N'.mdf';
DECLARE @LogFile  nvarchar(400) = @LogPath + @Db + N'_log.ldf';

/* =====================================================================================
   TABLE DEFINITIONS (stage 3; also test-run in tempdb and rolled back during preflight)
   No column holds stock, quantity or availability: those come live from Sigma.
   ===================================================================================== */
SET @Ddl = N'
CREATE TABLE dbo.SchemaVersion (
    Version      int           NOT NULL CONSTRAINT PK_SchemaVersion PRIMARY KEY,
    Description  nvarchar(200) NOT NULL,
    AppliedAt    datetime2(0)  NOT NULL CONSTRAINT DF_SchemaVersion_AppliedAt DEFAULT (SYSUTCDATETIME()),
    AppliedBy    nvarchar(128) NOT NULL CONSTRAINT DF_SchemaVersion_AppliedBy DEFAULT (SUSER_SNAME())
);
';
SET @Ddl += N'
CREATE TABLE dbo.Products (
    ProductId        int            IDENTITY(1,1) NOT NULL CONSTRAINT PK_Products PRIMARY KEY,
    WebsiteId        nvarchar(80)   NOT NULL CONSTRAINT UQ_Products_WebsiteId UNIQUE,
    Sku              nvarchar(40)   NOT NULL CONSTRAINT UQ_Products_Sku UNIQUE,
    SigmaProductId   nvarchar(16)   NULL,   -- exact Master_Inventory_Product.ID; stock is read live from Sigma
    WebsiteCategory  varchar(20)    NOT NULL,
    Kind             nvarchar(60)   NOT NULL CONSTRAINT DF_Products_Kind        DEFAULT (N''''),
    ProductType      nvarchar(60)   NOT NULL CONSTRAINT DF_Products_ProductType DEFAULT (N''''),
    Subcategory      nvarchar(60)   NOT NULL CONSTRAINT DF_Products_Subcategory DEFAULT (N''''),
    Name             nvarchar(160)  NOT NULL,
    DisplayName      nvarchar(160)  NOT NULL CONSTRAINT DF_Products_DisplayName DEFAULT (N''''),
    Brand            nvarchar(80)   NOT NULL CONSTRAINT DF_Products_Brand       DEFAULT (N''AD STYLE''),
    Description      nvarchar(2000) NOT NULL CONSTRAINT DF_Products_Description DEFAULT (N''''),
    Fabric           nvarchar(120)  NOT NULL CONSTRAINT DF_Products_Fabric      DEFAULT (N''''),
    Fit              nvarchar(60)   NOT NULL CONSTRAINT DF_Products_Fit         DEFAULT (N''''),
    Colour           nvarchar(60)   NOT NULL CONSTRAINT DF_Products_Colour      DEFAULT (N''''),
    Badge            nvarchar(40)   NOT NULL CONSTRAINT DF_Products_Badge       DEFAULT (N''''),
    Price            decimal(10,2)  NOT NULL CONSTRAINT DF_Products_Price       DEFAULT (0),
    Mrp              decimal(10,2)  NOT NULL CONSTRAINT DF_Products_Mrp         DEFAULT (0),   -- 0 = not on sale
    Currency         char(3)        NOT NULL CONSTRAINT DF_Products_Currency    DEFAULT (''INR''),
    PriceConfirmed   bit            NOT NULL CONSTRAINT DF_Products_PriceConfirmed DEFAULT (0),
    Status           varchar(10)    NOT NULL CONSTRAINT DF_Products_Status      DEFAULT (''draft''),
    WebsiteVisible   bit            NOT NULL CONSTRAINT DF_Products_WebsiteVisible DEFAULT (0),
    Featured         bit            NOT NULL CONSTRAINT DF_Products_Featured    DEFAULT (0),
    NewArrival       bit            NOT NULL CONSTRAINT DF_Products_NewArrival  DEFAULT (0),
    FeaturedOnRail   bit            NOT NULL CONSTRAINT DF_Products_FeaturedOnRail DEFAULT (0),
    RailOrder        int            NOT NULL CONSTRAINT DF_Products_RailOrder   DEFAULT (0),
    CreatedAt        datetime2(0)   NOT NULL CONSTRAINT DF_Products_CreatedAt   DEFAULT (SYSUTCDATETIME()),
    CreatedBy        nvarchar(80)   NOT NULL CONSTRAINT DF_Products_CreatedBy   DEFAULT (N''''),
    UpdatedAt        datetime2(0)   NOT NULL CONSTRAINT DF_Products_UpdatedAt   DEFAULT (SYSUTCDATETIME()),
    UpdatedBy        nvarchar(80)   NOT NULL CONSTRAINT DF_Products_UpdatedBy   DEFAULT (N''''),
    RowVer           rowversion     NOT NULL,
    CONSTRAINT CK_Products_Category CHECK (WebsiteCategory IN (''shirts'', ''tshirts'', ''trousers'', ''jeans'', ''shoes'')),
    CONSTRAINT CK_Products_Status   CHECK (Status IN (''draft'', ''published'')),
    CONSTRAINT CK_Products_Price    CHECK (Price >= 0),
    CONSTRAINT CK_Products_Mrp      CHECK (Mrp >= 0),
    CONSTRAINT CK_Products_SigmaProductId CHECK (SigmaProductId IS NULL OR (LEN(SigmaProductId) > 0
               AND DATALENGTH(SigmaProductId) = DATALENGTH(LTRIM(RTRIM(SigmaProductId))))),
    CONSTRAINT CK_Products_VisibleNeedsSigma CHECK (WebsiteVisible = 0 OR SigmaProductId IS NOT NULL)
);
CREATE UNIQUE INDEX UX_Products_SigmaProductId ON dbo.Products (SigmaProductId) WHERE SigmaProductId IS NOT NULL;
CREATE INDEX IX_Products_Category ON dbo.Products (WebsiteCategory, Status, WebsiteVisible);
';
SET @Ddl += N'
CREATE TABLE dbo.ProductColours (
    ColourId         int            IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductColours PRIMARY KEY,
    ProductId        int            NOT NULL,
    Name             nvarchar(60)   NOT NULL,
    Hex              char(7)        NOT NULL,
    RackImage        nvarchar(500)  NOT NULL CONSTRAINT DF_ProductColours_RackImage DEFAULT (N''''),
    GarmentModelUrl  nvarchar(500)  NOT NULL CONSTRAINT DF_ProductColours_GarmentModelUrl DEFAULT (N''''),
    SortOrder        int            NOT NULL CONSTRAINT DF_ProductColours_SortOrder DEFAULT (0),
    CONSTRAINT FK_ProductColours_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
    CONSTRAINT UQ_ProductColours_Name UNIQUE (ProductId, Name),
    CONSTRAINT UQ_ProductColours_IdProduct UNIQUE (ColourId, ProductId),
    CONSTRAINT CK_ProductColours_Hex CHECK (Hex LIKE ''#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'')
);
CREATE TABLE dbo.ProductImages (
    ImageId          int            IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductImages PRIMARY KEY,
    ProductId        int            NOT NULL,
    ColourId         int            NULL,
    ImageRole        varchar(12)    NOT NULL,
    Src              nvarchar(500)  NOT NULL,   -- path or URL only; the image files stay where they are
    Label            nvarchar(80)   NOT NULL CONSTRAINT DF_ProductImages_Label DEFAULT (N''''),
    IsCutout         bit            NOT NULL CONSTRAINT DF_ProductImages_IsCutout DEFAULT (0),
    SortOrder        int            NOT NULL CONSTRAINT DF_ProductImages_SortOrder DEFAULT (0),
    CONSTRAINT FK_ProductImages_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
    CONSTRAINT FK_ProductImages_Colour  FOREIGN KEY (ColourId, ProductId) REFERENCES dbo.ProductColours (ColourId, ProductId),
    CONSTRAINT CK_ProductImages_Role    CHECK (ImageRole IN (''colour'', ''card'', ''gallery'', ''railCutout'', ''detail'')),
    CONSTRAINT CK_ProductImages_ColourRole CHECK ((ImageRole = ''colour'' AND ColourId IS NOT NULL) OR (ImageRole <> ''colour'' AND ColourId IS NULL)),
    CONSTRAINT CK_ProductImages_Src     CHECK (LEN(Src) > 0)
);
CREATE INDEX IX_ProductImages_Product ON dbo.ProductImages (ProductId, ImageRole, SortOrder);
';
SET @Ddl += N'
CREATE TABLE dbo.ProductModels3D (
    ProductId        int            NOT NULL CONSTRAINT PK_ProductModels3D PRIMARY KEY,
    GlbUrl           nvarchar(500)  NOT NULL CONSTRAINT DF_ProductModels3D_GlbUrl DEFAULT (N''''),   -- path only; GLB files stay where they are
    ModelKind        varchar(10)    NOT NULL CONSTRAINT DF_ProductModels3D_Kind DEFAULT (''display''),
    Validated        bit            NOT NULL CONSTRAINT DF_ProductModels3D_Validated DEFAULT (0),
    ConfigJson       nvarchar(max)  NULL,     -- storefront 3D try-on settings, kept as JSON
    UpdatedAt        datetime2(0)   NOT NULL CONSTRAINT DF_ProductModels3D_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT FK_ProductModels3D_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
    CONSTRAINT CK_ProductModels3D_Kind CHECK (ModelKind IN (''tryon'', ''display'')),
    CONSTRAINT CK_ProductModels3D_Json CHECK (ConfigJson IS NULL OR ISJSON(ConfigJson) = 1)
);
CREATE TABLE dbo.ProductSizes (            -- size list only: no stock per size
    ProductId        int            NOT NULL,
    Size             nvarchar(12)   NOT NULL,
    SortOrder        int            NOT NULL CONSTRAINT DF_ProductSizes_SortOrder DEFAULT (0),
    CONSTRAINT PK_ProductSizes PRIMARY KEY (ProductId, Size),
    CONSTRAINT FK_ProductSizes_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId),
    CONSTRAINT CK_ProductSizes_Size CHECK (LEN(Size) > 0)
);
CREATE TABLE dbo.ProductDetails (
    DetailId         int            IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductDetails PRIMARY KEY,
    ProductId        int            NOT NULL,
    Label            nvarchar(40)   NOT NULL,
    Value            nvarchar(200)  NOT NULL,
    SortOrder        int            NOT NULL CONSTRAINT DF_ProductDetails_SortOrder DEFAULT (0),
    CONSTRAINT FK_ProductDetails_Product FOREIGN KEY (ProductId) REFERENCES dbo.Products (ProductId)
);
CREATE INDEX IX_ProductDetails_Product ON dbo.ProductDetails (ProductId, SortOrder);
';
SET @Ddl += N'
CREATE TABLE dbo.SigmaLinkImport (         -- staging for links migrated later (e.g. BA-3598); filled only by a separately approved step
    ImportId               int           IDENTITY(1,1) NOT NULL CONSTRAINT PK_SigmaLinkImport PRIMARY KEY,
    SourceSystem           varchar(20)   NOT NULL CONSTRAINT DF_SigmaLinkImport_SourceSystem DEFAULT (''mongodb''),
    SourceCollection       nvarchar(64)  NOT NULL,
    SourceRecordId         nvarchar(64)  NOT NULL,
    SourceProductRef       nvarchar(64)  NULL,       -- the (possibly deleted) website product it pointed to
    SigmaProductId         nvarchar(16)  NOT NULL,
    LinkedBy               nvarchar(80)  NOT NULL CONSTRAINT DF_SigmaLinkImport_LinkedBy DEFAULT (N''''),
    LinkedAt               datetime2(0)  NULL,
    ImportedAt             datetime2(0)  NOT NULL CONSTRAINT DF_SigmaLinkImport_ImportedAt DEFAULT (SYSUTCDATETIME()),
    ImportedBy             nvarchar(128) NOT NULL CONSTRAINT DF_SigmaLinkImport_ImportedBy DEFAULT (SUSER_SNAME()),
    ResolvedProductId      int           NULL,
    Notes                  nvarchar(400) NOT NULL CONSTRAINT DF_SigmaLinkImport_Notes DEFAULT (N''''),
    CONSTRAINT UQ_SigmaLinkImport_Source UNIQUE (SourceSystem, SourceCollection, SourceRecordId),
    CONSTRAINT FK_SigmaLinkImport_Product FOREIGN KEY (ResolvedProductId) REFERENCES dbo.Products (ProductId),
    CONSTRAINT CK_SigmaLinkImport_SigmaId CHECK (LEN(SigmaProductId) > 0
               AND DATALENGTH(SigmaProductId) = DATALENGTH(LTRIM(RTRIM(SigmaProductId))))
);
CREATE TABLE dbo.ProductChangeLog (        -- append-only for the app (UPDATE/DELETE denied)
    ChangeId         bigint         IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProductChangeLog PRIMARY KEY,
    ProductId        int            NULL,     -- no foreign key: the history outlives the product
    ChangeAction     varchar(20)    NOT NULL,
    ChangedBy        nvarchar(80)   NOT NULL,
    ChangedAt        datetime2(0)   NOT NULL CONSTRAINT DF_ProductChangeLog_ChangedAt DEFAULT (SYSUTCDATETIME()),
    DetailsJson      nvarchar(max)  NULL,
    CONSTRAINT CK_ProductChangeLog_Action CHECK (ChangeAction IN (''create'', ''update'', ''publish'', ''unpublish'', ''sigma_link'', ''sigma_unlink'', ''delete'', ''import'')),
    CONSTRAINT CK_ProductChangeLog_Json CHECK (DetailsJson IS NULL OR ISJSON(DetailsJson) = 1)
);
CREATE INDEX IX_ProductChangeLog_Product ON dbo.ProductChangeLog (ProductId, ChangedAt);
INSERT dbo.SchemaVersion (Version, Description) VALUES (1, N''Initial website product schema (no stock columns; stock is live from Sigma)'');
';

SET @Perms = N'
CREATE USER ' + QUOTENAME(@Login) + N' FOR LOGIN ' + QUOTENAME(@Login) + N' WITH DEFAULT_SCHEMA = dbo;
ALTER ROLE db_datareader ADD MEMBER ' + QUOTENAME(@Login) + N';
ALTER ROLE db_datawriter ADD MEMBER ' + QUOTENAME(@Login) + N';
DENY UPDATE, DELETE ON OBJECT::dbo.ProductChangeLog TO ' + QUOTENAME(@Login) + N';
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.SchemaVersion TO ' + QUOTENAME(@Login) + N';
';

/* =====================================================================================
   STAGE 0  PREFLIGHT  (read-only: SELECTs, catalog views, xp_fileexist; tempdb test rolled back)
   ===================================================================================== */
PRINT N'== Stage 0: preflight (read-only) ==';

INSERT @Checks SELECT N'0 Preflight', N'Run as sysadmin',
       CASE WHEN IS_SRVROLEMEMBER('sysadmin') = 1 THEN N'PASS' ELSE N'FAIL' END, N'Running as ' + SUSER_SNAME();

INSERT @Checks SELECT N'0 Preflight', N'Connected to the existing instance ' + @ExpectedServer,
       CASE WHEN UPPER(@@SERVERNAME) = UPPER(@ExpectedServer) THEN N'PASS' ELSE N'FAIL' END,
       N'@@SERVERNAME = ' + ISNULL(@@SERVERNAME, N'(null)');

INSERT @Checks SELECT N'0 Preflight', N'SQL Server version / edition', N'INFO',
       CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(40)) + N', ' + CAST(SERVERPROPERTY('Edition') AS nvarchar(128));

INSERT @Checks SELECT N'0 Preflight', N'No open or implicit transaction (CREATE DATABASE needs none)',
       CASE WHEN @@TRANCOUNT = 0 AND (@@OPTIONS & 2) = 0 THEN N'PASS' ELSE N'FAIL' END,
       CONCAT(N'@@TRANCOUNT = ', @@TRANCOUNT, N', IMPLICIT_TRANSACTIONS = ', CASE WHEN (@@OPTIONS & 2) = 2 THEN N'ON' ELSE N'OFF' END);

INSERT @Checks SELECT N'0 Preflight', N'SQL Server authentication enabled (mixed mode)',
       CASE WHEN SERVERPROPERTY('IsIntegratedSecurityOnly') = 0 THEN N'PASS' ELSE N'FAIL' END,
       CASE WHEN SERVERPROPERTY('IsIntegratedSecurityOnly') = 0 THEN N'SQL logins can connect' ELSE N'Windows-only: a SQL login could not connect' END;

SELECT @s = state_desc FROM sys.databases WHERE name = @Sigma;
INSERT @Checks SELECT N'0 Preflight', N'Sigma database ' + @Sigma + N' present (will NOT be changed)',
       CASE WHEN @s IS NULL THEN N'FAIL' ELSE N'PASS' END,
       CASE WHEN @s IS NULL THEN N'Not found: wrong server?' ELSE N'State ' + @s + N'. No statement in this script targets it.' END;

SET @s = NULL;
SELECT @s = state_desc FROM sys.databases WHERE name = @Unknown;
INSERT @Checks SELECT N'0 Preflight', N'Database ' + @Unknown + N' (will NOT be changed)', N'INFO',
       CASE WHEN @s IS NULL THEN N'Not present.' ELSE N'Present, state ' + @s + N'. Left untouched until its purpose is identified.' END;

INSERT @Checks SELECT N'0 Preflight', N'Target name is not a protected database',
       CASE WHEN @Db IN (N'master', N'model', N'msdb', N'tempdb', N'AD_STYLE_WEBSITE', N'AD_STYLE_ADMIN_AUTH', N'AD_STYLE_COMMERCE_STAGING', N'AD_STYLE_COMMERCE_TEST', @Sigma, @Unknown) THEN N'FAIL' ELSE N'PASS' END, @Db;

/* target database: must not exist, unless it carries this script's marker (resume) */
SELECT @DbExists = 1, @DbState = state_desc FROM sys.databases WHERE name = @Db;
IF @DbExists = 1 AND @DbState = N'ONLINE'
BEGIN
    SET @sql = N'SELECT @m = CONVERT(nvarchar(100), value) FROM ' + QUOTENAME(@Db) + N'.sys.extended_properties WHERE class = 0 AND name = @mn;';
    EXEC sys.sp_executesql @sql, N'@m nvarchar(100) OUTPUT, @mn sysname', @m = @Marker OUTPUT, @mn = @MarkerName;
END;
INSERT @Checks SELECT N'0 Preflight', N'Database ' + @Db + N' does not exist yet',
       CASE WHEN @DbExists = 0 THEN N'PASS'
            WHEN @DbState <> N'ONLINE' THEN N'FAIL'
            WHEN @Marker IN (N'database-created', N'login-created', N'complete') THEN N'INFO'
            ELSE N'FAIL' END,
       CASE WHEN @DbExists = 0 THEN N'Not present: it will be created.'
            WHEN @DbState <> N'ONLINE' THEN N'Exists but is ' + @DbState + N'. Nothing will be changed.'
            WHEN @Marker IS NULL THEN N'EXISTS and was NOT created by this script. It will never be overwritten. Nothing will be changed.'
            WHEN @Marker IN (N'database-created', N'login-created', N'complete') THEN N'Created earlier by this script; last finished step: ' + @Marker + N'. The script continues from there.'
            ELSE N'Unexpected setup marker "' + @Marker + N'". Nothing will be changed.' END;

SET @NeedLogin = CASE WHEN @DbExists = 0 OR @Marker = N'database-created' THEN 1 ELSE 0 END;

/* default data / log folder on C: */
IF @DataPath IS NULL
    INSERT @Checks VALUES (N'0 Preflight', N'Default data folder', N'FAIL', N'SERVERPROPERTY(''InstanceDefaultDataPath'') returned NULL.');
ELSE
BEGIN
    DELETE @fx; SET @s = LEFT(@DataPath, LEN(@DataPath) - 1);
    INSERT @fx EXEC master.dbo.xp_fileexist @s;
    INSERT @Checks SELECT N'0 Preflight', N'Default data folder exists', CASE WHEN IsDirectory = 1 THEN N'PASS' ELSE N'FAIL' END, @DataPath FROM @fx;
    INSERT @Checks SELECT N'0 Preflight', N'Default data folder is on C:',
           CASE WHEN LEFT(@DataPath, 2) = N'C:' THEN N'PASS' ELSE N'WARN' END, @DataPath;
END;
IF @LogPath IS NULL
    INSERT @Checks VALUES (N'0 Preflight', N'Default log folder', N'FAIL', N'SERVERPROPERTY(''InstanceDefaultLogPath'') returned NULL.');
ELSE IF @LogPath <> @DataPath
BEGIN
    DELETE @fx; SET @s = LEFT(@LogPath, LEN(@LogPath) - 1);
    INSERT @fx EXEC master.dbo.xp_fileexist @s;
    INSERT @Checks SELECT N'0 Preflight', N'Default log folder exists', CASE WHEN IsDirectory = 1 THEN N'PASS' ELSE N'FAIL' END, @LogPath FROM @fx;
END;

/* the two new files must not exist and must not belong to any database */
IF @DbExists = 0 AND @DataPath IS NOT NULL AND @LogPath IS NOT NULL
BEGIN
    DELETE @fx; INSERT @fx EXEC master.dbo.xp_fileexist @DataFile;
    SELECT @n = FileExists FROM @fx;
    SELECT @n2 = COUNT(*) FROM sys.master_files WHERE physical_name = @DataFile;
    INSERT @Checks SELECT N'0 Preflight', N'Data file name is free (never overwritten)',
           CASE WHEN @n = 0 AND @n2 = 0 THEN N'PASS' ELSE N'FAIL' END,
           @DataFile + CASE WHEN @n = 1 THEN N'  <- a file with this name already exists' WHEN @n2 > 0 THEN N'  <- used by another database' ELSE N'' END;
    DELETE @fx; INSERT @fx EXEC master.dbo.xp_fileexist @LogFile;
    SELECT @n = FileExists FROM @fx;
    SELECT @n2 = COUNT(*) FROM sys.master_files WHERE physical_name = @LogFile;
    INSERT @Checks SELECT N'0 Preflight', N'Log file name is free (never overwritten)',
           CASE WHEN @n = 0 AND @n2 = 0 THEN N'PASS' ELSE N'FAIL' END,
           @LogFile + CASE WHEN @n = 1 THEN N'  <- a file with this name already exists' WHEN @n2 > 0 THEN N'  <- used by another database' ELSE N'' END;
END;

/* free disk space on the volume(s) that will hold the files */
IF @DataPath IS NOT NULL
BEGIN
    SELECT @free = NULL, @total = NULL, @vol = NULL;
    SELECT TOP (1) @free = vs.available_bytes / 1048576, @total = vs.total_bytes / 1048576, @vol = vs.volume_mount_point
    FROM sys.master_files mf
    JOIN sys.databases d ON d.database_id = mf.database_id AND d.state = 0
    CROSS APPLY sys.dm_os_volume_stats(mf.database_id, mf.file_id) vs
    WHERE LEFT(mf.physical_name, 3) = LEFT(@DataPath, 3)
    ORDER BY CASE WHEN LEFT(mf.physical_name, LEN(@DataPath)) = @DataPath THEN 0 ELSE 1 END;
    INSERT @Checks SELECT N'0 Preflight', N'Free space on data volume (need >= ' + CAST(@MinFreeMB AS nvarchar(20)) + N' MB)',
           CASE WHEN @free IS NULL THEN N'FAIL' WHEN @free >= @MinFreeMB THEN N'PASS' ELSE N'FAIL' END,
           CASE WHEN @free IS NULL THEN N'Could not read volume statistics for ' + LEFT(@DataPath, 3)
                ELSE CONCAT(@vol, N': ', @free, N' MB free of ', @total, N' MB. New files: ', @DataSizeMB, N' MB data + ', @LogSizeMB, N' MB log, growing by ', @GrowthMB, N' MB.') END;
END;
IF @LogPath IS NOT NULL AND LEFT(@LogPath, 3) <> LEFT(ISNULL(@DataPath, N''), 3)
BEGIN
    SELECT @free = NULL, @total = NULL, @vol = NULL;
    SELECT TOP (1) @free = vs.available_bytes / 1048576, @total = vs.total_bytes / 1048576, @vol = vs.volume_mount_point
    FROM sys.master_files mf
    JOIN sys.databases d ON d.database_id = mf.database_id AND d.state = 0
    CROSS APPLY sys.dm_os_volume_stats(mf.database_id, mf.file_id) vs
    WHERE LEFT(mf.physical_name, 3) = LEFT(@LogPath, 3);
    INSERT @Checks SELECT N'0 Preflight', N'Free space on log volume (need >= ' + CAST(@MinFreeMB AS nvarchar(20)) + N' MB)',
           CASE WHEN @free IS NULL THEN N'FAIL' WHEN @free >= @MinFreeMB THEN N'PASS' ELSE N'FAIL' END,
           CASE WHEN @free IS NULL THEN N'Could not read volume statistics for ' + LEFT(@LogPath, 3)
                ELSE CONCAT(@vol, N': ', @free, N' MB free of ', @total, N' MB.') END;
END;

/* SQL Server service account and evidence it can create files in the data folder */
SELECT @s = NULL, @s2 = NULL;
SELECT TOP (1) @s = servicename + N' runs as ' + service_account, @s2 = status_desc
FROM sys.dm_server_services WHERE servicename LIKE N'SQL Server (%';
INSERT @Checks SELECT N'0 Preflight', N'SQL Server service account',
       CASE WHEN @s2 = N'Running' THEN N'PASS' WHEN @s IS NULL THEN N'WARN' ELSE N'FAIL' END,
       ISNULL(@s + N', status ' + @s2, N'sys.dm_server_services returned no SQL Server service row.');

SELECT @n = COUNT(*) FROM sys.master_files WHERE database_id = 2 AND LEFT(physical_name, LEN(@DataPath)) = @DataPath;
SELECT @n2 = COUNT(*) FROM sys.master_files WHERE database_id IN (1, 3, 4) AND LEFT(physical_name, LEN(@DataPath)) = @DataPath;
SELECT @s = CONVERT(nvarchar(30), create_date, 120) FROM sys.databases WHERE database_id = 2;
INSERT @Checks SELECT N'0 Preflight', N'Service account can create files in the data folder',
       CASE WHEN @n > 0 THEN N'PASS' WHEN @n2 > 0 THEN N'WARN' ELSE N'FAIL' END,
       CASE WHEN @n > 0 THEN N'Evidence: the service account re-created tempdb''s files in this folder at its last start (' + @s + N').'
            WHEN @n2 > 0 THEN N'Only system database files are in this folder (tempdb is elsewhere): write access is likely but not proven.'
            ELSE N'No SQL Server files found in this folder: write access is not proven.' END;
IF @LogPath IS NOT NULL AND @LogPath <> @DataPath
BEGIN
    SELECT @n = COUNT(*) FROM sys.master_files WHERE database_id = 2 AND LEFT(physical_name, LEN(@LogPath)) = @LogPath;
    INSERT @Checks SELECT N'0 Preflight', N'Service account can create files in the log folder',
           CASE WHEN @n > 0 THEN N'PASS' ELSE N'WARN' END,
           CASE WHEN @n > 0 THEN N'tempdb files are re-created there at every start.' ELSE N'Not proven for ' + @LogPath END;
END;

/* the application login */
INSERT @Checks SELECT N'0 Preflight', N'Login ' + @Login + N' does not exist yet',
       CASE WHEN @LoginExists = 0 AND @Marker IN (N'login-created', N'complete') THEN N'FAIL'
            WHEN @LoginExists = 0 THEN N'PASS'
            WHEN @Marker IN (N'login-created', N'complete') THEN N'INFO'
            ELSE N'FAIL' END,
       CASE WHEN @LoginExists = 0 AND @Marker IN (N'login-created', N'complete') THEN N'The setup marker says the login was created, but it is missing. Investigate; nothing will be changed.'
            WHEN @LoginExists = 0 THEN N'Not present: it will be created.'
            WHEN @Marker IN (N'login-created', N'complete') THEN N'Created earlier by this script.'
            ELSE N'Already EXISTS and was not created by this script. Nothing will be changed.' END;

/* guest access in other user databases would let the new login open them */
SET @n = 0; SET @s2 = N'';
DECLARE dbs CURSOR LOCAL FAST_FORWARD FOR
    SELECT name FROM sys.databases WHERE database_id > 4 AND name <> @Db AND state = 0 ORDER BY name;
OPEN dbs; FETCH NEXT FROM dbs INTO @name;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @sql = N'SELECT @g = COUNT(*) FROM ' + QUOTENAME(@name) + N'.sys.database_permissions p
                 JOIN ' + QUOTENAME(@name) + N'.sys.database_principals u ON u.principal_id = p.grantee_principal_id
                 WHERE u.name = N''guest'' AND p.class = 0 AND p.permission_name = N''CONNECT'' AND p.state IN (''G'', ''W'');';
    BEGIN TRY
        EXEC sys.sp_executesql @sql, N'@g int OUTPUT', @g = @n2 OUTPUT;
        IF @n2 > 0 BEGIN SET @n += 1; SET @s2 += @name + N' (guest enabled); '; END;
    END TRY
    BEGIN CATCH
        SET @s2 += @name + N' (could not read: ' + ERROR_MESSAGE() + N'); ';
        SET @n += 1;
    END CATCH;
    FETCH NEXT FROM dbs INTO @name;
END;
CLOSE dbs; DEALLOCATE dbs;
SELECT @n2 = COUNT(*) FROM sys.databases WHERE database_id > 4 AND name <> @Db AND state <> 0;
INSERT @Checks SELECT N'0 Preflight', N'No guest access in other user databases (catalog read only)',
       CASE WHEN @n > 0 THEN N'FAIL' WHEN @n2 > 0 THEN N'WARN' ELSE N'PASS' END,
       CASE WHEN @n > 0 THEN N'The new login would be able to open: ' + @s2 + N'This script will not change those databases; decide first.'
            WHEN @n2 > 0 THEN CONCAT(@n2, N' user database(s) are not ONLINE and could not be checked.')
            ELSE N'Checked every ONLINE user database (including ' + @Sigma + N' and ' + @Unknown + N' if present): guest has no CONNECT.' END;

/* password (only needed when the login is still to be created) */
IF @Commit = 0
    INSERT @Checks VALUES (N'0 Preflight', N'Application password', N'INFO', N'Not checked in a dry run.');
ELSE IF @NeedLogin = 0
    INSERT @Checks VALUES (N'0 Preflight', N'Application password', N'INFO', N'Not needed: the login was already created by this script.');
ELSE
    INSERT @Checks SELECT N'0 Preflight', N'Application password',
           CASE WHEN @Password IS NULL OR @Password = @Placeholder OR LEN(@Password) < 16 OR LEN(@Password) > 128
                     OR CHARINDEX(@Login, @Password) > 0 THEN N'FAIL' ELSE N'PASS' END,
           CASE WHEN @Password IS NULL OR @Password = @Placeholder THEN N'Not pasted.'
                WHEN LEN(@Password) < 16 THEN N'Shorter than 16 characters.'
                WHEN LEN(@Password) > 128 THEN N'Longer than 128 characters.'
                WHEN CHARINDEX(@Login, @Password) > 0 THEN N'Must not contain the login name.'
                ELSE N'Length OK (Windows password policy is also enforced: CHECK_POLICY = ON).' END;

/* test-run the table definitions in tempdb and roll back */
SELECT @n = COUNT(*) FROM tempdb.sys.tables t WHERE t.name IN (SELECT name FROM @Expected) AND t.schema_id = 1;
IF @n > 0
    INSERT @Checks VALUES (N'0 Preflight', N'Table definitions test-run in tempdb (rolled back)', N'WARN',
                           N'Skipped: tempdb already has a table with one of the same names.');
ELSE
BEGIN
    BEGIN TRY
        BEGIN TRANSACTION;
        EXEC tempdb.sys.sp_executesql @Ddl;
        SELECT @n = COUNT(*) FROM tempdb.sys.tables t WHERE t.schema_id = 1 AND t.name IN (SELECT name FROM @Expected);
        SELECT @n2 = COUNT(*), @s2 = STRING_AGG(CONVERT(nvarchar(260), t.name + N'.' + c.name), N', ')
        FROM tempdb.sys.columns c JOIN tempdb.sys.tables t ON t.object_id = c.object_id
        WHERE t.schema_id = 1 AND t.name IN (SELECT name FROM @Expected)
          AND (c.name LIKE N'%stock%' OR c.name LIKE N'%qty%' OR c.name LIKE N'%quantit%' OR c.name LIKE N'%onhand%');
        ROLLBACK TRANSACTION;
        INSERT @Checks SELECT N'0 Preflight', N'Table definitions test-run in tempdb (rolled back)',
               CASE WHEN @n = 9 THEN N'PASS' ELSE N'FAIL' END, CONCAT(@n, N' of 9 tables created and rolled back.');
        INSERT @Checks SELECT N'0 Preflight', N'No stock / quantity column in the design',
               CASE WHEN @n2 = 0 THEN N'PASS' ELSE N'FAIL' END, CASE WHEN @n2 = 0 THEN N'0 such columns.' ELSE N'Found: ' + @s2 END;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        INSERT @Checks SELECT N'0 Preflight', N'Table definitions test-run in tempdb (rolled back)', N'FAIL',
               CONCAT(N'Error ', ERROR_NUMBER(), N' line ', ERROR_LINE(), N': ', ERROR_MESSAGE());
    END CATCH;
END;

IF EXISTS (SELECT 1 FROM @Checks WHERE Result = N'FAIL') BEGIN SET @Outcome = N'STOPPED'; GOTO Finish; END;
IF @Commit = 0 BEGIN SET @Outcome = N'DRYRUN_OK'; GOTO Finish; END;

/* =====================================================================================
   STAGE 1  CREATE DATABASE  (outside any transaction)
   ===================================================================================== */
IF @DbExists = 0
BEGIN
    PRINT N'== Stage 1: create database ==';
    IF @@TRANCOUNT <> 0
    BEGIN
        INSERT @Checks VALUES (N'1 Database', N'No open transaction before CREATE DATABASE', N'FAIL', CONCAT(N'@@TRANCOUNT = ', @@TRANCOUNT));
        SET @Outcome = N'FAILED'; GOTO Finish;
    END;
    BEGIN TRY
        SET @Step = N'CREATE DATABASE ' + @Db;
        SET @sql = N'CREATE DATABASE ' + QUOTENAME(@Db) + N'
ON PRIMARY (NAME = N''' + @Db + N''', FILENAME = N''' + REPLACE(@DataFile, N'''', N'''''') + N''', SIZE = '
            + CAST(@DataSizeMB AS nvarchar(10)) + N'MB, FILEGROWTH = ' + CAST(@GrowthMB AS nvarchar(10)) + N'MB)
LOG ON     (NAME = N''' + @Db + N'_log'', FILENAME = N''' + REPLACE(@LogFile, N'''', N'''''') + N''', SIZE = '
            + CAST(@LogSizeMB AS nvarchar(10)) + N'MB, FILEGROWTH = ' + CAST(@GrowthMB AS nvarchar(10)) + N'MB)
COLLATE ' + @Collation + N';';
        EXEC sys.sp_executesql @sql;
        INSERT @Checks VALUES (N'1 Database', N'CREATE DATABASE ' + @Db, N'PASS', @DataFile + N' + ' + @LogFile);

        SET @Step = N'Write setup marker';
        SET @proc = QUOTENAME(@Db) + N'.sys.sp_addextendedproperty';
        EXEC @proc @name = @MarkerName, @value = N'database-created';
        SET @Marker = N'database-created';
        INSERT @Checks VALUES (N'1 Database', N'Setup marker written', N'PASS', @MarkerName + N' = database-created');
    END TRY
    BEGIN CATCH
        SET @FailedStage = N'1 Database';
        INSERT @Checks SELECT N'1 Database', @Step, N'FAIL',
               CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE(),
                      CASE WHEN DB_ID(@Db) IS NULL THEN N'  The database was NOT created.'
                           ELSE N'  The database EXISTS but has no setup marker, so a re-run will refuse it. Nothing was dropped. Report this before doing anything else.' END);
    END CATCH;
    IF @FailedStage IS NOT NULL BEGIN SET @Outcome = N'FAILED'; GOTO Finish; END;
END;

/* =====================================================================================
   STAGE 1b  DATABASE SETTINGS  (outside any transaction; safe to repeat)
   ===================================================================================== */
IF @Marker IN (N'database-created', N'login-created')
BEGIN
    PRINT N'== Stage 1b: database settings ==';
    BEGIN TRY
        SET @Step = N'Database settings';
        SET @sql = N'ALTER DATABASE ' + QUOTENAME(@Db) + N' SET RECOVERY SIMPLE WITH NO_WAIT;
ALTER DATABASE ' + QUOTENAME(@Db) + N' SET PAGE_VERIFY CHECKSUM WITH NO_WAIT;
ALTER DATABASE ' + QUOTENAME(@Db) + N' SET AUTO_CLOSE OFF WITH NO_WAIT;
ALTER DATABASE ' + QUOTENAME(@Db) + N' SET AUTO_SHRINK OFF WITH NO_WAIT;
ALTER DATABASE ' + QUOTENAME(@Db) + N' SET READ_COMMITTED_SNAPSHOT ON WITH NO_WAIT;';
        EXEC sys.sp_executesql @sql;
        SET @Step = N'Database owner';
        SET @sql = N'ALTER AUTHORIZATION ON DATABASE::' + QUOTENAME(@Db) + N' TO ' + QUOTENAME(SUSER_SNAME(0x01)) + N';';
        EXEC sys.sp_executesql @sql;
        INSERT @Checks VALUES (N'1b Settings', N'Recovery SIMPLE, CHECKSUM, AUTO_CLOSE/SHRINK off, RCSI on, owner sa', N'PASS', NULL);
    END TRY
    BEGIN CATCH
        SET @FailedStage = N'1b Settings';
        INSERT @Checks SELECT N'1b Settings', @Step, N'FAIL',
               CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE(), N'  The database exists (marker: ', @Marker, N'). Fix the cause and run again: it resumes here.');
    END CATCH;
    IF @FailedStage IS NOT NULL BEGIN SET @Outcome = N'FAILED'; GOTO Finish; END;
END;

/* =====================================================================================
   STAGE 2  LOGIN  (one transaction: login + marker)
   ===================================================================================== */
IF @Marker = N'database-created'
BEGIN
    PRINT N'== Stage 2: application login ==';
    BEGIN TRY
        SET @Step = N'CREATE LOGIN ' + @Login;
        BEGIN TRANSACTION;
        SET @sql = N'CREATE LOGIN ' + QUOTENAME(@Login) + N' WITH PASSWORD = N''' + REPLACE(@Password, N'''', N'''''')
                 + N''', DEFAULT_DATABASE = ' + QUOTENAME(@Db) + N', DEFAULT_LANGUAGE = [us_english], CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;';
        EXEC sys.sp_executesql @sql;
        SET @sql = NULL;
        SET @proc = QUOTENAME(@Db) + N'.sys.sp_updateextendedproperty';
        EXEC @proc @name = @MarkerName, @value = N'login-created';
        COMMIT TRANSACTION;
        SET @Marker = N'login-created';
        INSERT @Checks VALUES (N'2 Login', N'CREATE LOGIN ' + @Login, N'PASS', N'Default database ' + @Db + N'; password policy on; no server roles.');
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        SET @sql = NULL;
        SET @FailedStage = N'2 Login';
        INSERT @Checks SELECT N'2 Login', @Step, N'FAIL',
               CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE(), N'  Rolled back: the login was NOT created. The database exists (marker: database-created). Fix the cause and run again.');
    END CATCH;
    SET @Password = NULL;
    IF @FailedStage IS NOT NULL BEGIN SET @Outcome = N'FAILED'; GOTO Finish; END;
END;

/* =====================================================================================
   STAGE 3  TABLES + USER + PERMISSIONS  (one transaction: all or nothing)
   ===================================================================================== */
IF @Marker = N'login-created'
BEGIN
    PRINT N'== Stage 3: tables and permissions ==';
    BEGIN TRY
        BEGIN TRANSACTION;
        SET @proc = QUOTENAME(@Db) + N'.sys.sp_executesql';
        SET @Step = N'Create tables';
        EXEC @proc @Ddl;
        SET @Step = N'Create database user, roles, DENYs';
        EXEC @proc @Perms;
        SET @Step = N'Update setup marker';
        SET @proc = QUOTENAME(@Db) + N'.sys.sp_updateextendedproperty';
        EXEC @proc @name = @MarkerName, @value = N'complete';
        COMMIT TRANSACTION;
        SET @Marker = N'complete';
        INSERT @Checks VALUES (N'3 Objects', N'9 tables, user, db_datareader + db_datawriter, DENYs', N'PASS', NULL);
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        SET @FailedStage = N'3 Objects';
        INSERT @Checks SELECT N'3 Objects', @Step, N'FAIL',
               CONCAT(N'Error ', ERROR_NUMBER(), N' line ', ERROR_LINE(), N': ', ERROR_MESSAGE(), N'  Rolled back: no table, user or permission was created. Database and login exist (marker: login-created). Fix the cause and run again.');
    END CATCH;
    IF @FailedStage IS NOT NULL BEGIN SET @Outcome = N'FAILED'; GOTO Finish; END;
END;

/* =====================================================================================
   STAGE 4  VERIFICATION  (read-only; impersonation is reverted automatically)
   ===================================================================================== */
IF @Marker = N'complete'
BEGIN
    PRINT N'== Stage 4: verification ==';

    SELECT @s = CONCAT(recovery_model_desc, N'|', collation_name, N'|', SUSER_SNAME(owner_sid), N'|', CAST(is_auto_close_on AS int), N'|',
                       CAST(is_read_committed_snapshot_on AS int), N'|', page_verify_option_desc, N'|', state_desc)
    FROM sys.databases WHERE name = @Db;
    SET @s2 = CONCAT(N'SIMPLE|', @Collation, N'|', SUSER_SNAME(0x01), N'|0|1|CHECKSUM|ONLINE');
    INSERT @Checks SELECT N'4 Verify', N'Database options (recovery|collation|owner|auto_close|rcsi|page_verify|state)',
           CASE WHEN @s = @s2 THEN N'PASS' ELSE N'FAIL' END, N'Actual ' + ISNULL(@s, N'(missing)') + N'  Expected ' + @s2;

    SELECT @n = COUNT(*), @s = STRING_AGG(CONVERT(nvarchar(400), physical_name), N' + ')
    FROM sys.master_files WHERE database_id = DB_ID(@Db);
    INSERT @Checks SELECT N'4 Verify', N'Files in the C: default folder',
           CASE WHEN @n = 2 AND EXISTS (SELECT 1 FROM sys.master_files WHERE database_id = DB_ID(@Db) AND LEFT(physical_name, LEN(@DataPath)) = @DataPath AND type = 0)
                THEN N'PASS' ELSE N'FAIL' END, @s;

    SELECT @s2 = STRING_AGG(CONVERT(nvarchar(128), name), N', ') WITHIN GROUP (ORDER BY name) FROM @Expected;
    SET @sql = N'SELECT @c = COUNT(*), @l = STRING_AGG(CONVERT(nvarchar(128), name), N'', '') WITHIN GROUP (ORDER BY name)
                 FROM sys.tables WHERE is_ms_shipped = 0;';
    SET @proc = QUOTENAME(@Db) + N'.sys.sp_executesql';
    EXEC @proc @sql, N'@c int OUTPUT, @l nvarchar(2000) OUTPUT', @c = @n OUTPUT, @l = @s OUTPUT;
    INSERT @Checks SELECT N'4 Verify', N'Exactly the 9 expected tables', CASE WHEN @n = 9 AND @s = @s2 THEN N'PASS' ELSE N'FAIL' END, @s;

    SET @sql = N'SELECT @c = COUNT(*), @l = STRING_AGG(CONVERT(nvarchar(260), t.name + N''.'' + c.name), N'', '')
                 FROM sys.columns c JOIN sys.tables t ON t.object_id = c.object_id
                 WHERE t.is_ms_shipped = 0 AND (c.name LIKE N''%stock%'' OR c.name LIKE N''%qty%'' OR c.name LIKE N''%quantit%'' OR c.name LIKE N''%onhand%'');';
    SET @s = NULL;
    EXEC @proc @sql, N'@c int OUTPUT, @l nvarchar(2000) OUTPUT', @c = @n OUTPUT, @l = @s OUTPUT;
    INSERT @Checks SELECT N'4 Verify', N'No stock / quantity column in ' + @Db, CASE WHEN @n = 0 THEN N'PASS' ELSE N'FAIL' END, ISNULL(@s, N'0 such columns.');

    SET @sql = N'SELECT @c = COUNT(*) FROM dbo.SchemaVersion WHERE Version = 1;';
    EXEC @proc @sql, N'@c int OUTPUT', @c = @n OUTPUT;
    INSERT @Checks SELECT N'4 Verify', N'SchemaVersion 1 recorded', CASE WHEN @n = 1 THEN N'PASS' ELSE N'FAIL' END, NULL;

    SET @sql = N'SELECT @c = COUNT(*) FROM sys.database_permissions p JOIN sys.database_principals u ON u.principal_id = p.grantee_principal_id
                 WHERE u.name = N''guest'' AND p.class = 0 AND p.permission_name = N''CONNECT'' AND p.state IN (''G'', ''W'');';
    EXEC @proc @sql, N'@c int OUTPUT', @c = @n OUTPUT;
    INSERT @Checks SELECT N'4 Verify', N'guest cannot open ' + @Db, CASE WHEN @n = 0 THEN N'PASS' ELSE N'FAIL' END, NULL;

    SELECT @s = CONCAT(CAST(l.is_disabled AS int), N'|', l.default_database_name, N'|', CAST(l.is_policy_checked AS int), N'|',
                       (SELECT COUNT(*) FROM sys.server_role_members m WHERE m.member_principal_id = l.principal_id), N'|',
                       (SELECT COUNT(*) FROM sys.server_permissions p WHERE p.grantee_principal_id = l.principal_id AND p.permission_name <> N'CONNECT SQL'))
    FROM sys.sql_logins l WHERE l.name = @Login;
    SET @s2 = N'0|' + @Db + N'|1|0|0';
    INSERT @Checks SELECT N'4 Verify', N'Login (disabled|default db|policy|server roles|extra server permissions)',
           CASE WHEN @s = @s2 THEN N'PASS' ELSE N'FAIL' END, N'Actual ' + ISNULL(@s, N'(missing)') + N'  Expected ' + @s2;

    /* as the new login: which user databases can it open? */
    SET @json = (SELECT name FROM sys.databases WHERE database_id > 4 AND name <> @Db FOR JSON PATH);
    SET @sql = N'EXECUTE AS LOGIN = N''' + REPLACE(@Login, N'''', N'''''') + N''';
                 SELECT @own = HAS_DBACCESS(@target),
                        @others = (SELECT STRING_AGG(CONVERT(nvarchar(128), j.name), N'', '') FROM OPENJSON(@dbs) WITH (name nvarchar(128) ''$.name'') j WHERE HAS_DBACCESS(j.name) = 1),
                        @srv = CONCAT(IS_SRVROLEMEMBER(''sysadmin''), HAS_PERMS_BY_NAME(NULL, NULL, ''CREATE ANY DATABASE''), HAS_PERMS_BY_NAME(NULL, NULL, ''ALTER ANY LOGIN''), HAS_PERMS_BY_NAME(NULL, NULL, ''CONTROL SERVER''));
                 REVERT;';
    SELECT @n = NULL, @s = NULL, @s2 = NULL;
    BEGIN TRY
        EXEC sys.sp_executesql @sql, N'@target sysname, @dbs nvarchar(max), @own int OUTPUT, @others nvarchar(2000) OUTPUT, @srv nvarchar(10) OUTPUT',
             @target = @Db, @dbs = @json, @own = @n OUTPUT, @others = @s OUTPUT, @srv = @s2 OUTPUT;
        INSERT @Checks SELECT N'4 Verify', N'As ' + @Login + N': can open ' + @Db, CASE WHEN @n = 1 THEN N'PASS' ELSE N'FAIL' END, NULL;
        INSERT @Checks SELECT N'4 Verify', N'As ' + @Login + N': cannot open ' + @Sigma + N', ' + @Unknown + N' or any other user database',
               CASE WHEN @s IS NULL THEN N'PASS' ELSE N'FAIL' END, ISNULL(N'CAN open: ' + @s, N'No access to any other user database.');
        INSERT @Checks SELECT N'4 Verify', N'As ' + @Login + N': no server rights (sysadmin|create db|alter login|control server)',
               CASE WHEN @s2 = N'0000' THEN N'PASS' ELSE N'FAIL' END, @s2;
    END TRY
    BEGIN CATCH
        INSERT @Checks SELECT N'4 Verify', N'Impersonate ' + @Login, N'FAIL', CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE());
    END CATCH;

    /* as the new user inside AD_STYLE_WEBSITE_STAGING: data read/write only */
    SET @sql = N'EXECUTE AS USER = N''' + REPLACE(@Login, N'''', N'''''') + N''';
                 SELECT @r = CONCAT(HAS_PERMS_BY_NAME(N''dbo.Products'', N''OBJECT'', N''SELECT''), HAS_PERMS_BY_NAME(N''dbo.Products'', N''OBJECT'', N''INSERT''),
                                    HAS_PERMS_BY_NAME(N''dbo.Products'', N''OBJECT'', N''UPDATE''), HAS_PERMS_BY_NAME(N''dbo.Products'', N''OBJECT'', N''DELETE''), N''|'',
                                    HAS_PERMS_BY_NAME(DB_NAME(), N''DATABASE'', N''ALTER''), HAS_PERMS_BY_NAME(DB_NAME(), N''DATABASE'', N''CREATE TABLE''), N''|'',
                                    HAS_PERMS_BY_NAME(N''dbo.ProductChangeLog'', N''OBJECT'', N''INSERT''), HAS_PERMS_BY_NAME(N''dbo.ProductChangeLog'', N''OBJECT'', N''DELETE''), N''|'',
                                    HAS_PERMS_BY_NAME(N''dbo.SchemaVersion'', N''OBJECT'', N''SELECT''), HAS_PERMS_BY_NAME(N''dbo.SchemaVersion'', N''OBJECT'', N''INSERT''));
                 REVERT;';
    SET @s = NULL;
    BEGIN TRY
        EXEC @proc @sql, N'@r nvarchar(40) OUTPUT', @r = @s OUTPUT;
        INSERT @Checks SELECT N'4 Verify', N'In ' + @Db + N': Products SIUD | no ALTER/CREATE TABLE | log insert-only | version read-only',
               CASE WHEN @s = N'1111|00|10|10' THEN N'PASS' ELSE N'FAIL' END, N'Actual ' + ISNULL(@s, N'(null)') + N'  Expected 1111|00|10|10';
    END TRY
    BEGIN CATCH
        INSERT @Checks SELECT N'4 Verify', N'Impersonate user ' + @Login, N'FAIL', CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE());
    END CATCH;

    /* the existing Production website login stays out of the Staging website database */
    IF SUSER_ID(@ProdWebLogin) IS NOT NULL
    BEGIN
        SET @sql = N'EXECUTE AS LOGIN = N''' + REPLACE(@ProdWebLogin, N'''', N'''''') + N'''; SELECT @own = HAS_DBACCESS(@target); REVERT;';
        BEGIN TRY
            EXEC sys.sp_executesql @sql, N'@target sysname, @own int OUTPUT', @target = @Db, @own = @n OUTPUT;
            INSERT @Checks SELECT N'4 Verify', @ProdWebLogin + N' (Prod website login) cannot open ' + @Db, CASE WHEN @n = 0 THEN N'PASS' ELSE N'FAIL' END, NULL;
        END TRY
        BEGIN CATCH
            INSERT @Checks SELECT N'4 Verify', N'Impersonate ' + @ProdWebLogin, N'WARN', CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE());
        END CATCH;
    END;

    /* the existing Sigma read-only login stays out of the website database */
    IF SUSER_ID(@RoLogin) IS NOT NULL
    BEGIN
        SET @sql = N'EXECUTE AS LOGIN = N''' + REPLACE(@RoLogin, N'''', N'''''') + N'''; SELECT @own = HAS_DBACCESS(@target); REVERT;';
        BEGIN TRY
            EXEC sys.sp_executesql @sql, N'@target sysname, @own int OUTPUT', @target = @Db, @own = @n OUTPUT;
            INSERT @Checks SELECT N'4 Verify', @RoLogin + N' (Sigma read-only) cannot open ' + @Db, CASE WHEN @n = 0 THEN N'PASS' ELSE N'FAIL' END, NULL;
        END TRY
        BEGIN CATCH
            INSERT @Checks SELECT N'4 Verify', N'Impersonate ' + @RoLogin, N'WARN', CONCAT(N'Error ', ERROR_NUMBER(), N': ', ERROR_MESSAGE());
        END CATCH;
    END;

    SET @Outcome = CASE WHEN EXISTS (SELECT 1 FROM @Checks WHERE Stage = N'4 Verify' AND Result = N'FAIL') THEN N'VERIFY_FAILED' ELSE N'COMPLETE' END;
END;

/* =====================================================================================
   REPORT
   ===================================================================================== */
Finish:
SET @Password = NULL; SET @sql = NULL;
DECLARE @i int = 1, @last int = (SELECT MAX(Seq) FROM @Checks);
PRINT N'';
PRINT N'== Results ==';
WHILE @i <= @last
BEGIN
    SELECT @s = CONCAT(N'[', Result, N'] ', Stage, N' | ', CheckName, ISNULL(N' | ' + Detail, N'')) FROM @Checks WHERE Seq = @i;
    PRINT @s;
    SET @i += 1;
END;
SELECT @n = COUNT(*) FROM @Checks WHERE Result = N'FAIL';
SELECT @n2 = COUNT(*) FROM @Checks WHERE Result = N'WARN';
PRINT N'';
SET @s = CASE @Outcome
    WHEN N'STOPPED'       THEN CONCAT(N'STOPPED: ', @n, N' check(s) failed. Nothing was created or changed.')
    WHEN N'DRYRUN_OK'     THEN CONCAT(N'DRY RUN OK: all checks passed (', @n2, N' warning(s)). Nothing was created. ',
                                      CASE WHEN @DbExists = 1 THEN N'A committed run will resume after step "' + @Marker + N'".'
                                           ELSE N'A committed run would create database, login and 9 tables.' END)
    WHEN N'FAILED'        THEN N'FAILED at stage ' + ISNULL(@FailedStage, N'?') + N'. See the FAIL row. Nothing was dropped; earlier stages are kept and a re-run resumes.'
    WHEN N'VERIFY_FAILED' THEN N'CREATED, BUT VERIFICATION FAILED: see the FAIL rows. Do not connect the backend yet. Nothing was dropped.'
    WHEN N'COMPLETE'      THEN N'COMPLETE: ' + @Db + N', login ' + @Login + N' and 9 tables created and verified. Close this tab WITHOUT SAVING.'
    ELSE N'Ended without an outcome.' END;
PRINT @s;
SELECT Seq, Stage, CheckName, Result, Detail FROM @Checks ORDER BY Seq;
SELECT @s AS Outcome;
GO
