/* =====================================================================================
   000-create-adstyleweb.sql  :  create the WEBSITE database and its application login
   -------------------------------------------------------------------------------------
   Creates:
     - database  [ADStyleWeb]        (website/admin product data; NOT the billing database)
     - login     [adstyle_web_app]   (used by the admin backend for ADStyleWeb only)
     - user      [adstyle_web_app] in ADStyleWeb with: db_ddladmin (run migrations),
                 db_datareader, db_datawriter, db_backupoperator (backups before each phase)

   Never touches the Sigma billing database [AD_STYLES2026]: no user, no permission, no change.
   The script ends by PROVING the new login cannot open AD_STYLES2026.

   HOW TO RUN (SSMS, as a sysadmin, e.g. FOOTWEAR\intel)
     1. Open this file. Click on an EMPTY line first: F5 runs only the selected text otherwise.
     2. First run as is (@Commit = 0): a DRY RUN that only checks and prints the plan.
     3. Generate a strong password (16+ characters, letters, digits, symbols), e.g. in PowerShell:
          -join ((48..57)+(65..90)+(97..122)+(35..38) | Get-Random -Count 24 | % {[char]$_})
        Paste it in place of <<PASTE_NEW_APP_PASSWORD>> below and set @Commit = 1. Run (F5).
     4. Put the same password in server/.env as WEB_SQL_PASSWORD (never anywhere else).
     5. Close this file WITHOUT SAVING (so the password never lands in the project or in Git).
   Undo: 000-undo-create-adstyleweb.sql
   ===================================================================================== */
SET NOCOUNT ON;
USE master;

DECLARE @Commit   bit           = 0;                               -- 0 = DRY RUN (checks only), 1 = create
DECLARE @Password nvarchar(128) = N'<<PASTE_NEW_APP_PASSWORD>>';   -- paste in SSMS only; never save

DECLARE @Db    sysname = N'ADStyleWeb';
DECLARE @Login sysname = N'adstyle_web_app';
DECLARE @Sigma sysname = N'AD_STYLES2026';   -- referenced ONLY to prove there is no access
DECLARE @sql nvarchar(max), @createdDb bit = 0, @createdLogin bit = 0;

PRINT N'== Pre-flight ==';
PRINT N'Server: ' + @@SERVERNAME + N'   Version: ' + CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(32)) + N'   Run by: ' + SUSER_SNAME();
PRINT N'Default data folder: ' + ISNULL(CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(260)), N'(server default)');

IF IS_SRVROLEMEMBER('sysadmin') <> 1
BEGIN RAISERROR(N'STOP: run this script as a sysadmin (for example FOOTWEAR\intel).', 16, 1); RETURN; END;
IF @Db = @Sigma
BEGIN RAISERROR(N'STOP: the website database name must not be the Sigma database.', 16, 1); RETURN; END;
IF DB_ID(@Db) IS NOT NULL
BEGIN RAISERROR(N'STOP: database [%s] already exists. Nothing was changed (this script never overwrites).', 16, 1, @Db); RETURN; END;
IF SUSER_ID(@Login) IS NOT NULL
BEGIN RAISERROR(N'STOP: login [%s] already exists. Nothing was changed.', 16, 1, @Login); RETURN; END;
IF DB_ID(@Sigma) IS NULL PRINT N'Note: Sigma database [' + @Sigma + N'] not found on this server (only used for the no-access check).';
PRINT N'PASS  [' + @Db + N'] does not exist yet; login [' + @Login + N'] does not exist yet.';

IF @Commit = 0
BEGIN
  PRINT N'';
  PRINT N'DRY RUN only: nothing was created. Planned:';
  PRINT N'  CREATE DATABASE [' + @Db + N'] (recovery model SIMPLE)';
  PRINT N'  CREATE LOGIN [' + @Login + N'] (password policy ON, default database ' + @Db + N')';
  PRINT N'  in [' + @Db + N']: CREATE USER + roles db_ddladmin, db_datareader, db_datawriter, db_backupoperator';
  PRINT N'  no user, role or permission in [' + @Sigma + N']';
  PRINT N'To create: paste the password, set @Commit = 1, run again.';
  RETURN;
END;

IF @Password = N'<<PASTE_NEW_APP_PASSWORD>>' OR LEN(@Password) < 16
BEGIN RAISERROR(N'STOP: paste a strong password (16+ characters) in @Password first.', 16, 1); RETURN; END;

