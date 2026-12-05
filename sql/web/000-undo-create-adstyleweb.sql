/* =====================================================================================
   000-undo-create-adstyleweb.sql  :  remove the WEBSITE database and its login
   -------------------------------------------------------------------------------------
   Removes ONLY what 000-create-adstyleweb.sql created:
     - database [ADStyleWeb]
     - login    [adstyle_web_app]
   Never touches the Sigma billing database [AD_STYLES2026].

   WARNING: dropping [ADStyleWeb] deletes every website product, image link and sync log in it.
   Take a backup first if it holds anything you need:
     BACKUP DATABASE [ADStyleWeb] TO DISK = N'ADStyleWeb-before-undo.bak' WITH COPY_ONLY, INIT;

   HOW TO RUN (SSMS, as a sysadmin). Click an EMPTY line first (F5 runs only selected text).
     1. Run as is (@Commit = 0): DRY RUN, shows what exists and how much data it holds.
     2. Set @Commit = 1. If the database contains tables, also set @ConfirmDataLoss = 1. Run.
   ===================================================================================== */
SET NOCOUNT ON;
USE master;

DECLARE @Commit          bit = 0;   -- 0 = DRY RUN, 1 = remove
DECLARE @ConfirmDataLoss bit = 0;   -- must be 1 when ADStyleWeb contains tables

DECLARE @Db    sysname = N'ADStyleWeb';
DECLARE @Login sysname = N'adstyle_web_app';
DECLARE @Sigma sysname = N'AD_STYLES2026';
DECLARE @sql nvarchar(max), @tables int = 0, @rows bigint = 0;

IF IS_SRVROLEMEMBER('sysadmin') <> 1
BEGIN RAISERROR(N'STOP: run this script as a sysadmin.', 16, 1); RETURN; END;
IF @Db = @Sigma OR @Db IN (N'master', N'model', N'msdb', N'tempdb')
BEGIN RAISERROR(N'STOP: refusing to drop a protected database.', 16, 1); RETURN; END;

PRINT N'== What exists ==';
IF DB_ID(@Db) IS NULL PRINT N'Database [' + @Db + N']: not present.';
ELSE
BEGIN
  SET @sql = N'SELECT @t = COUNT(*) FROM ' + QUOTENAME(@Db) + N'.sys.tables WHERE is_ms_shipped = 0;
               SELECT @r = ISNULL(SUM(p.rows), 0) FROM ' + QUOTENAME(@Db) + N'.sys.partitions p
               JOIN ' + QUOTENAME(@Db) + N'.sys.tables t ON t.object_id = p.object_id WHERE p.index_id IN (0, 1) AND t.is_ms_shipped = 0;';
  EXEC sp_executesql @sql, N'@t int OUTPUT, @r bigint OUTPUT', @t = @tables OUTPUT, @r = @rows OUTPUT;
  PRINT N'Database [' + @Db + N']: present, ' + CAST(@tables AS nvarchar(20)) + N' table(s), ' + CAST(@rows AS nvarchar(30)) + N' row(s).';
END;
PRINT N'Login [' + @Login + N']: ' + CASE WHEN SUSER_ID(@Login) IS NULL THEN N'not present.' ELSE N'present.' END;

IF @Commit = 0
BEGIN PRINT N'DRY RUN only: nothing was removed. Set @Commit = 1 to remove.'; RETURN; END;
IF @tables > 0 AND @ConfirmDataLoss <> 1
BEGIN RAISERROR(N'STOP: [%s] contains %d table(s). Back it up, then set @ConfirmDataLoss = 1.', 16, 1, @Db, @tables); RETURN; END;

IF DB_ID(@Db) IS NOT NULL
BEGIN
  SET @sql = N'ALTER DATABASE ' + QUOTENAME(@Db) + N' SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ' + QUOTENAME(@Db) + N';';
  EXEC (@sql);
  PRINT N'Removed database [' + @Db + N'].';
END;
IF SUSER_ID(@Login) IS NOT NULL
BEGIN
  DECLARE @spid int;
  DECLARE s CURSOR LOCAL FAST_FORWARD FOR SELECT session_id FROM sys.dm_exec_sessions WHERE login_name = @Login;
  OPEN s; FETCH NEXT FROM s INTO @spid;
  WHILE @@FETCH_STATUS = 0 BEGIN SET @sql = N'KILL ' + CAST(@spid AS nvarchar(10)) + N';'; EXEC (@sql); FETCH NEXT FROM s INTO @spid; END;
  CLOSE s; DEALLOCATE s;
  SET @sql = N'DROP LOGIN ' + QUOTENAME(@Login) + N';';
  EXEC (@sql);
  PRINT N'Removed login [' + @Login + N'].';
END;
PRINT N'RESULT: undo complete. [' + @Sigma + N'] was not touched.';
