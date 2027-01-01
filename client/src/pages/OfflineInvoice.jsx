import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { downloadBillPdf } from "../lib/billPdf.js";
import { dateTime, moneyExact, num } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";

/** Print-ready & PDF-downloadable Offline Shop Bill (exact historical Sigma values). */
export default function OfflineInvoice() {
  const { billNo } = useParams();
  const decodedBillNo = billNo || "";
  const { data, error } = useApi(`/sigma/bills/${encodeURIComponent(decodedBillNo)}`);

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.background;
    root.style.background = "#f3f1ee";
    document.title = data?.bill ? `Bill ${data.bill.billNo} — AD STYLE` : "Offline Bill — AD STYLE";
    return () => {
      root.style.background = previous;
      document.title = "AD STYLE Admin";
    };
  }, [data]);

  if (error) return <p className="p-10 text-center text-sm text-red-700">{error.message}</p>;
  if (!data?.bill) return <div className="grid min-h-dvh place-items-center bg-[#f3f1ee]"><Loader2 className="size-6 animate-spin text-[#ff6514]" /></div>;

  const { bill } = data;
  const items = Array.isArray(bill.items) ? bill.items : [];
  const subtotal = Number(bill.subtotal || 0);
  const discountTotal = Number(bill.discounts?.total || 0);
  const discountPercent = Number(bill.discountPercent || (subtotal > 0 && discountTotal > 0 ? Math.round((discountTotal / subtotal) * 10000) / 100 : 0));
  const customer = bill.customer || {};
  const customerName = customer.name || bill.customerLabel || "Walk-in Customer";
  const customerType = customer.customerType || (customer.linked ? "Shop Customer" : "Walk-in Customer");
  const paymentMethods = bill.payments?.methods || [];

  return (
    <div className="min-h-dvh bg-[#f3f1ee] px-4 py-8 text-[#1b1917] print:bg-white print:p-0">
      <div className="no-print mx-auto mb-5 flex max-w-3xl flex-wrap items-center justify-between gap-3">
        <Link to={`/orders?channel=offline&bill=${encodeURIComponent(bill.billNo)}`} className="inline-flex items-center gap-1.5 text-sm text-[#5b554e] hover:text-black">
          <ArrowLeft className="size-4" /> Back to Offline Bills
        </Link>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => downloadBillPdf(bill)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#ff6514] px-4 py-2 text-sm font-medium text-white hover:bg-[#e85509]"
          >
            <Download className="size-4" /> Download PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#1b1917] px-4 py-2 text-sm font-medium text-white hover:bg-black"
          >
            <Printer className="size-4" /> Print Bill
          </button>
        </div>
      </div>

      <article className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.35)] sm:p-10 print:max-w-none print:rounded-none print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-[#e8e3dc] pb-6">
          <div>
            <p className="font-display text-2xl font-semibold tracking-[0.14em]">AD STYLE</p>
            <p className="text-xs text-[#7a736b]">Step into Style · Tiruchirappalli</p>
            <p className="mt-2 text-xs text-[#5b554e]">Physical Store Bill (Read-Only from Sigma `AD_STYLES2026`)</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-light tracking-wide text-[#ff6514]">SHOP BILL</p>
            <dl className="mt-2 space-y-1 text-xs">
              <div><dt className="inline text-[#7a736b]">Bill no. </dt><dd className="inline font-mono font-semibold">{bill.billNo}</dd></div>
              <div><dt className="inline text-[#7a736b]">Date </dt><dd className="inline">{dateTime(bill.date)}</dd></div>
              <div><dt className="inline text-[#7a736b]">Type </dt><dd className="inline">{bill.billType || "Cash Bill"}</dd></div>
            </dl>
          </div>
        </header>

        <section className="grid gap-6 py-6 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-[10px] font-semibold tracking-widest text-[#7a736b] uppercase">Customer</p>
            <p className="font-semibold">{customerName}</p>
            <p className="text-xs text-[#5b554e]">Type: {customerType}</p>
            {customer.phone && <p className="text-sm text-[#5b554e]">Mobile: {customer.phone}</p>}
            {customer.customerCode
              ? <p className="text-xs text-[#5b554e]">Customer code: {customer.customerCode}</p>
              : <p className="mt-0.5 text-[11px] text-[#8a837a]">Customer code / address unavailable in approved Sigma scope.</p>}
          </div>
          <div>
            <p className="mb-1 text-[10px] font-semibold tracking-widest text-[#7a736b] uppercase">Payment Method</p>
            {paymentMethods.length > 0 ? paymentMethods.map((m) => (
              <p key={m.key} className="text-sm text-[#5b554e]">
                {m.label}{paymentMethods.length > 1 ? `: ${moneyExact(m.amount)}` : ""}
              </p>
            )) : <p className="text-sm text-[#5b554e]">Not recorded</p>}
          </div>
        </section>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-sm">
            <thead>
              <tr className="border-y border-[#e8e3dc] text-[10px] tracking-widest text-[#7a736b] uppercase">
                <th className="py-2.5 font-semibold">#</th>
                <th className="py-2.5 font-semibold">Product</th>
                <th className="py-2.5 font-semibold">Code</th>
                <th className="py-2.5 text-right font-semibold">Qty</th>
                <th className="py-2.5 text-right font-semibold">Price</th>
                <th className="py-2.5 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={6} className="py-6 text-center text-xs text-[#7a736b]">No line items recorded on this bill.</td></tr>
              ) : items.map((item, idx) => (
                <tr key={`${item.aid || item.sku || idx}-${idx}`} className="border-b border-[#f0ece6]">
                  <td className="py-2.5 text-xs text-[#7a736b] tabular-nums">{item.lineNo || idx + 1}</td>
                  <td className="py-2.5">
                    <p className="font-medium">{item.name}{item.type === "return" ? " (Return)" : ""}</p>
                    {(item.size || item.colour) && (
                      <p className="text-xs text-[#7a736b]">{[item.size ? `Size ${item.size}` : "", item.colour].filter(Boolean).join(" · ")}</p>
                    )}
                  </td>
                  <td className="py-2.5 font-mono text-xs text-[#5b554e]">{item.sku || item.productId || "—"}</td>
                  <td className="py-2.5 text-right tabular-nums">{num(item.quantity)}</td>
                  <td className="py-2.5 text-right tabular-nums">{moneyExact(item.unitPrice)}</td>
                  <td className="py-2.5 text-right font-medium tabular-nums">{moneyExact(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-6 flex justify-end">
          <dl className="w-full max-w-72 space-y-1.5 text-sm">
            {discountTotal > 0 && (
              <div className="flex justify-between text-xs text-[#7a736b]"><dt>Original Amount (before discount)</dt><dd className="tabular-nums">{moneyExact(subtotal)}</dd></div>
            )}
            <div className="flex justify-between"><dt className="text-[#7a736b]">Subtotal</dt><dd className="tabular-nums">{moneyExact(subtotal)}</dd></div>
            {discountTotal > 0 && (
              <div className="flex justify-between text-emerald-700"><dt>Discount ({discountPercent.toFixed(2)}%)</dt><dd className="tabular-nums">− {moneyExact(discountTotal)}</dd></div>
            )}
            {Number(bill.returns || 0) !== 0 && (
              <div className="flex justify-between text-red-700"><dt>Exchange / Returns</dt><dd className="tabular-nums">{moneyExact(bill.returns)}</dd></div>
            )}
            {Number(bill.roundedOff || 0) !== 0 && (
              <div className="flex justify-between text-xs text-[#7a736b]"><dt>Rounded off</dt><dd className="tabular-nums">{moneyExact(bill.roundedOff)}</dd></div>
            )}
            <div className="flex justify-between border-t border-[#e8e3dc] pt-2 text-base font-semibold">
              <dt>Grand Total (Net Invoiced)</dt>
              <dd className="tabular-nums">{moneyExact(bill.netInvoiced ?? bill.total)}</dd>
            </div>
            {Number(bill.roundingDelta || 0) !== 0 && (
              <p className="pt-1 text-right text-[11px] text-[#7a736b]">
                Invoice amount: {moneyExact(bill.invoiceAmount)} (rounding delta {moneyExact(bill.roundingDelta)})
              </p>
            )}
          </dl>
        </div>

        <footer className="mt-8 border-t border-[#e8e3dc] pt-4 text-[11px] text-[#7a736b]">
          Original historical bill values preserved verbatim. Generated read-only from AD STYLE Admin.
        </footer>
      </article>
    </div>
  );
}
