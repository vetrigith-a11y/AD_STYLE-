/*
 * AD STYLE additive migration draft: rich Razorpay payment metadata.
 *
 * Non-destructive: adds a single nullable JSON column `PaymentDetailsJson` on
 * `dbo.PaymentTransactions` to persist sanitized provider payment metadata
 * (payment method, UPI VPA, bank, wallet, card network/last4, RRN/UTR, fee, tax).
 * Never stores raw card numbers, CVV, secrets, or credentials.
 *
 * Replace the database guard ONLY after separate owner approval for the target
 * commerce database. The application also works cleanly before this runs by
 * storing sanitized paymentDetails inside `dbo.Orders.StatusHistoryJson`.
 */
IF CONVERT(varbinary(256), DB_NAME()) <> CONVERT(varbinary(256), N'REPLACE_WITH_APPROVED_COMMERCE_DATABASE')
BEGIN
    RAISERROR(N'Refusing installation: replace the database guard only after target approval.', 16, 1);
    RETURN;
END;

SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.PaymentTransactions', N'U') IS NULL
BEGIN
    RAISERROR(N'Refusing installation: dbo.PaymentTransactions does not exist.', 16, 1);
    RETURN;
END;

IF COL_LENGTH(N'dbo.PaymentTransactions', N'PaymentDetailsJson') IS NULL
BEGIN
    BEGIN TRY
        BEGIN TRANSACTION;

        ALTER TABLE dbo.PaymentTransactions
            ADD PaymentDetailsJson nvarchar(max) NULL;

        EXEC sys.sp_executesql N'
            ALTER TABLE dbo.PaymentTransactions
                ADD CONSTRAINT CK_PaymentTransactions_DetailsJson
                CHECK (PaymentDetailsJson IS NULL OR ISJSON(PaymentDetailsJson) = 1);';

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
