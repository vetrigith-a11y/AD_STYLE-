import { heroState } from './hero.js';
import { $, reduce } from './core/utils.js';
import { STORE } from '../data/store.js';

/* ---------- scroll: progress, nav highlight, reveals, /shoes page redirect ---------- */
var navLinks=[],NAVT=null,tick=false;
function isShoesPath(){return /^\/shoes\/?$/i.test(window.location.pathname||'')}
function isShoesPage(){return document.body.classList.contains('page-shoes')}
function highlightShoesNav(){
  navLinks.forEach(function(n){n.a.setAttribute('aria-current',String(n.a.dataset.go==='sec-shoes'))});
}
function setPageMode(shoes,push){
  var was=isShoesPage();
  document.body.classList.toggle('page-shoes',!!shoes);
  if(push){
    var target=shoes?'/shoes':'/';
    if(window.location.pathname!==target)window.history.pushState({page:shoes?'shoes':'home'},'',target);
  }
  if(shoes){
    document.body.classList.add('logo-in');
    highlightShoesNav();
    window.scrollTo({top:0,behavior:'auto'});
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new CustomEvent('ads:enter-shoes'));
    if(!was&&NAVT)NAVT.act=-2;
    return;
  }
  if(NAVT){NAVT.tops=null;NAVT.act=-2;NAVT.logo=null}
  requestAnimationFrame(function(){
    window.dispatchEvent(new Event('resize'));
    if(heroState.read)heroState.read();
    onScroll();
  });
  onScroll();
}
function navMeasure(){
  var y=window.scrollY;
  NAVT.tops=navLinks.map(function(n){
    if(n.a.dataset.go==='sec-shoes'||!n.el||n.el.offsetParent===null)return Infinity;
    return n.el.getBoundingClientRect().top+y;
  });
  var hero=$('hero');
  NAVT.heroBottom=hero?hero.getBoundingClientRect().bottom+y:0;
}
export function onScroll(){
  if(tick||!NAVT)return;tick=true;
  requestAnimationFrame(function(){
    tick=false;
    if(!NAVT)return;
    if(isShoesPage()){
      document.body.classList.add('logo-in');
      highlightShoesNav();
      return;
    }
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
  if(isShoesPath()&&STORE.shoes.length){
    setPageMode(true,false);
  }else if(isShoesPath()&&!STORE.shoes.length){
    setPageMode(false,false);
  }
  /* Make sure newly shown/hidden layout positions are re-measured right away */
  document.querySelectorAll('.rv,.band.open').forEach(function(el){if(el.getBoundingClientRect().top<window.innerHeight)el.classList.add('in')});
  onScroll();
}
function scrollToSection(id){
  if(id==='hero'){window.scrollTo({top:0,behavior:reduce?'auto':'smooth'});return}
  var el=$(id);if(el)window.scrollTo({top:Math.max(0,el.getBoundingClientRect().top+window.scrollY-(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||62)),behavior:reduce?'auto':'smooth'});
}
export function initNav(){
navLinks=Array.prototype.map.call(document.querySelectorAll('#navlinks a'),function(a){return {a:a,el:$(a.dataset.go)}})
  .filter(function(n){return !!(n.el&&!n.el.hidden)});
NAVT=window.__navT={tops:null,act:-2,logo:null};
if(isShoesPath())document.body.classList.add('page-shoes','logo-in');
window.addEventListener('popstate',function(){
  var onShoes=isShoesPath();
  setPageMode(onShoes,false);
  if(!onShoes)window.scrollTo({top:0,behavior:'auto'});
});
if(window.ResizeObserver)new ResizeObserver(function(){NAVT.tops=null;onScroll()}).observe(document.body);
window.addEventListener('resize',function(){NAVT.tops=null});
window.addEventListener('scroll',onScroll,{passive:true});window.addEventListener('resize',onScroll);
document.querySelectorAll('[data-go]').forEach(function(a){
  a.addEventListener('click',function(e){
    e.preventDefault();
    $('nav').classList.remove('open');$('burger').setAttribute('aria-expanded','false');
    var id=a.dataset.go;
    if(id==='sec-shoes'){setPageMode(true,true);return}
    if(isShoesPage()){
      setPageMode(false,true);
      requestAnimationFrame(function(){requestAnimationFrame(function(){scrollToSection(id)})});
      return;
    }
    scrollToSection(id);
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
