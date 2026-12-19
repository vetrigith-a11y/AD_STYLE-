/* =====================================================================================
   Let the admin's READ-ONLY Sigma login (adstyle_web_ro) read the SIZE and COLOUR of every batch,
   so the dashboard shows the size of batches that only have opening stock (31 Mar 2026).
   (Today ~2,300 of 6,623 batches have no size in the bill lines, because opening stock lines carry none.)

   What it changes:  adds SELECT on 6 columns of dbo.Master_Batch (ID, BatchNo, ProductName, Size, Colour, Stock)
                     and 3 columns of dbo.BarcodeTable (StickerNo, BatchNo, ProductName).
                     Cost/rate columns (ProductCost, PurchaseRate, SalesRate*, MRP, ...) stay unreadable.
   What it does NOT: no INSERT/UPDATE/DELETE, no data changed, no table changed.
   Undo:             REVOKE SELECT ON dbo.Master_Batch / dbo.BarcodeTable FROM <user>;   (shown at the bottom)

   Run in SSMS on FOOTWEAR\SQLEXPRESS as an admin login. @Commit = 0 only shows what it would do; set 1 to apply.
   The dashboard picks the new permission up automatically within 5 minutes (no restart needed).
   ===================================================================================== */
USE AD_STYLES2026;
SET NOCOUNT ON;
DECLARE @Commit bit = 0;   -- 0 = DRY RUN, 1 = apply

DECLARE @User sysname = (SELECT dp.name FROM sys.database_principals dp
                         JOIN sys.server_principals sp ON sp.sid = dp.sid
                         WHERE sp.name = N'adstyle_web_ro');
IF @User IS NULL BEGIN RAISERROR(N'adstyle_web_ro has no user in AD_STYLES2026. Stop.', 16, 1); RETURN; END;
IF OBJECT_ID(N'dbo.Master_Batch', N'U') IS NULL BEGIN RAISERROR(N'dbo.Master_Batch not found. Stop.', 16, 1); RETURN; END;

DECLARE @sql nvarchar(400) = N'GRANT SELECT ON dbo.Master_Batch (ID, BatchNo, ProductName, Size, Colour, Stock) TO ' + QUOTENAME(@User) + N';';
IF @Commit = 1 EXEC (@sql);
PRINT CASE WHEN @Commit = 1 THEN N'APPLIED: ' ELSE N'WOULD RUN: ' END + @sql;

-- The number printed on the tag (sticker no., e.g. 7215) -> its batch, so a tag number search finds the exact size.
IF OBJECT_ID(N'dbo.BarcodeTable', N'U') IS NOT NULL
BEGIN
    SET @sql = N'GRANT SELECT ON dbo.BarcodeTable (StickerNo, BatchNo, ProductName) TO ' + QUOTENAME(@User) + N';';
    IF @Commit = 1 EXEC (@sql);
    PRINT CASE WHEN @Commit = 1 THEN N'APPLIED: ' ELSE N'WOULD RUN: ' END + @sql;
END;

-- What adstyle_web_ro can now read on Master_Batch (should list exactly the 6 columns, and no write permission).
SELECT @User AS DbUser, OBJECT_NAME(p.major_id) AS TableName, COL_NAME(p.major_id, p.minor_id) AS ColumnName, p.permission_name, p.state_desc
FROM sys.database_permissions p
WHERE p.grantee_principal_id = USER_ID(@User) AND p.major_id IN (OBJECT_ID(N'dbo.Master_Batch'), OBJECT_ID(N'dbo.BarcodeTable'));

/* Undo (only if ever needed):
   REVOKE SELECT ON dbo.Master_Batch FROM [<DbUser>];
   REVOKE SELECT ON dbo.BarcodeTable FROM [<DbUser>];
*/
