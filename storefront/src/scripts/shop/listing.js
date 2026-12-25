import { inr, esc, toast, shake, pad, $ } from '../core/utils.js';
import { offOf, HEART, SECL, priceHTML, dotsHTML, sizeWord, sizeBtns, viewsOf, hasPrice } from './products.js';
import { wish, toggleWish } from './wishlist.js';
import { ITEMS, STORE } from '../../data/store.js';
import { NOPHOTO } from '../../data/catalog.js';
import { openProduct } from './productViewer.js';
import { addToCart } from './cart.js';

/* ---------- product cards ---------- */
export function makeCard(it){
  var el=document.createElement('article');el.className='card';el.tabIndex=0;el.dataset.id=it.id;el.dataset.ci='0';el.dataset.size='';
  el.setAttribute('aria-label',it.name+', '+inr(it.price)+'. Open details');
  var off=offOf(it),id=esc(it.id),name=esc(it.name);
  el.innerHTML='<div class="cimg"><img class="main" alt="" decoding="async" loading="lazy" draggable="false"><img class="alt" alt="" aria-hidden="true" decoding="async" loading="lazy" draggable="false">'+
    (off?'<span class="badge off">-'+off+'%</span>':'')+(it.badge?'<span class="badge tag">'+esc(it.badge)+'</span>':'')+
    '<button class="wish" type="button" data-wish="'+id+'" aria-pressed="'+(wish.indexOf(it.id)>=0)+'" aria-label="Save '+name+' to wishlist">'+HEART+'</button>'+
    '<button class="qv" type="button" tabindex="-1">Quick view</button></div>'+
    '<div class="cbody"><div class="cmeta"><span class="code">'+esc(it.sub||SECL[it.cat])+'</span></div>'+
    '<h3>'+name+'</h3><p class="cprice">'+priceHTML(it)+'</p>'+
    '<div class="ccol"><div class="cdots" role="group" aria-label="Colours">'+dotsHTML(it,0,'cdot')+'</div><span class="cname"></span></div>'+
    '<div class="csizes" role="group" aria-label="'+sizeWord(it)+'"><span class="csz-lbl">'+esc(sizeWord(it))+'</span>'+sizeBtns(it,'csz','')+'</div>'+
    '<button class="addc" type="button">Add to cart</button></div>';
  setCardImgs(el,it,0);
  return el;
}
export var HAS_HOVER=!(window.matchMedia&&window.matchMedia('(hover: none)').matches);
export function setCardImgs(el,it,ci){
  var vv=viewsOf(it,ci),a=vv[0],b=vv[1]||vv[0];
  var m=el.querySelector('.main'),h=el.querySelector('.alt');
  m.width=600;m.height=800;h.width=600;h.height=800;
  m.onerror=function(){m.onerror=null;m.src=NOPHOTO;m.className='main fit'};
  h.onerror=function(){h.onerror=null;h.src=m.src||NOPHOTO;h.className='alt '+(m.classList.contains('fit')?'fit':'fill')};
  m.src=a.f;m.className='main '+(a.m==='fit'?'fit':'fill');m.alt=it.name+', '+it.cols[ci].n;
  if(HAS_HOVER&&b.f!==a.f){h.hidden=false;h.src=b.f;h.className='alt '+(b.m==='fit'?'fit':'fill');m.style.opacity=''}
  else{h.hidden=true;h.removeAttribute('src');h.className='alt '+(a.m==='fit'?'fit':'fill');m.style.opacity='1'}
  el.dataset.ci=ci;
  el.querySelector('.cname').textContent=it.cols[ci].n;
  el.querySelectorAll('.cdot').forEach(function(d){d.setAttribute('aria-pressed',String(+d.dataset.ci===ci))});
}
export function wireGrid(grid){
  function act(e){
    var card=e.target.closest('.card');if(!card)return;
    var it=ITEMS[card.dataset.id],ci=+card.dataset.ci,b;
    if((b=e.target.closest('.cdot'))){setCardImgs(card,it,+b.dataset.ci);return}
    if(e.target.closest('.wish')){toggleWish(it.id);return}
    if(e.target.closest('.qv')){openProduct(it,ci,true,card.dataset.size);return}
    if((b=e.target.closest('.csz'))){
      if(b.disabled)return;
      card.dataset.size=card.dataset.size===b.dataset.z?'':b.dataset.z;
      card.querySelectorAll('.csz').forEach(function(x){x.setAttribute('aria-pressed',String(x.dataset.z===card.dataset.size))});
      return;
    }
    if((b=e.target.closest('.addc'))){
      if(!card.dataset.size){toast('Select a size first');shake(card.querySelector('.csizes'));return}
      if(!addToCart(it,ci,card.dataset.size,1))return;toast(it.name+' added to your bag');
      b.textContent='Added';b.classList.add('ok');setTimeout(function(){b.textContent='Add to cart';b.classList.remove('ok')},1400);
      return;
    }
    openProduct(it,ci,false,card.dataset.size);
  }
  grid.addEventListener('click',act);
  grid.addEventListener('keydown',function(e){
    if((e.key==='Enter'||e.key===' ')&&e.target.classList.contains('card')){e.preventDefault();openProduct(ITEMS[e.target.dataset.id],+e.target.dataset.ci,false,e.target.dataset.size)}
  });
}
export function sorter(k){
  var pv=function(it,d){return hasPrice(it)?it.price:d};
  return {low:function(a,b){return pv(a,Infinity)-pv(b,Infinity)},high:function(a,b){return pv(b,-1)-pv(a,-1)},name:function(a,b){return a.name.localeCompare(b.name)},off:function(a,b){return offOf(b)-offOf(a)}}[k];
}
export var SORTS='<option value="featured">Featured</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option><option value="off">Biggest discount</option><option value="name">Name: A to Z</option>';
export var NOTE='<p class="note">Stock is live from the shop. Where a price is not shown, ask for it on WhatsApp.</p>';
export function listShop(body,key,chips){
  var items=STORE[key],st={f:'all',s:'featured'};
  body.innerHTML='<div class="tools"><div class="fchips" role="group" aria-label="Filter"></div><p class="count"></p><label class="tright">Sort<select class="sel" aria-label="Sort products">'+SORTS+'</select></label></div><div class="grid"></div>'+NOTE;
  var ch=body.querySelector('.fchips'),grid=body.querySelector('.grid'),sel=body.querySelector('.sel'),cnt=body.querySelector('.count');
  var activeChips=chips?chips.filter(function(c){return c[0]==='all'||items.some(function(it){return it.kind===c[0]})}):null;
  if(activeChips&&activeChips.length>1)ch.innerHTML=activeChips.map(function(c){return '<button type="button" class="fchip" data-f="'+c[0]+'" aria-pressed="'+(c[0]==='all')+'">'+c[1]+'</button>'}).join('');
  else ch.remove();
  function paint(){
    var list=items.filter(function(it){return st.f==='all'||it.kind===st.f});
    var so=sorter(st.s);if(so)list=list.slice().sort(so);
    grid.innerHTML='';cnt.textContent=list.length+(list.length===1?' style':' styles');
    grid.classList.toggle('is-sparse',list.length>0&&list.length<=2);
    if(!list.length){grid.innerHTML='<p class="empty">No styles in this filter yet.</p>';return}
    list.forEach(function(it){grid.appendChild(makeCard(it))});
  }
  if(chips)ch.addEventListener('click',function(e){var b=e.target.closest('.fchip');if(!b)return;st.f=b.dataset.f;ch.querySelectorAll('.fchip').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});paint()});
  sel.onchange=function(){st.s=sel.value;paint()};
  wireGrid(grid);paint();
}
export function shopSection(cfg){
  var sec=document.createElement('section');
  sec.className='band shop open '+cfg.theme;sec.id='sec-'+cfg.key;sec.setAttribute('aria-labelledby','h-'+cfg.key);
  sec.innerHTML='<div class="wrap"><div class="sechead"><div><p class="eyebrow rv">0'+cfg.n+' / 05 &middot; Collection</p>'+
    '<h2 class="h2 rv" id="h-'+cfg.key+'" style="--i:1">'+cfg.hl+'</h2><p class="lead rv" style="--i:2">'+cfg.lead+'</p></div>'+
    '<div class="rcount rv" style="--i:3"><b>'+pad(STORE[cfg.key].length)+'</b>styles</div></div><div class="shopbody"></div></div>';
  $('shops').appendChild(sec);
  return sec.querySelector('.shopbody');
}

