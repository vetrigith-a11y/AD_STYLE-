import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const schema = readFileSync(new URL("../sql/migrations/002-customer-commerce.sql", import.meta.url), "utf8");
const businessSchema = readFileSync(new URL("../sql/migrations/004-admin-business-data.sql", import.meta.url), "utf8");

describe("customer commerce SQL schema safety", () => {
  it("requires the exact isolated database before any DDL", () => {
    const guard = schema.indexOf("DB_NAME()) <> CONVERT(varbinary(256), N'AD_STYLE_COMMERCE_TEST')");
    const firstTable = schema.indexOf("CREATE TABLE");
    assert.notEqual(guard, -1);
    assert.ok(firstTable > guard);
    assert.ok(guard < schema.indexOf("RETURN;"));
    assert.doesNotMatch(schema, /^\s*USE\s+/im);
  });

  it("tracks schema version and refuses partial or drifted reruns", () => {
    assert.match(schema, /Version = 2 AND Description = N'Customer commerce, coupon and website inventory schema'/);
    assert.match(schema, /Commerce objects exist without schema version 2/);
    assert.match(schema, /will not repair drift/);
    assert.match(schema, /INSERT dbo\.SchemaVersion \(Version, Description\)\s+VALUES \(2,/);
  });

  it("declares commerce, coupon, inventory and audit tables", () => {
    for (const name of [
      "CustomerCarts", "CustomerBusinessProfiles", "CartItems", "Coupons", "CouponRedemptions",
      "ProductVariantInventory", "InventoryAdjustments", "StockMovements", "Orders", "OrderItems",
      "PaymentTransactions", "PaymentWebhookEvents", "CheckoutLocks", "OrderReservations", "OrderNumberSequence",
    ]) {
      assert.match(schema, new RegExp(`CREATE TABLE dbo\\.${name}\\b`));
    }
  });

  it("ties commerce rows to the existing SQL catalogue without storing Sigma stock", () => {
    assert.match(schema, /REFERENCES dbo\.Products \(ProductId\)/);
    assert.match(schema, /REFERENCES dbo\.ProductColours \(ColourId, ProductId\)/);
    assert.match(schema, /REFERENCES dbo\.ProductSizes \(ProductId, Size\)/);
    assert.match(schema, /UX_Products_SigmaProductId/);
    assert.doesNotMatch(schema, /\b(?:SigmaStock|CurrentSigmaStock|StockFromSigma)\b/i);
    assert.doesNotMatch(schema, /\b(?:CREATE|ALTER|DROP)\s+DATABASE\b/i);
    assert.doesNotMatch(schema, /^\s*DROP\s+(?:TABLE|DATABASE)\b/im);
  });

  it("includes transactional idempotency and inventory invariants", () => {
    assert.match(schema, /SET XACT_ABORT ON/);
    assert.match(schema, /BEGIN TRANSACTION/);
    assert.match(schema, /IF XACT_STATE\(\) <> 0 ROLLBACK TRANSACTION/);
    assert.match(schema, /UQ_PaymentTransactions_Idempotency/);
    assert.match(schema, /PK_PaymentWebhookEvents PRIMARY KEY \(Provider, EventId\)/);
    assert.match(schema, /ProcessingState nvarchar\(24\) NOT NULL/);
    assert.match(schema, /PayloadHashState varchar\(16\) NOT NULL/);
    assert.match(schema, /ProcessingState = N'legacy_unverified' AND PayloadHashState = 'legacy_missing'/);
    assert.match(schema, /PayloadSha256 IS NULL/);
    assert.match(schema, /UX_StockMovements_Idempotency/);
    assert.match(schema, /UX_PaymentTransactions_ProviderOrder/);
    assert.doesNotMatch(schema, /UX_Orders_ProviderOrder/);
    assert.match(schema, /CK_ProductVariantInventory_OnHand CHECK \(OnHandQty >= 0\)/);
    assert.match(schema, /CK_CustomerOrders_Money/);
  });

  it("matches the existing API limits for variant SKUs and payment transaction IDs", () => {
    assert.match(businessSchema, /ALTER TABLE dbo\.ProductVariantInventory ADD VariantSku nvarchar\(60\)/);
    assert.match(businessSchema, /ALTER TABLE dbo\.OrderItems ALTER COLUMN Sku nvarchar\(60\) NOT NULL/);
    assert.match(businessSchema, /ALTER TABLE dbo\.StockMovements ALTER COLUMN VariantSku nvarchar\(60\) NOT NULL/);
    assert.match(businessSchema, /ALTER TABLE dbo\.PaymentTransactions ALTER COLUMN ProviderPaymentId nvarchar\(120\) NULL/);
    assert.match(businessSchema, /COL_LENGTH\(N'dbo\.OrderItems', N'Sku'\), -1\) <> 120/);
    assert.match(businessSchema, /COL_LENGTH\(N'dbo\.PaymentTransactions', N'ProviderPaymentId'\), -1\) <> 240/);
  });

  it("keeps schema version 4 additive and refuses placeholder or drifted targets", () => {
    assert.match(businessSchema, /REPLACE_WITH_APPROVED_DISPOSABLE_DATABASE/);
    assert.match(businessSchema, /commerce schema version 3 is required/);
    assert.match(businessSchema, /Business data schema version 4 is inconsistent/);
    assert.match(businessSchema, /Business data objects exist without schema version 4/);
    assert.match(businessSchema, /INSERT dbo\.SchemaVersion \(Version, Description\)\s+VALUES \(4,/);
    assert.doesNotMatch(businessSchema, /\b(?:CREATE|ALTER|DROP)\s+DATABASE\b/i);
    assert.doesNotMatch(businessSchema, /N'AD_STYLE_COMMERCE_TEST'/);
  });
});
