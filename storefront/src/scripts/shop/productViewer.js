import { $, esc, toast, shake, reduce, clamp } from '../core/utils.js';
import { SECL, priceHTML, dotsHTML, sizeWord, sizeBtns, oosOf, viewsOf } from './products.js';
import { NOPHOTO, WA_NUM } from '../../data/catalog.js';
import { wish, toggleWish } from './wishlist.js';
import { closeBag, addToCart, maxStockOf, cart } from './cart.js';
import { CARE, STORE, ITEMS } from '../../data/store.js';

/* ---------- product page + quick view (one dialog, two modes) ---------- */
export var vs={it:null,ci:0,size:null,qty:1,view:0,opener:null,quick:false,z:1,ox:50,oy:50};
export var ZSTEP=[1,1.8,2.6,3.4];
export function applyZoom(){
  var im=$('vimg');
  im.style.transformOrigin=vs.ox+'% '+vs.oy+'%';im.style.transform=vs.z>1?'scale('+vs.z+')':'none';
  $('vmain').classList.toggle('zoomed',vs.z>1);$('vz-val').textContent=Math.round(vs.z*100)+'%';
}
export function setZoom(z){vs.z=z;if(z===1){vs.ox=50;vs.oy=50}applyZoom()}
export function vsync(){
  var it=vs.it,col=it.cols[vs.ci];
  $('v-code').textContent=it.code+' · '+SECL[it.cat];
  $('v-crumb').textContent='AD STYLES / '+SECL[it.cat]+' / '+it.name;
  $('v-name').textContent=it.name;
  $('v-price').innerHTML=priceHTML(it);
  $('v-spec').textContent=[it.fabric,it.fit&&it.fit+' fit'].filter(Boolean).join(' · ');
  $('v-colname').textContent=col.n;
  $('v-cols').innerHTML=dotsHTML(it,vs.ci,'sw2');
  $('v-sizelabel').textContent=sizeWord(it);
  $('v-sizes').innerHTML=sizeBtns(it,'sz',vs.size);
  $('v-sizenote').textContent=(it.avail&&it.avail.label)||'';
  var maxStock=maxStockOf(vs.it);
  if(maxStock>0&&vs.qty>maxStock)vs.qty=maxStock;
  $('v-qty').textContent=vs.qty;
  $('v-wishbtn').dataset.wish=it.id;$('v-wishbtn').setAttribute('aria-pressed',String(wish.indexOf(it.id)>=0));
  $('v-full').hidden=!vs.quick;
  var rows='<ul>'+it.det.map(function(r){return '<li><b>'+esc(r[0])+':</b> '+esc(r[1])+'</li>'}).join('')+'</ul>';
  $('v-det').innerHTML='<details open><summary>Description</summary><p>'+esc(it.desc)+'</p></details>'+
    '<details><summary>Product details</summary>'+rows+'</details>'+
    '<details><summary>Delivery &amp; care</summary><p>Pick up from the shop in Tennur, Trichy, or pay securely online via Razorpay (UPI, Cards, Net banking, Wallets) for delivery. You can also ask us on WhatsApp.</p><p>'+esc(CARE[it.cat])+'</p></details>';
}
export function paintGallery(){
  var it=vs.it,vv=viewsOf(it,vs.ci),v=vv[vs.view]||vv[0];
  $('vthumbs').innerHTML=vv.length>1?vv.map(function(x,i){return '<button type="button" data-vi="'+i+'" aria-pressed="'+(i===vs.view)+'" aria-label="'+esc(x.l||('Photo '+(i+1)))+'"><span class="'+(x.m==='fit'?'fit':'fill')+'"><img alt="" src="'+esc(x.f)+'" width="600" height="800" decoding="async"></span></button>'}).join(''):'';
  $('vthumbs').querySelectorAll('img').forEach(function(tim){tim.onerror=function(){tim.onerror=null;tim.src=NOPHOTO}});
  var im=$('vimg');im.width=600;im.height=800;im.decoding='async';
  im.onerror=function(){im.onerror=null;im.src=NOPHOTO;im.className='fit'};
  im.src=v.f;im.alt=[it.name,it.cols[vs.ci].n,v.l].filter(Boolean).join(', ');im.className=v.m==='fit'?'fit':'fill';
  $('vcap').textContent=[v.l,(vs.view+1)+'/'+vv.length].filter(Boolean).join('  ·  ');
  $('vmain').dataset.n=vv.length;setZoom(1);
}
export function paintRelated(){
  var it=vs.it,rel=STORE[it.cat].filter(function(x){return x.id!==it.id}).slice(0,4);
  $('v-rel').innerHTML=rel.length?'<div class="wrap"><h4>More from '+SECL[it.cat]+'</h4><div class="relgrid">'+rel.map(function(x){
    var v=viewsOf(x,0)[0];
    return '<button type="button" class="mini" data-id="'+esc(x.id)+'"><span class="mimg '+(v.m==='fit'?'fit':'fill')+'"><img alt="" src="'+esc(v.f)+'" loading="lazy"></span><b>'+esc(x.name)+'</b><span class="mp">'+priceHTML(x)+'</span></button>';
  }).join('')+'</div></div>':'';
  $('v-rel').querySelectorAll('img').forEach(function(rim){rim.onerror=function(){rim.onerror=null;rim.src=NOPHOTO}});
}
export function openProduct(it,ci,quick,size){
  vs.it=it;vs.ci=ci||0;vs.view=0;vs.qty=1;vs.quick=!!quick;vs.opener=document.activeElement;
  vs.size=size&&oosOf(it).indexOf(size)<0?size:null;
  var v=$('viewer');v.classList.toggle('quick',!!quick);
  vsync();paintGallery();if(!quick)paintRelated();
  v.classList.add('on');v.setAttribute('aria-hidden','false');v.scrollTop=0;document.body.classList.add('lock');
  setTimeout(function(){(quick?$('v-close'):$('v-back')).focus({preventScroll:true})},60);
}
export function closeViewer(){
  var v=$('viewer');if(!v.classList.contains('on'))return;
  v.classList.remove('on');v.setAttribute('aria-hidden','true');
  if(!$('drawer').classList.contains('on'))document.body.classList.remove('lock');
  if(vs.opener&&vs.opener.focus)try{vs.opener.focus({preventScroll:true})}catch(e){}
}
export function initProductViewer(){
$('v-close').onclick=closeViewer;$('v-back').onclick=closeViewer;
$('viewer').addEventListener('click',function(e){if(e.target===this&&this.classList.contains('quick'))closeViewer()});
document.addEventListener('keydown',function(e){
  if(e.key==='Escape'){if($('drawer').classList.contains('on'))closeBag();else closeViewer();return}
  var v=$('viewer');if(!v.classList.contains('on')||$('drawer').classList.contains('on'))return;
  if(e.key==='Tab'){
    var f=v.querySelectorAll('button:not([disabled]),a[href],summary'),vis=[];
    for(var i=0;i<f.length;i++)if(f[i].offsetParent!==null)vis.push(f[i]);
    var first=vis[0],last=vis[vis.length-1];
    if(e.shiftKey&&document.activeElement===first){last.focus();e.preventDefault()}
    else if(!e.shiftKey&&document.activeElement===last){first.focus();e.preventDefault()}
  }
  if(e.key==='ArrowRight')stepView(1);
  if(e.key==='ArrowLeft')stepView(-1);
});
$('v-cols').addEventListener('click',function(e){
  var b=e.target.closest('.sw2');if(!b)return;
  vs.ci=+b.dataset.ci;vs.view=0;vsync();paintGallery();
});
$('v-sizes').addEventListener('click',function(e){
  var b=e.target.closest('.sz');if(!b||b.disabled)return;
  vs.size=vs.size===b.dataset.z?null:b.dataset.z;vsync();
});
document.querySelector('.vqty').addEventListener('click',function(e){
  var b=e.target.closest('[data-vq]');if(!b)return;
  var d=+b.dataset.vq,maxStock=maxStockOf(vs.it);
  if(d>0){
    if(maxStock<=0){toast('Out of stock right now');return}
    if(vs.qty>=maxStock){toast('Only '+maxStock+' left in stock — no more stock available');return}
  }
  vs.qty=Math.max(1,Math.min(Math.max(1,maxStock),vs.qty+d));$('v-qty').textContent=vs.qty;
});
$('v-add').onclick=function(){
  if(!vs.size){toast('Please select a size');shake($('v-sizes'));return}
  var prev=cart.find(function(r){return r.id===vs.it.id&&r.ci===vs.ci&&r.size===vs.size});
  var prevQ=prev?prev.q:0;
  if(addToCart(vs.it,vs.ci,vs.size,vs.qty)&&prevQ+vs.qty<=maxStockOf(vs.it))toast(vs.it.name+' added to your bag');
};
$('v-wishbtn').onclick=function(){toggleWish(vs.it.id)};
$('v-wa').onclick=function(){
  if(!vs.size){toast('Please select a size');shake($('v-sizes'));return}
  if(addToCart(vs.it,vs.ci,vs.size,vs.qty,{silent:true}))window.dispatchEvent(new CustomEvent('checkout:open'));
};
$('v-full').onclick=function(e){e.preventDefault();openProduct(vs.it,vs.ci,false,vs.size)};
$('vthumbs').addEventListener('click',function(e){var b=e.target.closest('[data-vi]');if(!b)return;vs.view=+b.dataset.vi;paintGallery()});
function stepView(d){
  if(!vs.it)return;var n=viewsOf(vs.it,vs.ci).length;
  if(n<=1)return;
  vs.view=(vs.view+d+n)%n;paintGallery();
}
$('v-prev').onclick=function(){stepView(-1)};$('v-next').onclick=function(){stepView(1)};
$('v-rel').addEventListener('click',function(e){var b=e.target.closest('.mini');if(!b)return;openProduct(ITEMS[b.dataset.id],0,false);$('viewer').scrollTo({top:0,behavior:reduce?'auto':'smooth'})});
$('vz-in').onclick=function(e){e.stopPropagation();var i=ZSTEP.indexOf(vs.z);setZoom(ZSTEP[Math.min(ZSTEP.length-1,(i<0?0:i)+1)])};
$('vz-out').onclick=function(e){e.stopPropagation();var i=ZSTEP.indexOf(vs.z);setZoom(ZSTEP[Math.max(0,(i<0?0:i)-1)])};
(function(){
  var m=$('vmain'),st=null;
  m.addEventListener('pointerdown',function(e){if(e.target.closest('button'))return;st={x:e.clientX,y:e.clientY,sx:e.clientX,moved:0,t:e.pointerType}});
  m.addEventListener('pointermove',function(e){
    var r=m.getBoundingClientRect();
    if(e.pointerType==='mouse'){
      if(vs.z>1){vs.ox=clamp((e.clientX-r.left)/r.width*100,0,100);vs.oy=clamp((e.clientY-r.top)/r.height*100,0,100);applyZoom()}
      return;
    }
    if(!st)return;
    var dx=e.clientX-st.x,dy=e.clientY-st.y;st.x=e.clientX;st.y=e.clientY;st.moved+=Math.abs(dx)+Math.abs(dy);
    if(vs.z>1){vs.ox=clamp(vs.ox-dx/r.width*100/(vs.z-1),0,100);vs.oy=clamp(vs.oy-dy/r.height*100/(vs.z-1),0,100);applyZoom()}
  });
  m.addEventListener('pointerup',function(e){
    if(st&&st.t!=='mouse'&&vs.z===1&&Math.abs(e.clientX-st.sx)>50){stepView(e.clientX<st.sx?1:-1);st.moved=99}
  });
  m.addEventListener('click',function(e){
    if(e.target.closest('button'))return;
    if(st&&st.moved>6){st=null;return}
    if(vs.z>1)setZoom(1);
    else{var r=m.getBoundingClientRect();vs.ox=clamp((e.clientX-r.left)/r.width*100,0,100);vs.oy=clamp((e.clientY-r.top)/r.height*100,0,100);vs.z=ZSTEP[1];applyZoom()}
    st=null;
  });
})();

}
