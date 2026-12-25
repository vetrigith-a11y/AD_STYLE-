/* Bag and saved-items drawer with its backdrop (scripts/shop/cart.js). */
export default function BagDrawer() {
  return (
    <>
    <div className="scrim" id="scrim"></div>
    <aside className="drawer" id="drawer" role="dialog" aria-modal="true" aria-label="Your bag" aria-hidden="true">
      <div className="dhead"><div className="dtabs" role="group" aria-label="Bag or saved"><button type="button" data-dm="bag" aria-pressed="true">Bag <b id="dt-bag">0</b></button><button type="button" data-dm="saved" aria-pressed="false">Saved <b id="dt-saved">0</b></button></div><button className="round" type="button" id="bag-close" aria-label="Close">&times;</button></div>
      <div className="dlist" id="dlist"></div>
      <div className="dfoot" id="dfoot">
        <div className="dtot">Total <span id="dtot">&#8377;0</span></div>
        <button className="btn solid brand" type="button" id="checkout">Checkout / Pay now</button>{' '}
        <button className="btn sm" type="button" id="bag-clear">Clear bag</button>
        <p>Secure online checkout via Razorpay (UPI, Cards, Net Banking, Wallets).</p>
      </div>
    </aside>
    </>
  )
}
