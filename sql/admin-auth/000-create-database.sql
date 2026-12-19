/*
 * Non-destructive bootstrap for the isolated admin-authentication database.
 * Review and take/verify the required SQL backup before running in production.
 */
IF DB_ID(N'AD_STYLE_ADMIN_AUTH') IS NULL
BEGIN
    CREATE DATABASE [AD_STYLE_ADMIN_AUTH];
END;
GO
