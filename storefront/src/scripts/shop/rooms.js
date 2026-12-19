import { $, pad } from '../core/utils.js';
import { RACKS, buildRack, rackPieces } from './showrooms.js';
import { STORE } from '../../data/store.js';
import { buildRail3D } from '../three/tshirtRail3D.js';
import { listShop, shopSection } from './listing.js';

export function initRooms(){
(function buildRooms(){
  var host=$('rooms');
  ['shirts','tshirts'].forEach(function(key){
    var c=RACKS[key],items=STORE[key],sec=document.createElement('section');
    /* no rail when no published piece of this collection is on the rail (set per product in the admin) */
    var noRail=c.noRail||!rackPieces(key).length;
    sec.className='band room '+c.theme+' open';sec.id='sec-'+key;sec.setAttribute('aria-labelledby','h-'+key);
    sec.innerHTML=
      '<div class="wrap"><div class="sechead"><div>'+
      '<p class="eyebrow rv">0'+c.n+' / 05 &middot; Collection</p>'+
      '<h2 class="h2 rv" id="h-'+key+'" style="--i:1">'+c.hl+'</h2>'+
      '<p class="lead rv" style="--i:2">'+c.lead+'</p></div>'+
      '<div class="rcount rv" style="--i:3"><b>'+pad(items.length)+'</b>styles</div></div></div>'+
      (noRail?'':'<div class="rackwrap" id="rw-'+key+'"></div>')+
      '<div class="wrap">'+(noRail?'':'<p class="rhint">Slide along the rail &middot; tap any piece for photos, sizes and price</p>')+'<div class="shopbody"></div></div>';
    host.appendChild(sec);
    if(!noRail)(key==='tshirts'?buildRail3D:buildRack)(key,sec.querySelector('.rackwrap'));
    listShop(sec.querySelector('.shopbody'),key,c.chips);
  });
})();

/* ---------- trousers + jeans: product grids ---------- */
listShop(shopSection({key:'pants',n:3,theme:'light2',hl:'Trousers, <em>cut to fit.</em>',lead:'Cargo trousers, straight-fit trousers and khaki chinos. Pick a colour, check the sizes, open any style for more photos.'}),'pants',[['all','All'],['cargo','Cargo'],['straight','Straight'],['chino','Chinos']]);
listShop(shopSection({key:'jeans',n:4,theme:'dark',hl:'Denim, <em>every wash.</em>',lead:'Washed denim in charcoal and mid blue. Five pockets, contrast stitching and a clean hem.'}),'jeans',null);

}
