/* Starts the site's behaviour once React has put the page markup in the document.
   The order below is the order in which the original inline <script> blocks ran. */
import { initPerfMeter } from './core/perfMeter.js';
import { initSmoothScroll } from './core/smoothScroll.js';
import { loadCatalog } from '../data/catalog.js';
import { initCart, restoreCart, renderCart } from './shop/cart.js';
import { restoreWish } from './shop/wishlist.js';
import { initProductViewer } from './shop/productViewer.js';
import { initRooms } from './shop/rooms.js';
import { initShoeWall } from './shop/shoeWall.js';
import { initRack3D } from './three/rack3D.js';
import { initStudio3D } from './three/studio3D.js';
import { initMarquee } from './marquee.js';
import { initContact } from './contact.js';
import { initHero } from './hero.js';
import { initNav, syncNavSections, onScroll } from './nav.js';

let started = false;

export function initSite() {
  if (started) return;   // the page is built once; never wire the same elements twice
  started = true;

  /* first script: frame meter (#perf only) + smooth scrolling (GSAP ScrollTrigger + Lenis) */
  initPerfMeter();
  initSmoothScroll();

  /* Boot the non-catalogue shell immediately (0 ms) so the hero logo, nav, menu,
     marquee, contact section, bag and viewer are live on the very first frame —
     never blocked waiting for /api/public/website/products. */
  initCart();             // bag + saved drawer
  initProductViewer();    // product page / quick view
  initMarquee();
  initContact();
  initHero();             // logo assembles on scroll
  initNav();              // nav highlight, menu, reveals
  renderCart();
  onScroll();

  /* Fetch live published products in parallel (cached at Vercel edge for 30s/300s SWR),
     then mount the product-dependent sections once data arrives. */
  return loadCatalog().then(startCatalogSections);
}

let catalogMounted = false;
function startCatalogSections(){
  if (catalogMounted) return;
  catalogMounted = true;
  restoreWish();
  restoreCart();
  initRooms();            // shirts + T-shirts rooms (3D T-shirt rail), trousers + jeans grids
  initShoeWall();         // shoes: the sneaker wall + 3D walk into the store
  initRack3D();           // the rack: 3D garment on a hanger
  initStudio3D();         // 3D Studio: rigged avatar + garments
  syncNavSections();      // hide empty categories, point hero CTA to first visible section
  renderCart();
  onScroll();
}
