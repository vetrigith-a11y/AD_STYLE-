/* =====================================================================================
   Let the admin's READ-ONLY Sigma login (adstyle_web_ro) READ the barcode / batch tables,
   so a product can be found by its barcode or batch number (e.g. 7994 -> BA-3598).

   What it changes:  adds SELECT (read) permission on 3 tables in AD_STYLES2026. Nothing else.
   What it does NOT: no INSERT/UPDATE/DELETE, no data changed, no table changed.
   Undo:             REVOKE SELECT ON dbo.<table> FROM <user>;  (shown at the bottom)

   Run as sanjay_admin. @Commit = 0 only shows what it would do; set 1 to apply.
   ===================================================================================== */
USE AD_STYLES2026;
SET NOCOUNT ON;
DECLARE @Commit bit = 0;   -- 0 = DRY RUN, 1 = apply

DECLARE @User sysname = (SELECT dp.name FROM sys.database_principals dp
                         JOIN sys.server_principals sp ON sp.sid = dp.sid
                         WHERE sp.name = N'adstyle_web_ro');
IF @User IS NULL BEGIN RAISERROR(N'adstyle_web_ro has no user in AD_STYLES2026. Stop.', 16, 1); RETURN; END;

DECLARE @T TABLE (name sysname);
INSERT @T VALUES (N'Master_Batch'), (N'BarcodeTable'), (N'Trans_Inventory_BarcodePrint');

DECLARE @name sysname, @sql nvarchar(400);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT name FROM @T WHERE OBJECT_ID(N'dbo.' + name, N'U') IS NOT NULL;
OPEN c; FETCH NEXT FROM c INTO @name;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @sql = N'GRANT SELECT ON dbo.' + QUOTENAME(@name) + N' TO ' + QUOTENAME(@User) + N';';
    IF @Commit = 1 EXEC (@sql);
    PRINT CASE WHEN @Commit = 1 THEN N'APPLIED: ' ELSE N'WOULD RUN: ' END + @sql;
    FETCH NEXT FROM c INTO @name;
END;
CLOSE c; DEALLOCATE c;

SELECT @User AS DbUser, t.name AS TableName,
       HAS_PERMS_BY_NAME(N'dbo.' + t.name, N'OBJECT', N'SELECT') AS CanRead_AsYou,
       CASE WHEN EXISTS (SELECT 1 FROM sys.database_permissions p
                         WHERE p.grantee_principal_id = USER_ID(@User) AND p.major_id = OBJECT_ID(N'dbo.' + t.name)
                           AND p.permission_name = N'SELECT' AND p.state = 'G') THEN N'YES' ELSE N'no' END AS ReadGrantedTo_adstyle_web_ro,
       CASE WHEN EXISTS (SELECT 1 FROM sys.database_permissions p
                         WHERE p.grantee_principal_id = USER_ID(@User) AND p.major_id = OBJECT_ID(N'dbo.' + t.name)
                           AND p.permission_name IN (N'INSERT', N'UPDATE', N'DELETE', N'ALTER', N'CONTROL') AND p.state IN ('G','W')) THEN N'PROBLEM' ELSE N'none (good)' END AS WritePermissions
FROM @T t;

/* Undo (only if ever needed):
   REVOKE SELECT ON dbo.Master_Batch FROM [<DbUser>];
   REVOKE SELECT ON dbo.BarcodeTable FROM [<DbUser>];
   REVOKE SELECT ON dbo.Trans_Inventory_BarcodePrint FROM [<DbUser>];
*/
