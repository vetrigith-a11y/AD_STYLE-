/* =====================================================================================
   STEP 1 - READ-ONLY diagnostic for the AD STYLE login [adstyle_web_ro]
   Run manually in SSMS as a sysadmin (e.g. FOOTWEAR\intel), connected with
       Server name: 100.99.201.49,51535      (comma, not colon)   Network protocol: TCP/IP
   so that this connection reaches the same SQL Server instance the website uses.

   Needs NO password. Changes NOTHING: only SELECTs on catalog views / DMVs and
   xp_readerrorlog (reads the SQL Server error log). No ALTER, GRANT, DENY, CREATE or DROP.

   Result grids:
     1. Instance: server name, version, edition, TCP port of THIS connection, all listening TCP
        ports, Windows-only authentication flag
     2. Login: exists, type, enabled/disabled, locked, password policy and expiration flags,
        must-change/expired, password last-set time, bad-password count, default database
     3. Database user in AD_STYLES2026: exists and mapped to the login (SID match)
     4. Recent failed logins for adstyle_web_ro: time, Error 18456 State, meaning, reason text
   ===================================================================================== */
SET NOCOUNT ON;
USE [master];

/* ---------- 1. Which SQL Server instance is this connection on? ---------- */
SELECT @@SERVERNAME                                            AS server_name,
       CAST(SERVERPROPERTY('InstanceName') AS nvarchar(128))   AS instance_name,      -- NULL = default instance
       CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(30))  AS version,            -- website's server: 17.0.1155.x
       CAST(SERVERPROPERTY('Edition') AS nvarchar(100))        AS edition,
       (SELECT c.local_tcp_port FROM sys.dm_exec_connections c WHERE c.session_id = @@SPID) AS this_connection_port,  -- must be 51535
       (SELECT c.net_transport  FROM sys.dm_exec_connections c WHERE c.session_id = @@SPID) AS this_connection_transport, -- must be TCP
       STUFF((SELECT N', ' + CAST(l.port AS nvarchar(10)) FROM sys.dm_tcp_listener_states l
              WHERE l.type_desc = N'TSQL' AND l.state_desc = N'ONLINE' GROUP BY l.port ORDER BY l.port
              FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'') AS listening_tcp_ports,
       CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int) AS windows_only;       -- must be 0 for SQL logins

/* ---------- 2. Login state (no password involved) ---------- */
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'adstyle_web_ro')
    SELECT N'Login adstyle_web_ro does NOT exist on this instance.' AS login_status;
ELSE
    SELECT p.name,
           N'exists'                                                     AS login_status,
           p.type_desc                                                   AS login_type,        -- must be SQL_LOGIN
           p.is_disabled,                                                                       -- must be 0
           CAST(LOGINPROPERTY(p.name, 'IsLocked') AS int)                AS is_locked,         -- must be 0
           l.is_policy_checked,
           l.is_expiration_checked,
           CAST(LOGINPROPERTY(p.name, 'IsMustChange') AS int)            AS must_change_password,
           CAST(LOGINPROPERTY(p.name, 'IsExpired') AS int)               AS is_expired,
           CAST(LOGINPROPERTY(p.name, 'PasswordLastSetTime') AS datetime) AS password_last_set,
           CAST(LOGINPROPERTY(p.name, 'BadPasswordCount') AS int)        AS bad_password_count,
           CAST(LOGINPROPERTY(p.name, 'LockoutTime') AS datetime)        AS lockout_time,
           p.default_database_name,
           CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int)       AS windows_only
    FROM sys.server_principals p
    LEFT JOIN sys.sql_logins l ON l.principal_id = p.principal_id
    WHERE p.name = N'adstyle_web_ro';

/* ---------- 3. Database user in AD_STYLES2026 and its mapping to the login ---------- */
IF DB_ID(N'AD_STYLES2026') IS NULL
    SELECT N'Database AD_STYLES2026 does NOT exist on this instance.' AS database_status;
ELSE
    SELECT N'AD_STYLES2026' AS [database],
           CASE WHEN u.principal_id IS NULL THEN N'user adstyle_web_ro does NOT exist'
                WHEN u.sid = SUSER_SID(N'adstyle_web_ro') THEN N'user exists, mapped to login adstyle_web_ro'
                ELSE N'user exists but is NOT mapped to this login (orphaned / different SID)' END AS user_status,
           u.type_desc            AS user_type,
           u.default_schema_name
    FROM (SELECT 1 AS x) d
    LEFT JOIN [AD_STYLES2026].sys.database_principals u ON u.name = N'adstyle_web_ro';

/* ---------- 4. Recent failed logins for adstyle_web_ro (current + previous error log) ---------- */
DECLARE @log TABLE (LogDate datetime, ProcessInfo nvarchar(100), [Text] nvarchar(max));
DECLARE @i int = 0;
WHILE @i <= 1
BEGIN
    BEGIN TRY
        INSERT @log (LogDate, ProcessInfo, [Text]) EXEC sys.xp_readerrorlog @i, 1, N'18456';
        INSERT @log (LogDate, ProcessInfo, [Text]) EXEC sys.xp_readerrorlog @i, 1, N'adstyle_web_ro';
    END TRY
    BEGIN CATCH
        -- the previous log file may not exist; ignore
    END CATCH;
    SET @i += 1;
END;

-- A failed login writes two lines at the same moment:
--   "Error: 18456, Severity: 14, State: N."  and  "Login failed for user '...'. Reason: ... [CLIENT: ip]"
WITH errs AS (
    SELECT DISTINCT LogDate, ProcessInfo,
           TRY_CAST(SUBSTRING([Text], CHARINDEX(N'State:', [Text]) + 6,
                    CHARINDEX(N'.', [Text] + N'.', CHARINDEX(N'State:', [Text]) + 6) - CHARINDEX(N'State:', [Text]) - 6) AS int) AS state
    FROM @log WHERE [Text] LIKE N'Error: 18456%'
),
fails AS (
    SELECT DISTINCT LogDate, ProcessInfo, [Text] FROM @log WHERE [Text] LIKE N'%Login failed for user ''adstyle_web_ro''%'
)
SELECT TOP (20)
       f.LogDate,
       e.state                                   AS error_18456_state,
       CASE e.state
            WHEN 5  THEN N'Login does not exist on this instance'
            WHEN 6  THEN N'Windows login name used with SQL authentication'
            WHEN 7  THEN N'Login disabled (and password mismatch)'
            WHEN 8  THEN N'Password did not match'
            WHEN 9  THEN N'Invalid password'
            WHEN 18 THEN N'Password must be changed'
            WHEN 38 THEN N'Default database could not be opened'
            WHEN 40 THEN N'Default database could not be opened'
            WHEN 58 THEN N'SQL login used but instance is Windows-authentication only'
            ELSE N'See reason text'
       END                                       AS state_meaning,
       f.[Text]                                  AS reason_text      -- client IP and reason; never a password
FROM fails f
LEFT JOIN errs e ON e.ProcessInfo = f.ProcessInfo AND ABS(DATEDIFF(SECOND, e.LogDate, f.LogDate)) <= 1
ORDER BY f.LogDate DESC;

IF NOT EXISTS (SELECT 1 FROM @log WHERE [Text] LIKE N'%Login failed for user ''adstyle_web_ro''%')
    SELECT N'No failed logins for adstyle_web_ro in the current or previous error log of THIS instance.' AS failed_logins
         , N'If the website got "Login failed", its attempts went to a DIFFERENT instance.' AS hint;
