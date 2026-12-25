/* Contact section: shop details, call / WhatsApp / directions, and the footer. */
import Footer from './Footer.jsx'

export default function Contact() {
  return (
    <>
    <section className="band dark open" id="contact">
      <div className="wrap">
        <div className="flogo" role="img" aria-label="AD Styles"><svg viewBox="0 0 692 180" aria-hidden="true" focusable="false"><use href="#lg-full" /></svg></div>
        <div className="vgrid">
          <div>
            <p className="eyebrow rv">Contact</p>
            <h2 className="h2 rv" style={{ '--i': '1' }}>Come in, <em>have a look.</em></h2>
            <p className="lead rv" style={{ '--i': '2' }}>Found something you like? Pick it here, then come to the shop, call us or message on WhatsApp and we will keep it ready for you.</p>
          </div>
          <dl className="dl rv" style={{ '--i': '2' }}>
            <div><dt>Shop</dt><dd>AD STYLES</dd></div>
            <div><dt>Address</dt><dd>Tennur, Trichy<br />Tamil Nadu</dd></div>
            <div><dt>Phone</dt><dd className="phone"><span id="ph">+91 89735 45849</span><button className="btn sm" type="button" id="copy-ph">Copy</button></dd></div>
            <div><dt>Instagram</dt><dd><a href="https://www.instagram.com/adstyles_official" target="_blank" rel="noopener noreferrer">@adstyles_official</a></dd></div>
            <div className="cact">
              <a className="btn solid" href="tel:+918973545849">Call now</a>{' '}
              <a className="btn" href="https://wa.me/918973545849" target="_blank" rel="noopener noreferrer">WhatsApp</a>{' '}
              <a className="btn" href="https://maps.google.com/maps/search/AD%20Styles/@10.81703558,78.68194353,17z?hl=en" target="_blank" rel="noopener noreferrer">Directions</a>{' '}
              <a className="btn" href="https://www.instagram.com/adstyles_official" target="_blank" rel="noopener noreferrer">Instagram</a>
            </div>
          </dl>
        </div>
        <Footer />
      </div>
    </section>
    </>
  )
}
