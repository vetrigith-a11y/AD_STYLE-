import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { assertReadOnlySql } from "../server/src/services/sqlServer.js";
import {
  OFFLINE_REVENUE_FIELD,
  STORE_TIMEZONE,
  addDays,
  isValidYmd,
  localTodayKey,
  offlineBetween,
  offlineOverviewRanges,
  offlineRecentBills,
  offlineSalesDaily,
  offlineSalesSummary,
  offlineSeries,
  offlineTopProducts,
  zonedMidnight,
} from "../server/src/services/sigmaOfflineSales.js";

const FORBIDDEN_COLUMN_RE = /\b(Remarks\d*|OtherInfo[345]|CostRate|Profit|Account|CustomerName|Phone|Mobile|Email)\b/i;

function createSpyQuery(responder) {
  const calls = [];
  const query = async (text, params = {}) => {
    // Every emitted query MUST pass Sigma's SELECT-only guard.
    assertReadOnlySql(text);
    assert.doesNotMatch(text, FORBIDDEN_COLUMN_RE, `Query must not expose PII or cost columns:\n${text}`);
    assert.doesNotMatch(text, /WHERE[\s\S]*Authendication/i, `Query must not filter on Authendication:\n${text}`);
    calls.push({ text, params });
    return responder(text, params, calls.length - 1);
  };
  return { query, calls };
}

