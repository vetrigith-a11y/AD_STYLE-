/* Product details: the full product page and quick view dialog (scripts/shop/productViewer.js). */
export default function ProductDetails() {
  return (
    <>
    <div className="viewer" id="viewer" role="dialog" aria-modal="true" aria-labelledby="v-name" aria-hidden="true">
      <div className="vbar">
        <button className="vback" type="button" id="v-back">&larr; <span>Back to shop</span></button>
        <p className="vcrumb" id="v-crumb"></p>
        <button className="bagbtn" type="button" id="v-bag" aria-label="Open bag">Bag <b id="v-bag-n">0</b></button>
      </div>
      <div className="vwrap">
        <div className="vstage">
          <div className="vgal">
            <div className="vthumbs" id="vthumbs" role="group" aria-label="Product photos"></div>
            <div className="vmain" id="vmain">
              <img id="vimg" alt="" draggable="false" />{' '}
              <button className="vnav prev" type="button" id="v-prev" aria-label="Previous photo">&lsaquo;</button>{' '}
              <button className="vnav next" type="button" id="v-next" aria-label="Next photo">&rsaquo;</button>{' '}
              <span className="vcap" id="vcap"></span>
              <div className="vzoom" role="group" aria-label="Zoom">
                <button type="button" id="vz-out" aria-label="Zoom out">&minus;</button>{' '}
                <span id="vz-val">100%</span>{' '}
                <button type="button" id="vz-in" aria-label="Zoom in">+</button>
              </div>
            </div>
          </div>
        </div>
        <aside className="vside">
          <button className="vclose" type="button" id="v-close" aria-label="Close">&times;</button>
          <p className="eyebrow" id="v-code"></p>
          <h3 id="v-name"></h3>
          <p className="vprice" id="v-price"></p>
          <p className="vspec" id="v-spec"></p>
          <div className="vblk"><div className="plabel">Colour <span id="v-colname"></span></div><div className="sws" id="v-cols"></div></div>
          <div className="vblk"><div className="plabel"><span id="v-sizelabel" style={{ color: 'inherit' }}>Size</span> <span id="v-sizenote"></span></div><div className="szs" id="v-sizes"></div></div>
          <div className="vblk"><div className="plabel">Quantity</div><div className="qty vqty"><button type="button" data-vq="-1" aria-label="Fewer">&minus;</button><span id="v-qty">1</span><button type="button" data-vq="1" aria-label="More">+</button></div></div>
          <div className="vact">
            <button className="btn solid" type="button" id="v-add">Add to cart</button>{' '}
            <button className="btn vwish" type="button" id="v-wishbtn" aria-pressed="false" aria-label="Save to wishlist"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 20.6 4.6 13.4a4.9 4.9 0 0 1 0-7 5 5 0 0 1 7 0l.4.4.4-.4a5 5 0 0 1 7 0 4.9 4.9 0 0 1 0 7z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg> Save</button>
          </div>
          <button className="btn wa" id="v-wa" type="button">Checkout / Pay now</button>{' '}
          <a className="vfull" id="v-full" href="#" hidden>View full details &rarr;</a>
          <ul className="vdeliv"><li>Pick up from the shop in Tennur, Trichy</li><li>Delivery on request, arranged on WhatsApp</li><li>Come in and try it on before you buy</li></ul>
          <div className="vdet" id="v-det"></div>
          <p className="vnote">Sample prices and sizes. Ask at the shop for today&rsquo;s stock.</p>
        </aside>
      </div>
      <section className="vrel" id="v-rel" aria-label="More products"></section>
    </div>
    </>
  )
}
