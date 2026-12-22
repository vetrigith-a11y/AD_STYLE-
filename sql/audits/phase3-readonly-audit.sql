/*
 * AD STYLE Phase 3 — Pure Static SELECT-Only Database Audit Script
 * Run in SSMS on Footwear\SQLEXPRESS before approving any migration.
 *
 * SAFETY: ZERO CREATE, ALTER, INSERT, UPDATE, DELETE, DROP, EXEC, USE,
 * dynamic SQL, or temp tables. Pure static SELECT statements against
 * system metadata catalogs and msdb.dbo.backupset only.
 */
SET NOCOUNT ON;

-- 1. Database status
SELECT
    name AS DatabaseName,
    state_desc AS State,
    recovery_model_desc AS RecoveryModel,
    compatibility_level AS CompatLevel,
    is_read_only AS IsReadOnly,
    create_date AS CreatedAt
FROM sys.databases
WHERE name IN (
    N'AD_STYLE_WEBSITE',
    N'AD_STYLE_COMMERCE_TEST',
    N'AD_STYLE_ADMIN_AUTH',
    N'AD_STYLES2026',
    N'AD_SS'
)
ORDER BY name;

-- 2. Backup history (AD_STYLE_WEBSITE, AD_STYLE_COMMERCE_TEST, AD_STYLE_ADMIN_AUTH)
SELECT
    database_name AS DatabaseName,
    type AS BackupType,
    MAX(backup_finish_date) AS LastBackupFinish,
    COUNT(*) AS BackupCount
FROM msdb.dbo.backupset
WHERE database_name IN (
    N'AD_STYLE_WEBSITE',
    N'AD_STYLE_COMMERCE_TEST',
    N'AD_STYLE_ADMIN_AUTH'
)
GROUP BY database_name, type
ORDER BY database_name, type;

-- 3. AD_STYLE_WEBSITE tables & estimated row counts
SELECT
    N'AD_STYLE_WEBSITE' AS DatabaseName,
    s.name AS SchemaName,
    t.name AS TableName,
    SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS RowCountEstimate
FROM AD_STYLE_WEBSITE.sys.tables AS t
INNER JOIN AD_STYLE_WEBSITE.sys.schemas AS s ON s.schema_id = t.schema_id
LEFT JOIN AD_STYLE_WEBSITE.sys.partitions AS p ON p.object_id = t.object_id
GROUP BY s.name, t.name
ORDER BY s.name, t.name;

-- 4. AD_STYLE_WEBSITE SchemaVersion & migration 002 prerequisites
SELECT Version, Description, AppliedAt
FROM AD_STYLE_WEBSITE.dbo.SchemaVersion
ORDER BY Version;

SELECT
    t.name AS TableName,
    i.name AS IndexName,
    i.is_unique AS IsUnique,
    i.is_primary_key AS IsPrimaryKey
FROM AD_STYLE_WEBSITE.sys.indexes AS i
INNER JOIN AD_STYLE_WEBSITE.sys.tables AS t ON t.object_id = i.object_id
WHERE i.name IN (
    N'PK_SchemaVersion',
    N'UQ_Products_WebsiteId',
    N'UX_Products_SigmaProductId',
    N'UQ_ProductColours_IdProduct',
    N'PK_ProductSizes'
)
ORDER BY t.name, i.name;

-- 5. AD_STYLE_COMMERCE_TEST contents (metadata only)
SELECT
    N'AD_STYLE_COMMERCE_TEST' AS DatabaseName,
    s.name AS SchemaName,
    t.name AS TableName,
    SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS RowCountEstimate
FROM AD_STYLE_COMMERCE_TEST.sys.tables AS t
INNER JOIN AD_STYLE_COMMERCE_TEST.sys.schemas AS s ON s.schema_id = t.schema_id
LEFT JOIN AD_STYLE_COMMERCE_TEST.sys.partitions AS p ON p.object_id = t.object_id
GROUP BY s.name, t.name
ORDER BY s.name, t.name;

-- 6. AD_STYLE_ADMIN_AUTH tables & estimated row counts (metadata only, no hashes/users)
SELECT
    N'AD_STYLE_ADMIN_AUTH' AS DatabaseName,
    s.name AS SchemaName,
    t.name AS TableName,
    SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS RowCountEstimate
FROM AD_STYLE_ADMIN_AUTH.sys.tables AS t
INNER JOIN AD_STYLE_ADMIN_AUTH.sys.schemas AS s ON s.schema_id = t.schema_id
LEFT JOIN AD_STYLE_ADMIN_AUTH.sys.partitions AS p ON p.object_id = t.object_id
GROUP BY s.name, t.name
ORDER BY s.name, t.name;

-- 7. AD_STYLES2026 & AD_SS table counts only (metadata only, strictly read-only)
SELECT N'AD_STYLES2026' AS DatabaseName, COUNT(*) AS TableCount
FROM AD_STYLES2026.sys.tables
UNION ALL
SELECT N'AD_SS' AS DatabaseName, COUNT(*) AS TableCount
FROM AD_SS.sys.tables;
