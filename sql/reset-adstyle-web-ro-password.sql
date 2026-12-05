/* =====================================================================================
   Set the password of the AD STYLE read-only login [adstyle_web_ro] to the value in
   server/.env (SQL_PASSWORD). Run manually in SSMS as a sysadmin (e.g. FOOTWEAR\intel).

   Changes ONLY this login's password (and clears a lockout if there is one).
   No permissions, users, roles, tables, procedures or data are touched.
   The password is never printed. Close this tab WITHOUT saving afterwards.
   ===================================================================================== */
SET NOCOUNT ON;
USE [master];

DECLARE @Password nvarchar(128) = N'<<PASTE_PASSWORD_FROM_ENV>>';
DECLARE @stmt nvarchar(max);

BEGIN TRY
    IF @Password IS NULL OR @Password LIKE N'<<%' OR LEN(@Password) < 16
        THROW 50001, N'STOP: paste the password from server/.env into @Password first. Nothing was changed.', 1;

    IF NOT EXISTS (SELECT 1 FROM sys.sql_logins WHERE name = N'adstyle_web_ro')
        THROW 50002, N'STOP: SQL login adstyle_web_ro does not exist. Run sql/create-adstyle-web-ro.sql instead. Nothing was changed.', 1;

    -- Password only (+ UNLOCK, which only clears a lockout). Quotes are escaped; nothing is printed.
    SET @stmt = N'ALTER LOGIN [adstyle_web_ro] WITH PASSWORD = N''' + REPLACE(@Password, N'''', N'''''') + N''''
              + CASE WHEN CAST(LOGINPROPERTY(N'adstyle_web_ro', 'IsLocked') AS int) = 1 THEN N' UNLOCK' ELSE N'' END + N';';
    EXEC sys.sp_executesql @stmt;
    SET @stmt = NULL;

    SELECT N'PASSWORD UPDATED for adstyle_web_ro' AS result,
           CAST(LOGINPROPERTY(N'adstyle_web_ro', 'PasswordLastSetTime') AS datetime) AS password_last_set,
           CAST(LOGINPROPERTY(N'adstyle_web_ro', 'IsLocked') AS int) AS is_locked,
           l.is_disabled
    FROM sys.sql_logins l WHERE l.name = N'adstyle_web_ro';
END TRY
BEGIN CATCH
    SET @Password = NULL;
    SET @stmt = NULL;
    THROW;   -- the error text never contains the password
END CATCH;

SET @Password = NULL;
