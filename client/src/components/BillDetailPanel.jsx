import { ArrowUpRight, CreditCard, Download, Globe, Info, Printer, ReceiptText, RotateCcw, Store, X } from "lucide-react";
import { Link } from "react-router-dom";
import { ChannelBadge } from "./sigmaWidgets.jsx";
import { Badge, Button, EmptyState, ErrorState, GlassCard, IconButton, Skeleton, StatusBadge, cx } from "./ui/primitives.jsx";
import { cleanCustomerName, downloadBillPdf } from "../lib/billPdf.js";
import { dateTime, moneyExact, num, PAYMENT_METHOD_LABELS, titleCase } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";

function SummaryLine({ label, value, tone, strong }) {
  return (
    <div className={cx("flex items-center justify-between gap-3 text-xs", strong && "border-t border-white/[0.08] pt-2.5 text-sm font-semibold")}>
      <span className={strong ? "text-ink" : "text-ink-2"}>{label}</span>
      <span className={cx(
        "tabular-nums",
        tone === "ok" && "text-ok",
        tone === "bad" && "text-[#ff8b8b]",
        tone === "warn" && "text-[#ffd27a]",
        !tone && (strong ? "text-ink" : "text-ink-2"),
      )}>
        {value}
      </span>
    </div>
  );
}

/**
 * Reusable itemized bill viewer for both Offline (Sigma shop bills, e.g. SIB-965)
 * and Online (website orders, e.g. ADS-1042) inside AD STYLE's dark-glass theme.
 * Zero customer PII is shown for Phase 1 offline bills.
 */
