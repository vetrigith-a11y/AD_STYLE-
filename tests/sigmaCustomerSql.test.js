import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  sigmaCustomer360Enabled,
  sigmaCustomerSqlConfigured,
  sigmaCustomerSqlConnectionConfig,
} from "../server/src/config/sigmaCustomerSql.js";
import {
  APPROVED_FINANCE_COLUMNS,
  assertApprovedFinanceQuery,
} from "../server/src/services/sigmaCustomerSql.js";
import {
  HIGH_FREQUENCY_BILL_LIMIT,
  SIGMA_CUSTOMER_BILLS_SQL,
  classifySigmaCustomerBills,
  clearSigmaCustomerCache,
  discountPercentFor,
  findUnambiguousPhonesByBillSearch,
  getAdminCustomerForBill,
  getSigmaCustomerDirectorySummary,
  getSigmaCustomerProfile,
  getUnambiguousBillsForPhones,
  isBillLoyaltyEligible,
  searchSigmaCustomerProfiles,
  summarizeUnambiguousBillsForPhones,
} from "../server/src/services/sigmaCustomerDirectory.js";
import { sqlHealthBreakers } from "../server/src/services/sqlHealthBreaker.js";

describe("sigmaCustomerSql config & fail-closed guards", () => {
  it("defaults SIGMA_CUSTOMER_360_ENABLED to false", () => {
    assert.equal(sigmaCustomer360Enabled({}), false);
    assert.equal(sigmaCustomer360Enabled({ SIGMA_CUSTOMER_360_ENABLED: "NO" }), false);
    assert.equal(sigmaCustomer360Enabled({ SIGMA_CUSTOMER_360_ENABLED: "YES" }), true);
  });

  it("refuses any database other than AD_STYLES2026 or any login other than adstyle_customer_ro", () => {
    const base = {
      SIGMA_CUSTOMER_SQL_SERVER: "192.0.2.10",
      SIGMA_CUSTOMER_SQL_PORT: "1433",
      SIGMA_CUSTOMER_SQL_DATABASE: "AD_STYLES2026",
      SIGMA_CUSTOMER_SQL_USER: "adstyle_customer_ro",
      SIGMA_CUSTOMER_SQL_PASSWORD: "placeholder-not-a-real-password",
    };
    assert.equal(sigmaCustomerSqlConfigured(base), true);
    assert.equal(sigmaCustomerSqlConfigured({ ...base, SIGMA_CUSTOMER_SQL_DATABASE: "AD_STYLE_WEBSITE" }), false);
    assert.equal(sigmaCustomerSqlConfigured({ ...base, SIGMA_CUSTOMER_SQL_DATABASE: "AD_STYLE_COMMERCE_TEST" }), false);
    assert.equal(sigmaCustomerSqlConfigured({ ...base, SIGMA_CUSTOMER_SQL_USER: "adstyle_web_ro" }), false);
    assert.equal(sigmaCustomerSqlConfigured({ ...base, SIGMA_CUSTOMER_SQL_USER: "sa" }), false);
    assert.equal(sigmaCustomerSqlConfigured({ ...base, SIGMA_CUSTOMER_SQL_INSTANCE: "SQLEXPRESS" }), false);

    assert.throws(() => sigmaCustomerSqlConnectionConfig({ ...base, SIGMA_CUSTOMER_SQL_DATABASE: "AD_SS" }), /AD_STYLES2026/);
    assert.throws(() => sigmaCustomerSqlConnectionConfig({ ...base, SIGMA_CUSTOMER_SQL_USER: "adstyle_web_ro" }), /adstyle_customer_ro/);
  });

  it("enforces the exact 26-column allowlist on dbo.Trans_Inventory_Finance", () => {
    assert.equal(APPROVED_FINANCE_COLUMNS.length, 26);
    assert.doesNotThrow(() => assertApprovedFinanceQuery(SIGMA_CUSTOMER_BILLS_SQL));

    const rejected = [
      "SELECT * FROM dbo.Trans_Inventory_Finance",
      "SELECT Remarks3 FROM dbo.Trans_Inventory_Finance",
      "SELECT Remarks20 FROM dbo.Trans_Inventory_Finance",
      "SELECT Account FROM dbo.Trans_Inventory_Finance",
      "SELECT Name FROM dbo.Master_Accounts",
      "SELECT ProductName FROM dbo.Trans_Inventory_SOM",
      "SELECT OtherInfo4 FROM dbo.Trans_Inventory_Finance",
      "SELECT CostRate FROM dbo.Trans_Inventory_Finance",
      "UPDATE dbo.Trans_Inventory_Finance SET Remarks1 = N'x'",
      "SELECT VNo FROM dbo.Trans_Inventory_Finance; DROP TABLE dbo.Trans_Inventory_Finance",
    ];
    for (const badSql of rejected) {
      assert.throws(() => assertApprovedFinanceQuery(badSql), `Should reject: ${badSql}`);
    }
  });
});

