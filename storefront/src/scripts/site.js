/* Starts the site's behaviour once React has put the page markup in the document.
   The order below is the order in which the original inline <script> blocks ran. */
import { initPerfMeter } from './core/perfMeter.js';
import { initSmoothScroll } from './core/smoothScroll.js';
import { loadCatalog } from '../data/catalog.js';
import { initCart, renderCart } from './shop/cart.js';
import { restoreWish } from './shop/wishlist.js';
import { initProductViewer } from './shop/productViewer.js';
import { initRooms } from './shop/rooms.js';
import { initShoeWall } from './shop/shoeWall.js';
import { initRack3D } from './three/rack3D.js';
import { initStudio3D } from './three/studio3D.js';
import { initMarquee } from './marquee.js';
import { initContact } from './contact.js';
import { initHero } from './hero.js';
import { initNav, onScroll } from './nav.js';

let started = false;

export function initSite() {
  if (started) return;   // the page is built once; never wire the same elements twice
  started = true;

  /* first script: frame meter (#perf only) + smooth scrolling (GSAP ScrollTrigger + Lenis) */
  initPerfMeter();
  initSmoothScroll();

  /* the published products come from the admin API first (the original page loaded its catalogue
     before the main script too); then the main script runs as before */
  return loadCatalog().then(startShop);
}

function startShop(){
  /* main script */
  restoreWish();
  initCart();             // bag + saved drawer
  initProductViewer();    // product page / quick view
  initRooms();            // shirts + T-shirts rooms (3D T-shirt rail), trousers + jeans grids
  initShoeWall();         // shoes: the sneaker wall + 3D walk into the store
  initRack3D();           // the rack: 3D garment on a hanger
  initStudio3D();         // 3D Studio: rigged avatar + garments
  initMarquee();
  initContact();
  initHero();             // logo assembles on scroll
  initNav();              // nav highlight, menu, reveals

  /* boot */
  renderCart();
  onScroll();
}
