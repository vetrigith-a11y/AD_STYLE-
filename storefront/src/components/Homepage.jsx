/* Homepage: every section of the one-page shop, in the original order. */
import Header from './Header.jsx'
import Marquee from './Marquee.jsx'
import Rack3D from './Rack3D.jsx'
import ProductListing from './ProductListing.jsx'
import Studio3D from './Studio3D.jsx'
import Contact from './Contact.jsx'

export default function Homepage() {
  return (
    <main id="top">
      <Header />
      <Marquee />
      <Rack3D />
      <ProductListing />
      <Studio3D />
      <Contact />
    </main>
  )
}