export function BillDetailContent({ bill, loading, error, onRetry, onClose, compact = false }) {
  const { data: settingsData } = useApi("/settings");
  const storeSettings = settingsData?.settings || null;
  if (error) {
    return (
      <div className="p-2">
        <ErrorState error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (loading) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
        <Skeleton className="h-4 w-56" />
        <div className="space-y-2 pt-2">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10 rounded-xl" />)}
        </div>
        <Skeleton className="h-24 rounded-2xl" />
      </div>
    );
  }
  if (!bill) {
    return (
      <EmptyState
        compact
        icon={ReceiptText}
        title="Select a bill to view items"
        description="Click any Online order or Offline shop bill (such as SIB-965) to inspect its complete itemized breakdown."
      />
    );
  }

  const isOffline = bill.channel === "offline";
  const items = Array.isArray(bill.items) ? bill.items : [];
  const paymentMethods = isOffline
    ? (bill.payments?.methods || [])
    : bill.payment?.method
      ? [{ key: bill.payment.method, label: PAYMENT_METHOD_LABELS[bill.payment.method] || titleCase(bill.payment.method), amount: bill.total }]
      : [];

  const subtotal = Number(bill.subtotal || 0);
  const lineDiscountTotal = isOffline ? Number(bill.discounts?.lineLevelIncGst || 0) : 0;
  const billDiscountTotal = isOffline ? Number(bill.discounts?.billLevelTotal ?? (Number(bill.discounts?.discount1 || 0) + Number(bill.discounts?.discount2 || 0) + Number(bill.discounts?.pointsDiscount || 0))) : Number(bill.discount || 0);
  const discountTotal = isOffline ? Number(bill.discounts?.total || 0) : Number(bill.discount || 0);
  const originalAmount = isOffline && lineDiscountTotal > 0
    ? Number(bill.discounts?.originalMrpSubtotal || (subtotal + lineDiscountTotal))
    : subtotal;
  const discountPercent = originalAmount > 0 && discountTotal > 0
    ? Number(bill.discountPercent || Math.round((discountTotal / originalAmount) * 10000) / 100)
    : 0;
  const returnsAmount = isOffline ? Number(bill.returns || 0) : 0;
  const roundedOff = isOffline ? Number(bill.roundedOff || 0) : 0;
  const shippingFee = isOffline ? 0 : Number(bill.shippingFee || 0);
  const grandTotal = isOffline ? Number(bill.netInvoiced ?? bill.total ?? 0) : Number(bill.total || 0);

  const offlineCustomer = isOffline ? (bill.customer || {}) : null;
  const offlineCustomerLoaded = isOffline && Boolean(bill.customerFieldsEnabled || offlineCustomer?.customerType);
  const offlineCustomerName = isOffline
    ? cleanCustomerName(offlineCustomer?.name || bill.customerLabel, "Walk-in Customer")
    : "";
  const offlineCustomerPhone = isOffline ? (offlineCustomer?.phone || "") : "";
  const offlineCustomerType = isOffline
    ? (offlineCustomer?.customerType || (offlineCustomer?.linked ? "Shop Customer" : "Walk-in Customer"))
    : "";
  const offlineProfileKey = isOffline ? (offlineCustomer?.profileKey || bill.profileKey || "") : "";
  const isRegularOffline = offlineCustomerType === "Regular Customer";

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cx(
            "grid size-10 shrink-0 place-items-center rounded-xl ring-1",
            isOffline ? "bg-info/15 text-[#9cc4ff] ring-info/30" : "bg-accent/15 text-accent-2 ring-accent/30",
          )}>
            {isOffline ? <Store className="size-5" /> : <Globe className="size-5" />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-mono text-base font-semibold tracking-tight text-ink">
                {isOffline ? bill.billNo : bill.orderNumber}
              </h3>
              <ChannelBadge channel={isOffline ? "offline" : "online"} />
            </div>
            <p className="mt-1 text-xs text-ink-3">
              {dateTime(isOffline ? bill.date : bill.createdAt)}
              {isOffline && bill.billType ? ` · ${bill.billType}` : ""}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {isOffline ? <Badge tone="ok" dot>Billed</Badge> : <StatusBadge status={bill.status} />}
          {onClose && <IconButton icon={X} label="Close bill details" onClick={onClose} className="size-8" />}
        </div>
      </div>

      {/* Customer & Payment strip */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="rounded-2xl bg-white/[0.03] px-3.5 py-2.5 ring-1 ring-white/[0.07]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold tracking-wider text-ink-3 uppercase">Customer</p>
            {isOffline && offlineCustomerLoaded && (
              <Badge tone={isRegularOffline ? "gold" : offlineCustomer?.matchStatus === "auto_phone" ? "ok" : "warn"} className="px-1.5 py-0 text-[9px]">
                {offlineCustomerType}
              </Badge>
            )}
          </div>
          {isOffline ? (
            <>
              <p className="mt-0.5 truncate text-xs font-semibold text-ink">
                {offlineProfileKey ? (
                  <Link to={`/customers/sigma/${offlineProfileKey}`} className="hover:text-accent-2 hover:underline">
                    {offlineCustomerName}
                  </Link>
                ) : offlineCustomerName}
              </p>
              {offlineCustomerPhone ? (
                <p className="mt-0.5 font-mono text-[11px] text-ink-2">
                  <a href={`tel:${offlineCustomerPhone}`} className="hover:text-accent-2">{offlineCustomerPhone}</a>
                </p>
              ) : (
                <p className="mt-0.5 text-[11px] text-ink-3">
                  {offlineCustomerLoaded ? "No mobile number recorded" : "Sigma customer directory not enabled"}
                </p>
              )}
              {offlineCustomerLoaded && (
                <p className="mt-0.5 text-[10px] text-ink-3">
                  {offlineCustomer?.customerCode
                    ? `Code: ${offlineCustomer.customerCode}`
                    : "Customer code / address unavailable in approved scope"}
                </p>
              )}
            </>
          ) : (
            <>
              <p className="mt-0.5 truncate text-xs font-medium text-ink">
                {bill.customerSnapshot?.name || "Customer"}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-3">
                {bill.customerSnapshot?.email || bill.customerSnapshot?.phone || "Website order"}
              </p>
            </>
          )}
        </div>
        <div className="rounded-2xl bg-white/[0.03] px-3.5 py-2.5 ring-1 ring-white/[0.07]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold tracking-wider text-ink-3 uppercase">Payment</p>
            {!isOffline && bill.payment?.status && <StatusBadge status={bill.payment.status} />}
          </div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {paymentMethods.length > 0 ? paymentMethods.map((m) => (
              <span key={m.key} className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-ink-2 ring-1 ring-white/10">
                <CreditCard className="size-3 text-ink-3" />
                {m.label}{isOffline && paymentMethods.length > 1 ? ` · ${moneyExact(m.amount)}` : ""}
              </span>
            )) : <span className="text-xs text-ink-3">Not recorded</span>}
          </div>
        </div>
      </div>

      {/* Itemized Table */}
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-black/20">
        <div className="overflow-x-auto">
          <table className={cx("w-full border-collapse text-left", compact ? "text-[11px]" : "min-w-[480px] text-xs")}>
            <thead>
              <tr className="border-b border-white/[0.08] bg-white/[0.03] text-[10px] font-semibold tracking-wider text-ink-3 uppercase">
                <th className={cx("py-2", compact ? "pl-2.5 pr-1" : "px-3 py-2.5")}>#</th>
                <th className={cx("py-2", compact ? "px-1.5" : "px-3 py-2.5")}>Product</th>
                {!compact && <th className="px-2.5 py-2.5">Size</th>}
                {!compact && <th className="px-2.5 py-2.5">Colour</th>}
                <th className={cx("py-2 text-right", compact ? "px-1.5" : "px-2.5 py-2.5")}>Qty</th>
                <th className={cx("py-2 text-right", compact ? "px-1.5" : "px-2.5 py-2.5")}>Price</th>
                <th className={cx("py-2 text-right", compact ? "pl-1.5 pr-2.5" : "px-3 py-2.5")}>Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={compact ? 5 : 7} className="px-3 py-6 text-center text-ink-3">No line items recorded on this bill.</td>
                </tr>
              ) : items.map((item, idx) => {
                const isReturn = item.type === "return";
                const sizeVal = item.size || "—";
                const colourVal = item.colour || item.colorName || "—";
                return (
                  <tr key={`${item.aid || item.sku || idx}-${idx}`} className={cx(isReturn && "bg-bad/[0.06]")}>
                    <td className={cx("py-2 text-ink-3 tabular-nums align-top", compact ? "pl-2.5 pr-1" : "px-3 py-2.5")}>{item.lineNo || idx + 1}</td>
                    <td className={cx("py-2 align-top", compact ? "max-w-[175px] px-1.5" : "max-w-[190px] px-3 py-2.5")}>
                      <p className="truncate font-medium text-ink" title={item.name}>{item.name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-ink-3">
                        <span className="font-mono">{item.sku || item.productId || "—"}</span>
                        {(item.hsnCode || item.tax?.hsnCode) && <span>· HSN {item.hsnCode || item.tax.hsnCode}</span>}
                        {item.tax?.gstPercent > 0 && <span className="text-ok">· GST {Number.isInteger(item.tax.gstPercent) ? `${item.tax.gstPercent}%` : `${item.tax.gstPercent.toFixed(1)}%`}</span>}
                        {!isReturn && item.discount && (item.discount.rate1 > 0 || item.discount.rate2 > 0 || Math.abs(item.discount.amountIncGst || 0) > 0) && (
                          <span className="rounded bg-ok/15 px-1.5 py-0.5 font-semibold text-ok ring-1 ring-ok/25">
                            {Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0) > 0
                              ? `${Number.isInteger(Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0)) ? Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0) : Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0).toFixed(1)}% OFF`
                              : "Disc."}
                            {" "}−{moneyExact(Math.abs(item.discount.amountIncGst || 0))}
                          </span>
                        )}
                        {compact && (sizeVal !== "—" || colourVal !== "—") && (
                          <span>· {sizeVal !== "—" ? `Size ${sizeVal}` : ""}{sizeVal !== "—" && colourVal !== "—" ? " · " : ""}{colourVal !== "—" ? colourVal : ""}</span>
                        )}
                        {isReturn && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-bad/15 px-1.5 py-0.5 font-medium text-[#ff8b8b] ring-1 ring-bad/25">
                            <RotateCcw className="size-2.5" /> Return
                          </span>
                        )}
                      </div>
                    </td>
                    {!compact && <td className="px-2.5 py-2.5 whitespace-nowrap text-ink-2">{sizeVal}</td>}
                    {!compact && <td className="px-2.5 py-2.5 whitespace-nowrap text-ink-2">{colourVal}</td>}
                    <td className={cx("py-2 text-right text-ink tabular-nums align-top whitespace-nowrap", compact ? "px-1.5" : "px-2.5 py-2.5")}>{num(item.quantity)}</td>
                    <td className={cx("py-2 text-right text-ink-2 tabular-nums align-top whitespace-nowrap", compact ? "px-1.5" : "px-2.5 py-2.5")}>
                      {!isReturn && item.discount && Number(item.mrp || 0) > Number(item.unitPrice || 0) + 0.01 && (
                        <span className="block text-[10px] text-ink-3 line-through">{moneyExact(item.mrp)}</span>
                      )}
                      {moneyExact(item.unitPrice)}
                    </td>
                    <td className={cx("py-2 text-right font-semibold tabular-nums align-top whitespace-nowrap", compact ? "pl-1.5 pr-2.5" : "px-3 py-2.5", isReturn ? "text-[#ff8b8b]" : "text-ink")}>
                      {moneyExact(item.lineTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Totals */}
      <div className="space-y-1.5 rounded-2xl bg-white/[0.03] p-3.5 ring-1 ring-white/[0.07]">
        {discountTotal > 0 && (
          <SummaryLine label="Original amount (before discount)" value={moneyExact(originalAmount)} />
        )}
        <SummaryLine label="Subtotal" value={moneyExact(subtotal)} />
        {lineDiscountTotal > 0 && (
          <SummaryLine
            label={`Item discounts${bill.discounts?.maxLineDiscountRate > 0 ? ` (up to ${bill.discounts.maxLineDiscountRate}%)` : ""}`}
            value={`− ${moneyExact(lineDiscountTotal)}`}
            tone="ok"
          />
        )}
        {billDiscountTotal > 0 && (
          <SummaryLine
            label={`${isOffline && bill.discounts?.pointsDiscount > 0 ? "Bill discounts (incl. points)" : "Bill discount"}${!lineDiscountTotal && discountPercent > 0 ? ` (${discountPercent.toFixed(2)}%)` : ""}`}
            value={`− ${moneyExact(billDiscountTotal)}`}
            tone="ok"
          />
        )}
        {discountTotal > 0 && lineDiscountTotal > 0 && billDiscountTotal > 0 && (
          <SummaryLine
            label={`Total saved (${discountPercent.toFixed(2)}%)`}
            value={`− ${moneyExact(discountTotal)}`}
            tone="ok"
          />
        )}
        {isOffline && bill.discounts?.discount1 > 0 && (bill.discounts?.discount2 > 0 || bill.discounts?.pointsDiscount > 0) && (
          <p className="pl-2 text-[10px] text-ink-3">
            Disc 1: {moneyExact(bill.discounts.discount1)}
            {bill.discounts.discount2 > 0 ? ` · Disc 2: ${moneyExact(bill.discounts.discount2)}` : ""}
            {bill.discounts.pointsDiscount > 0 ? ` · Points: ${moneyExact(bill.discounts.pointsDiscount)}` : ""}
          </p>
        )}
        {isOffline && returnsAmount !== 0 && (
          <SummaryLine label="Exchange / Returns" value={moneyExact(returnsAmount)} tone="bad" />
        )}
        {!isOffline && (
          <SummaryLine label="Shipping" value={shippingFee > 0 ? moneyExact(shippingFee) : "Free"} />
        )}
        {isOffline && roundedOff !== 0 && (
          <SummaryLine label="Rounded off" value={moneyExact(roundedOff)} />
        )}
        <SummaryLine label={isOffline ? "Grand Total (Net Invoiced)" : "Grand Total"} value={moneyExact(grandTotal)} strong />
        {isOffline && Number(bill.roundingDelta || 0) !== 0 && (
          <p className="pt-1 text-[11px] text-ink-3">
            Invoice amount: {moneyExact(bill.invoiceAmount)} (rounding delta {moneyExact(bill.roundingDelta)}).
          </p>
        )}
        {isOffline && (
          bill.gst?.available ? (
            <div className="space-y-1 border-t border-white/[0.06] pt-2 text-[11px]">
              <div className="flex items-center justify-between text-ink-3">
                <span>Taxable Value{storeSettings?.gstin ? ` · GSTIN ${storeSettings.gstin}` : ""}</span>
                <span className="tabular-nums text-ink-2">{moneyExact(bill.gst.taxableValue)}</span>
              </div>
              <div className="flex items-center justify-between text-ink-3">
                <span>CGST + SGST</span>
                <span className="tabular-nums text-ink-2">{moneyExact(bill.gst.cgstAmount)} + {moneyExact(bill.gst.sgstAmount)}</span>
              </div>
              <div className="flex items-center justify-between font-medium text-ok">
                <span>Total GST ({bill.gst.taxType})</span>
                <span className="tabular-nums">{moneyExact(bill.gst.gstAmount)}</span>
              </div>
              {Array.isArray(bill.gst.slabs) && bill.gst.slabs.length > 0 && (
                <p className="text-[10px] text-ink-3">
                  Slabs: {bill.gst.slabs.map((s) => `${Number.isInteger(s.gstPercent) ? `${s.gstPercent}%` : `${s.gstPercent.toFixed(1)}%`} (${moneyExact(s.gstAmount)})`).join(" · ")}
                </p>
              )}
              {bill.gst.returnGstAmount !== 0 && (
                <p className="text-[10px] text-[#ff8b8b]">Return GST: {moneyExact(bill.gst.returnGstAmount)}</p>
              )}
            </div>
          ) : (
            <p className="border-t border-white/[0.06] pt-2 text-[10px] text-ink-3">
              {storeSettings?.gstin ? `Store GSTIN: ${storeSettings.gstin} · ` : ""}
              GST included in price; detailed tax breakup unavailable
            </p>
          )
        )}
      </div>

      {/* Coupon used (online orders) */}
      {!isOffline && bill.couponCode && (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-accent/[0.08] px-3.5 py-2.5 text-xs ring-1 ring-accent/25">
          <div>
            <p className="text-[10px] font-semibold tracking-wider text-accent-2 uppercase">Coupon Used</p>
            <p className="mt-0.5 font-mono font-semibold text-ink">{bill.couponCode}</p>
          </div>
          {Number(bill.discount || 0) > 0 && (
            <span className="font-semibold text-ok tabular-nums">− {moneyExact(bill.discount)}</span>
          )}
        </div>
      )}

      {/* Offline payment split details (when single method differs from net or multiple methods) */}
      {isOffline && bill.payments?.total > 0 && Math.abs(bill.payments.total - grandTotal) >= 0.01 && (
        <p className="flex items-start gap-1.5 text-[11px] text-ink-3">
          <Info className="mt-0.5 size-3.5 shrink-0 text-info" />
          Recorded payment total ({moneyExact(bill.payments.total)}) differs from net invoiced (e.g. cash change returned or rounding).
        </p>
      )}

      {/* Footer actions */}
      {!isOffline ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" icon={Download} onClick={() => downloadBillPdf(bill, storeSettings)}>
            Download PDF
          </Button>
          <Link to={`/orders/${bill._id}/invoice`}>
            <Button variant="ghost" size="sm" icon={Printer}>Print</Button>
          </Link>
          <Link to={`/orders/${bill._id}`}>
            <Button variant="primary" size="sm" icon={ArrowUpRight}>Open full order</Button>
          </Link>
        </div>
      ) : (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-end gap-2">
            {offlineProfileKey && (
              <Link to={`/customers/sigma/${offlineProfileKey}`}>
                <Button variant="ghost" size="sm" icon={ArrowUpRight}>Customer 360</Button>
              </Link>
            )}
            <Link to={`/orders/offline/${encodeURIComponent(bill.billNo)}/invoice`}>
              <Button variant="ghost" size="sm" icon={Printer}>Print</Button>
            </Link>
            <Button variant="primary" size="sm" icon={Download} onClick={() => downloadBillPdf(bill, storeSettings)}>
              Download Bill (PDF)
            </Button>
          </div>
          <p className="flex items-start gap-1.5 rounded-xl bg-white/[0.03] px-3 py-2 text-[11px] text-ink-3 ring-1 ring-white/[0.06]">
            <Info className="mt-0.5 size-3.5 shrink-0 text-accent-2" />
            {offlineCustomerLoaded
              ? (offlineCustomer?.note || "Read-only bill from Sigma (`AD_STYLES2026`). Customer name & mobile come from approved Remarks1/Remarks2; original amounts preserved verbatim.")
              : "Read-only view from Sigma billing software (`AD_STYLES2026`). Enable Sigma Customer 360 to display approved Remarks1/Remarks2 customer fields."}
          </p>
        </div>
      )}
    </div>
  );
}

/** Sticky desktop card wrapper matching AD STYLE's glass styling. */
export function BillDetailPanel(props) {
  return (
    <GlassCard className="p-4 sm:p-5 xl:sticky xl:top-24">
      <BillDetailContent {...props} />
    </GlassCard>
  );
}
