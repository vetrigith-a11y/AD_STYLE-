import { heroState } from './hero.js';
import { $, reduce } from './core/utils.js';
import { STORE } from '../data/store.js';

/* ---------- scroll: progress, nav highlight, reveals ---------- */
var navLinks=[],NAVT=null,tick=false;
function navMeasure(){var y=window.scrollY;NAVT.tops=navLinks.map(function(n){return n.el.getBoundingClientRect().top+y});NAVT.heroBottom=$('hero').getBoundingClientRect().bottom+y}
export function onScroll(){
  if(tick||!NAVT)return;tick=true;
  requestAnimationFrame(function(){
    tick=false;
    if(!NAVT)return;
    var vh=window.innerHeight,y=window.scrollY;
    if(!NAVT.tops)navMeasure();
    if(y<NAVT.heroBottom+vh&&heroState.read)heroState.read();
    var logo=!!(heroState.done||NAVT.heroBottom-y<vh*.6);
    if(logo!==NAVT.logo){NAVT.logo=logo;document.body.classList.toggle('logo-in',logo)}
    var act=-1;for(var i=0;i<NAVT.tops.length;i++)if(NAVT.tops[i]-y<vh*.45)act=i;
    if(act!==NAVT.act){NAVT.act=act;navLinks.forEach(function(n,k){n.a.setAttribute('aria-current',String(k===act&&n.a.dataset.go!=='hero'))})}
  });
}
export function syncNavSections(){
  /* A category with no published products: hide its section and its menu link. */
  ['shirts','tshirts','pants','jeans','shoes'].forEach(function(k){
    var el=$('sec-'+k);if(el)el.hidden=!STORE[k].length;
  });
  /* Point hero "Shop the collection" CTA to the first visible category when Shirts is hidden. */
  var firstCat=['shirts','tshirts','pants','jeans','shoes'].find(function(k){return STORE[k].length});
  if(firstCat){
    var heroShop=document.querySelector('.hero-cta [data-go^="sec-"]');
    if(heroShop){heroShop.dataset.go='sec-'+firstCat;heroShop.setAttribute('href','#sec-'+firstCat)}
  }
  /* Hide the direct hero Shoes shortcut only if there are no published shoes. */
  var heroShoes=document.querySelector('.hero-cta [data-go="sec-shoes"]');
  if(heroShoes&&!heroShoes.classList.contains('brand'))heroShoes.hidden=!STORE.shoes.length;
  navLinks=Array.prototype.map.call(document.querySelectorAll('#navlinks a'),function(a){return {a:a,el:$(a.dataset.go)}})
    .filter(function(n){var ok=!!(n.el&&!n.el.hidden);(n.a.closest('li')||n.a).hidden=!ok;return ok});
  if(NAVT){NAVT.tops=null;NAVT.act=-2}
  /* Make sure newly shown/hidden layout positions are re-measured right away */
  document.querySelectorAll('.rv,.band.open').forEach(function(el){if(el.getBoundingClientRect().top<window.innerHeight)el.classList.add('in')});
  onScroll();
}
export function initNav(){
navLinks=Array.prototype.map.call(document.querySelectorAll('#navlinks a'),function(a){return {a:a,el:$(a.dataset.go)}})
  .filter(function(n){return !!(n.el&&!n.el.hidden)});
NAVT=window.__navT={tops:null,act:-2,logo:null};
if(window.ResizeObserver)new ResizeObserver(function(){NAVT.tops=null;onScroll()}).observe(document.body);
window.addEventListener('resize',function(){NAVT.tops=null});
window.addEventListener('scroll',onScroll,{passive:true});window.addEventListener('resize',onScroll);
document.querySelectorAll('[data-go]').forEach(function(a){
  a.addEventListener('click',function(e){
    e.preventDefault();
    $('nav').classList.remove('open');$('burger').setAttribute('aria-expanded','false');
    var id=a.dataset.go;
    if(id==='hero'){window.scrollTo({top:0,behavior:reduce?'auto':'smooth'});return}
    var el=$(id);if(el)window.scrollTo({top:Math.max(0,el.getBoundingClientRect().top+window.scrollY-(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||62)),behavior:reduce?'auto':'smooth'});
  });
});
$('burger').onclick=function(){var o=$('nav').classList.toggle('open');this.setAttribute('aria-expanded',String(o))};
document.addEventListener('keydown',function(e){
  if(e.key==='Escape'&&$('nav').classList.contains('open')){
    $('nav').classList.remove('open');$('burger').setAttribute('aria-expanded','false');
    try{$('burger').focus({preventScroll:true})}catch(err){}
  }
});
var io=new IntersectionObserver(function(en){
  en.forEach(function(x){if(x.isIntersecting){x.target.classList.add('in');io.unobserve(x.target)}});
},{threshold:.1,rootMargin:'0px 0px -6% 0px'});
document.querySelectorAll('.rv,.band.open').forEach(function(el){io.observe(el)});
}
