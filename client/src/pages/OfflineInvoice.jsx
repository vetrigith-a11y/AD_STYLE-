import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { BrandLogo } from "../components/BrandLogo.jsx";
import { cleanCustomerName, downloadBillPdf } from "../lib/billPdf.js";
import { dateTime, moneyExact, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";

/**
 * AD Styles storefront-branded print-ready & PDF-downloadable Offline Shop Bill.
 * Pulls live store name/address/phone/GSTIN from Admin Settings, displays full Discount Breakdown
 * + GST & Tax Details honestly (never invents missing CGST/SGST rates or customer codes).
 */
export default function OfflineInvoice() {
  const { billNo } = useParams();
  const decodedBillNo = billNo || "";
  const { data, error } = useApi(`/sigma/bills/${encodeURIComponent(decodedBillNo)}`);
  const { data: settingsData } = useApi("/settings");

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.background;
    root.style.background = "#f3f1ee";
    document.title = data?.bill ? `Bill ${data.bill.billNo} — AD STYLES` : "Offline Bill — AD STYLES";
    return () => {
      root.style.background = previous;
      document.title = "AD STYLE Admin";
    };
  }, [data]);

  if (error) return <p className="p-10 text-center text-sm text-red-700">{error.message}</p>;
  if (!data?.bill) return <div className="grid min-h-dvh place-items-center bg-[#f3f1ee]"><Loader2 className="size-6 animate-spin text-[#ff6514]" /></div>;

  const { bill } = data;
  const store = settingsData?.settings || {};
  const items = Array.isArray(bill.items) ? bill.items : [];
  const subtotal = Number(bill.subtotal || 0);
  const disc1 = Number(bill.discounts?.discount1 || 0);
  const disc2 = Number(bill.discounts?.discount2 || 0);
  const pointsDisc = Number(bill.discounts?.pointsDiscount || 0);
  const lineDiscTotal = Number(bill.discounts?.lineLevelIncGst || 0);
  const billDiscTotal = Number(bill.discounts?.billLevelTotal ?? (disc1 + disc2 + pointsDisc));
  const discountTotal = Number(bill.discounts?.total || 0);
  const originalAmount = lineDiscTotal > 0
    ? Number(bill.discounts?.originalMrpSubtotal || (subtotal + lineDiscTotal))
    : subtotal;
  const discountPercent = Number(bill.discountPercent || (originalAmount > 0 && discountTotal > 0 ? Math.round((discountTotal / originalAmount) * 10000) / 100 : 0));
  const customer = bill.customer || {};
  const customerName = cleanCustomerName(customer.name || bill.customerLabel, "Walk-in Customer");
  const customerType = customer.customerType || (customer.linked ? "Shop Customer" : "Walk-in Customer");
  const paymentMethods = bill.payments?.methods || [];
  const gst = bill.gst?.available ? bill.gst : null;
  const gstSlabs = Array.isArray(gst?.slabs) ? gst.slabs : [];
  const fmtPct = (v) => (Number.isInteger(Number(v)) ? `${v}%` : `${Number(v).toFixed(1)}%`);

  return (
    <div className="min-h-dvh bg-[#f3f1ee] px-4 py-6 text-[#1b1917] sm:py-8 print:bg-white print:p-0">
      <div className="no-print mx-auto mb-5 flex max-w-3xl flex-wrap items-center justify-between gap-3">
        <Link to={`/orders?channel=offline&bill=${encodeURIComponent(bill.billNo)}`} className="inline-flex items-center gap-1.5 text-sm text-[#5b554e] hover:text-black">
          <ArrowLeft className="size-4" /> Back to Offline Bills
        </Link>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => downloadBillPdf(bill, store)}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#e33b35] to-[#ff6514] px-4 py-2 text-sm font-semibold text-white shadow-md hover:opacity-95"
          >
            <Download className="size-4" /> Download PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#141210] px-4 py-2 text-sm font-semibold text-white hover:bg-black"
          >
            <Printer className="size-4" /> Print Bill
          </button>
        </div>
      </div>

      <article className="mx-auto max-w-3xl overflow-hidden rounded-2xl bg-white shadow-[0_24px_60px_-28px_rgba(0,0,0,0.4)] print:max-w-none print:rounded-none print:shadow-none">
        {/* Official AD Styles Storefront Brand Banner */}
        <header className="relative bg-[#141210] px-6 py-6 text-white sm:px-8">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <BrandLogo imgClassName="h-9" />
                <div>
                  <p className="font-display text-xl font-bold tracking-[0.12em]">{(store.storeName || "AD STYLES").toUpperCase()}</p>
                  <p className="text-xs text-[#d6cfc7]">{store.tagline || "Step into Style · Tiruchirappalli"}</p>
                </div>
              </div>
              {(store.address || store.phone || store.email) && (
                <p className="max-w-md text-[11px] leading-relaxed text-[#bdb5ac]">
                  {[store.address, [store.phone, store.email].filter(Boolean).join(" · ")].filter(Boolean).join("\n")}
                </p>
              )}
            </div>
            <div className="text-right">
              <div className="inline-block rounded-xl border-l-4 border-[#ff6514] bg-white px-4 py-2 text-right text-[#141210]">
                <p className="text-[11px] font-bold tracking-[0.14em] text-[#e33b35] uppercase">Shop Bill</p>
                <p className="font-mono text-base font-bold">{bill.billNo}</p>
              </div>
              {store.gstin && <p className="mt-2 font-mono text-[11px] font-medium text-[#e9e3dc]">GSTIN: {store.gstin}</p>}
            </div>
          </div>
          <div className="absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-[#e33b35] via-[#ff6514] to-[#ff8a2a]" />
        </header>

        <div className="p-6 sm:p-8">
          {/* Meta strip */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-[#ece7e1] pb-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span><strong className="text-[#141210]">Bill No.:</strong> <span className="font-mono">{bill.billNo}</span></span>
              <span><strong className="text-[#141210]">Date:</strong> {dateTime(bill.date)}</span>
            </div>
            <span className="rounded-full bg-[#fff1ea] px-2.5 py-0.5 text-[11px] font-semibold text-[#c2410c]">
              {bill.billType || "Cash Bill"} · Physical Store
            </span>
          </div>

          {/* Customer & Payment Cards */}
          <section className="mb-6 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-[#ece7e1] bg-[#faf8f6] p-3.5">
              <p className="text-[10px] font-bold tracking-widest text-[#7a736b] uppercase">Customer Details</p>
              <p className="mt-1 text-base font-semibold text-[#141210]">{customerName}</p>
              <p className="text-xs text-[#5b554e]">Type: {customerType}</p>
              {customer.phone ? (
                <p className="font-mono text-xs text-[#3f3a34]">Mobile: {customer.phone}</p>
              ) : (
                <p className="text-xs text-[#7a736b]">Mobile: Not recorded</p>
              )}
              {customer.customerCode && <p className="text-xs text-[#5b554e]">Code: {customer.customerCode}</p>}
            </div>
            <div className="rounded-xl border border-[#ece7e1] bg-[#faf8f6] p-3.5">
              <p className="text-[10px] font-bold tracking-widest text-[#7a736b] uppercase">Payment &amp; Tax Info</p>
              <div className="mt-1 space-y-0.5 text-sm font-semibold text-[#141210]">
                {paymentMethods.length > 0 ? paymentMethods.map((m) => (
                  <p key={m.key}>{m.label}{paymentMethods.length > 1 ? `: ${moneyExact(m.amount)}` : ` (${moneyExact(m.amount)})`}</p>
                )) : <p className="text-xs font-normal text-[#7a736b]">Not recorded</p>}
              </div>
              <p className="mt-1 text-xs text-[#5b554e]">
                {store.gstin ? `Store GSTIN: ${store.gstin}` : "Store GSTIN: Configure in Admin → Settings"}
              </p>
              <p className="text-[11px] text-[#7a736b]">
                {gst ? (
                  <>Tax Type: <strong className="text-[#141210]">{gst.taxType}</strong> · Total GST: <strong className="text-emerald-700 tabular-nums">{moneyExact(gst.gstAmount)}</strong></>
                ) : "GST included in price; detailed tax breakup unavailable"}
              </p>
            </div>
          </section>

          {/* Itemized Table */}
          <div className="overflow-x-auto rounded-xl border border-[#e8e3dc]">
            <table className="w-full min-w-[500px] border-collapse text-left text-sm">
              <thead>
                <tr className="bg-[#1b1917] text-[10px] font-bold tracking-widest text-white uppercase">
                  <th className="px-3 py-2.5">#</th>
                  <th className="px-3 py-2.5">Product Description</th>
                  <th className="px-3 py-2.5">Code / HSN</th>
                  <th className="px-3 py-2.5 text-right">GST</th>
                  <th className="px-3 py-2.5 text-right">Qty</th>
                  <th className="px-3 py-2.5 text-right">Rate</th>
                  <th className="px-3 py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0ece6]">
                {items.length === 0 ? (
                  <tr><td colSpan={7} className="px-3 py-6 text-center text-xs text-[#7a736b]">No line items recorded on this bill.</td></tr>
                ) : items.map((item, idx) => (
                  <tr key={`${item.aid || item.sku || idx}-${idx}`} className={idx % 2 === 1 ? "bg-[#faf8f6]" : ""}>
                    <td className="px-3 py-2.5 text-xs text-[#7a736b] tabular-nums">{item.lineNo || idx + 1}</td>
                    <td className="px-3 py-2.5">
                      <p className={`font-medium ${item.type === "return" ? "text-red-700" : "text-[#141210]"}`}>
                        {item.name}{item.type === "return" ? " (Return)" : ""}
                      </p>
                      {(item.size || item.colour) && (
                        <p className="text-xs text-[#7a736b]">{[item.size ? `Size ${item.size}` : "", item.colour].filter(Boolean).join(" · ")}</p>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-[#5b554e]">
                      <p>{item.sku || item.productId || "—"}</p>
                      {(item.hsnCode || item.tax?.hsnCode) && <p className="font-sans text-[10px] text-[#8a837a]">HSN {item.hsnCode || item.tax.hsnCode}</p>}
                    </td>
                    <td className="px-3 py-2.5 text-right text-xs tabular-nums">
                      {item.tax?.gstPercent > 0 ? (
                        <>
                          <p className="font-semibold text-emerald-700">{fmtPct(item.tax.gstPercent)}</p>
                          <p className="text-[10px] text-[#7a736b]">{moneyExact(item.tax.gstAmount)}</p>
                        </>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(item.quantity)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {item.type !== "return" && item.discount && Number(item.mrp || 0) > Number(item.unitPrice || 0) + 0.01 && (
                        <p className="text-[10px] text-[#8a837a] line-through">{moneyExact(item.mrp)}</p>
                      )}
                      <p>{moneyExact(item.unitPrice)}</p>
                      {item.type !== "return" && item.discount && Math.abs(item.discount.amountIncGst || 0) > 0 && (
                        <p className="text-[10px] font-semibold text-emerald-700">
                          {Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0) > 0 ? `${fmtPct(Math.max(item.discount.rate1 || 0, item.discount.rate2 || 0))} OFF ` : ""}
                          −{moneyExact(Math.abs(item.discount.amountIncGst))}
                        </p>
                      )}
                    </td>
                    <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${item.type === "return" ? "text-red-700" : "text-[#141210]"}`}>
                      {moneyExact(item.lineTotal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Discount & GST Card (Left) + Grand Total Box (Right) */}
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-[#ece7e1] bg-[#faf8f6] p-4 text-xs">
              <div>
                <p className="text-[10px] font-bold tracking-widest text-[#e33b35] uppercase">Discount Summary</p>
                {discountTotal > 0 ? (
                  <div className="mt-1.5 space-y-1">
                    <p className="text-[#4a443e]">Original Amount (before discount): <strong className="tabular-nums">{moneyExact(originalAmount)}</strong></p>
                    {(lineDiscTotal > 0 || billDiscTotal > 0) && (
                      <p className="text-[11px] text-[#6d665d]">
                        {[
                          lineDiscTotal > 0 ? `Item Discounts: ${moneyExact(lineDiscTotal)}` : "",
                          disc1 > 0 ? `Bill Disc 1: ${moneyExact(disc1)}` : "",
                          disc2 > 0 ? `Bill Disc 2: ${moneyExact(disc2)}` : "",
                          pointsDisc > 0 ? `Points: ${moneyExact(pointsDisc)}` : "",
                        ].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    <p className="inline-block rounded-lg bg-emerald-50 px-2.5 py-1 font-bold text-emerald-800 ring-1 ring-emerald-200 tabular-nums">
                      YOU SAVED {moneyExact(discountTotal)} ({discountPercent.toFixed(2)}% OFF)
                    </p>
                  </div>
                ) : (
                  <p className="mt-1 text-[#5b554e]">Discount Applied: <strong>₹0.00 (0.00%)</strong> — no discount recorded.</p>
                )}
              </div>
              <div className="border-t border-[#e5dfd8] pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-bold tracking-widest text-[#141210] uppercase">GST &amp; Tax Details</p>
                  {store.gstin && <span className="font-mono text-[10px] font-medium text-[#5b554e]">GSTIN: {store.gstin}</span>}
                </div>
                {gst ? (
                  <div className="mt-2 overflow-hidden rounded-lg border border-[#e5dfd8] bg-white">
                    <table className="w-full border-collapse text-[11px]">
                      <thead>
                        <tr className="bg-[#f2ede7] text-[9.5px] font-bold tracking-wider text-[#5b554e] uppercase">
                          <th className="px-2 py-1.5 text-left">Rate</th>
                          <th className="px-2 py-1.5 text-right">Taxable</th>
                          <th className="px-2 py-1.5 text-right">CGST</th>
                          <th className="px-2 py-1.5 text-right">SGST</th>
                          <th className="px-2 py-1.5 text-right">Total GST</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#f0ece6]">
                        {gstSlabs.map((s) => (
                          <tr key={`${s.gstPercent}-${s.cgstPercent}-${s.sgstPercent}`}>
                            <td className="px-2 py-1 font-semibold text-[#141210]">GST {fmtPct(s.gstPercent)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{moneyExact(s.taxableValue)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{moneyExact(s.cgstAmount)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{moneyExact(s.sgstAmount)}</td>
                            <td className="px-2 py-1 text-right font-semibold tabular-nums">{moneyExact(s.gstAmount)}</td>
                          </tr>
                        ))}
                        <tr className="border-t border-[#d8d0c7] bg-[#faf8f6] font-bold text-[#141210]">
                          <td className="px-2 py-1.5">Sigma Total</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(gst.taxableValue)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(gst.cgstAmount)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{moneyExact(gst.sgstAmount)}</td>
                          <td className="px-2 py-1.5 text-right text-emerald-700 tabular-nums">{moneyExact(gst.gstAmount)}</td>
                        </tr>
                      </tbody>
                    </table>
                    {gst.returnGstAmount !== 0 && (
                      <p className="border-t border-[#f0ece6] bg-red-50 px-2 py-1 text-[10px] text-red-700">
                        Return GST adjustment: {moneyExact(gst.returnGstAmount)} (CGST {moneyExact(gst.returnCgstAmount)}, SGST {moneyExact(gst.returnSgstAmount)})
                      </p>
                    )}
                    {Math.abs((gst.cgstAmount + gst.sgstAmount) - gst.gstAmount) >= 0.005 && (
                      <p className="border-t border-[#f0ece6] px-2 py-1 text-[10px] text-[#7a736b]">
                        Note: Exact Sigma rounding shown verbatim (CGST + SGST = {moneyExact(gst.cgstAmount + gst.sgstAmount)}, header GST = {moneyExact(gst.gstAmount)}).
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    <p className="mt-1 text-[#4a443e]">
                      {store.gstin ? <>Store GSTIN: <strong className="font-mono">{store.gstin}</strong></> : "Store GSTIN: Configure in Admin → Settings"}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#5b554e]">GST included in price; detailed tax breakup unavailable</p>
                  </>
                )}
                <p className="mt-1.5 text-[10.5px] text-[#8a837a]">
                  Customer code &amp; address: outside approved 26-column Sigma scope.
                </p>
              </div>
            </div>

            <div className="flex flex-col justify-between overflow-hidden rounded-xl border border-[#e0d9d1]">
              <dl className="space-y-1.5 p-4 text-sm">
                {gst && gst.taxableValue > 0 && (
                  <div className="flex justify-between text-xs text-[#6d665d]"><dt>Taxable Value</dt><dd className="tabular-nums">{moneyExact(gst.taxableValue)}</dd></div>
                )}
                {gst && (
                  <div className="flex justify-between text-xs text-[#5b554e]">
                    <dt>CGST + SGST</dt>
                    <dd className="tabular-nums">{moneyExact(gst.cgstAmount)} + {moneyExact(gst.sgstAmount)} = <strong>{moneyExact(gst.gstAmount)}</strong></dd>
                  </div>
                )}
                {discountTotal > 0 && (
                  <div className="flex justify-between text-xs text-[#7a736b]"><dt>Original Amount</dt><dd className="tabular-nums">{moneyExact(originalAmount)}</dd></div>
                )}
                <div className="flex justify-between"><dt className="text-[#5b554e]">Subtotal</dt><dd className="tabular-nums">{moneyExact(subtotal)}</dd></div>
                {lineDiscTotal > 0 && (
                  <div className="flex justify-between text-xs font-medium text-emerald-700">
                    <dt>Item Discounts</dt>
                    <dd className="tabular-nums">− {moneyExact(lineDiscTotal)}</dd>
                  </div>
                )}
                {(!lineDiscTotal || billDiscTotal > 0) && (
                  <div className={`flex justify-between ${billDiscTotal > 0 ? "font-medium text-emerald-700" : "text-[#7a736b]"}`}>
                    <dt>{lineDiscTotal > 0 ? "Bill Discount" : "Discount"}{!lineDiscTotal && discountPercent > 0 ? ` (${discountPercent.toFixed(2)}%)` : ""}</dt>
                    <dd className="tabular-nums">{billDiscTotal > 0 ? `− ${moneyExact(billDiscTotal)}` : "₹0.00"}</dd>
                  </div>
                )}
                {Number(bill.otherCharges || 0) !== 0 && (
                  <div className="flex justify-between text-xs text-[#5b554e]"><dt>Other Charges</dt><dd className="tabular-nums">{moneyExact(bill.otherCharges)}</dd></div>
                )}
                {Number(bill.returns || 0) !== 0 && (
                  <div className="flex justify-between text-red-700"><dt>Exchange / Returns</dt><dd className="tabular-nums">{moneyExact(bill.returns)}</dd></div>
                )}
                {Number(bill.roundedOff || 0) !== 0 && (
                  <div className="flex justify-between text-xs text-[#7a736b]"><dt>Rounded off</dt><dd className="tabular-nums">{moneyExact(bill.roundedOff)}</dd></div>
                )}
              </dl>
              <div>
                <div className="flex items-center justify-between border-t-2 border-[#ff6514] bg-[#141210] px-4 py-3 text-white">
                  <span className="text-xs font-bold tracking-wider uppercase">Grand Total</span>
                  <span className="text-lg font-bold tabular-nums">{moneyExact(bill.netInvoiced ?? bill.total)}</span>
                </div>
                {Number(bill.roundingDelta || 0) !== 0 && (
                  <p className="bg-[#faf8f6] px-4 py-1.5 text-right text-[11px] text-[#7a736b]">
                    Invoice amount: {moneyExact(bill.invoiceAmount)} (rounding delta {moneyExact(bill.roundingDelta)})
                  </p>
                )}
              </div>
            </div>
          </div>

          <footer className="mt-7 flex flex-wrap items-center justify-between gap-2 border-t border-[#ece7e1] pt-4 text-[11px] text-[#7a736b]">
            <span className="font-semibold text-[#e33b35]">Thank you for shopping at {(store.storeName || "AD STYLES").toUpperCase()}!</span>
            <span>Original historical bill values preserved verbatim · Source: AD_STYLES2026 (Read-Only)</span>
          </footer>
        </div>
      </article>
    </div>
  );
}