BEGIN TRY
  PRINT N'== Creating ==';
  -- CREATE DATABASE cannot run inside a transaction; on any error below, the CATCH block removes
  -- exactly what this run created, so a failed run leaves nothing behind.
  SET @sql = N'CREATE DATABASE ' + QUOTENAME(@Db) + N';';
  EXEC (@sql);
  SET @createdDb = 1;
  SET @sql = N'ALTER DATABASE ' + QUOTENAME(@Db) + N' SET RECOVERY SIMPLE;';
  EXEC (@sql);
  PRINT N'Created database [' + @Db + N'].';

  SET @sql = N'CREATE LOGIN ' + QUOTENAME(@Login) + N' WITH PASSWORD = ' + QUOTENAME(@Password, '''')
           + N', DEFAULT_DATABASE = ' + QUOTENAME(@Db) + N', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;';
  EXEC (@sql);
  SET @createdLogin = 1;
  PRINT N'Created login [' + @Login + N'].';

  SET @sql = N'USE ' + QUOTENAME(@Db) + N';
    CREATE USER ' + QUOTENAME(@Login) + N' FOR LOGIN ' + QUOTENAME(@Login) + N' WITH DEFAULT_SCHEMA = dbo;
    ALTER ROLE db_ddladmin       ADD MEMBER ' + QUOTENAME(@Login) + N';
    ALTER ROLE db_datareader     ADD MEMBER ' + QUOTENAME(@Login) + N';
    ALTER ROLE db_datawriter     ADD MEMBER ' + QUOTENAME(@Login) + N';
    ALTER ROLE db_backupoperator ADD MEMBER ' + QUOTENAME(@Login) + N';';
  EXEC (@sql);
  PRINT N'Created user [' + @Login + N'] in [' + @Db + N'] with db_ddladmin, db_datareader, db_datawriter, db_backupoperator.';
END TRY
BEGIN CATCH
  DECLARE @err nvarchar(4000) = ERROR_MESSAGE();
  PRINT N'ERROR: ' + @err;
  IF @createdLogin = 1 BEGIN SET @sql = N'DROP LOGIN ' + QUOTENAME(@Login) + N';'; EXEC (@sql); PRINT N'Rolled back: login removed.'; END;
  IF @createdDb = 1 BEGIN SET @sql = N'DROP DATABASE ' + QUOTENAME(@Db) + N';'; EXEC (@sql); PRINT N'Rolled back: database removed.'; END;
  RAISERROR(N'FAILED and rolled back. Nothing was left behind. Error: %s', 16, 1, @err);
  RETURN;
END CATCH;

/* ----- Verification: run AS the new login (impersonation; no password needed) ----- */
PRINT N'';
PRINT N'== Verification ==';
DECLARE @r TABLE ([check] nvarchar(200), expected nvarchar(40), actual nvarchar(40));
DECLARE @canWeb int, @canSigma int, @sysadmin int, @serverRoles int;
EXECUTE AS LOGIN = 'adstyle_web_app';
  SET @canWeb   = HAS_DBACCESS(N'ADStyleWeb');
  SET @canSigma = HAS_DBACCESS(N'AD_STYLES2026');
  SET @sysadmin = IS_SRVROLEMEMBER('sysadmin');
REVERT;
SELECT @serverRoles = COUNT(*) FROM sys.server_role_members m JOIN sys.server_principals p ON p.principal_id = m.member_principal_id WHERE p.name = @Login;
INSERT @r VALUES (N'Login can open ADStyleWeb',                       N'1', CAST(@canWeb AS nvarchar(10)));
INSERT @r VALUES (N'Login can NOT open AD_STYLES2026 (Sigma)',        N'0', CAST(ISNULL(@canSigma, 0) AS nvarchar(10)));
INSERT @r VALUES (N'Login is not sysadmin',                           N'0', CAST(@sysadmin AS nvarchar(10)));
INSERT @r VALUES (N'Login is in no server role',                      N'0', CAST(@serverRoles AS nvarchar(10)));
SET @sql = N'SELECT @n = COUNT(*) FROM ' + QUOTENAME(@Db) + N'.sys.database_role_members rm
  JOIN ' + QUOTENAME(@Db) + N'.sys.database_principals r ON r.principal_id = rm.role_principal_id
  JOIN ' + QUOTENAME(@Db) + N'.sys.database_principals u ON u.principal_id = rm.member_principal_id
  WHERE u.name = @login AND r.name IN (N''db_ddladmin'', N''db_datareader'', N''db_datawriter'', N''db_backupoperator'')';
DECLARE @roles int;
EXEC sp_executesql @sql, N'@n int OUTPUT, @login sysname', @n = @roles OUTPUT, @login = @Login;
INSERT @r VALUES (N'ADStyleWeb roles granted (4 expected)',           N'4', CAST(@roles AS nvarchar(10)));
SELECT CASE WHEN expected = actual THEN N'PASS' ELSE N'FAIL' END AS result, [check], expected, actual FROM @r;
IF EXISTS (SELECT 1 FROM @r WHERE expected <> actual) PRINT N'RESULT: SOME CHECKS FAILED. Do not continue; send me the result grid.';
ELSE PRINT N'RESULT: ALL 5 CHECKS PASSED. Database and login are ready. Now close this file WITHOUT SAVING.';