describe("Sigma offline historical sales service", () => {
  it("uses NetInvoiceAmount as the revenue field and Asia/Kolkata timezone by default", () => {
    assert.equal(OFFLINE_REVENUE_FIELD, "NetInvoiceAmount");
    assert.equal(STORE_TIMEZONE, "Asia/Kolkata");
  });

  it("validates calendar dates and computes Asia/Kolkata midnight accurately", () => {
    assert.equal(isValidYmd("2026-11-30"), true);
    assert.equal(isValidYmd("2026-02-31"), false);
    assert.equal(isValidYmd("2026-13-01"), false);
    assert.equal(isValidYmd("not-a-date"), false);
    assert.equal(addDays("2026-11-30", 1), "2026-12-01");
    assert.equal(addDays("2026-12-01", -1), "2026-11-30");
    // 2026-11-01 00:00:00 IST == 2026-10-31 18:30:00 UTC
    assert.equal(zonedMidnight("2026-11-01", "Asia/Kolkata").toISOString(), "2026-10-31T18:30:00.000Z");
    assert.equal(localTodayKey(new Date("2026-11-30T18:30:00.000Z"), "Asia/Kolkata"), "2026-12-01");
    assert.equal(localTodayKey(new Date("2026-11-30T18:29:59.000Z"), "Asia/Kolkata"), "2026-11-30");
  });

  it("reconciles verified historical totals without double-subtracting returns", async () => {
    // Verified reference figures supplied for 2026-05-22..2026-12-22 (1,299 bills).
    const { query, calls } = createSpyQuery((text) => {
      if (text.includes("Trans_Inventory_Finance")) {
        return [{
          bills: 1299,
          gross: 1518117.49,
          returns: -27407.92,
          billsWithReturns: 28,
          netInvoiced: 1490709.57,
          invoiceAmount: 1490705.00,
          cash: 480000.00,
          card: 220000.00,
          gpay: 790705.00,
          paytm: 0,
          phonepay: 0,
        }];
      }
      return [{ unitsSold: 3100, unitsReturned: 38 }];
    });

    const summary = await offlineSalesSummary("2026-05-22", "2026-12-22", { query });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].params.from.value, "2026-05-22");
    assert.equal(calls[0].params.toExclusive.value, "2026-12-23");
    assert.match(calls[0].text, /SUM\(CAST\(NetInvoiceAmount AS decimal\(19,2\)\)\) AS netInvoiced/);
    assert.doesNotMatch(calls[0].text, /NetInvoiceAmount\s*-\s*ReturnNetAmount|NetInvoiceAmount\s*\+\s*ReturnNetAmount/i);

    assert.equal(summary.revenueField, "NetInvoiceAmount");
    assert.equal(summary.bills, 1299);
    assert.equal(summary.netInvoiced, 1490709.57);
    assert.equal(summary.invoiceAmount, 1490705);
    assert.equal(summary.roundingDelta, 4.57);
    assert.equal(summary.returns, -27407.92);
    assert.equal(summary.unitsSold, 3100);
    assert.equal(summary.unitsReturned, 38);
    assert.equal(summary.netUnits, 3062);
    assert.ok(summary.unverified.some((note) => /NetInvoiceAmount/.test(note)));
    assert.ok(summary.unverified.some((note) => /Authendication/.test(note)));
  });

  it("uses Finance NetInvoiceAmount instead of SOM NetAmount (SI-1 reconciliation example)", async () => {
    const { query, calls } = createSpyQuery(() => [{
      day: new Date("2026-05-22T00:00:00.000Z"),
      bills: 1,
      netInvoiced: 951.30,
      invoiceAmount: 951.00,
      returns: 0,
    }]);

    const days = await offlineSalesDaily("2026-05-22", "2026-05-22", { query });
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /FROM dbo\.Trans_Inventory_Finance/);
    assert.doesNotMatch(calls[0].text, /Trans_Inventory_SOM/);
    assert.deepEqual(days, [{
      day: "2026-05-22",
      bills: 1,
      netInvoiced: 951.3,
      invoiceAmount: 951,
      returns: 0,
    }]);
  });

  it("computes half-open IST overview windows with exact November 1–30 boundaries", async () => {
    const { query, calls } = createSpyQuery(() => [
      { BucketKey: "today", bills: 3, net: 4200.5 },
      { BucketKey: "this", bills: 85, net: 98500.25 },
      { BucketKey: "last", bills: 190, net: 215400.75 },
      { BucketKey: "prev", bills: 175, net: 199000.0 },
    ]);

    const result = await offlineOverviewRanges([
      { key: "today", from: "2026-12-22", to: "2026-12-23" },
      { key: "this", from: "2026-12-01", to: "2027-01-01" },
      { key: "last", from: "2026-11-01", to: "2026-12-01" },
      { key: "prev", from: "2026-10-01", to: "2026-11-01" },
    ], { query });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.from2.value, "2026-11-01");
    assert.equal(calls[0].params.to2.value, "2026-12-01");
    assert.deepEqual(result.last, { revenue: 215400.75, orders: 190 });
    assert.deepEqual(result.this, { revenue: 98500.25, orders: 85 });
    assert.deepEqual(result.today, { revenue: 4200.5, orders: 3 });
  });

  it("returns best sellers, series, between, and PII-free recent bills", async () => {
    const { query: topQuery } = createSpyQuery(() => [{
      ID: "BA-3220",
      Name: "WALKER152",
      ShortName: "ACTION-WALKER152",
      Category: "Footwear",
      Stock: 4,
      unitsSold: 12,
      unitsReturned: 2,
    }]);
    const top = await offlineTopProducts("2026-11-01", "2026-11-30", 8, { query: topQuery });
    assert.deepEqual(top, [{
      id: "BA-3220",
      name: "WALKER152",
      shortName: "ACTION-WALKER152",
      category: "Footwear",
      stock: 4,
      unitsSold: 12,
      unitsReturned: 2,
      netUnits: 10,
    }]);

    const { query: seriesQuery } = createSpyQuery(() => [
      { bucket: "2026-11", bills: 190, net: 215400.75 },
      { bucket: "2026-12", bills: 85, net: 98500.25 },
    ]);
    const series = await offlineSeries("month", "2026-01-01", { query: seriesQuery });
    assert.deepEqual(series["2026-11"], { revenue: 215400.75, orders: 190 });

    const { query: betweenQuery } = createSpyQuery(() => [{ bills: 5, net: 7500.1 }]);
    assert.deepEqual(await offlineBetween("2026-11-01", "2026-11-02", { query: betweenQuery }), {
      revenue: 7500.1,
      orders: 5,
    });

    const { query: recentQuery } = createSpyQuery(() => [{
      VNo: "SIB-1299",
      Date: new Date("2026-12-22T00:00:00.000Z"),
      SaveDate: new Date("2026-12-22T14:25:00.000Z"),
      amount: 1499.0,
      items: 2,
    }]);
    const recent = await offlineRecentBills(5, { query: recentQuery });
    assert.equal(recent.length, 1);
    assert.equal(recent[0].billNo, "SIB-1299");
    assert.equal(recent[0].amount, 1499);
    assert.equal(recent[0].items, 2);
    assert.equal("customer" in recent[0], false);
    assert.equal("phone" in recent[0], false);
  });

  it("rejects invalid dates and reversed ranges before hitting SQL", async () => {
    const { query, calls } = createSpyQuery(() => []);
    await assert.rejects(() => offlineSalesSummary("2026-02-31", "2026-03-01", { query }), TypeError);
    await assert.rejects(() => offlineSalesSummary("2026-12-10", "2026-12-01", { query }), TypeError);
    await assert.rejects(() => offlineBetween("2026-11-01", "2026-11-01", { query }), TypeError);
    await assert.rejects(() => offlineSeries("decade", "2026-01-01", { query }), TypeError);
    assert.equal(calls.length, 0);
  });

  it("uses exact last calendar day for sigmaWidgets monthRanges and excludes Dec 1 from November 2026", async () => {
    const widgetSource = await readFile(
      new URL("../client/src/components/sigmaWidgets.jsx", import.meta.url),
      "utf8",
    );
    const match = widgetSource.match(/export function monthRanges\(now = new Date\(\)\) \{[\s\S]*?\r?\n\}/);
    assert.ok(match, "monthRanges(now = new Date()) must exist in sigmaWidgets.jsx");
    const monthRanges = new Function(`return (${match[0].replace(/^export /, "")});`)();

    const dec22 = monthRanges(new Date(2026, 11, 22));
    assert.equal(dec22.last.from, "2026-11-01");
    assert.equal(dec22.last.to, "2026-11-30");
    assert.equal(dec22.this.from, "2026-12-01");
    assert.equal(dec22.this.to, "2026-12-22");

    const dec01 = monthRanges(new Date(2026, 11, 1));
    assert.equal(dec01.last.from, "2026-11-01");
    assert.equal(dec01.last.to, "2026-11-30");

    const jan15 = monthRanges(new Date(2027, 0, 15));
    assert.equal(jan15.last.from, "2026-12-01");
    assert.equal(jan15.last.to, "2026-12-31");

    assert.equal(monthRanges(new Date(2027, 2, 10)).last.to, "2027-02-28");
    assert.equal(monthRanges(new Date(2028, 2, 10)).last.to, "2028-02-29");

    // Passing November 2026 range to offline sales queries yields strict [2026-11-01, 2026-12-01).
    const { query, calls } = createSpyQuery(() => []);
    await offlineSalesSummary(dec22.last.from, dec22.last.to, { query });
    await offlineSalesDaily(dec22.last.from, dec22.last.to, { query });
    await offlineTopProducts(dec22.last.from, dec22.last.to, 8, { query });
    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(call.params.from.value, "2026-11-01");
      assert.equal(call.params.toExclusive.value, "2026-12-01");
    }
  });
});
