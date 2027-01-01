import { ArrowLeft, CalendarDays, IndianRupee, MapPin, Phone, Repeat, ShoppingBag, Store, Tag } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { BillDetailContent, BillDetailPanel } from "../components/BillDetailPanel.jsx";
import { Modal } from "../components/ui/overlays.jsx";
import { Badge, Button, EmptyState, ErrorState, GlassCard, PageHeader, Pagination, Skeleton, Table, Td, Th, Tr } from "../components/ui/primitives.jsx";
import { StatCard } from "../components/widgets.jsx";
import { date, dateTime, money, moneyExact, num } from "../lib/format.js";
import { useApi, useMediaQuery } from "../lib/hooks.js";

/**
 * Full Sigma Shop Customer 360 profile (read-only via approved adstyle_customer_ro 26-column scope).
 * Supports paginated historical bills, itemized BillDetailPanel with PDF download/print, discount
 * history, and honest missing-field display (no invented customerCode or address).
 */
export default function SigmaCustomerDetail() {
  const { key } = useParams();
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const [page, setPage] = useState(1);
  const [selectedBillNo, setSelectedBillNo] = useState("");
  const [mobileModalOpen, setMobileModalOpen] = useState(false);

  const { data, error, reload } = useApi(`/customers/sigma-profiles/${encodeURIComponent(key || "")}`, { page, limit: 15 });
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
          <StatCard icon={Tag} label="Total Discounts" value={money(summary.totalDiscounts)} sub={`${num(summary.discountedBillsCount)} discounted bill${summary.discountedBillsCount === 1 ? "" : "s"}`} tone="ok" delay={0.08} />
          <StatCard icon={CalendarDays} label="Purchase Dates" value={num(summary.distinctPurchaseDatesCount)} sub="Distinct visit dates" tone="info" delay={0.12} />
        </div>
      </div>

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
                            {Number(b.discounts?.total || 0) > 0
                              ? <span className="text-ok">−{moneyExact(b.discounts.total)} ({Number(b.discountPercent || 0).toFixed(1)}%)</span>
                              : <span className="text-ink-3">—</span>}
                          </Td>
                          <Td align="right" className="whitespace-nowrap font-semibold text-ink tabular-nums">{moneyExact(b.netInvoiced)}</Td>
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
