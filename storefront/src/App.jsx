import { lazy, Suspense, useEffect } from 'react'
import LogoDefs from './components/LogoDefs.jsx'
import ScrollProgress from './components/ScrollProgress.jsx'
import Navbar from './components/Navbar.jsx'
import Homepage from './components/Homepage.jsx'
import ProductDetails from './components/ProductDetails.jsx'
import BagDrawer from './components/BagDrawer.jsx'
import Toast from './components/Toast.jsx'
import { initSite } from './scripts/site.js'

const CustomerModals = lazy(() => import('./components/CustomerModals.jsx'))
const SearchModal = lazy(() => import('./components/SearchModal.jsx'))

/* The markup is rendered once by React. The site's original scripts (3D rack, 3D Studio, shop,
   bag, product page, scroll effects) then take over these elements, exactly as on the HTML site.
   App has no state, so React never re-renders and never undoes what those scripts draw. */
export default function App() {
  useEffect(() => {
    initSite()
  }, [])

  return (
    <>
      <LogoDefs />
      <a className="sr-only" href="#sec-shirts">Skip to content</a>
      <ScrollProgress />
      <Navbar />
      <Homepage />
      <ProductDetails />
      <BagDrawer />
      <Toast />
      <Suspense fallback={null}>
        <SearchModal />
        <CustomerModals />
      </Suspense>
    </>
  )
}
