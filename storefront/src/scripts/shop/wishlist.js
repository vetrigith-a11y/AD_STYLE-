import { ITEMS } from '../../data/store.js';
import { $, toast } from '../core/utils.js';
import { dmode, renderCart } from './cart.js';

/* ---------- wishlist (saved) ---------- */
export var wish=[];
/* read once the published products are loaded: saved items that are no longer on the website are dropped */
export function restoreWish(){try{wish=JSON.parse(localStorage.getItem('adsWish')||'[]').filter(function(id){return ITEMS[id]})}catch(e){wish=[]}}
export function saveWish(){try{localStorage.setItem('adsWish',JSON.stringify(wish))}catch(e){}}
export function syncWish(){
  $('wish-n').textContent=wish.length;$('dt-saved').textContent=wish.length;
  document.querySelectorAll('[data-wish]').forEach(function(b){b.setAttribute('aria-pressed',String(wish.indexOf(b.dataset.wish)>=0))});
  if(dmode==='saved'&&$('drawer').classList.contains('on'))renderCart();
}
export function toggleWish(id){
  var i=wish.indexOf(id);
  if(i>=0){wish.splice(i,1);toast('Removed from saved')}else{wish.push(id);toast('Saved to your wishlist')}
  saveWish();syncWish();
}

