import { ITEMS } from '../../data/store.js';
import { $, inr, toast, esc } from '../core/utils.js';
import { viewsOf, SECL, hasPrice, waAsk, sizeWord } from './products.js';
import { ASKP, WA_NUM } from '../../data/catalog.js';
import { wish, toggleWish } from './wishlist.js';
import { openProduct } from './productViewer.js';
import { playBagCollect } from './bagCollect.js';

/* ---------- the bag ---------- */
export var cart=[],dmode='bag';
/* the saved bag is read once the published products are loaded: only products that are still on sale stay in it */
export function restoreCart(){try{cart=JSON.parse(localStorage.getItem('adsBag2')||'[]').filter(function(r){return ITEMS[r.id]&&ITEMS[r.id].cols[r.ci]&&ITEMS[r.id].buy})}catch(e){cart=[]}}
export function saveCart(){try{localStorage.setItem('adsBag2',JSON.stringify(cart))}catch(e){}window.dispatchEvent(new CustomEvent('cart:updated',{detail:cart}))}
export function addToCart(it,ci,size,qty,opts){
  if(!it.buy){
    if(!hasPrice(it)){toast(ASKP);window.open(waAsk(it),'_blank','noopener')}
    else toast(it.avail&&it.avail.status==='out_of_stock'?'Out of stock right now':'Ask in the shop or on WhatsApp for stock');
    return false;
  }
  var q=Math.max(1,Math.min(9,parseInt(qty,10)||1));
  var found=cart.find(function(r){return r.id===it.id&&r.ci===ci&&r.size===size});
  var maxStock=(it.avail&&typeof it.avail.stock==='number'&&it.avail.stock>0)?Math.min(9,it.avail.stock):9;
  if(found){
    found.q=Math.max(1,Math.min(maxStock,found.q+q));
  }else{
    cart.push({id:it.id,ci:ci,size:size,q:Math.min(maxStock,q)});
  }
  saveCart();
  renderCart();
  if(!(opts&&opts.silent)){
    var v=viewsOf(it,ci)[0];
    var btn=(opts&&opts.trigger)||(document.activeElement&&document.activeElement.tagName==='BUTTON'?document.activeElement:null);
    playBagCollect(v?v.f:'',btn);
  }
  return true;
}
export function cartTotal(){return cart.reduce(function(s,r){return s+ITEMS[r.id].price*r.q},0)}
export function sizeTxt(it,size){return (it.cat==='shoes'?'UK ':sizeWord(it)==='Waist (inches)'?'Waist ':'')+size}
export function thumbHTML(it,ci){var v=viewsOf(it,ci)[0];return '<span class="cthumb '+(v.m==='fit'?'fit':'fill')+'"><img alt="" src="'+esc(v.f)+'"></span>'}
export function renderCart(){
  var n=cart.reduce(function(s,r){return s+r.q},0);
  $('bag-n').textContent=n;$('v-bag-n').textContent=n;$('dt-bag').textContent=n;
  $('wish-n').textContent=wish.length;$('dt-saved').textContent=wish.length;
  document.querySelectorAll('.dtabs button').forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.dm===dmode))});
  $('drawer').setAttribute('aria-label',dmode==='bag'?'Your bag':'Saved items');
  var list=$('dlist');
  if(dmode==='saved'){
    $('dfoot').style.display='none';
    if(!wish.length){list.innerHTML='<p class="dempty">Nothing saved yet.<br>Tap the heart on any product.</p>';return}
    list.innerHTML=wish.map(function(id){
      var it=ITEMS[id];
      return '<div class="crow" data-id="'+esc(id)+'">'+thumbHTML(it,0)+'<div><b>'+esc(it.name)+'</b><small>'+esc(it.code)+' · '+esc(SECL[it.cat])+'</small>'+
        '<button class="rm" type="button" data-open="1">View</button><button class="rm" type="button" data-unsave="1">Remove</button></div><div class="cp">'+(hasPrice(it)?inr(it.price):ASKP)+'</div></div>';
    }).join('');
    return;
  }
  if(!cart.length){list.innerHTML='<p class="dempty">Your bag is empty.<br>Pick something you like.</p>';$('dfoot').style.display='none';return}
  $('dfoot').style.display='';
  list.innerHTML=cart.map(function(r,i){
    var it=ITEMS[r.id];
    return '<div class="crow" data-i="'+i+'">'+thumbHTML(it,r.ci)+'<div><b>'+esc(it.name)+'</b><small>'+esc(it.cols[r.ci].n)+' · '+esc(sizeTxt(it,r.size))+'</small>'+
      '<div class="qty"><button type="button" data-q="-1" aria-label="Fewer">&minus;</button><span>'+esc(r.q)+'</span><button type="button" data-q="1" aria-label="More">+</button></div>'+
      '<button class="rm" type="button" data-rm="1">Remove</button></div><div class="cp">'+inr(it.price*r.q)+'</div></div>';
  }).join('');
  $('dtot').textContent=inr(cartTotal());
}
export function openBag(mode){
  dmode=mode||'bag';renderCart();
  $('drawer').classList.add('on');$('drawer').setAttribute('aria-hidden','false');$('scrim').classList.add('on');document.body.classList.add('lock');
  setTimeout(function(){$('bag-close').focus()},50);
}
export function closeBag(){
  $('drawer').classList.remove('on');$('drawer').setAttribute('aria-hidden','true');$('scrim').classList.remove('on');
  if(!$('viewer').classList.contains('on'))document.body.classList.remove('lock');
}
export function initCart(){
restoreCart();
$('bag-open').onclick=function(){openBag('bag')};
$('v-bag').onclick=function(){openBag('bag')};
$('wish-open').onclick=function(){openBag('saved')};
$('bag-close').onclick=closeBag;
$('scrim').onclick=closeBag;
$('bag-clear').onclick=function(){cart=[];saveCart();renderCart();toast('Bag cleared')};
var coBtn=$('checkout');if(coBtn)coBtn.onclick=function(){if(!cart.length){toast('Your bag is empty');return}closeBag();window.dispatchEvent(new CustomEvent('checkout:open'))};
window.addEventListener('cart:changed',function(){restoreCart();renderCart()});
document.querySelector('.dtabs').addEventListener('click',function(e){var b=e.target.closest('[data-dm]');if(!b)return;dmode=b.dataset.dm;renderCart()});
$('dlist').addEventListener('click',function(e){
  var row=e.target.closest('.crow');if(!row)return;
  if(dmode==='saved'){
    var id=row.dataset.id;
    if(e.target.closest('[data-unsave]')){toggleWish(id)}
    else if(e.target.closest('[data-open]')){closeBag();openProduct(ITEMS[id],0)}
    return;
  }
  var i=+row.dataset.i,q=e.target.closest('[data-q]');
  if(q){cart[i].q=Math.max(1,Math.min(9,cart[i].q+(+q.dataset.q)));saveCart();renderCart()}
  else if(e.target.closest('[data-rm]')){cart.splice(i,1);saveCart();renderCart()}
});
}
