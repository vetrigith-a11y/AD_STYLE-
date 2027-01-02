import { ArrowLeft, CalendarDays, IndianRupee, MapPin, PackageCheck, Percent, Phone, Repeat, RotateCcw, ShoppingBag, Store, Tag, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { BillDetailContent, BillDetailPanel } from "../components/BillDetailPanel.jsx";
import { Modal } from "../components/ui/overlays.jsx";
import { Badge, Button, EmptyState, ErrorState, GlassCard, PageHeader, Pagination, Skeleton, Table, Td, Th, Tr } from "../components/ui/primitives.jsx";
import { StatCard } from "../components/widgets.jsx";
import { useAuth } from "../lib/auth.jsx";
import { date, dateTime, money, moneyExact, num } from "../lib/format.js";
import { useApi, useMediaQuery } from "../lib/hooks.js";

/**
 * Full Sigma Shop Customer 360 profile (read-only via approved adstyle_customer_ro 26-column scope).
 * Supports paginated historical bills, itemized BillDetailPanel with PDF download/print, discount
 * history, and honest missing-field display (no invented customerCode or address).
 */
export default function SigmaCustomerDetail() {
  const { key } = useParams();
  const { can } = useAuth();
  const canViewProfit = can("reports:read");
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const [page, setPage] = useState(1);
  const [selectedBillNo, setSelectedBillNo] = useState("");
  const [mobileModalOpen, setMobileModalOpen] = useState(false);

  const { data, error, reload } = useApi(`/customers/sigma-profiles/${encodeURIComponent(key || "")}`, { page, limit: 15 });
  const profitApi = useApi(canViewProfit && key ? `/customers/sigma-profiles/${encodeURIComponent(key)}/profit` : null);
  const profit = canViewProfit ? profitApi.data : null;
  const billProfitMap = useMemo(() => {
    const map = new Map();
    for (const row of profit?.billProfits || []) map.set(row.billNo, row);
    return map;
  }, [profit?.billProfits]);
  const bills = useMemo(() => data?.bills?.items || [], [data?.bills?.items]);

  useEffect(() => {
    if (!isDesktop || !bills.length) return;
    if (!selectedBillNo || !bills.some((b) => b.billNo === selectedBillNo)) {
      setSelectedBillNo(bills[0].billNo);
    }
  }, [isDesktop, bills, selectedBillNo]);

  const billDetailApi = useApi(selectedBillNo ? `/sigma/bills/${encodeURIComponent(selectedBillNo)}` : null);
  const activeBill = billDetailApi.data?.bill || null;
  const activeBillLoading = Boolean(selectedBillNo) && billDetailApi.loading && !activeBill;

  const onSelectBill = (billNo) => {
    setSelectedBillNo(billNo);
    if (!isDesktop) setMobileModalOpen(true);
  };

  if (error) return <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard>;
  if (!data) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-4 md:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  const { customer, summary, discountHistory = [] } = data;
  const isRegular = customer.customerType === "Regular Customer";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Shop Customer 360"
        subtitle="Read-only historical bills from approved Sigma Remarks1 (name) & Remarks2 (mobile)"
        actions={<Link to="/customers?tab=sigma"><Button variant="ghost" icon={ArrowLeft}>Shop Customers</Button></Link>}
      />

      <div className="grid gap-4 xl:grid-cols-12">
        <GlassCard className="p-5 xl:col-span-5">
          <div className="flex items-start gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-info/15 text-[#9cc4ff] ring-1 ring-info/30">
              <Store className="size-6" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold text-ink">{customer.name}</h2>
                <Badge tone={isRegular ? "gold" : customer.matchStatus === "auto_phone" ? "ok" : "warn"} dot>
                  {isRegular && <Repeat className="size-3" />}
                  {customer.customerType}
                </Badge>
              </div>
              <ul className="mt-2.5 space-y-1.5 text-xs">
                <li className="flex items-center gap-2">
                  <Phone className="size-3.5 shrink-0 text-ink-3" />
                  <a href={`tel:${customer.phone}`} className="font-mono text-ink-2 hover:text-accent-2">{customer.phone}</a>
                </li>
                <li className="flex items-start gap-2 text-ink-3">
                  <MapPin className="mt-0.5 size-3.5 shrink-0" />
                  <span>Customer code &amp; address are unavailable in the approved 26-column Sigma scope.</span>
                </li>
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <Badge tone="info">First bill: {date(summary.firstBillAt)}</Badge>
                <Badge tone="ok">Last bill: {date(summary.lastBillAt)}</Badge>
              </div>
            </div>
          </div>
        </GlassCard>

        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:col-span-7">
          <StatCard icon={ShoppingBag} label="Historical Bills" value={num(summary.totalBills)} sub={`Avg bill ${money(summary.averageBillValue)}`} />
          <StatCard icon={IndianRupee} label="Total Purchased" value={money(summary.totalSpent)} sub="Net invoiced (INR)" tone="gold" delay={0.04} />
          <StatCard
            icon={Tag}
            label="Total Discounts"
            value={money(profit?.totalDiscountsIncGst != null ? profit.totalDiscountsIncGst : summary.totalDiscounts)}
            sub={`${num(profit?.discountedBillsCount ?? summary.discountedBillsCount)} discounted bill${(profit?.discountedBillsCount ?? summary.discountedBillsCount) === 1 ? "" : "s"}${profit?.totalLineDiscountsIncGst > 0 ? " (item + bill)" : ""}`}
            tone="ok"
            delay={0.08}
          />
          <StatCard icon={CalendarDays} label="Purchase Dates" value={num(summary.distinctPurchaseDatesCount)} sub="Distinct visit dates" tone="info" delay={0.12} />
        </div>
      </div>

      {/* Customer 360 Profit Analytics (owner / manager only — hidden from staff) */}
      {canViewProfit && (
        <GlassCard className="space-y-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">Customer 360 Profit Analytics</h3>
              <p className="text-[11px] text-ink-3">Line-level ex-GST purchase cost, discounts &amp; returns (owner/manager only)</p>
            </div>
            {profit && (
              <Badge tone={profit.costStatus === "complete" ? "ok" : profit.costStatus === "partial" ? "info" : profit.costStatus === "opening_estimate" ? "warn" : "bad"} dot>
                {profit.costStatus === "complete" ? "Verified costs"
                  : profit.costStatus === "partial" ? "Partial verified"
                    : profit.costStatus === "opening_estimate" ? "Opening stock only"
                      : "Cost unavailable"}
              </Badge>
            )}
          </div>
          {profitApi.error ? (
            <ErrorState error={profitApi.error} onRetry={profitApi.reload} />
          ) : !profit ? (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20" />)}</div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard icon={PackageCheck} label="Net Items Purchased" value={num(profit.totalItemsPurchased)} sub={`${num(profit.totalItemsSold)} sold · ${num(profit.totalItemsReturned)} returned`} />
                <StatCard icon={RotateCcw} label="Total Returns" value={moneyExact(profit.totalReturns)} sub="Net return value" tone={profit.totalReturns < 0 ? "bad" : "info"} />
                <StatCard
                  icon={TrendingUp}
                  label="Gross Profit (ex-GST)"
                  value={profit.grossProfitExGst != null ? moneyExact(profit.grossProfitExGst) : "Cost unavailable"}
                  sub={`${num(profit.costCoverage?.verifiedCostLines || 0)} / ${num(profit.costCoverage?.totalLines || 0)} verified lines`}
                  tone={profit.grossProfitExGst == null ? "warn" : profit.grossProfitExGst >= 0 ? "ok" : "bad"}
                />
                <StatCard
                  icon={Percent}
                  label="Profit Margin"
                  value={profit.profitMarginPct != null ? `${Number(profit.profitMarginPct).toFixed(1)}%` : "—"}
                  sub={`Ex-GST verified rev ${moneyExact(profit.verifiedRevenueExGst)}`}
                  tone="gold"
                />
              </div>
              <p className="text-[11px] text-ink-3">{profit.note}</p>
            </>
          )}
        </GlassCard>
      )}

      {/* Split View: Paginated Historical Bills + Itemized Bill Detail Panel */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.28fr)_minmax(410px,1fr)] xl:items-start">
        <div className="min-w-0 space-y-4">
          <GlassCard className="p-4 sm:p-5">
            {bills.length === 0 ? (
              <EmptyState compact icon={ShoppingBag} title="No historical bills" description="No Sigma bills were found for this customer." />
            ) : (
              <>
                <Table minWidth={480}>
                  <thead>
                    <tr>
                      <Th>Bill No.</Th>
                      <Th>Date</Th>
                      <Th align="right">Discount</Th>
                      <Th align="right">Final Amount</Th>
                      {canViewProfit && <Th align="right">Profit</Th>}
                      <Th>Payment</Th>
                      <Th align="right"><span className="sr-only">Action</span></Th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.map((b) => {
                      const active = selectedBillNo === b.billNo;
                      const payLabel = b.payments?.methods?.map((m) => m.label).join(", ") || "—";
                      return (
                        <Tr key={b.billNo} onClick={() => onSelectBill(b.billNo)} className={active ? "bg-accent/[0.08] ring-1 ring-inset ring-accent/35" : ""}>
                          <Td className="font-mono font-semibold text-ink whitespace-nowrap">{b.billNo}</Td>
                          <Td className="whitespace-nowrap text-xs">{dateTime(b.date)}</Td>
                          <Td align="right" className="whitespace-nowrap text-xs tabular-nums">
                            {(() => {
                              const bp = billProfitMap.get(b.billNo);
                              const discVal = bp?.totalDiscountIncGst > 0 ? bp.totalDiscountIncGst : Number(b.discounts?.total || 0);
                              const discPct = bp?.totalDiscountIncGst > 0 ? bp.effectiveDiscountPct : Number(b.discountPercent || 0);
                              if (!(discVal > 0)) return <span className="text-ink-3">—</span>;
                              return (
                                <span className="font-medium text-ok">
                                  −{moneyExact(discVal)} ({Number(discPct || 0).toFixed(0)}%)
                                </span>
                              );
                            })()}
                          </Td>
                          <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{moneyExact(b.netInvoiced)}</Td>
                          {canViewProfit && (() => {
                            const bp = billProfitMap.get(b.billNo);
                            if (!bp || bp.grossProfitExGst == null) return <Td align="right" className="text-[11px] text-ink-3">—</Td>;
                            return (
                              <Td align="right" className={`whitespace-nowrap text-xs font-semibold tabular-nums ${bp.grossProfitExGst >= 0 ? "text-ok" : "text-[#ff8b8b]"}`}>
                                {moneyExact(bp.grossProfitExGst)}
                                {bp.profitMarginPct != null && <span className="ml-1 text-[10px] font-normal text-ink-3">({bp.profitMarginPct.toFixed(0)}%)</span>}
                              </Td>
                            );
                          })()}
                          <Td className="text-xs text-ink-2 whitespace-nowrap">{payLabel}</Td>
                          <Td align="right">
                            <Button size="sm" variant={active ? "primary" : "ghost"} className="h-7 px-2.5 text-[11px]" onClick={(e) => { e.stopPropagation(); onSelectBill(b.billNo); }}>
                              View
                            </Button>
                          </Td>
                        </Tr>
                      );
                    })}
                  </tbody>
                </Table>
                <Pagination {...data.bills} onChange={setPage} />
              </>
            )}
          </GlassCard>

          {discountHistory.length > 0 && (
            <GlassCard className="p-4 sm:p-5">
              <h3 className="mb-3 text-sm font-semibold text-ink">Discount History</h3>
              <Table minWidth={420}>
                <thead>
                  <tr>
                    <Th>Bill No.</Th>
                    <Th>Date</Th>
                    <Th align="right">Original</Th>
                    <Th align="right">Discount</Th>
                    <Th align="right">Final</Th>
                  </tr>
                </thead>
                <tbody>
                  {discountHistory.slice(0, 15).map((d) => (
                    <Tr key={d.billNo} onClick={() => onSelectBill(d.billNo)}>
                      <Td className="font-mono text-xs text-ink">{d.billNo}</Td>
                      <Td className="text-xs text-ink-3 whitespace-nowrap">{date(d.date)}</Td>
                      <Td align="right" className="text-xs tabular-nums">{moneyExact(d.originalAmount)}</Td>
                      <Td align="right" className="text-xs font-medium text-ok tabular-nums">−{moneyExact(d.totalDiscount)} ({Number(d.discountPercent || 0).toFixed(2)}%)</Td>
                      <Td align="right" className="text-xs font-semibold text-ink tabular-nums">{moneyExact(d.finalAmount)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </GlassCard>
          )}
        </div>

        {isDesktop && (
          <BillDetailPanel
            bill={activeBill}
            loading={activeBillLoading}
            error={activeBill ? null : billDetailApi.error}
            onRetry={billDetailApi.reload}
            compact
          />
        )}
      </div>

      <Modal open={mobileModalOpen && !isDesktop} onClose={() => setMobileModalOpen(false)} title={selectedBillNo || "Bill Details"} size="lg">
        <BillDetailContent
          bill={activeBill}
          loading={activeBillLoading}
          error={activeBill ? null : billDetailApi.error}
          onRetry={billDetailApi.reload}
          onClose={() => setMobileModalOpen(false)}
        />
      </Modal>
    </div>
  );
}
