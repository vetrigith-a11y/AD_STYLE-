/* Top bar: logo, section links, saved items, bag and the phone menu button. */
export default function Navbar() {
  return (
    <>
    <header className="nav" id="nav">
      <a className="brand" href="/#hero" data-go="hero" aria-label="AD STYLES, back to top"><svg viewBox="0 0 692 180" aria-hidden="true" focusable="false"><use className="hx-ad" href="#lg-full" clipPath="url(#hx-ad-clip)" /><use href="#lg-full" /></svg></a>
      <ul id="navlinks">
        <li className="nav-pill-li" aria-hidden="true"><i className="nav-pill" id="nav-pill"></i></li>
        <li><a href="/#hero" data-go="hero">Home</a></li>
        <li><a href="/#sec-shirts" data-go="sec-shirts">Shirts</a></li>
        <li><a href="/#sec-tshirts" data-go="sec-tshirts">T-Shirts</a></li>
        <li><a href="/#sec-pants" data-go="sec-pants">Trousers</a></li>
        <li><a href="/#sec-jeans" data-go="sec-jeans">Jeans</a></li>
        <li><a href="/shoes" data-go="sec-shoes">Shoes</a></li>
        <li><a href="/#st-app" data-go="st-app">3D Studio</a></li>
        <li><a href="/#contact" data-go="contact">Contact</a></li>
        <li className="mobile-account"><button type="button" data-account-open>Sign in / Create account</button></li>
      </ul>
      <div className="navr">
        <button className="srchbtn" type="button" id="search-open" aria-label="Search products" title="Search (Ctrl+K)">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
            <circle cx="11" cy="11" r="6.8" fill="none" stroke="currentColor" strokeWidth="2.1" />
            <path d="m19.5 19.5-3.4-3.4" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
          </svg>
        </button>{' '}
        <button className="loginbtn" type="button" id="account-open" aria-label="Sign in or create account">Sign in</button>{' '}
        <button className="heartbtn" type="button" id="wish-open" aria-label="Saved items"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 20.6 4.6 13.4a4.9 4.9 0 0 1 0-7 5 5 0 0 1 7 0l.4.4.4-.4a5 5 0 0 1 7 0 4.9 4.9 0 0 1 0 7z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg><b id="wish-n">0</b></button>{' '}
        <button className="bagbtn" type="button" id="bag-open" aria-label="Open bag">Bag <b id="bag-n">0</b></button>{' '}
        <button className="burger" type="button" id="burger" aria-expanded="false" aria-controls="navlinks">Menu</button>
      </div>
    </header>
    <nav className="mdock" id="mdock" aria-label="Mobile quick navigation">
      <div className="mdock-track" id="mdock-track">
        <i className="mdock-pill" id="mdock-pill" aria-hidden="true"></i>
        <a href="/#hero" data-go="hero">Home</a>
        <a href="/#sec-shirts" data-go="sec-shirts">Shirts</a>
        <a href="/#sec-tshirts" data-go="sec-tshirts">T-Shirt</a>
        <a href="/#sec-pants" data-go="sec-pants">Trousers</a>
        <a href="/#sec-jeans" data-go="sec-jeans">Jeans</a>
        <a href="/shoes" data-go="sec-shoes">Shoes</a>
        <a href="/#st-app" data-go="st-app">3D</a>
      </div>
    </nav>
    </>
  )
}