describe("sigmaCustomerDirectory conservative classification & PII masking", () => {
  const sampleRows = [
    // Unambiguous repeat customer (2 bills, same name ignoring case/spaces)
    { ID: 1, VNo: "SIB-965", Date: new Date("2026-12-30T00:00:00Z"), SaveDate: new Date("2026-12-30T22:21:00Z"), BillType: "Cash Bill", NetAmount: 4417, DiscountAmount1: 150, DiscountAmount2: 0, PointsDiscount: 50, NetInvoiceAmount: 4217, InvoiceAmount: 4217, Cash: 2217, GPay: 2000, Remarks1: "Customer Alpha", Remarks2: "+91 98401 11111" },
    { ID: 2, VNo: "SIB-960", Date: new Date("2026-12-28T00:00:00Z"), SaveDate: new Date("2026-12-28T18:00:00Z"), BillType: "Cash Bill", NetAmount: 1000, DiscountAmount1: 0, DiscountAmount2: 0, PointsDiscount: 0, NetInvoiceAmount: 1000, InvoiceAmount: 1000, GPay: 1000, Remarks1: "  customer alpha ", Remarks2: "098401-11111" },
    // Shared/ambiguous phone (2 distinct names -> NEVER auto-linked!)
    { ID: 3, VNo: "SIB-950", Date: new Date("2026-12-27T00:00:00Z"), BillType: "Cash Bill", NetAmount: 500, NetInvoiceAmount: 500, InvoiceAmount: 500, Cash: 500, Remarks1: "Person One", Remarks2: "9840122222" },
    { ID: 4, VNo: "SIB-951", Date: new Date("2026-12-27T00:00:00Z"), BillType: "Cash Bill", NetAmount: 700, NetInvoiceAmount: 700, InvoiceAmount: 700, Cash: 700, Remarks1: "Person Two", Remarks2: "9840122222" },
    // Walk-in: blank, dummy, invalid
    { ID: 5, VNo: "SIB-940", Date: new Date("2026-12-26T00:00:00Z"), BillType: "Cash Bill", NetAmount: 300, NetInvoiceAmount: 300, InvoiceAmount: 300, Cash: 300, Remarks1: "", Remarks2: "" },
    { ID: 6, VNo: "SIB-941", Date: new Date("2026-12-26T00:00:00Z"), BillType: "Cash Bill", NetAmount: 400, NetInvoiceAmount: 400, InvoiceAmount: 400, Cash: 400, Remarks1: "Walkin", Remarks2: "1234567890" },
    { ID: 7, VNo: "SIB-942", Date: new Date("2026-12-26T00:00:00Z"), BillType: "Cash Bill", NetAmount: 250, NetInvoiceAmount: 250, InvoiceAmount: 250, Cash: 250, Remarks1: "BadNum", Remarks2: "98401" },
    // High-frequency phone (10 bills -> flagged highFrequencyReview=true)
    ...Array.from({ length: 10 }, (_, idx) => ({
      ID: 100 + idx,
      VNo: `SIDB-${100 + idx}`,
      Date: new Date("2026-12-20T00:00:00Z"),
      BillType: "Cash Bill",
      NetAmount: 200,
      NetInvoiceAmount: 200,
      InvoiceAmount: 200,
      Cash: 200,
      Remarks1: "Frequent Buyer",
      Remarks2: "9840155555",
    })),
  ];

  it("classifies auto_phone, ambiguous, high_frequency_review (>=10), and walk_in accurately without exposing raw PII", async () => {
    clearSigmaCustomerCache();
    const index = classifySigmaCustomerBills(sampleRows);
    assert.equal(HIGH_FREQUENCY_BILL_LIMIT, 10);
    assert.equal(index.totalBills, 17);
    assert.equal(index.uniqueValidPhones, 3);
    // Gap 1: 10-bill single-name phone MUST be excluded from auto_phone AND loyalty eligibility!
    assert.equal(index.autoPhonePhones, 1);
    assert.equal(index.autoPhoneBillsCount, 2);
    assert.equal(index.ambiguousPhonesCount, 1);
    assert.equal(index.ambiguousBillsCount, 2);
    assert.equal(index.highFrequencyExcludedPhonesCount, 1);
    assert.equal(index.highFrequencyExcludedBillsCount, 10);
    assert.equal(index.walkInBillsCount, 3);
    assert.equal(index.highFrequencyPhonesCount, 1);
    assert.equal(
      index.autoPhoneBillsCount + index.ambiguousBillsCount + index.highFrequencyExcludedBillsCount + index.walkInBillsCount,
      index.totalBills,
    );

    // Loyalty eligibility checks per classification
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIB-965")), true);
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIB-950")), false);
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIDB-100")), false);
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIB-940")), false);
    assert.equal(index.billsByNo.get("SIDB-100").matchStatus, "high_frequency_review");
    assert.equal(index.billsByNo.get("SIDB-100").customerLinked, false);

    const autoMatched = await getUnambiguousBillsForPhones(["+91-9840111111"], {
      query: async () => sampleRows,
      force: true,
    });
    assert.deepEqual(autoMatched.map((b) => b.billNo), ["SIB-965", "SIB-960"]);

    // Shared phone MUST NOT auto-link.
    const ambigMatched = await getUnambiguousBillsForPhones(["9840122222"], {
      query: async () => sampleRows,
    });
    assert.equal(ambigMatched.length, 0);

    // High-frequency (>=10 bills) single-name phone MUST NOT auto-link.
    const hfMatched = await getUnambiguousBillsForPhones(["9840155555"], {
      query: async () => sampleRows,
    });
    assert.equal(hfMatched.length, 0);

    // Summary helper deduplicates overlapping normalized formats.
    const sum = summarizeUnambiguousBillsForPhones(index, ["+91 98401 11111", "098401-11111", "9840155555"]);
    assert.equal(sum.billsCount, 2);
    assert.equal(sum.spent, 5217);
    assert.ok(sum.firstBillAt);
    assert.ok(sum.lastBillAt);

    // Summary must NEVER contain raw phone numbers or raw customer names.
    const summary = await getSigmaCustomerDirectorySummary({
      query: async () => sampleRows,
    });
    assert.equal(summary.autoPhone.uniquePhones, 1);
    assert.equal(summary.autoPhone.bills, 2);
    assert.equal(summary.highFrequencyExcluded.uniquePhones, 1);
    assert.equal(summary.highFrequencyExcluded.bills, 10);
    const serialized = JSON.stringify(summary);
    assert.doesNotMatch(serialized, /9840111111|9840122222|9840155555/);
    assert.doesNotMatch(serialized, /Customer Alpha|Person One|Person Two|Frequent Buyer/);
    assert.match(serialized, /98XXXXXX22/);
    assert.match(serialized, /98XXXXXX55/);
  });

  it("enforces the exact 9 vs 10 bill threshold and does not double-count ambiguous 10+ phones", () => {
    const boundaryRows = [
      // 9-bill single-name phone -> STILL auto_phone & loyaltyEligible
      ...Array.from({ length: 9 }, (_, i) => ({
        ID: 200 + i,
        VNo: `SIB-B${i + 1}`,
        Date: new Date("2026-12-10T00:00:00Z"),
        NetAmount: 100,
        NetInvoiceAmount: 100,
        InvoiceAmount: 100,
        Cash: 100,
        Remarks1: "Regular Buyer",
        Remarks2: "9840166666",
      })),
      // 10-bill phone with 2 distinct names -> ambiguous (NOT double-counted in highFrequencyExcluded)
      ...Array.from({ length: 10 }, (_, i) => ({
        ID: 300 + i,
        VNo: `SIB-M${i + 1}`,
        Date: new Date("2026-12-11T00:00:00Z"),
        NetAmount: 150,
        NetInvoiceAmount: 150,
        InvoiceAmount: 150,
        Cash: 150,
        Remarks1: i < 5 ? "Name A" : "Name B",
        Remarks2: "9840177777",
      })),
    ];
    const index = classifySigmaCustomerBills(boundaryRows);
    assert.equal(index.autoPhonePhones, 1);
    assert.equal(index.autoPhoneBillsCount, 9);
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIB-B1")), true);
    assert.equal(index.ambiguousPhonesCount, 1);
    assert.equal(index.ambiguousBillsCount, 10);
    assert.equal(index.highFrequencyExcludedPhonesCount, 0);
    assert.equal(index.highFrequencyExcludedBillsCount, 0);
    assert.equal(index.highFrequencyPhonesCount, 1);
    assert.equal(isBillLoyaltyEligible(index.billsByNo.get("SIB-M1")), false);
  });

  it("resolves offline bill-number search ONLY for auto_phone (<10 bills) records (Gap 3)", async () => {
    clearSigmaCustomerCache();
    const opts = { query: async () => sampleRows, force: true };
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("sib-965", opts), ["9840111111"]);
    // Ambiguous, high-frequency, walk-in, and too-short queries MUST NOT resolve to any phone.
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("SIB-950", { query: async () => sampleRows }), []);
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("SIDB-100", { query: async () => sampleRows }), []);
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("SIB-940", { query: async () => sampleRows }), []);
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("S", { query: async () => sampleRows }), []);
    assert.deepEqual(await findUnambiguousPhonesByBillSearch("", { query: async () => sampleRows }), []);
  });

  it("keeps sigmaCustomerSql circuit breaker independent of webSql, commerceSql, and sigmaSql", async () => {
    const b = sqlHealthBreakers;
    b.webSql.reset();
    b.commerceSql.reset();
    b.sigmaSql.reset();
    b.sigmaCustomerSql.reset();

    const connErr = Object.assign(new Error("timeout"), { name: "ConnectionError", code: "ETIMEOUT" });
    await assert.rejects(() => b.sigmaCustomerSql.run(async () => { throw connErr; }));
    await assert.rejects(() => b.sigmaCustomerSql.run(async () => { throw connErr; }));

    assert.equal(b.sigmaCustomerSql.snapshot().state, "OPEN");
    assert.equal(b.webSql.snapshot().state, "CLOSED");
    assert.equal(b.commerceSql.snapshot().state, "CLOSED");
    assert.equal(b.sigmaSql.snapshot().state, "CLOSED");
    b.sigmaCustomerSql.reset();
  });

  it("enriches admin bill lookups and paginated Customer 360 profiles without inventing missing fields", async () => {
    clearSigmaCustomerCache();
    const opts = { query: async () => sampleRows, force: true };

    assert.equal(discountPercentFor(4417, 200), 4.53);
    assert.equal(discountPercentFor(1000, 0), 0);
    assert.equal(discountPercentFor(0, 100), 0);

    // Regular repeat customer bill
    const reg = await getAdminCustomerForBill("SIB-965", opts);
    assert.equal(reg.name, "Customer Alpha");
    assert.equal(reg.phone, "9840111111");
    assert.equal(reg.customerType, "Regular Customer");
    assert.equal(reg.customerCode, null);
    assert.equal(reg.address, null);
    assert.deepEqual(reg.missingApprovedFields, ["customerCode", "address"]);
    assert.equal(reg.linked, true);
    assert.match(reg.profileKey, /^sc-[a-f0-9]{16}$/);

    // Genuine walk-in bill (no invented customer association!)
    const walkIn = await getAdminCustomerForBill("SIB-940", { query: async () => sampleRows });
    assert.equal(walkIn.name, "Walk-in Customer");
    assert.equal(walkIn.phone, "");
    assert.equal(walkIn.customerType, "Walk-in Customer");
    assert.equal(walkIn.linked, false);
    assert.equal(walkIn.profileKey, null);

    // Paginated search by name, mobile, and bill number
    const byName = await searchSigmaCustomerProfiles({ search: "alpha", page: 1, limit: 10 }, { query: async () => sampleRows });
    assert.equal(byName.total, 1);
    assert.equal(byName.items[0].totalBills, 2);
    assert.equal(byName.items[0].totalDiscounts, 200);

    const byBill = await searchSigmaCustomerProfiles({ search: "SIB-965", page: 1, limit: 10 }, { query: async () => sampleRows });
    assert.equal(byBill.total, 1);
    assert.equal(byBill.items[0].phone, "9840111111");

    const regularOnly = await searchSigmaCustomerProfiles({ filter: "regular", page: 1, limit: 1 }, { query: async () => sampleRows });
    assert.equal(regularOnly.total, 1);
    assert.equal(regularOnly.pages, 1);

    // Paginated profile detail with discount history
    const profile = await getSigmaCustomerProfile(reg.profileKey, { page: 1, limit: 1 }, { query: async () => sampleRows });
    assert.equal(profile.customer.name, "Customer Alpha");
    assert.equal(profile.customer.customerCode, null);
    assert.equal(profile.summary.totalBills, 2);
    assert.equal(profile.summary.totalSpent, 5217);
    assert.equal(profile.summary.totalDiscounts, 200);
    assert.equal(profile.bills.items.length, 1);
    assert.equal(profile.bills.pages, 2);
    assert.equal(profile.discountHistory.length, 1);
    assert.equal(profile.discountHistory[0].discountPercent, 4.53);

    // Invalid key fails closed cleanly
    assert.equal(await getSigmaCustomerProfile("not-valid", {}, { query: async () => sampleRows }), null);
  });
});
