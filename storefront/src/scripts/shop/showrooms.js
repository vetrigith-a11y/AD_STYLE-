import { STORE, GEO, IMGDIR, ITEMS } from '../../data/store.js';
import { esc, inr, clamp, reduce } from '../core/utils.js';
import { priceHTML } from './products.js';
import { openProduct } from './productViewer.js';

/* ---------- hanger showrooms: real product photographs on a clothing rail ---------- */
export var RACKS={
  shirts:{n:1,theme:'dark',label:'Shirts',scale:[.56,.5,.44],gap:90,noRail:true,   /* the 3D rack above is the showcase now */
    hl:'Crisp, <em>checks &amp; plains.</em>',lead:'Real shirts: stripes, checks, plains and linen. Tap one for photos, sizes and price.',
    chips:[['all','All'],['cotton','Cotton'],['linen','Linen']]},
  tshirts:{n:2,theme:'light',label:'T-Shirts',scale:[.62,.56,.5],gap:110,
    hl:'Easy, <em>everyday tees.</em>',lead:'Oversized tees with prints and plains, hung on a rail exactly as they sit in the shop. Slide along, tap one to open it.'}
};
export function rackPieces(key){
  var out=[],x=0,g=RACKS[key].gap;
  if(key==='shirts'){
    STORE.shirts.filter(function(it){return it.rail}).sort(function(a,b){return a.railOrder-b.railOrder}).forEach(function(it){it.cols.forEach(function(col,ci){
      var geo=GEO[col.rack];if(!geo)return;
      out.push({it:it,ci:ci,src:IMGDIR+col.rack+'.webp',x:x,w:geo.w,h:geo.h,hx:geo.hx,rail:geo.rail,z:1});
      x+=geo.w+g;
    })});
    return out;
  }
  var r1max=0;
  Object.keys(GEO.rack).forEach(function(s){var d=GEO.rack[s];if(d.row==='r1')r1max=Math.max(r1max,d.x+d.w)});
  STORE.tshirts.filter(function(it){return it.rail}).sort(function(a,b){return a.railOrder-b.railOrder}).forEach(function(it){it.cols.forEach(function(col,ci){
    var d=GEO.rack[col.rack];if(!d)return;
    out.push({it:it,ci:ci,src:IMGDIR+'rack-'+col.rack+'.webp',x:d.x+(d.row==='r2'?r1max+g:0),w:d.w,h:d.h,hx:d.hx,rail:d.rail,z:d.z});
  })});
  return out;
}
export function buildRack(key,host){
  var cfg=RACKS[key],pcs=rackPieces(key),total=0,maxB=0;
  pcs.forEach(function(p){total=Math.max(total,p.x+p.w);maxB=Math.max(maxB,p.h-p.rail)});
  var cx=pcs.map(function(p){return p.x+p.hx});
  var html='',posts=[0,total];
  for(var px=1400;px<total-700;px+=1400)posts.push(px);
  html+='<i class="rail"></i>'+posts.map(function(p){return '<i class="post" style="left:calc(var(--pad) + var(--s)*'+(p===0?-26:p===total?total+10:p)+'px)"></i>'}).join('');
  pcs.forEach(function(p,i){
    var nm=p.it.name+(p.it.cols.length>1?' – '+p.it.cols[p.ci].n:'');
    var sty='left:calc(var(--pad) + var(--s)*'+p.x+'px);top:calc(var(--rt) - var(--s)*'+p.rail+'px);width:calc(var(--s)*'+p.w+'px);height:calc(var(--s)*'+p.h+'px);z-index:'+p.z+';--ox:'+(p.hx/p.w*100).toFixed(1)+'%;--oy:'+(p.rail/p.h*100).toFixed(1)+'%;--k:'+i;
    html+='<button type="button" class="hg" data-id="'+esc(p.it.id)+'" data-ci="'+p.ci+'" style="'+sty+'" aria-label="'+esc(nm)+', '+inr(p.it.price)+'. Open details"><span class="hgi"><img src="'+esc(p.src)+'" alt="'+esc(nm)+' on a wooden hanger" width="'+p.w+'" height="'+p.h+'" decoding="async" draggable="false"></span></button>';
  });
  pcs.forEach(function(p,i){
    var near=Infinity;cx.forEach(function(c,j){if(j!==i)near=Math.min(near,Math.abs(c-cx[i]))});
    var tw=clamp(near-10,150,330),nm=p.it.name+(p.it.cols.length>1?' · '+p.it.cols[p.ci].n:'');
    html+='<button type="button" class="ttag" data-id="'+esc(p.it.id)+'" data-ci="'+p.ci+'" tabindex="-1" style="left:calc(var(--pad) + var(--s)*'+(cx[i]-tw/2)+'px);top:calc(var(--rt) + var(--s)*'+maxB+'px + 18px);width:calc(var(--s)*'+tw+'px)"><span class="tn">'+esc(nm)+'</span><span class="tp">'+priceHTML(p.it)+'</span></button>';
  });
  host.innerHTML='<div class="rack" tabindex="0" role="group" aria-label="'+cfg.label+' hanging on a rail. Scroll sideways to see more."><div class="rtrack" style="width:calc(2*var(--pad) + var(--s)*'+total+'px);height:calc(var(--rt) + var(--s)*'+maxB+'px + 120px)">'+html+'</div></div>'+
    '<button class="round rarrow prev" type="button" aria-label="Previous '+cfg.label+'">&larr;</button><button class="round rarrow next" type="button" aria-label="Next '+cfg.label+'">&rarr;</button>';
  var rack=host.querySelector('.rack'),track=host.querySelector('.rtrack');
  function setScale(){
    var w=window.innerWidth,s=w>=1100?cfg.scale[0]:w>=700?cfg.scale[1]:cfg.scale[2];
    host.style.setProperty('--s',s);
    host.querySelector('.prev').style.visibility=rack.scrollWidth>rack.clientWidth+4?'':'hidden';
    host.querySelector('.next').style.visibility=host.querySelector('.prev').style.visibility;
  }
  setScale();window.addEventListener('resize',setScale);
  function edge(){
    var max=rack.scrollWidth-rack.clientWidth;
    host.classList.toggle('at-start',rack.scrollLeft<4);host.classList.toggle('at-end',rack.scrollLeft>max-4);
  }
  rack.addEventListener('scroll',edge,{passive:true});edge();setTimeout(edge,300);
  host.querySelector('.prev').onclick=function(){rack.scrollBy({left:-rack.clientWidth*.75,behavior:reduce?'auto':'smooth'})};
  host.querySelector('.next').onclick=function(){rack.scrollBy({left:rack.clientWidth*.75,behavior:reduce?'auto':'smooth'})};
  rack.addEventListener('keydown',function(e){
    if(e.target!==rack)return;
    if(e.key==='ArrowRight'){rack.scrollBy({left:260,behavior:'smooth'});e.preventDefault()}
    if(e.key==='ArrowLeft'){rack.scrollBy({left:-260,behavior:'smooth'});e.preventDefault()}
  });
  /* drag to slide along the rail with a mouse; touch uses native scrolling */
  var dr=null,dragged=false;
  rack.addEventListener('pointerdown',function(e){if(e.pointerType!=='mouse'||e.button!==0)return;dr={x:e.clientX,l:rack.scrollLeft};dragged=false});
  window.addEventListener('pointermove',function(e){
    if(!dr)return;var dx=e.clientX-dr.x;
    if(Math.abs(dx)>6){dragged=true;rack.classList.add('drag')}
    if(dragged)rack.scrollLeft=dr.l-dx;
  });
  window.addEventListener('pointerup',function(){dr=null;rack.classList.remove('drag')});
  rack.addEventListener('click',function(e){
    if(dragged){dragged=false;e.stopPropagation();e.preventDefault();return}
    var b=e.target.closest('.hg,.ttag');if(!b)return;
    openProduct(ITEMS[b.dataset.id],+b.dataset.ci,false);
  },true);
  /* hovering a hanger or its price tag lights up both */
  function hot(e,on){
    var b=e.target.closest&&e.target.closest('.hg,.ttag');if(!b)return;
    track.querySelectorAll('[data-id="'+b.dataset.id+'"][data-ci="'+b.dataset.ci+'"]').forEach(function(x){
      x.classList.toggle('hot',on);
      if(on&&x.classList.contains('hg')&&!reduce){
        var g=x.firstChild;if(g.classList.contains('swing'))return;
        g.classList.add('swing');g.addEventListener('animationend',function f(){g.classList.remove('swing');g.removeEventListener('animationend',f)});
      }
    });
  }
  track.addEventListener('mouseover',function(e){hot(e,true)});
  track.addEventListener('mouseout',function(e){hot(e,false)});
  track.addEventListener('focusin',function(e){hot(e,true)});
  track.addEventListener('focusout',function(e){hot(e,false)});
  new IntersectionObserver(function(en,ob){if(en[0].isIntersecting){host.classList.add('in');ob.disconnect();setTimeout(function(){host.classList.add('settled')},900+pcs.length*150+2800)}},{threshold:.25}).observe(host);
}
