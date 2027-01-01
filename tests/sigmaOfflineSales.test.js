import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { assertReadOnlySql } from "../server/src/services/sqlServer.js";
import {
  DEFAULT_STORE_OPENING_DATE,
  buckets as dashboardBuckets,
  buildMonthlyBreakdownPayload,
  monthlyBusinessPeriods,
  nextBucketKey as dashboardNextBucketKey,
  resolveOpeningDate,
  zonedMidnight as dashboardZonedMidnight,
} from "../server/src/routes/dashboard.js";
import {
  OFFLINE_REVENUE_FIELD,
  STORE_TIMEZONE,
  addDays,
  isValidYmd,
  localSqlDateTimeToUtc,
  localTodayKey,
  offlineBetween,
  offlineBillDetail,
  offlineDateBounds,
  offlineListBills,
  offlineMonthlyBreakdown,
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
      { BucketKey: "today", bills: 3, gross: 4300.0, net: 4200.5 },
      { BucketKey: "this", bills: 85, gross: 102350.9, net: 98500.25 },
      { BucketKey: "last", bills: 210, gross: 286104.24, net: 278973.83 },
      { BucketKey: "prev", bills: 175, gross: 205000.0, net: 199000.0 },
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
    assert.deepEqual(result.last, { revenue: 278973.83, gross: 286104.24, orders: 210 });
    assert.deepEqual(result.this, { revenue: 98500.25, gross: 102350.9, orders: 85 });
    assert.deepEqual(result.today, { revenue: 4200.5, gross: 4300, orders: 3 });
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
      { bucket: "2026-11", bills: 190, gross: 221000.0, net: 215400.75 },
      { bucket: "2026-12", bills: 85, gross: 102000.0, net: 98500.25 },
    ]);
    const series = await offlineSeries("month", "2026-01-01", { query: seriesQuery });
    assert.deepEqual(series["2026-11"], { revenue: 215400.75, gross: 221000, orders: 190 });

    const { query: betweenQuery } = createSpyQuery(() => [{ bills: 5, net: 7500.1 }]);
    assert.deepEqual(await offlineBetween("2026-11-01", "2026-11-02", { query: betweenQuery }), {
      revenue: 7500.1,
      orders: 5,
    });

    const { query: recentQuery } = createSpyQuery(() => [{
      VNo: "SIB-929",
      Date: new Date("2026-12-22T00:00:00.000Z"),
      SaveDate: new Date("2026-12-22T18:55:00.000Z"),
      amount: 2204.11,
      items: 5,
    }]);
    const recent = await offlineRecentBills(5, { query: recentQuery });
    assert.equal(recent.length, 1);
    assert.equal(recent[0].billNo, "SIB-929");
    assert.equal(recent[0].amount, 2204.11);
    assert.equal(recent[0].items, 5);
    // Naive IST 2026-12-22 18:55:00 -> true UTC 2026-12-22T13:25:00.000Z (displays as 22 Dec 2026, 6:55 pm IST).
    assert.equal(recent[0].date.toISOString(), "2026-12-22T13:25:00.000Z");
    assert.equal(localSqlDateTimeToUtc(new Date("2026-12-22T18:55:00.000Z"), "Asia/Kolkata").toISOString(), "2026-12-22T13:25:00.000Z");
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

  it("uses exact Asia/Kolkata calendar-month boundaries for sigmaWidgets monthRanges and excludes Dec 1 from November 2026", async () => {
    const widgetSource = await readFile(
      new URL("../client/src/components/sigmaWidgets.jsx", import.meta.url),
      "utf8",
    );
    const tzConst = widgetSource.match(/const STORE_TIMEZONE = "Asia\/Kolkata";/);
    const match = widgetSource.match(/export function monthRanges\(now = new Date\(\), timeZone = STORE_TIMEZONE\) \{[\s\S]*?\r?\n\}/);
    assert.ok(tzConst && match, "monthRanges anchored to STORE_TIMEZONE must exist in sigmaWidgets.jsx");
    const monthRanges = new Function(`${tzConst[0]}\nreturn (${match[0].replace(/^export /, "")});`)();

    const dec22 = monthRanges(new Date("2026-12-22T12:00:00.000Z"));
    assert.equal(dec22.last.from, "2026-11-01");
    assert.equal(dec22.last.to, "2026-11-30");
    assert.equal(dec22.this.from, "2026-12-01");
    assert.equal(dec22.this.to, "2026-12-22");

    // Midnight IST boundary: 2026-11-30T18:30:00Z is ALREADY 2026-12-01 00:00:00 IST.
    const dec01MidnightIst = monthRanges(new Date("2026-11-30T18:30:00.000Z"));
    assert.equal(dec01MidnightIst.last.from, "2026-11-01");
    assert.equal(dec01MidnightIst.last.to, "2026-11-30");
    assert.equal(dec01MidnightIst.this.from, "2026-12-01");
    assert.equal(dec01MidnightIst.this.to, "2026-12-01");

    // 1 ms before midnight IST: still 2026-11-30 in Asia/Kolkata.
    const nov30EndIst = monthRanges(new Date("2026-11-30T18:29:59.999Z"));
    assert.equal(nov30EndIst.this.from, "2026-11-01");
    assert.equal(nov30EndIst.this.to, "2026-11-30");
    assert.equal(nov30EndIst.last.from, "2026-10-01");
    assert.equal(nov30EndIst.last.to, "2026-10-31");

    const jan15 = monthRanges(new Date("2027-01-15T12:00:00.000Z"));
    assert.equal(jan15.last.from, "2026-12-01");
    assert.equal(jan15.last.to, "2026-12-31");

    assert.equal(monthRanges(new Date("2027-03-10T12:00:00.000Z")).last.to, "2027-02-28");
    assert.equal(monthRanges(new Date("2028-03-10T12:00:00.000Z")).last.to, "2028-02-29");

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

  it("enforces contiguous half-open IST monthly boundaries with zero overlap, gaps, or midnight drift", async () => {
    // 1. Oct -> Nov, Nov -> Dec, Dec -> Jan bucket transitions
    assert.equal(dashboardNextBucketKey("monthly", "2026-10"), "2026-11");
    assert.equal(dashboardNextBucketKey("monthly", "2026-11"), "2026-12");
    assert.equal(dashboardNextBucketKey("monthly", "2026-12"), "2027-01");
    // Leap-year February 2028 and non-leap February 2027
    assert.equal(dashboardNextBucketKey("monthly", "2028-02"), "2028-03");
    assert.equal(dashboardZonedMidnight("2028-02").toISOString(), "2028-01-31T18:30:00.000Z");
    assert.equal(dashboardZonedMidnight("2028-03").toISOString(), "2028-02-29T18:30:00.000Z");
    assert.equal(dashboardZonedMidnight("2027-03").toISOString(), "2027-02-28T18:30:00.000Z");

    // 2. Contiguous 12-month window ending Dec 22, 2026 IST
    const monthBuckets = dashboardBuckets("monthly", new Date("2026-12-22T12:00:00.000Z"));
    assert.equal(monthBuckets.length, 12);
    assert.equal(monthBuckets[0].key, "2026-01");
    assert.equal(monthBuckets[11].key, "2026-12");
    for (let i = 0; i < monthBuckets.length - 1; i += 1) {
      assert.equal(dashboardNextBucketKey("monthly", monthBuckets[i].key), monthBuckets[i + 1].key);
      assert.equal(
        dashboardZonedMidnight(dashboardNextBucketKey("monthly", monthBuckets[i].key)).getTime(),
        dashboardZonedMidnight(monthBuckets[i + 1].key).getTime(),
      );
    }

    // 3. Exact midnight Dec 1 bill classification (half-open [start, end))
    const bills = [
      { id: "OCT-END", createdAt: new Date("2026-10-31T18:29:59.999Z"), offlineDate: "2026-10-31", amount: 500.00 },
      { id: "NOV-START", createdAt: new Date("2026-10-31T18:30:00.000Z"), offlineDate: "2026-11-01", amount: 1000.00 },
      { id: "NOV-END", createdAt: new Date("2026-11-30T18:29:59.999Z"), offlineDate: "2026-11-30", amount: 250.50 },
      { id: "DEC-MIDNIGHT", createdAt: new Date("2026-11-30T18:30:00.000Z"), offlineDate: "2026-12-01", amount: 1200.00 },
      { id: "DEC-22", createdAt: new Date("2026-12-22T18:29:59.000Z"), offlineDate: "2026-12-22", amount: 300.25 },
      { id: "JAN-START", createdAt: new Date("2026-12-31T18:30:00.000Z"), offlineDate: "2027-01-01", amount: 900.00 },
    ];
    const windowKeys = ["2026-10", "2026-11", "2026-12", "2027-01"];
    const assigned = [];
    for (const key of windowKeys) {
      const start = dashboardZonedMidnight(key).getTime();
      const end = dashboardZonedMidnight(dashboardNextBucketKey("monthly", key)).getTime();
      for (const bill of bills) {
        const t = bill.createdAt.getTime();
        if (t >= start && t < end) assigned.push({ key, id: bill.id });
      }
    }
    assert.deepEqual(assigned, [
      { key: "2026-10", id: "OCT-END" },
      { key: "2026-11", id: "NOV-START" },
      { key: "2026-11", id: "NOV-END" },
      { key: "2026-12", id: "DEC-MIDNIGHT" },
      { key: "2026-12", id: "DEC-22" },
      { key: "2027-01", id: "JAN-START" },
    ]);

    // 4. offlineSeries emits strict half-open Date >= @since AND Date < @until
    const { query, calls } = createSpyQuery(() => [
      { bucket: "2026-11", bills: 210, gross: 286104.24, net: 278973.83 },
      { bucket: "2026-12", bills: 96, gross: 102350.90, net: 98624.03 },
    ]);
    const series = await offlineSeries("month", "2026-01-01", { query, until: "2027-01-01" });
    assert.match(calls[0].text, /Date >= @since AND Date < @until/);
    assert.equal(calls[0].params.since.value, "2026-01-01");
    assert.equal(calls[0].params.until.value, "2027-01-01");
    assert.deepEqual(series["2026-11"], { revenue: 278973.83, gross: 286104.24, orders: 210 });
    assert.deepEqual(series["2026-12"], { revenue: 98624.03, gross: 102350.9, orders: 96 });
    await assert.rejects(() => offlineSeries("month", "2026-12-01", { query, until: "2026-12-01" }), TypeError);

    // 5. Online + Offline = Total reconciliation (keeping channels separate)
    const onlineNov = 1500.25;
    const offlineNov = series["2026-11"].revenue;
    const totalNov = Math.round((onlineNov + offlineNov + Number.EPSILON) * 100) / 100;
    assert.equal(totalNov, 280474.08);
    assert.notEqual(onlineNov, offlineNov);
  });

  it("configures 2026-05-22 as explicit reporting opening date without earliest-bill fallback", async () => {
    // 1. Explicit default opening date is owner-confirmed 2026-05-22
    assert.equal(DEFAULT_STORE_OPENING_DATE, "2026-05-22");
    assert.deepEqual(resolveOpeningDate(""), {
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
    });
    assert.deepEqual(resolveOpeningDate(undefined), {
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
    });
    assert.deepEqual(resolveOpeningDate("2026-02-31"), {
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
    });
    assert.deepEqual(resolveOpeningDate("not-a-date"), {
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
    });
    assert.deepEqual(resolveOpeningDate("2026-05-26"), {
      openingDate: "2026-05-26",
      openingDateSource: "STORE_OPENING_DATE",
    });

    // 2. dashboard.js must NOT fall back to sigma-earliest-bill or rolling-12m-fallback
    const dashboardSource = await readFile(
      new URL("../server/src/routes/dashboard.js", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(dashboardSource, /sigma-earliest-bill|rolling-12m-fallback|openingDate\s*=\s*.*bounds\?\.earliest/);
    assert.match(dashboardSource, /export const DEFAULT_STORE_OPENING_DATE = "2026-05-22"/);
    assert.match(dashboardSource, /offlineAvailable/);
    assert.match(dashboardSource, /periodMeta:/);
    assert.match(dashboardSource, /totalRevenue:/);
    assert.match(dashboardSource, /totalOrders:/);

    // 3. First period is [2026-05-22, 2026-06-01); May 21 excluded; Dec starts 2026-12-01 through latestDate
    const periods = monthlyBusinessPeriods({
      openingDate: DEFAULT_STORE_OPENING_DATE,
      latestDate: "2026-12-22",
      todayKey: "2026-12-23",
    });
    assert.equal(periods.length, 8);
    assert.equal(periods[0].key, "2026-05");
    assert.equal(periods[0].label, "May 2026");
    assert.equal(periods[0].from, "2026-05-22");
    assert.equal(periods[0].to, "2026-05-31");
    assert.equal(periods[0].nextStart, "2026-06-01");
    assert.equal(periods[0].partial, true);
    assert.equal(periods[0].partialReason, "opening");
    assert.equal(periods[0].rangeLabel, "22 May 2026 → 1 Jun 2026");

    assert.equal(periods[1].key, "2026-06");
    assert.equal(periods[1].from, "2026-06-01");
    assert.equal(periods[1].to, "2026-06-30");
    assert.equal(periods[1].nextStart, "2026-07-01");
    assert.equal(periods[1].partial, false);
    assert.equal(periods[1].rangeLabel, "1 Jun 2026 → 1 Jul 2026");

    assert.equal(periods[6].key, "2026-11");
    assert.equal(periods[6].from, "2026-11-01");
    assert.equal(periods[6].to, "2026-11-30");
    assert.equal(periods[6].nextStart, "2026-12-01");
    assert.equal(periods[6].rangeLabel, "1 Nov 2026 → 1 Dec 2026");

    assert.equal(periods[7].key, "2026-12");
    assert.equal(periods[7].from, "2026-12-01");
    assert.equal(periods[7].to, "2026-12-22");
    assert.equal(periods[7].nextStart, "2027-01-01");
    assert.equal(periods[7].partial, true);
    assert.equal(periods[7].partialReason, "current");
    assert.equal(periods[7].rangeLabel, "1 Dec 2026 → 22 Dec 2026");

    // 4. Every period uses contiguous half-open IST instants [start, end)
    for (let i = 0; i < periods.length - 1; i += 1) {
      assert.equal(periods[i].nextStart, periods[i + 1].from);
      assert.equal(periods[i].end.getTime(), periods[i + 1].start.getTime());
    }

    // 5. Boundary transactions: May 21 excluded, May 22-31 included, June 1 in June, Dec 1 in Dec
    const boundaryTxns = [
      { id: "MAY-21", at: new Date("2026-05-21T18:29:59.999Z"), amount: 100.00 }, // 2026-05-21 23:59:59.999 IST
      { id: "MAY-22-START", at: new Date("2026-05-21T18:30:00.000Z"), amount: 6017.90 }, // 2026-05-22 00:00:00 IST
      { id: "MAY-25-GENUINE", at: new Date("2026-05-25T10:00:00.000Z"), amount: 23671.08 }, // May 23-25
      { id: "MAY-31-END", at: new Date("2026-05-31T18:29:59.999Z"), amount: 64671.58 }, // May 26-31
      { id: "JUN-1-EXACT", at: new Date("2026-05-31T18:30:00.000Z"), amount: 226448.00 }, // 2026-06-01 00:00:00 IST
      { id: "NOV-30-END", at: new Date("2026-11-30T18:29:59.999Z"), amount: 278973.83 }, // 2026-11-30 23:59:59.999 IST
      { id: "DEC-1-EXACT", at: new Date("2026-11-30T18:30:00.000Z"), amount: 98624.03 }, // 2026-12-01 00:00:00 IST
      { id: "JAN-1-NEXT", at: new Date("2026-12-31T18:30:00.000Z"), amount: 999.00 }, // 2027-01-01 00:00:00 IST
    ];
    const placed = [];
    const byMonth = {};
    for (const p of periods) {
      byMonth[p.key] = 0;
      for (const tx of boundaryTxns) {
        const ms = tx.at.getTime();
        if (ms >= p.start.getTime() && ms < p.end.getTime()) {
          placed.push({ key: p.key, id: tx.id });
          byMonth[p.key] = Math.round((byMonth[p.key] + tx.amount + Number.EPSILON) * 100) / 100;
        }
      }
    }
    assert.deepEqual(placed, [
      { key: "2026-05", id: "MAY-22-START" },
      { key: "2026-05", id: "MAY-25-GENUINE" },
      { key: "2026-05", id: "MAY-31-END" },
      { key: "2026-06", id: "JUN-1-EXACT" },
      { key: "2026-11", id: "NOV-30-END" },
      { key: "2026-12", id: "DEC-1-EXACT" },
    ]);
    // Verified May 22-31 total = 29,688.98 (May 22-25) + 64,671.58 (May 26-31) = 94,360.56
    assert.equal(byMonth["2026-05"], 94360.56);
    assert.equal(byMonth["2026-06"], 226448);
    assert.equal(byMonth["2026-11"], 278973.83);
    assert.equal(byMonth["2026-12"], 98624.03);

    // 6. Future opening date returns empty periods (never clamps backward into pre-opening dates)
    assert.deepEqual(monthlyBusinessPeriods({
      openingDate: "2027-02-01",
      latestDate: "2026-12-22",
      todayKey: "2026-12-23",
    }), []);

    // 7. Year rollover (2026-12 -> 2027-01) and leap-year vs non-leap February boundaries
    const rollover = monthlyBusinessPeriods({
      openingDate: "2026-12-01",
      latestDate: "2028-03-10",
      todayKey: "2028-03-10",
    });
    const feb2027 = rollover.find((p) => p.key === "2027-02");
    const feb2028 = rollover.find((p) => p.key === "2028-02");
    assert.equal(rollover[0].nextStart, "2027-01-01");
    assert.equal(rollover[1].from, "2027-01-01");
    assert.equal(feb2027.to, "2027-02-28");
    assert.equal(feb2027.nextStart, "2027-03-01");
    assert.equal(feb2028.to, "2028-02-29");
    assert.equal(feb2028.nextStart, "2028-03-01");

    // 8. offlineSeries uses [2026-05-22, 2027-01-01) half-open query with NetInvoiceAmount (returns not subtracted twice)
    const { query, calls } = createSpyQuery(() => [
      { bucket: "2026-05", bills: 84, net: 94360.56 },
      { bucket: "2026-11", bills: 210, net: 278973.83 },
      { bucket: "2026-12", bills: 96, net: 98624.03 },
    ]);
    const series = await offlineSeries("month", periods[0].from, { query, until: periods[periods.length - 1].nextStart });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.since.value, "2026-05-22");
    assert.equal(calls[0].params.until.value, "2027-01-01");
    assert.match(calls[0].text, /SUM\(CAST\(NetInvoiceAmount AS decimal\(19,2\)\)\) AS net/);
    assert.doesNotMatch(calls[0].text, /ReturnNetAmount/i);

    // Online + Offline = Total reconciliation keeping channels separate
    const onlineMay = 2500.44;
    const offlineMay = series["2026-05"].revenue;
    assert.equal(Math.round((onlineMay + offlineMay + Number.EPSILON) * 100) / 100, 96861);
    assert.notEqual(onlineMay, offlineMay);

    // 9. Read-only offlineDateBounds() returns metadata without PII
    const boundsSpy = createSpyQuery(() => [{
      earliest: new Date("2026-05-22T00:00:00.000Z"),
      latest: new Date("2026-12-22T00:00:00.000Z"),
    }]);
    assert.deepEqual(await offlineDateBounds({ query: boundsSpy.query }), {
      earliest: "2026-05-22",
      latest: "2026-12-22",
    });
  });

  it("computes monthly revenue breakdown with exact November bridge, payment reconciliation, units, and unavailable fallback", async () => {
    const { query, calls } = createSpyQuery((text) => {
      if (text.includes("Trans_Inventory_Finance")) {
        return [
          {
            monthKey: "2026-05", bills: 84, gross: 99921.19, discounts: 5560.63, otherCharges: 0,
            returnBills: 0, returns: 0, netInvoiced: 94360.56, invoiceAmount: 94359, roundedOff: -1.56,
            cash: 77095, card: 4141, gpay: 13123, paytm: 0, phonepay: 0, cheque: 0, swipe: 0, loan: 0,
          },
          {
            monthKey: "2026-11", bills: 210, gross: 286104.24, discounts: 620.70, otherCharges: 0,
            returnBills: 5, returns: -6509.71, netInvoiced: 278973.83, invoiceAmount: 278985, roundedOff: 11.17,
            cash: 80224, card: 38008, gpay: 160753, paytm: 0, phonepay: 0, cheque: 0, swipe: 0, loan: 0,
          },
          {
            monthKey: "2026-12", bills: 96, gross: 102350.90, discounts: 679.77, otherCharges: 0,
            returnBills: 4, returns: -3047.10, netInvoiced: 98624.03, invoiceAmount: 98624, roundedOff: -0.03,
            cash: 27739, card: 12332, gpay: 58553, paytm: 0, phonepay: 0, cheque: 0, swipe: 0, loan: 0,
          },
        ];
      }
      return [
        { monthKey: "2026-05", unitsSold: 146, unitsReturned: 0 },
        { monthKey: "2026-11", unitsSold: 556, unitsReturned: 9 },
        { monthKey: "2026-12", unitsSold: 209, unitsReturned: 4 },
      ];
    });

    const periods = monthlyBusinessPeriods({
      openingDate: "2026-05-22",
      latestDate: "2026-12-22",
      todayKey: "2026-12-23",
    });
    const offline = await offlineMonthlyBreakdown(periods[0].from, periods[periods.length - 1].nextStart, { query });

    // Read-only, half-open [2026-05-22, 2027-01-01), no double subtraction of ReturnNetAmount
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.params.from.value, "2026-05-22");
      assert.equal(c.params.to.value, "2027-01-01");
      assert.match(c.text, /Date >= @from AND Date < @to/);
    }
    assert.doesNotMatch(calls[0].text, /NetInvoiceAmount\s*[-+]\s*ReturnNetAmount/i);

    // Exact November formula bridge: 286104.24 - 620.70 - 6509.71 = 278973.83 (Dec 1 excluded)
    const nov = offline["2026-11"];
    const bridge = Math.round((nov.gross - nov.discounts + nov.returns + Number.EPSILON) * 100) / 100;
    assert.equal(bridge, 278973.83);
    assert.equal(nov.netInvoiced, 278973.83);
    assert.equal(nov.returnBills, 5);
    assert.equal(nov.returns, -6509.71);
    assert.equal(nov.unitsSold, 556);
    assert.equal(nov.unitsReturned, 9);
    assert.equal(nov.netUnits, 547);

    // Payment reconciliation against InvoiceAmount (not NetInvoiceAmount)
    assert.equal(nov.payments.cash + nov.payments.card + nov.payments.gpay, nov.invoiceAmount);
    assert.equal(nov.paymentsTotal, 278985);
    assert.equal(nov.roundingDelta, 11.17);

    // Combined payload keeps online, offline, and combined separate (no fabricated zeros for unavailable online metrics)
    const payload = buildMonthlyBreakdownPayload({
      periods,
      onlineRows: [{ key: "2026-11", orders: 2, cancelled: 1, revenue: 1500.25 }],
      offlineByMonth: offline,
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
      bounds: { earliest: "2026-05-22", latest: "2026-12-22" },
    });
    assert.equal(payload.offlineAvailable, true);
    assert.equal(payload.months[0].from, "2026-05-22");
    assert.equal(payload.months[0].nextStart, "2026-06-01");
    const novOut = payload.months.find((m) => m.key === "2026-11");
    assert.equal(novOut.online.revenue, 1500.25);
    assert.equal(novOut.online.orders, 2);
    assert.equal(novOut.online.gross, null);
    assert.equal(novOut.online.payments, null);
    assert.equal(novOut.offline.netInvoiced, 278973.83);
    assert.equal(novOut.combined.totalSales, 280474.08);
    assert.equal(novOut.combined.totalRevenue, 280474.08);
    assert.equal(novOut.combined.netRevenue, 280474.08);
    assert.equal(novOut.combined.totalOrders, 212);

    // Sigma unavailable fallback: offline and dependent combined totals MUST be null (never fabricated 0)
    const unavailable = buildMonthlyBreakdownPayload({
      periods,
      onlineRows: [{ key: "2026-11", orders: 2, cancelled: 0, revenue: 1500.25 }],
      offlineByMonth: null,
      openingDate: "2026-05-22",
      openingDateSource: "configured-default",
      bounds: null,
    });
    assert.equal(unavailable.offlineAvailable, false);
    const novDown = unavailable.months.find((m) => m.key === "2026-11");
    assert.equal(novDown.offline, null);
    assert.equal(novDown.combined.available, false);
    assert.equal(novDown.combined.totalSales, null);
    assert.equal(novDown.combined.totalRevenue, null);
    assert.equal(novDown.combined.totalOrders, null);
    assert.equal(novDown.online.revenue, 1500.25);
  });

  it("lists offline bills preserving exact bill numbers (SIB-965) with escaped search and zero PII/cost", async () => {
    const { query, calls } = createSpyQuery((text) => {
      if (text.includes("COUNT_BIG")) {
        return [{ total: 2, totalAmount: 5216.5 }];
      }
      return [
        {
          ID: 965,
          VNo: "SIB-965",
          Date: new Date("2026-12-30T00:00:00.000Z"),
          SaveDate: new Date("2026-12-30T22:21:00.000Z"),
          BillType: "Cash Bill",
          gross: 4417,
          discounts: 200,
          returns: 0,
          netInvoiced: 4217,
          invoiceAmount: 4217,
          roundedOff: 0,
          cash: 4217,
          card: 0,
          gpay: 0,
          paytm: 0,
          phonepay: 0,
          cheque: 0,
          swipe: 0,
          loan: 0,
          items: 3,
          returnItems: 0,
        },
        {
          ID: 964,
          VNo: "SIB-964",
          Date: new Date("2026-12-30T00:00:00.000Z"),
          SaveDate: new Date("2026-12-30T21:53:00.000Z"),
          BillType: "Cash Bill",
          gross: 999.5,
          discounts: 0,
          returns: 0,
          netInvoiced: 999.5,
          invoiceAmount: 1000,
          roundedOff: 0.5,
          cash: 0,
          card: 0,
          gpay: 1000,
          paytm: 0,
          phonepay: 0,
          cheque: 0,
          swipe: 0,
          loan: 0,
          items: 1,
          returnItems: 0,
        },
      ];
    });

    const res = await offlineListBills(
      { search: "SIB-96%", from: "2026-12-01", to: "2026-12-31", sort: "newest", page: 1, limit: 15 },
      { query },
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].params.search.value, "%SIB-96\\%%");
    assert.equal(calls[0].params.from.value, "2026-12-01");
    assert.equal(calls[0].params.toExclusive.value, "2027-01-01");
    assert.equal(res.total, 2);
    assert.equal(res.totalAmount, 5216.5);
    assert.equal(res.items[0].billNo, "SIB-965");
    assert.equal(res.items[0].channel, "offline");
    assert.equal(res.items[0].orderType, "OFFLINE");
    assert.equal(res.items[0].salesChannel, "PHYSICAL_STORE");
    assert.equal(res.items[0].source, "SIGMA_READ_ONLY");
    assert.equal(res.items[0].customerLinked, false);
    assert.equal(res.items[0].customerLabel, "Walk-in / Shop Customer");
    assert.equal(res.items[0].date.toISOString(), "2026-12-30T16:51:00.000Z"); // 22:21 IST -> 16:51 UTC
    assert.deepEqual(res.items[0].payments.methods, [{ key: "cash", label: "Cash", amount: 4217 }]);
    assert.deepEqual(res.items[1].payments.methods, [{ key: "gpay", label: "GPay", amount: 1000 }]);
  });

  it("loads complete itemized offline bill detail with batch sizes, return lines, and zero PII/cost", async () => {
    const { query, calls } = createSpyQuery((text) => {
      if (text.includes("Trans_Inventory_Finance")) {
        return [{
          ID: 965,
          VNo: "SIB-965",
          FormName: "Sales",
          Type: "Bill",
          Date: new Date("2026-12-30T00:00:00.000Z"),
          SaveDate: new Date("2026-12-30T22:21:00.000Z"),
          BillType: "Cash Bill",
          gross: 4617,
          discount1: 150,
          discount2: 0,
          pointsDiscount: 50,
          otherCharges: 0,
          returns: -200,
          netInvoiced: 4217.5,
          invoiceAmount: 4217,
          roundedOff: -0.5,
          cash: 2217,
          card: 0,
          gpay: 2000,
          paytm: 0,
          phonepay: 0,
          cheque: 0,
          swipe: 0,
          loan: 0,
        }];
      }
      return [
        {
          AID: 1,
          VNO: "SIB-965",
          Type: "Bill",
          productId: "BA-3220",
          modelName: "WALKER152",
          shortName: "ACTION-WALKER152-NAVY",
          category: "Footwear",
          batchNo: "B-1",
          qty: 2,
          inputQty: 0,
          outputQty: 2,
          price: 1200,
          inclusivePrice: 1200,
          mrp: 1499,
          lineNetAmount: 2400,
          ledgerColour: "Black",
          ledgerSize: "950", // price erroneously stored in Sigma Comments6 — MUST be rejected by isRealSize()
        },
        {
          AID: 2,
          VNO: "SIB-965",
          Type: "Return",
          productId: "BA-3500",
          modelName: "TEE-01",
          shortName: "COTTON-TEE-WHITE",
          category: "MENS WEAR",
          batchNo: "B-2",
          qty: 1,
          inputQty: 1,
          outputQty: 0,
          price: 200,
          inclusivePrice: 200,
          mrp: 299,
          lineNetAmount: 200,
          ledgerColour: "White",
          ledgerSize: "L",
        },
      ];
    });

    const bill = await offlineBillDetail("SIB-965", {
      query,
      lookupBatches: async () => new Map([
        ["B-1", { ID: "B-1", Size: "8", Colour: "Navy" }],
      ]),
    });

    assert.equal(calls.length, 2);
    assert.ok(bill);
    assert.equal(bill.billNo, "SIB-965");
    assert.equal(bill.channel, "offline");
    assert.equal(bill.itemsCount, 2);
    assert.equal(bill.returnItemsCount, 1);
    assert.equal(bill.items[0].productId, "BA-3220");
    assert.equal(bill.items[0].size, "8");
    assert.equal(bill.items[0].colour, "Navy");
    assert.equal(bill.items[0].type, "sale");
    assert.equal(bill.items[0].lineTotal, 2400);
    assert.equal(bill.items[1].type, "return");
    assert.equal(bill.items[1].size, "L");
    assert.equal(bill.items[1].lineTotal, -200);
    assert.equal(bill.discounts.total, 200);
    assert.equal(bill.discounts.pointsDiscount, 50);
    assert.equal(bill.netInvoiced, 4217.5);
    assert.equal(bill.invoiceAmount, 4217);
    assert.equal(bill.roundingDelta, 0.5);
    assert.equal(bill.payments.methods.length, 2);
    assert.equal(bill.customer.linked, false);

    // Invalid / mismatched bill numbers must safely return null
    assert.equal(await offlineBillDetail(" SIB-965 ", { query }), null);
    assert.equal(await offlineBillDetail("SIB-999", { query }), null);
  });

  it("returns exact Sigma GST, CGST, SGST, HSN and rate-slab breakup for offlineBillDetail without inventing values", async () => {
    const mockQuery = async (text) => {
      if (/FROM dbo\.Trans_Inventory_Finance/.test(text)) {
        return [{
          ID: 12000, VNo: "SIB-970", FormName: "Sales", Type: "Bill",
          Date: "2027-01-01T00:00:00Z", SaveDate: "2027-01-01T12:06:00Z", BillType: "Cash Bill",
          gross: 1099.01, discount1: 0, discount2: 0, pointsDiscount: 0, otherCharges: 0, returns: 0,
          taxType: "Local", gst: 52.33, cgst: 26.17, sgst: 26.17, igst: 0, cess: 0,
          returnGst: 0, returnCgst: 0, returnSgst: 0, returnIgst: 0, returnCess: 0,
          netInvoiced: 1099.01, invoiceAmount: 1099, roundedOff: -0.01,
          cash: 1099, card: 0, gpay: 0, paytm: 0, phonepay: 0, cheque: 0, swipe: 0, loan: 0,
        }];
      }
      if (/FROM dbo\.Trans_Inventory_SOM/.test(text)) {
        return [
          {
            AID: 89119, VNO: "SIB-970", Type: "Bill", productId: "BA-3777",
            shortName: "Paper Bag", modelName: "Paper Bag", category: "Bag", batchNo: "",
            qty: 1, inputQty: 0, outputQty: 1, price: 0.01, inclusivePrice: 0.01, mrp: 16, lineNetAmount: 0.01,
            hsnCode: "4819", inclusiveType: true, beforeGst: 0.01,
            gstPercent: 18, gstNetAmount: 0, cgstPercent: 9, cgstNetAmount: 0, sgstPercent: 9, sgstNetAmount: 0, igstPercent: 0, igstNetAmount: 0,
            ledgerColour: "White", ledgerSize: "",
          },
          {
            AID: 89120, VNO: "SIB-970", Type: "Bill", productId: "BA-3458",
            shortName: "SIKETU-COOLWALK-18", modelName: "COOLWALK", category: "Footwear", batchNo: "",
            qty: 1, inputQty: 0, outputQty: 1, price: 1046.67, inclusivePrice: 1099, mrp: 1099, lineNetAmount: 1099,
            hsnCode: "640411", inclusiveType: true, beforeGst: 1046.67,
            gstPercent: 5, gstNetAmount: 52.33, cgstPercent: 2.5, cgstNetAmount: 26.17, sgstPercent: 2.5, sgstNetAmount: 26.17, igstPercent: 0, igstNetAmount: 0,
            ledgerColour: "BROWN/CRM", ledgerSize: "",
          },
        ];
      }
      return [];
    };

    const bill = await offlineBillDetail("SIB-970", { query: mockQuery });
    assert.equal(bill.gst.available, true);
    assert.equal(bill.gst.taxType, "Local");
    assert.equal(bill.gst.taxableValue, 1046.68);
    assert.equal(bill.gst.gstAmount, 52.33);
    assert.equal(bill.gst.cgstAmount, 26.17);
    assert.equal(bill.gst.sgstAmount, 26.17);
    assert.equal(bill.gst.igstAmount, 0);
    assert.equal(bill.gst.slabs.length, 2);
    assert.equal(bill.gst.slabs[0].gstPercent, 5);
    assert.equal(bill.gst.slabs[0].taxableValue, 1046.67);
    assert.equal(bill.gst.slabs[0].cgstAmount, 26.17);
    assert.equal(bill.gst.slabs[0].sgstAmount, 26.17);
    assert.equal(bill.gst.slabs[1].gstPercent, 18);
    assert.equal(bill.gst.slabs[1].taxableValue, 0.01);
    assert.equal(bill.items[0].hsnCode, "4819");
    assert.equal(bill.items[1].hsnCode, "640411");
    assert.equal(bill.items[1].tax.gstPercent, 5);
    assert.equal(bill.netInvoiced, 1099.01);
    assert.equal(bill.invoiceAmount, 1099);
    assert.equal(bill.roundedOff, -0.01);
  });

  it("exposes offline bill routes with exact billNo validation and zero PII in sigma.js", async () => {
    const src = await readFile(new URL("../server/src/routes/sigma.js", import.meta.url), "utf8");
    assert.match(src, /router\.get\("\/bills"/);
    assert.match(src, /router\.get\("\/bills\/:billNo"/);
    assert.match(src, /offlineSales\.offlineListBills/);
    assert.match(src, /offlineSales\.offlineBillDetail/);
  });
});
