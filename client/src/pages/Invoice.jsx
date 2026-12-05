import { ArrowLeft, Loader2, Printer } from "lucide-react";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { date, money, moneyExact, PAYMENT_METHOD_LABELS, titleCase } from "../lib/format.js";
import { useApi } from "../lib/hooks.js";

/** Print-ready invoice on a white page. "Download" uses the browser's Save as PDF. */
export default function Invoice() {
  const { id } = useParams();
  const { data, error } = useApi(`/orders/${id}`);
  const { data: settingsData } = useApi("/settings");

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.background;
    root.style.background = "#f3f1ee";
    document.title = data ? `Invoice ${data.order.orderNumber}` : "Invoice";
    return () => {
      root.style.background = previous;
      document.title = "AD STYLE Admin";
    };
  }, [data]);

  if (error) return <p className="p-10 text-center text-sm text-red-700">{error.message}</p>;
  if (!data || !settingsData) return <div className="grid min-h-dvh place-items-center bg-[#f3f1ee]"><Loader2 className="size-6 animate-spin text-[#ff6514]" /></div>;

  const { order } = data;
  const store = settingsData.settings;
  const address = order.shippingAddress;

  return (
    <div className="min-h-dvh bg-[#f3f1ee] px-4 py-8 text-[#1b1917] print:bg-white print:p-0">
      <div className="no-print mx-auto mb-5 flex max-w-3xl flex-wrap items-center justify-between gap-3">
        <Link to={`/orders/${order._id}`} className="inline-flex items-center gap-1.5 text-sm text-[#5b554e] hover:text-black"><ArrowLeft className="size-4" /> Back to order</Link>
        <div className="flex items-center gap-3">
          <span className="hidden text-xs text-[#7a736b] sm:inline">To download, choose “Save as PDF” in the print dialog.</span>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-xl bg-[#1b1917] px-4 py-2 text-sm font-medium text-white hover:bg-black">
            <Printer className="size-4" /> Print / Save PDF
          </button>
        </div>
      </div>

      <article className="mx-auto max-w-3xl rounded-2xl bg-white p-6 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.35)] sm:p-10 print:max-w-none print:rounded-none print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-[#e8e3dc] pb-6">
          <div>
            {store.logo ? <img src={store.logo} alt="" className="mb-3 h-12 w-auto" /> : null}
            <p className="font-display text-2xl font-semibold tracking-[0.14em]">{(store.storeName || "AD STYLE").toUpperCase()}</p>
            <p className="text-xs text-[#7a736b]">{store.tagline}</p>
            <p className="mt-3 whitespace-pre-line text-xs leading-relaxed text-[#5b554e]">
              {[store.address, store.email, store.phone, store.gstin && `GSTIN: ${store.gstin}`].filter(Boolean).join("\n")}
            </p>
          </div>
          <div className="text-right">
            <p className="text-3xl font-light tracking-wide text-[#ff6514]">INVOICE</p>
            <dl className="mt-3 space-y-1 text-xs">
              <div><dt className="inline text-[#7a736b]">Invoice no. </dt><dd className="inline font-semibold">{order.orderNumber}</dd></div>
              <div><dt className="inline text-[#7a736b]">Date </dt><dd className="inline">{date(order.createdAt)}</dd></div>
              <div><dt className="inline text-[#7a736b]">Status </dt><dd className="inline">{titleCase(order.status)}</dd></div>
            </dl>
          </div>
        </header>

        <section className="grid gap-6 py-6 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-[10px] font-semibold tracking-widest text-[#7a736b] uppercase">Bill to</p>
            <p className="font-medium">{order.customerSnapshot.name}</p>
            <p className="text-sm text-[#5b554e]">{order.customerSnapshot.email}</p>
            {order.customerSnapshot.phone && <p className="text-sm text-[#5b554e]">{order.customerSnapshot.phone}</p>}
          </div>
          <div>
            <p className="mb-1.5 text-[10px] font-semibold tracking-widest text-[#7a736b] uppercase">Ship to</p>
            <address className="text-sm not-italic leading-relaxed text-[#5b554e]">
              <span className="font-medium text-[#1b1917]">{address.fullName}</span><br />
              {address.line1}{address.line2 && `, ${address.line2}`}<br />
              {address.city}, {address.state} {address.postalCode}, {address.country}<br />
              {address.phone}
            </address>
          </div>
        </section>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead>
              <tr className="border-y border-[#e8e3dc] text-[10px] tracking-widest text-[#7a736b] uppercase">
                <th className="py-2.5 font-semibold">Item</th>
                <th className="py-2.5 font-semibold">SKU</th>
                <th className="py-2.5 text-right font-semibold">Qty</th>
                <th className="py-2.5 text-right font-semibold">Price</th>
                <th className="py-2.5 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr key={String(item.variantId)} className="border-b border-[#f0ece6]">
                  <td className="py-3">
                    <p className="font-medium">{item.name}</p>
                    <p className="text-xs text-[#7a736b]">{item.colorName} · Size {item.size}</p>
                  </td>
                  <td className="py-3 font-mono text-xs text-[#5b554e]">{item.sku}</td>
                  <td className="py-3 text-right">{item.quantity}</td>
                  <td className="py-3 text-right">{moneyExact(item.unitPrice)}</td>
                  <td className="py-3 text-right font-medium">{moneyExact(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-6 flex flex-wrap justify-between gap-6">
          <div className="text-xs text-[#5b554e]">
            <p className="mb-1 text-[10px] font-semibold tracking-widest text-[#7a736b] uppercase">Payment</p>
            <p>{PAYMENT_METHOD_LABELS[order.payment.method]} · {titleCase(order.payment.status)}</p>
            {order.payment.transactionId && <p>Ref: {order.payment.transactionId}</p>}
            {order.shipping?.trackingNumber && <p className="mt-2">Shipped via {order.shipping.carrier} · {order.shipping.trackingNumber}</p>}
          </div>
          <dl className="w-full max-w-64 space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-[#7a736b]">Subtotal</dt><dd>{moneyExact(order.subtotal)}</dd></div>
            {order.discount > 0 && <div className="flex justify-between"><dt className="text-[#7a736b]">Discount{order.couponCode && ` (${order.couponCode})`}</dt><dd>− {moneyExact(order.discount)}</dd></div>}
            <div className="flex justify-between"><dt className="text-[#7a736b]">Shipping</dt><dd>{order.shippingFee ? moneyExact(order.shippingFee) : "Free"}</dd></div>
            <div className="flex justify-between border-t border-[#e8e3dc] pt-2 text-base font-semibold"><dt>Total</dt><dd>{money(order.total)}</dd></div>
          </dl>
        </div>

        {store.invoiceFooter && <p className="mt-10 border-t border-[#e8e3dc] pt-5 text-center text-xs text-[#7a736b]">{store.invoiceFooter}</p>}
      </article>
    </div>
  );
}
