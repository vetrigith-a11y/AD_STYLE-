/* =====================================================================================
   LIVE PRODUCTS from the AD STYLE admin API (read-only)
   GET /api/public/website/products
   - Only products published in the admin appear (switched on for the website and linked to
     their original Sigma product).
   - Stock is live from the shop's billing system (Sigma). The API sends an availability
     status, not the stock numbers, except "Only N left" when stock is low.
   - A product without a confirmed price shows "Ask for price on WhatsApp" and is ordered
     on WhatsApp. An out-of-stock product cannot be added to the bag.
   Local development uses the backend on port 5000; production uses same-origin Vercel rewrites.
   ===================================================================================== */
import { setProducts } from './store.js';
import { toast } from '../scripts/core/utils.js';

var defaultApiBase=import.meta.env.DEV?(location.protocol+'//'+location.hostname+':5000'):'';
export var API_BASE=defaultApiBase;
export var ASKP='Ask for price on WhatsApp';
export var catalogReady=false;
export var catalogAvailable=false;
/* the shop's WhatsApp number from the admin settings (store.whatsapp); this is the number the site always used */
export var WA_NUM='918973545849';
function waNumber(n){n=String(n||'').replace(/\D/g,'');if(n.length===10)n='91'+n;return n.length>=11?n:'918973545849'}

export var NOPHOTO='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800"><rect width="600" height="800" fill="#e9e6e1"/><text x="300" y="410" font-family="sans-serif" font-size="30" fill="#8a857d" text-anchor="middle">Photo coming soon</text></svg>');

/* Photo and 3D paths saved in the admin:
   "img/x.webp"    -> this site's public/assets/images/x.webp
   "models/x.glb"  -> this site's public/assets/models/x.glb
   "/uploads/x.jpg" -> uploaded in the admin, served by the admin API
   https:// links stay as they are. */
function hasControlChar(s){for(var i=0;i<s.length;i++){if(s.charCodeAt(i)<32)return true}return false}
export function srcOf(u){
  u=String(u||'').trim();
  if(!u||hasControlChar(u))return '';
  if(/^https:\/\//i.test(u))return u;
  if(import.meta.env.DEV&&/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(u))return u;
  if(/^\/assets\//.test(u)&&!u.includes('..'))return u.replace(/\.(?:jpe?g|png)$/i,'.webp');
  if(/^img\//.test(u)&&!u.includes('..'))return '/assets/images/'+u.slice(4);
  if(/^models\//.test(u)&&!u.includes('..'))return '/assets/models/'+u.slice(7);
  if(u.charAt(0)==='/'&&u.charAt(1)!=='/'&&u.indexOf('\\')<0&&!u.includes('..')){var full=API_BASE+u;return /\.glb$/i.test(u)&&/^\/api\/public\/website\/models\//.test(u)?full+'?v=30a23c5':full}
  return '';
}

/* admin website category -> the site's section key */
var CATKEY={shirts:'shirts',tshirts:'tshirts',trousers:'pants',jeans:'jeans',shoes:'shoes'};

/* API product list -> the STORE shape the site's scripts use */
export function storeFrom(c){
  var S={shirts:[],tshirts:[],pants:[],jeans:[],shoes:[]};
  if(!c||!c.products)return S;
  c.products.forEach(function(p){
    var k=CATKEY[p.category];if(!k)return;
    var cols=(p.colours||[]).map(function(col){
      var v=(col.images||[]).map(function(im){return {l:im.label||'',f:srcOf(im.src),m:im.fit?'fit':'fill'}}).filter(function(x){return x.f});
      var o={n:col.name||p.colour||'',c:col.hex||'#cccccc',v:v};
      if(col.rack)o.rack=col.rack;
      if(k==='shoes')o.g=col.name||'';
      return o;
    });
    if(!cols.length)cols=[{n:p.colour||'',c:'#cccccc',v:[]}];
    var gallery=(p.images&&p.images.gallery||[]).map(function(src,i){return {l:'Gallery '+(i+1),f:srcOf(src),m:'fill'}}).filter(function(x){return x.f});
    gallery.forEach(function(image){
      if(!cols[0].v.some(function(view){return view.f===image.f}))cols[0].v.push(image);
    });
    cols.forEach(function(col){if(!col.v.length)col.v=[{l:'Photo coming soon',f:NOPHOTO,m:'fill'}]});
    var out=p.availability&&p.availability.status==='out_of_stock';
    S[k].push({id:p.id,cat:k,kind:p.kind||undefined,type:p.type||undefined,sub:p.sub||undefined,code:p.code,name:p.name,
      price:p.price,mrp:p.mrp,fabric:p.fabric||'',fit:p.fit||'',badge:p.badge||undefined,desc:p.description||'',
      det:(p.details||[]).map(function(d){return [d.label,d.value]}),cols:cols,sizes:p.sizes||[],
      avail:p.availability||{status:'unknown',label:'Ask in store for stock'},buy:p.purchasable===true,
      oos:out?(p.sizes&&p.sizes.length?p.sizes:null):undefined,rail:p.featuredOnRail===true,railOrder:p.railOrder||0,model3d:p.model3d||null});
  });
  return S;
}

/* Loads the published products into STORE/ITEMS.
   Honors Vercel Edge / HTTP cache (max-age=30, stale-while-revalidate=300) so repeat & fresh
   visits load fast instead of forcing a slow origin round trip via cache:'no-store'.
   Retries once on transient timeout/5xx and falls back to the last cached snapshot if offline. */
var CATALOG_CACHE_KEY='adsCatalogCacheV1';
var CATALOG_CACHE_MAX_AGE_MS=6*60*60*1000;
function readCatalogCache(){
  try{
    var raw=JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY)||'null');
    if(!raw||!raw.data||!raw.ts||(Date.now()-raw.ts)>CATALOG_CACHE_MAX_AGE_MS)return null;
    return raw.data;
  }catch(e){return null}
}
function writeCatalogCache(c){
  try{if(c&&Array.isArray(c.products)&&c.products.length)localStorage.setItem(CATALOG_CACHE_KEY,JSON.stringify({ts:Date.now(),data:c}))}catch(e){}
}
function fetchCatalogOnce(timeoutMs){
  var ctl=window.AbortController?new AbortController():null,tm=setTimeout(function(){ctl&&ctl.abort()},timeoutMs);
  return fetch(API_BASE+'/api/public/website/products',{headers:{Accept:'application/json'},cache:'default',signal:ctl&&ctl.signal})
    .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})
    .finally(function(){clearTimeout(tm)});
}
export function loadCatalog(){
  return fetchCatalogOnce(12000)
    .catch(function(){return fetchCatalogOnce(15000)})
    .then(function(c){
      WA_NUM=waNumber(c&&c.store&&c.store.whatsapp);
      setProducts(storeFrom(c));
      writeCatalogCache(c);
      catalogAvailable=Boolean(c);
      return c;
    })
    .catch(function(e){
      console.warn('[catalog] Could not load products from '+API_BASE+': '+(e&&e.message||e));
      var cached=readCatalogCache();
      if(cached){
        WA_NUM=waNumber(cached&&cached.store&&cached.store.whatsapp);
        setProducts(storeFrom(cached));
        catalogAvailable=true;
        toast('Showing recently saved catalogue while live stock reconnects.');
        return cached;
      }
      setProducts({});
      toast('The product catalogue is temporarily unavailable. Please try again later.');
      return null;
    })
    .finally(function(){catalogReady=true;window.dispatchEvent(new CustomEvent('catalog:ready'))});
}
