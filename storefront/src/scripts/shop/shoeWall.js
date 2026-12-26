import { STORE } from '../../data/store.js';
import { esc, inr, $, reduce, shake, toast, onWindowLoad } from '../core/utils.js';
import { viewsOf, oosOf, offOf, sizesOf, priceTxt, hasPrice } from './products.js';
import { WA_NUM, srcOf, ASKP } from '../../data/catalog.js';
import { addToCart, sizeTxt, openBag } from './cart.js';
import { syncWish, toggleWish } from './wishlist.js';

/* ---------- shoes: the sneaker wall (one lit ledge per pair, side panel to choose a size) ---------- */
export function initShoeWall(){
  var items=STORE.shoes,n=items.length;if(!n)return;
  /* Approximate men's conversions from the shop's UK sizes. Shown to customers as approximate. */
  var CONV={'6':['40','7'],'7':['41','8'],'8':['42','9'],'9':['43','10'],'10':['44','11'],'11':['45','12']};
  var WORDS=['No','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve'];
  var pad2=function(x){return (x<10?'0':'')+x};
  function wallImg(it){
    if(String(it.id).indexOf('web-')===0)return viewsOf(it,0)[0].f;
    return '/assets/images/wall-'+it.id+'.webp';
  }
  function pairHTML(it,k){
    return '<div role="listitem"><button class="sw-pair" type="button" data-k="'+k+'" aria-label="'+esc(it.name)+', '+inr(it.price)+'. Choose a size">'+
      '<span class="sw-light"></span>'+
      '<span class="sw-shoe"><img src="'+esc(wallImg(it))+'" data-fb="'+esc(viewsOf(it,0)[0].f)+'" alt="" decoding="async"></span>'+
      '<span class="sw-ledge"></span>'+
      '<span class="sw-tag"><b>'+esc(it.name)+'</b><span>'+inr(it.price)+'</span><em>Tap again for sizes</em></span></button></div>';
  }
  var count=(WORDS[n]||String(n))+(n===1?' pair.':' pairs.');
  var sec=document.createElement('section');
  sec.className='swall';sec.id='sec-shoes';sec.setAttribute('aria-labelledby','h-shoes');
  sec.innerHTML='<div class="sw-stage">'+
    '<div class="sw-par"><div class="sw-room"><div class="sw-frame"><div class="sw-niche"></div><div class="sw-floor"></div><div class="sw-wall" role="list">'+items.map(pairHTML).join('')+'</div></div></div></div>'+
    '<p class="sw-eyebrow">05 / 05 &middot; Shoes</p>'+
    '<div class="sw-cap"><h2 id="h-shoes"><span>'+count+'</span><span>Each under its own light.</span></h2><p class="sw-hint"></p></div>'+
    '<aside class="sw-panel" role="dialog" aria-label="Choose a size" aria-hidden="true">'+
      '<div class="sw-grab" aria-hidden="true"></div>'+
      '<div class="sw-ptop"><span class="sw-count"></span><button class="sw-x" type="button" aria-label="Close">&times;</button></div>'+
      '<h3 class="sw-name"></h3><p class="sw-colw"></p><p class="sw-price"></p>'+
      '<div class="sw-szhead"><span>Size, UK</span><b class="sw-szhint">Pick a size</b></div>'+
      '<div class="sw-sizes" role="group" aria-label="UK size"></div>'+
      '<p class="sw-conv">EU and US sizes are approximate conversions from UK sizes. Fit can vary by style.</p>'+
      '<button class="sw-add" type="button" disabled>Pick a size</button>'+
      '<button class="sw-more" type="button">More photos and details</button>'+
      '<p class="sw-note">Sample prices, discounts and sizes. Ask at the shop for today&rsquo;s stock.</p>'+
      '<div class="sw-pnav"><button type="button" data-step="-1">&lsaquo; Previous</button><button type="button" data-step="1">Next &rsaquo;</button></div>'+
    '</aside></div>'+catHTML();
  $('shops').appendChild(sec);

  var stage=sec.querySelector('.sw-stage'),room=sec.querySelector('.sw-room'),panel=sec.querySelector('.sw-panel');
  var pairs=[].slice.call(sec.querySelectorAll('.sw-pair')),addB=panel.querySelector('.sw-add'),szBox=panel.querySelector('.sw-sizes');
  var hint=sec.querySelector('.sw-hint');
  var sel=-1,size=null,scale=1,lastPtr='mouse',addT=0,introHold=false;
  var coarse=window.matchMedia&&window.matchMedia('(hover: none)').matches;
  function setHint(){hint.textContent=(coarse||lastPtr==='touch')?'Tap a pair to light it. Tap again to choose a size.':'Hover a pair to light it. Click to choose a size.';sec.classList.toggle('sw-touch',coarse||lastPtr==='touch')}
  setHint();
  sec.querySelectorAll('.sw-shoe img').forEach(function(im){im.addEventListener('error',function(){if(im.dataset.fb&&im.getAttribute('src')!==im.dataset.fb)im.src=im.dataset.fb})});

  var initialShoeId='';try{initialShoeId=new URLSearchParams(window.location.search).get('item')||''}catch(_){}
  var initialShoeIdx=initialShoeId?items.findIndex(function(x){return x.id===initialShoeId}):-1;
  function setShoeQuery(id){
    if(!/^\/shoes\/?$/i.test(window.location.pathname||''))return;
    try{
      var url=new URL(window.location.href);
      if(id)url.searchParams.set('item',id);
      else url.searchParams.delete('item');
      window.history.replaceState(window.history.state||{page:'shoes'},'',url.pathname+url.search+url.hash);
    }catch(_){}
  }
  /* lights on, one pair at a time, when the wall comes into view */
  var lit=false;
  function lightsOn(){
    if(lit)return;lit=true;sec.classList.add('on');
    pairs.forEach(function(p,k){setTimeout(function(){p.classList.add('lit')},reduce?0:350+k*260)});
  }
  if('IntersectionObserver' in window){
    new IntersectionObserver(function(en){
      en.forEach(function(x){
        if(x.isIntersecting&&x.intersectionRatio>=.35&&!introHold)lightsOn();
        if(sel>=0&&x.intersectionRatio<.3)close(true);
      });
    },{threshold:[0,.3,.35,.6]}).observe(stage);
  }else lightsOn();

  /* hover lighting */
  function hot(k){
    pairs.forEach(function(p,i){p.classList.toggle('hot',i===k)});
    sec.classList.toggle('hovering',k>=0);
  }
  sec.querySelector('.sw-wall').addEventListener('pointerover',function(e){
    if(e.pointerType!=='mouse'||sel>=0)return;var p=e.target.closest('.sw-pair');if(p)hot(+p.dataset.k);
  });
  sec.querySelector('.sw-wall').addEventListener('pointerleave',function(e){if(e.pointerType==='mouse'&&sel<0)hot(-1)});
  pairs.forEach(function(p){
    p.addEventListener('focus',function(){if(sel<0&&lastPtr!=='touch')hot(+p.dataset.k)});
    p.addEventListener('blur',function(){if(sel<0&&lastPtr!=='touch')hot(-1)});
  });
  stage.addEventListener('pointerdown',function(e){var t=e.pointerType==='touch'||e.pointerType==='pen'?'touch':'mouse';if(t!==lastPtr){lastPtr=t;setHint()}},true);
  sec.querySelector('.sw-wall').addEventListener('click',function(e){
    var p=e.target.closest('.sw-pair');if(!p)return;var k=+p.dataset.k;
    if(sel>=0){if(k!==sel)go(k);return}
    if(lastPtr==='touch'&&!p.classList.contains('hot')){lightsOn();hot(k);return}
    open(k);
  });
  room.addEventListener('click',function(e){
    if(e.target.closest('.sw-pair'))return;
    if(sel>=0)close();else if(lastPtr==='touch')hot(-1);
  });

  /* zoom the wall onto one pair */
  function base(el){
    var r=el.getBoundingClientRect(),R=room.getBoundingClientRect();
    return {x:(r.left-R.left)/scale,y:(r.top-R.top)/scale,w:r.width/scale,h:r.height/scale};
  }
  function zoomTo(k){
    var b=base(pairs[k]),W=stage.clientWidth,H=stage.clientHeight,mob=W<=760,s,cx,cy;
    if(mob){var ph=panel.offsetHeight||H*.62,free=H-ph;s=Math.max(1.05,Math.min(1.55,(W*.8)/b.w,(free*.95)/b.h));cx=W/2;cy=free*.5}
    else{var P=panel.offsetWidth,fw=W-P;s=Math.max(1.2,Math.min(1.75,(fw*.62)/b.w,(H*.78)/b.h));cx=fw/2;cy=H*.5}
    var tx=cx-room.offsetLeft-(b.x+b.w/2)*s,ty=cy-room.offsetTop-(b.y+b.h*.56)*s;
    scale=s;room.style.transform='translate('+tx.toFixed(1)+'px,'+ty.toFixed(1)+'px) scale('+s.toFixed(3)+')';
  }
  function unzoom(){scale=1;room.style.transform=''}

  /* the panel */
  function sizeHint(){
    var h=panel.querySelector('.sw-szhint');
    if(!size){h.textContent='Pick a size';return}
    var c=CONV[size];h.textContent=c?'UK '+size+' · approx. EU '+c[0]+' · US '+c[1]:'UK '+size;
  }
  function addLabel(){
    var it=items[sel];clearTimeout(addT);addB.classList.remove('done');
    addB.disabled=!size;addB.classList.toggle('ready',!!size);
    addB.textContent=size?'Add to bag · '+inr(it.price):'Pick a size';
  }
  function fill(){
    var it=items[sel],oos=oosOf(it);
    panel.querySelector('.sw-count').textContent=pad2(sel+1)+' / '+pad2(n);
    panel.querySelector('.sw-name').textContent=it.name;
    panel.querySelector('.sw-colw').textContent=it.cols[0].n+(it.sub?' · '+it.sub:'');
    panel.querySelector('.sw-price').innerHTML='<span>'+inr(it.price)+'</span>'+(it.mrp>it.price?'<s>MRP '+inr(it.mrp)+'</s><em>'+offOf(it)+'% off</em>':'');
    if(size&&oos.indexOf(size)>=0)size=null;
    szBox.innerHTML=sizesOf(it).map(function(z){var o=oos.indexOf(z)>=0,s=esc(z);return '<button type="button" class="sw-sz" data-z="'+s+'" aria-pressed="'+(z===size)+'"'+(o?' disabled aria-label="UK '+s+', sold out"':' aria-label="UK '+s+'"')+'>'+s+'</button>'}).join('');
    panel.setAttribute('aria-label',it.name+': choose a size');
    sizeHint();addLabel();
  }
  function open(k){
    lightsOn();sel=k;size=null;
    pairs.forEach(function(p,i){p.classList.toggle('sel',i===k)});hot(k);
    sec.classList.add('zoomed');panel.setAttribute('aria-hidden','false');panel.style.removeProperty('--drag');
    fill();
    if(stage.clientWidth<=760){
      var top=stage.getBoundingClientRect().top,nav=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav'))||62;
      if(Math.abs(top-nav)>4)window.scrollBy({top:top-nav,behavior:'auto'});
    }
    requestAnimationFrame(function(){zoomTo(k)});
    setTimeout(function(){var x=panel.querySelector('.sw-x');x&&x.focus({preventScroll:true})},reduce?0:420);
  }
  function go(k){sel=(k+n)%n;pairs.forEach(function(p,i){p.classList.toggle('sel',i===sel)});hot(sel);fill();zoomTo(sel)}
  function close(silent){
    if(sel<0)return;var k=sel;sel=-1;size=null;
    sec.classList.remove('zoomed');panel.setAttribute('aria-hidden','true');unzoom();
    pairs.forEach(function(p){p.classList.remove('sel')});hot(-1);
    if(!silent&&pairs[k])pairs[k].focus({preventScroll:true});
  }
  panel.querySelector('.sw-x').onclick=function(){close()};
  panel.querySelector('.sw-pnav').addEventListener('click',function(e){var b=e.target.closest('[data-step]');if(b){size=null;go(sel+(+b.dataset.step))}});
  szBox.addEventListener('click',function(e){
    var b=e.target.closest('.sw-sz');if(!b||b.disabled)return;
    size=b.dataset.z;szBox.querySelectorAll('.sw-sz').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});
    sizeHint();addLabel();
  });
  addB.onclick=function(){
    if(!size){shake(szBox);return}
    var it=items[sel];if(!addToCart(it,0,size,1))return;toast(it.name+' (UK '+size+') added to your bag');
    addB.textContent='Added to bag ✓';addB.classList.add('done');
    clearTimeout(addT);addT=setTimeout(function(){if(sel>=0)addLabel()},1800);
  };
  panel.querySelector('.sw-more').onclick=function(){var k=sel;close(true);SP.open(k,pairs[k].querySelector('img'))};
  document.addEventListener('keydown',function(e){
    if(sel<0||$('viewer').classList.contains('on')||$('drawer').classList.contains('on')||document.getElementById('shoe-page')&&document.getElementById('shoe-page').classList.contains('on'))return;
    if(e.key==='Escape')close();
    else if(e.key==='ArrowRight'&&!e.target.closest('input,select,textarea')){size=null;go(sel+1)}
    else if(e.key==='ArrowLeft'&&!e.target.closest('input,select,textarea')){size=null;go(sel-1)}
  });
  window.addEventListener('resize',function(){if(sel>=0)zoomTo(sel)});

  /* phones: drag the sheet down to close it */
  var dy0=null,dy=0;
  function dragStart(e){if(stage.clientWidth>760||sel<0)return;if(e.target.closest('button:not(.sw-x)')&&!e.target.closest('.sw-ptop'))return;dy0=e.clientY;dy=0;panel.classList.add('dragging')}
  panel.querySelector('.sw-grab').addEventListener('pointerdown',dragStart);
  panel.querySelector('.sw-ptop').addEventListener('pointerdown',function(e){if(!e.target.closest('.sw-x'))dragStart(e)});
  window.addEventListener('pointermove',function(e){if(dy0===null)return;dy=Math.max(0,e.clientY-dy0);panel.style.setProperty('--drag',dy+'px')});
  function dragEnd(){
    if(dy0===null)return;dy0=null;panel.classList.remove('dragging');
    if(dy>90)close();else panel.style.removeProperty('--drag');
  }
  window.addEventListener('pointerup',dragEnd);window.addEventListener('pointercancel',dragEnd);

  /* ---------- the light catalogue: every pair on its own line, with an "In view" slider ---------- */
  function catHTML(){
    return '<div class="sc" role="region" aria-labelledby="h-shoes-cat"><div class="sc-in">'+
      '<div class="sc-rail"><div class="sc-view" role="slider" tabindex="0" aria-label="Pairs in view, per row" aria-orientation="vertical">'+
        '<span class="sc-lab">In view</span><span class="sc-track"><i class="sc-dot"></i></span><span class="sc-num"></span><span class="sc-unit">a row</span></div></div>'+
      '<div class="sc-main">'+
        '<p class="sc-eye">The same '+(WORDS[n]||n).toLowerCase()+', side by side</p>'+
        '<h3 class="sc-h" id="h-shoes-cat">Lined up, one pair to a line.<sup>'+n+'</sup></h3>'+
        '<ul class="sc-grid">'+items.map(function(it,k){
          return '<li class="sc-item" data-k="'+k+'"><button class="sc-pair" type="button" data-k="'+k+'" aria-label="'+esc(it.name)+', '+inr(it.price)+'. Open details">'+
            '<span class="sc-img"><img src="'+esc(wallImg(it))+'" data-fb="'+esc(viewsOf(it,0)[0].f)+'" alt="" loading="lazy" decoding="async"></span>'+
            '<span class="sc-line"></span><span class="sc-name">'+esc(it.name)+'</span><span class="sc-price">'+inr(it.price)+'</span></button></li>';
        }).join('')+'</ul>'+
        '<p class="sc-foot">Sample prices, discounts and sizes. Ask at the shop for today&rsquo;s stock.</p>'+
      '</div></div></div>';
  }
  (function catalogue(){
    var cat=sec.querySelector('.sc'),grid=cat.querySelector('.sc-grid'),view=cat.querySelector('.sc-view'),track=cat.querySelector('.sc-track'),
        dot=cat.querySelector('.sc-dot'),num=cat.querySelector('.sc-num'),par=sec.querySelector('.sw-par'),cap=sec.querySelector('.sw-cap'),eye=sec.querySelector('.sw-eyebrow');
    var cells=[].slice.call(grid.querySelectorAll('.sc-item'));
    cat.querySelectorAll('img').forEach(function(im){im.addEventListener('error',function(){if(im.dataset.fb&&im.getAttribute('src')!==im.dataset.fb)im.src=im.dataset.fb})});
    var mq=window.matchMedia('(max-width: 760px)');
    function range(){return mq.matches?[1,Math.min(3,n)]:[1,Math.min(4,n)]}
    function deflt(){return mq.matches?Math.min(2,n):Math.min(4,n)}
    var cols=deflt(),anims=[];
    function paint(){
      var r=range(),t=r[1]===r[0]?0:(r[1]-cols)/(r[1]-r[0]);
      cat.style.setProperty('--cols',cols);cat.style.setProperty('--t',t);
      grid.dataset.cols=cols;num.textContent=cols;
      view.setAttribute('aria-orientation',mq.matches?'horizontal':'vertical');
      view.setAttribute('aria-valuemin',r[0]);view.setAttribute('aria-valuemax',r[1]);view.setAttribute('aria-valuenow',cols);
      view.setAttribute('aria-valuetext',cols+(cols===1?' pair':' pairs')+' a row');
    }
    paint();
    /* smooth rearrangement: measure, change, keep the first visible pair in place, then animate every pair from old to new */
    function setCols(v,instant){
      var r=range();v=Math.max(r[0],Math.min(r[1],v));if(v===cols)return;
      anims.forEach(function(a){a.cancel()});anims=[];
      var navH=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav'))||62;
      var before=cells.map(function(c){return c.getBoundingClientRect()});
      /* anchor on the pair that fills most of the screen, so it stays where the eye is */
      var anchor=0,best=-1,vh=window.innerHeight;for(var i=0;i<cells.length;i++){var vis=Math.min(before[i].bottom,vh)-Math.max(before[i].top,navH);if(vis>best+1){best=vis;anchor=i}}
      var aTop=before[anchor].top;
      cols=v;paint();
      var nt=cells[anchor].getBoundingClientRect().top,ct=cat.getBoundingClientRect().top;
      var shift=nt-aTop;
      if(Math.abs(shift)>1&&ct<navH+1){window.scrollBy({top:shift,behavior:'instant'})}
      if(instant||reduce)return;
      cells.forEach(function(c,i){
        var o=before[i],nw=c.getBoundingClientRect();if(!nw.width)return;
        var s=o.width/nw.width,dx=o.left-nw.left,dy=o.top-nw.top;
        if(Math.abs(dx)<.5&&Math.abs(dy)<.5&&Math.abs(s-1)<.002)return;
        c.style.transformOrigin='0 0';
        anims.push(c.animate([{transform:'translate('+dx+'px,'+dy+'px) scale('+s+')'},{transform:'none'}],{duration:760,easing:'cubic-bezier(.2,.8,.2,1)'}));
      });
    }
    /* the slider: drag the dot, click the track, or use the keys */
    function fromPointer(e){
      var b=track.getBoundingClientRect(),r=range(),f;
      if(mq.matches)f=(e.clientX-b.left)/b.width;     /* phone: left = fewer, right = more */
      else f=1-(e.clientY-b.top)/b.height;             /* desktop: top = more, bottom = fewer */
      f=Math.max(0,Math.min(1,f));
      return Math.round(r[0]+f*(r[1]-r[0]));
    }
    var dragging=false,lastSlide=0;
    view.addEventListener('pointerdown',function(e){
      if(!e.target.closest('.sc-track,.sc-dot'))return;
      lastSlide=Date.now();dragging=true;view.classList.add('drag');try{view.setPointerCapture(e.pointerId)}catch(_){}
      setCols(fromPointer(e));e.preventDefault();
    });
    view.addEventListener('pointermove',function(e){if(dragging){lastSlide=Date.now();setCols(fromPointer(e))}});
    function up(){if(dragging){dragging=false;view.classList.remove('drag')}}
    view.addEventListener('pointerup',up);view.addEventListener('pointercancel',up);
    view.addEventListener('keydown',function(e){
      var r=range(),v=cols;
      if(e.key==='ArrowUp'||e.key==='ArrowRight')v=cols+1;
      else if(e.key==='ArrowDown'||e.key==='ArrowLeft')v=cols-1;
      else if(e.key==='Home')v=r[0];else if(e.key==='End')v=r[1];else return;
      e.preventDefault();setCols(v);
    });
    mq.addEventListener&&mq.addEventListener('change',function(){cols=deflt();paint()});
    /* a pair in the catalogue opens the shop's product view (the new product page comes in Preview 3) */
    /* a tap on the slider can re-flow the grid under the finger: ignore the click that follows it */
    grid.addEventListener('click',function(e){var b=e.target.closest('.sc-pair');if(!b)return;if(Date.now()-lastSlide<700){e.preventDefault();return}SP.open(+b.dataset.k,b.querySelector('img'))});
    /* the catalogue rides up over the wall: the wall drifts up a little and its caption fades */
    var ticking=false;
    function onScroll(){
      ticking=false;
      var sb=stage.getBoundingClientRect(),cb=cat.getBoundingClientRect(),H=sb.height||1;
      var p=Math.max(0,Math.min(1,(sb.bottom-cb.top)/H));
      par.style.transform=p>0?'translateY('+(-p*12).toFixed(2)+'%)':'';
      var o=Math.max(0,1-p*3.2);cap.style.opacity=o<1?o.toFixed(3):'';eye.style.opacity=o<1?o.toFixed(3):'';
      sec.classList.toggle('covered',p>.04);
      /* phones: show the pinned In view control only once the catalogue fills most of the screen, so it never covers the headline */
      cat.classList.toggle('pill-on',cb.top<window.innerHeight*.42);
      if(p>.04&&sel>=0)close(true);
    }
    var nearW=true;if('IntersectionObserver' in window)new IntersectionObserver(function(en){nearW=en[0].isIntersecting;requestAnimationFrame(onScroll)},{rootMargin:'100% 0px'}).observe(sec);
    window.addEventListener('scroll',function(){if(nearW&&!ticking){ticking=true;requestAnimationFrame(onScroll)}},{passive:true});
    window.addEventListener('resize',function(){requestAnimationFrame(onScroll)});
    onScroll();
  })();

  /* ---------- the shoe product page: real photos with zoom; 3D rotate only for a pair that has a real scanned model ---------- */
  var SP=(function shoePage(){
    var pg=document.createElement('div');
    pg.className='sp';pg.id='shoe-page';pg.setAttribute('role','dialog');pg.setAttribute('aria-modal','true');pg.setAttribute('aria-hidden','true');
    pg.innerHTML='<div class="sp-top"><button class="sp-back" type="button">&lsaquo; Back</button><button class="sp-bag" type="button" aria-label="Open bag">Bag <b class="sp-bagn">0</b></button></div>'+
      '<div class="sp-body">'+
        '<div class="sp-stage">'+
          '<div class="sp-photo" aria-label="Product photo. Scroll, pinch or use the + and − buttons to zoom.">'+
            '<div class="sp-zw"><img class="sp-img" alt="" draggable="false"></div><span class="sp-shadow" aria-hidden="true"></span>'+
            '<div class="sp-3d" hidden><canvas class="sp-cv" aria-label="3D model. Drag to rotate, scroll or pinch to zoom."></canvas><p class="sp-3dmsg"></p></div>'+
          '</div>'+
          '<div class="sp-tools"><div class="sp-thumbs" role="group" aria-label="Photos"></div>'+
            '<div class="sp-mode" hidden role="group" aria-label="View"><button type="button" data-mode="photo" aria-pressed="true">Photos</button><button type="button" data-mode="3d" aria-pressed="false">3D</button></div>'+
            '<button type="button" class="sp-tryon" aria-label="Hold to try this shoe on the 3D model" hidden><span class="sp-tryon-fill" aria-hidden="true"></span><span class="sp-tryon-txt">Hold to try in 3D</span></button>'+
            '<div class="sp-zoom"><button type="button" data-z="-1" aria-label="Zoom out">&minus;</button><span class="sp-zpct">100%</span><button type="button" data-z="1" aria-label="Zoom in">+</button></div></div>'+
          '<p class="sp-hint"></p>'+
        '</div>'+
        '<div class="sp-info">'+
          '<p class="sp-count"></p><h2 class="sp-name"></h2><p class="sp-colw"></p><p class="sp-price"></p>'+
          '<p class="sp-szlab"><span>Shoe size</span><b class="sp-szsel"></b></p>'+
          '<div class="sp-strip" role="group" aria-label="UK size"></div>'+
          '<p class="sp-conv">Sizes are UK. EU and US sizes are approximate conversions; fit can vary by style.</p>'+
          '<div class="sp-buy"><button class="sp-add" type="button" disabled>Select a size</button></div>'+
          '<div class="sp-links"><button class="sp-save" type="button" data-wish=""><span class="sp-heart" aria-hidden="true">&#9825;</span> <span class="sp-savetx">Save</span></button><a class="sp-wa" href="https://wa.me/'+WA_NUM+'" target="_blank" rel="noopener">Ask on WhatsApp</a></div>'+
          '<p class="sp-note">Stock is live from the shop. Where a price is not shown, ask for it on WhatsApp.</p>'+
          '<details class="sp-det"><summary>Details</summary><p class="sp-desc"></p><dl class="sp-dl"></dl></details>'+
          '<div class="sp-pnav"><button type="button" data-step="-1">&lsaquo; Previous</button><button type="button" data-step="1">Next &rsaquo;</button></div>'+
        '</div>'+
      '</div>';
    document.body.appendChild(pg);
    var q=function(s){return pg.querySelector(s)};
    var img=q('.sp-img'),zw=q('.sp-zw'),photo=q('.sp-photo'),strip=q('.sp-strip'),addB=q('.sp-add'),thumbs=q('.sp-thumbs'),zpct=q('.sp-zpct'),info=q('.sp-info');
    var cur=-1,size=null,view=0,views=[],from=null,addT=0,opener=null,mode='photo';
    var Z={z:1,x:0,y:0};
    img.addEventListener('error',function(){
      if(cur<0)return;
      var fallback=viewsOf(items[cur],0)[0].f;
      if(fallback&&img.getAttribute('src')!==fallback)img.src=fallback;
    });

    function viewList(it){
      var v=viewsOf(it,0),out=[{f:wallImg(it),cut:true,cap:v[0].l||'Photo'}];
      for(var i=1;i<v.length;i++)out.push({f:v[i].f,cut:false,cap:v[i].l||'Photo'});
      return out;
    }
    function hint(){
      var t=window.matchMedia('(hover: none)').matches;
      q('.sp-hint').textContent=mode==='3d'?(t?'Drag to turn the 3D model · pinch to zoom':'Drag to turn the 3D model · scroll to zoom'):
        (t?'Photos · pinch to zoom, drag to move when zoomed':'Photos · scroll or double-click to zoom, drag to move when zoomed');
    }
    /* ---- photo zoom and pan ---- */
    var ZMAX=2.6;
    function clampZ(){
      var r=photo.getBoundingClientRect(),mx=(Z.z-1)*r.width/2,my=(Z.z-1)*r.height/2;
      Z.x=Math.max(-mx,Math.min(mx,Z.x));Z.y=Math.max(-my,Math.min(my,Z.y));
    }
    function applyZ(anim){
      if(Z.z<=1.001){Z.z=1;Z.x=0;Z.y=0}clampZ();
      zw.style.transition=anim?'transform .35s cubic-bezier(.2,.8,.2,1)':'none';
      zw.style.transform=Z.z===1?'':'translate('+Z.x.toFixed(1)+'px,'+Z.y.toFixed(1)+'px) scale('+Z.z.toFixed(3)+')';
      zpct.textContent=Math.round(Z.z*100)+'%';photo.classList.toggle('zoomed',Z.z>1);
      q('.sp-zoom [data-z="-1"]').disabled=Z.z<=1;q('.sp-zoom [data-z="1"]').disabled=Z.z>=ZMAX-.001;
    }
    function zoomAt(nz,cx,cy,anim){
      nz=Math.max(1,Math.min(ZMAX,nz));var r=photo.getBoundingClientRect();
      var px=(cx==null?r.width/2:cx-r.left)-r.width/2,py=(cy==null?r.height/2:cy-r.top)-r.height/2;
      Z.x=px-(px-Z.x)*nz/Z.z;Z.y=py-(py-Z.y)*nz/Z.z;Z.z=nz;applyZ(anim);
    }
    function resetZ(anim){Z.z=1;Z.x=0;Z.y=0;applyZ(anim)}
    photo.addEventListener('wheel',function(e){if(mode!=='photo')return;e.preventDefault();zoomAt(Z.z*Math.exp(-e.deltaY*.0018),e.clientX,e.clientY,false)},{passive:false});
    photo.addEventListener('dblclick',function(e){if(mode!=='photo')return;zoomAt(Z.z>1.05?1:2.2,e.clientX,e.clientY,true)});
    q('.sp-zoom').addEventListener('click',function(e){var b=e.target.closest('[data-z]');if(!b)return;
      if(mode==='3d'){if(V3.ctl){var d=+b.dataset.z>0?.8:1.25;V3.cam.position.multiplyScalar(d);V3.ctl.update()}return}
      zoomAt(+b.dataset.z>0?Z.z*1.4:Z.z/1.4,null,null,true)});
    var ptrs={},pinch=null,pan=null;
    photo.addEventListener('pointerdown',function(e){
      if(mode!=='photo')return;ptrs[e.pointerId]={x:e.clientX,y:e.clientY};var ids=Object.keys(ptrs);
      if(ids.length===2){var a=ptrs[ids[0]],b=ptrs[ids[1]];pinch={d:Math.hypot(a.x-b.x,a.y-b.y)||1,z:Z.z,cx:(a.x+b.x)/2,cy:(a.y+b.y)/2};pan=null}
      else if(Z.z>1){pan={x:e.clientX,y:e.clientY,ox:Z.x,oy:Z.y};try{photo.setPointerCapture(e.pointerId)}catch(_){}}
    });
    photo.addEventListener('pointermove',function(e){
      if(!ptrs[e.pointerId])return;ptrs[e.pointerId]={x:e.clientX,y:e.clientY};var ids=Object.keys(ptrs);
      if(pinch&&ids.length===2){var a=ptrs[ids[0]],b=ptrs[ids[1]];zoomAt(pinch.z*Math.hypot(a.x-b.x,a.y-b.y)/pinch.d,pinch.cx,pinch.cy,false)}
      else if(pan){Z.x=pan.ox+e.clientX-pan.x;Z.y=pan.oy+e.clientY-pan.y;applyZ(false)}
    });
    function ptrUp(e){delete ptrs[e.pointerId];if(Object.keys(ptrs).length<2)pinch=null;if(!Object.keys(ptrs).length)pan=null}
    photo.addEventListener('pointerup',ptrUp);photo.addEventListener('pointercancel',ptrUp);

    /* ---- photos (thumbnails) ---- */
    function showView(i,anim){
      view=(i+views.length)%views.length;var v=views[view];resetZ(false);
      img.src=v.f;img.classList.toggle('cut',v.cut);photo.classList.toggle('card',!v.cut);
      img.alt=items[cur].name+' – '+v.cap;
      thumbs.querySelectorAll('button').forEach(function(b,k){b.setAttribute('aria-pressed',String(k===view))});
      if(anim&&!reduce)img.animate([{opacity:0},{opacity:1}],{duration:320,easing:'ease-out'});
    }
    thumbs.addEventListener('click',function(e){var b=e.target.closest('button');if(b){setMode('photo');showView(+b.dataset.v,true)}});

    /* ---- optional 3D: only when a pair has a real scanned model (it.model3d). None of the four has one yet. ---- */
    var V3={};
    function need3D(){
      if(window.THREE&&THREE.GLTFLoader&&THREE.OrbitControls)return Promise.resolve();
      var base='https://cdn.jsdelivr.net/npm/three@0.147.0/';
      var js=function(s){return new Promise(function(res,rej){var el=document.createElement('script');el.src=s;el.onload=res;el.onerror=function(){rej(new Error('3D library'))};document.head.appendChild(el)})};
      return (window.THREE?Promise.resolve():(window.__adsThree||js(base+'build/three.min.js'))).then(function(){return Promise.all([THREE.GLTFLoader?0:(window.__adsGLTF||(window.__adsGLTF=js(base+'examples/js/loaders/GLTFLoader.js'))),THREE.OrbitControls?0:(window.__adsOC||(window.__adsOC=js(base+'examples/js/controls/OrbitControls.js')))])});
    }
    function stop3D(){if(V3.raf)cancelAnimationFrame(V3.raf);V3.raf=0;if(V3.loadTimer){clearTimeout(V3.loadTimer);V3.loadTimer=0}}
    function start3D(it){
      var box=q('.sp-3d'),msg=q('.sp-3dmsg'),cv=q('.sp-cv');msg.textContent='Loading the 3D model…';
      var model=it.model3d,url=srcOf(model&&typeof model==='object'?model.glbUrl:model);
      if(!url){msg.textContent='The 3D model could not be loaded. The photos are still available.';return}
      var reqId=(V3.reqId=(V3.reqId||0)+1);
      if(V3.loadTimer)clearTimeout(V3.loadTimer);
      V3.loadTimer=setTimeout(function(){
        if(V3.reqId===reqId&&V3.url!==url){msg.textContent='This 3D model is taking too long to load. Photos are still available.'}
      },25000);
      need3D().then(function(){
        if(V3.reqId!==reqId)return;
        var T=THREE;
        if(!V3.r){V3.r=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true});V3.r.outputEncoding=T.sRGBEncoding;V3.r.toneMapping=T.ACESFilmicToneMapping;
          V3.scene=new T.Scene();V3.cam=new T.PerspectiveCamera(30,1,.01,50);
          V3.scene.add(new T.HemisphereLight(0xffffff,0xdddddd,.9));var d=new T.DirectionalLight(0xffffff,1.1);d.position.set(2,3,2);V3.scene.add(d);var d2=new T.DirectionalLight(0xffffff,.45);d2.position.set(-2,1,-1);V3.scene.add(d2);
          V3.ctl=new T.OrbitControls(V3.cam,cv);V3.ctl.enableDamping=true;V3.ctl.enablePan=false;V3.loader=new T.GLTFLoader();
          V3.ctl.addEventListener('change',function(){V3.dirty=true;wake3D()});
          V3.ctl.addEventListener('start',function(){V3.drag=true;V3.dirty=true;wake3D()});
          V3.ctl.addEventListener('end',function(){V3.drag=false;V3.act=performance.now();wake3D()});
          document.addEventListener('visibilitychange',function(){if(!document.hidden&&mode==='3d')wake3D()});
          window.addEventListener('resize',function(){if(mode==='3d'){V3.dirty=true;wake3D()}});}
        if(V3.url===url&&V3.obj){if(V3.loadTimer){clearTimeout(V3.loadTimer);V3.loadTimer=0}msg.textContent='';V3.dirty=true;wake3D();return}
        V3.loader.load(url,function(g){
          if(V3.reqId!==reqId)return;
          if(V3.loadTimer){clearTimeout(V3.loadTimer);V3.loadTimer=0}
          if(V3.obj)V3.scene.remove(V3.obj);V3.obj=g.scene;V3.url=url;
          var b=new T.Box3().setFromObject(V3.obj),c=b.getCenter(new T.Vector3()),s=b.getSize(new T.Vector3()),r=Math.max(s.x,s.y,s.z);
          V3.obj.position.sub(c);V3.scene.add(V3.obj);
          var dist=r/(2*Math.tan(V3.cam.fov*Math.PI/360))*1.35;
          /* start side-on, like the photos */
          V3.cam.position.set(s.x>=s.z?0:dist,r*.12,s.x>=s.z?dist:0);V3.ctl.target.set(0,0,0);V3.ctl.minDistance=dist*.45;V3.ctl.maxDistance=dist*1.8;V3.ctl.update();
          msg.textContent='';V3.dirty=true;wake3D();
        },undefined,function(){if(V3.reqId===reqId){if(V3.loadTimer){clearTimeout(V3.loadTimer);V3.loadTimer=0}msg.textContent='The 3D model could not be loaded. The photos are still available.'}});
      }).catch(function(){if(V3.reqId===reqId){if(V3.loadTimer){clearTimeout(V3.loadTimer);V3.loadTimer=0}msg.textContent='3D needs an internet connection. The photos are still available.'}});
    }
    function wake3D(){
      if(V3.raf||!V3.r||mode!=='3d'||document.hidden)return;
      V3.raf=requestAnimationFrame(render3DFrame);
    }
    function render3DFrame(now){
      V3.raf=0;
      if(!V3.r||mode!=='3d'||document.hidden)return;
      var cv=q('.sp-cv'),w=cv.clientWidth,h=cv.clientHeight,pr=Math.min((window.matchMedia&&window.matchMedia('(pointer:coarse)').matches)?1.5:2,devicePixelRatio||1);
      if(w&&h&&(cv.width!==Math.round(w*pr)||cv.height!==Math.round(h*pr))){V3.r.setPixelRatio(pr);V3.r.setSize(w,h,false);V3.cam.aspect=w/h;V3.cam.updateProjectionMatrix();V3.dirty=true}
      var moved=V3.ctl.update();
      if(moved||V3.dirty){V3.dirty=false;V3.r.render(V3.scene,V3.cam)}
      if(moved||V3.drag||now-(V3.act||0)<500)V3.raf=requestAnimationFrame(render3DFrame);
    }
    function loop(){V3.dirty=true;wake3D()}
    function setMode(m){
      var it=items[cur];if(m==='3d'&&!it.model3d)m='photo';mode=m;
      q('.sp-mode').querySelectorAll('button').forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.mode===m))});
      q('.sp-3d').hidden=m!=='3d';zw.hidden=m==='3d';q('.sp-shadow').hidden=m==='3d';photo.classList.toggle('is3d',m==='3d');
      if(m==='3d'){resetZ(false);photo.classList.remove('card');start3D(it)}else{stop3D();photo.classList.toggle('card',!views[view].cut)}
      hint();
    }
    q('.sp-mode').addEventListener('click',function(e){var b=e.target.closest('[data-mode]');if(b)setMode(b.dataset.mode)});

    /* ---- details and buying ---- */
    function szLabel(){
      var s=q('.sp-szsel');
      if(!size){s.textContent='';return}
      var c=CONV[size];s.textContent=' · UK '+size+(c?' · approx. EU '+c[0]+' · US '+c[1]:'');
    }
    function addLabel(){
      clearTimeout(addT);addB.classList.remove('done');addB.disabled=!size;addB.classList.toggle('ready',!!size);
      addB.textContent=size?'Add to bag':'Select a size';
    }
    function waHref(){
      var it=items[cur],col=it.cols[0]&&it.cols[0].n;
      return 'https://wa.me/'+WA_NUM+'?text='+encodeURIComponent('Hi AD STYLES, I am interested in '+it.code+' '+it.name+(col?' ('+col+')':'')+(size?', size '+sizeTxt(it,size):'')+', '+priceTxt(it)+'.');
    }
    function fill(){
      var it=items[cur],oos=oosOf(it);views=viewList(it);
      pg.setAttribute('aria-label',it.name);
      q('.sp-count').textContent=pad2(cur+1)+' / '+pad2(n);
      q('.sp-name').textContent=it.name;
      q('.sp-colw').textContent=[it.cols[0].n,it.sub,it.code].filter(Boolean).join(' · ');
      q('.sp-price').innerHTML=hasPrice(it)?'<span>'+inr(it.price)+'</span>'+(it.mrp>it.price?'<s>MRP '+inr(it.mrp)+'</s><em>'+offOf(it)+'% off</em>':''):'<span>'+ASKP+'</span>';
      if(size&&oos.indexOf(size)>=0)size=null;
      strip.innerHTML=sizesOf(it).map(function(z){var o=oos.indexOf(z)>=0,s=esc(z);return '<button type="button" class="sp-sz" data-z="'+s+'" aria-pressed="'+(z===size)+'"'+(o?' disabled aria-label="UK '+s+', sold out"':' aria-label="UK '+s+'"')+'>'+s+'</button>'}).join('');
      q('.sp-desc').textContent=it.desc||'';
      q('.sp-dl').innerHTML=(it.det||[]).map(function(d){return '<dt>'+esc(d[0])+'</dt><dd>'+esc(d[1])+'</dd>'}).join('');
      q('.sp-save').dataset.wish=it.id;syncWish();
      q('.sp-wa').href=waHref();
      thumbs.innerHTML=views.length>1?views.map(function(v,k){return '<button type="button" data-v="'+k+'" aria-label="Photo '+(k+1)+' of '+views.length+': '+esc(v.cap)+'" aria-pressed="false"><img src="'+esc(v.f)+'" alt="" decoding="async" class="'+(v.cut?'cut':'')+'"></button>'}).join(''):'';
      q('.sp-mode').hidden=!it.model3d;
      q('.sp-tryon').hidden=!(it.model3d&&it.model3d.glbUrl&&it.model3d.kind!=='display');
      szLabel();addLabel();showView(0,false);setMode('photo');
    }
    strip.addEventListener('click',function(e){
      var b=e.target.closest('.sp-sz');if(!b||b.disabled)return;size=b.dataset.z;
      strip.querySelectorAll('.sp-sz').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});
      szLabel();addLabel();q('.sp-wa').href=waHref();
    });
    addB.onclick=function(){
      if(!size){shake(strip);return}
      var it=items[cur];if(!addToCart(it,0,size,1))return;toast(it.name+' (UK '+size+') added to your bag');syncBag();
      addB.textContent='Added to bag ✓';addB.classList.add('done');
      addT=setTimeout(function(){if(cur>=0)addLabel()},1800);
    };
    q('.sp-save').onclick=function(){toggleWish(items[cur].id)};
    q('.sp-bag').onclick=function(){openBag('bag')};
    function syncBag(){q('.sp-bagn').textContent=$('bag-n').textContent}
    if(window.MutationObserver)new MutationObserver(syncBag).observe($('bag-n'),{childList:true,characterData:true,subtree:true});

    /* ---- open, glide, close ---- */
    function rectOf(el){var r=el&&el.getBoundingClientRect();return r&&r.width&&r.bottom>0&&r.top<innerHeight?r:null}
    function glide(src,dst,back,done){
      if(reduce||!src||!dst||!img.complete){done&&done();return}
      var c=img.cloneNode();c.className='sp-ghost';c.removeAttribute('alt');document.body.appendChild(c);
      var a=back?dst:src,b=back?src:dst;
      c.style.left=b.left+'px';c.style.top=b.top+'px';c.style.width=b.width+'px';c.style.height=b.height+'px';
      var s=a.width/b.width;
      var an=c.animate([{transform:'translate('+(a.left-b.left)+'px,'+(a.top-b.top)+'px) scale('+s+')'},{transform:'none'}],{duration:720,easing:'cubic-bezier(.2,.8,.2,1)'});
      img.style.visibility='hidden';
      an.onfinish=function(){c.remove();img.style.visibility='';done&&done()};
    }
    function open(k,srcImg){
      cur=(k+n)%n;size=null;opener=document.activeElement;from=srcImg||null;
      setShoeQuery(items[cur].id);
      fill();syncBag();
      pg.classList.remove('closing');pg.classList.add('on');pg.setAttribute('aria-hidden','false');pg.scrollTop=0;document.body.classList.add('lock');
      var src=rectOf(srcImg);
      pg.classList.toggle('from-grid',!!src);
      var go=function(){glide(src,img.getBoundingClientRect(),false)};
      if(img.complete)requestAnimationFrame(go);else img.onload=function(){img.onload=null;go()};
      setTimeout(function(){q('.sp-back').focus({preventScroll:true})},60);
    }
    function close(immediate){
      if(!pg.classList.contains('on'))return;stop3D();
      setShoeQuery(null);
      var k=cur,dst=from&&document.querySelector('.sc-item[data-k="'+k+'"] img');
      var tgt=rectOf(dst);
      if(immediate)fin();
      else if(tgt&&!reduce&&mode==='photo'&&Z.z===1&&view===0){pg.classList.add('closing');glide(tgt,img.getBoundingClientRect(),true,fin)}else fin();
      function fin(){
        pg.classList.remove('on','closing');pg.setAttribute('aria-hidden','true');cur=-1;
        if(!$('drawer').classList.contains('on')&&!$('viewer').classList.contains('on'))document.body.classList.remove('lock');
        if(opener&&opener.focus)try{opener.focus({preventScroll:true})}catch(_){}
      }
    }
    (function wireHoldTryOn(){
      var btn=q('.sp-tryon'),fillEl=btn.querySelector('.sp-tryon-fill'),txtEl=btn.querySelector('.sp-tryon-txt');
      var HOLD_MS=850,holdT=0,holding=false,done=false;
      function triggerTryOn(){
        var it=items[cur],studio=window.adsStudio;
        if(!it||!studio||typeof studio.tryOnProduct!=='function'||!studio.tryOnProduct(it.id)){
          toast('A try-on model is not available for this shoe yet');return;
        }
        close(true);
        if(document.body.classList.contains('page-shoes')){
          document.body.classList.remove('page-shoes');
          if(window.location.pathname!=='/')window.history.pushState({page:'home'},'','/');
          window.dispatchEvent(new Event('resize'));
        }
        requestAnimationFrame(function(){
          requestAnimationFrame(function(){
            var target=document.getElementById('st-app');
            if(target)target.scrollIntoView({behavior:reduce?'auto':'smooth',block:'start'});
          });
        });
      }
      function resetHold(){
        if(holdT){clearTimeout(holdT);holdT=0}
        holding=false;
        btn.classList.remove('holding','done');
        if(fillEl){fillEl.style.transition='transform .22s ease';fillEl.style.transform='scaleX(0)'}
        if(txtEl)txtEl.textContent='Hold to try in 3D';
      }
      function startHold(e){
        if(e.type==='pointerdown'&&e.button!==0&&e.pointerType==='mouse')return;
        if(holding||btn.hidden)return;
        holding=true;done=false;
        btn.classList.add('holding');
        if(fillEl){
          fillEl.style.transition='none';
          fillEl.style.transform='scaleX(0)';
          void fillEl.offsetWidth;
          fillEl.style.transition='transform '+(reduce?100:HOLD_MS)+'ms linear';
          fillEl.style.transform='scaleX(1)';
        }
        if(txtEl)txtEl.textContent='Keep holding…';
        holdT=setTimeout(function(){
          holdT=0;done=true;holding=false;
          btn.classList.remove('holding');btn.classList.add('done');
          if(txtEl)txtEl.textContent='Opening 3D model…';
          triggerTryOn();
          setTimeout(resetHold,450);
        },reduce?100:HOLD_MS);
      }
      btn.addEventListener('pointerdown',startHold);
      btn.addEventListener('pointerup',function(){if(!done)resetHold()});
      btn.addEventListener('pointerleave',function(){if(!done)resetHold()});
      btn.addEventListener('pointercancel',function(){if(!done)resetHold()});
      btn.addEventListener('contextmenu',function(e){e.preventDefault()});
      btn.addEventListener('keydown',function(e){
        if((e.key===' '||e.key==='Enter')&&!e.repeat){e.preventDefault();startHold(e)}
      });
      btn.addEventListener('keyup',function(e){
        if((e.key===' '||e.key==='Enter')&&!done)resetHold();
      });
    })();
    function step(d){
      if(cur<0)return;size=null;cur=(cur+d+n)%n;from=from?true:null;
      setShoeQuery(items[cur].id);
      fill();
      if(!reduce){info.animate([{opacity:0,transform:'translateY(10px)'},{opacity:1,transform:'none'}],{duration:420,easing:'cubic-bezier(.2,.8,.2,1)'});
        img.animate([{opacity:0,transform:'translateX('+(d>0?40:-40)+'px)'},{opacity:1,transform:'none'}],{duration:520,easing:'cubic-bezier(.2,.8,.2,1)'})}
    }
    q('.sp-back').onclick=function(){close(false)};
    q('.sp-pnav').addEventListener('click',function(e){var b=e.target.closest('[data-step]');if(b)step(+b.dataset.step)});
    document.addEventListener('keydown',function(e){
      if(cur<0||$('drawer').classList.contains('on'))return;
      if(e.key==='Escape'){e.stopPropagation();close();return}
      if((e.key==='ArrowRight'||e.key==='ArrowLeft')&&mode==='photo'&&Z.z===1&&!e.target.closest('.sp-strip,input,textarea')){step(e.key==='ArrowRight'?1:-1);return}
      if(e.key==='Tab'){
        var f=[].filter.call(pg.querySelectorAll('button:not([disabled]),a[href],summary'),function(x){return x.offsetParent!==null&&!x.closest('[hidden]')});
        if(!f.length)return;if(e.shiftKey&&document.activeElement===f[0]){f[f.length-1].focus();e.preventDefault()}else if(!e.shiftKey&&document.activeElement===f[f.length-1]){f[0].focus();e.preventDefault()}
      }
    },true);
    window.addEventListener('resize',function(){if(cur>=0)applyZ(false)});
    hint();
    if(initialShoeIdx>=0){
      setTimeout(function(){open(initialShoeIdx,null)},0);
    }
    return {open:open,close:close};
  })();




  /* ---------- the store intro: scroll walks the camera into a stylised AD STYLES shoe room and up to the wall ----------
     A real-time Three.js scene (r147). It is an illustrated room, not a photo of the shop. The four pairs on the racks are
     the shop's own product photos. With reduced motion, no WebGL or no 3D library, the intro is skipped and the wall works as before. */
  (function storeIntro(){
    var gl=(function(){try{var c=document.createElement('canvas');return !!(window.WebGLRenderingContext&&(c.getContext('webgl2')||c.getContext('webgl')))}catch(e){return false}})();
    if(reduce||!gl||initialShoeIdx>=0){lightsOn();return}
    introHold=true;sec.classList.add('intro-on');
    var si=document.createElement('div');si.className='si';si.setAttribute('aria-hidden','true');
    si.innerHTML='<canvas class="si-cv"></canvas><div class="si-poster"><span>AD STYLES</span></div>'+
      '<p class="si-eye">05 / 05 &middot; Shoes</p>'+
      '<div class="si-cap"><p data-c="0">A room for shoes.</p><p data-c="1">Lights on.</p><p data-c="2">Come in.</p></div>'+
      '<p class="si-hint">Scroll to step inside</p>';
    stage.appendChild(si);
    var skip=document.createElement('button');skip.type='button';skip.className='si-skip';skip.innerHTML='Skip to the wall &darr;';stage.appendChild(skip);
    var run=document.createElement('div');run.className='si-run';run.setAttribute('aria-hidden','true');
    stage.parentNode.insertBefore(run,stage.nextSibling);
    var cv=si.querySelector('.si-cv'),caps=[].slice.call(si.querySelectorAll('.si-cap p')),hintEl=si.querySelector('.si-hint');
    var _nh=0;window.addEventListener('resize',function(){_nh=0});var navH=function(){return _nh||(_nh=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav'))||62)};
    function prog(){var r=run.getBoundingClientRect().height||1;return Math.max(0,Math.min(1,(navH()-sec.getBoundingClientRect().top)/r))}
    skip.onclick=function(){var y=sec.getBoundingClientRect().top+scrollY-navH()+run.getBoundingClientRect().height+2;window.scrollTo({top:y,behavior:'smooth'})};
    var T=null,R,scene,cam,W3={},ready=false,failed=false,dirty=true,lastP=-1;

    /* ---- small helpers ---- */
    var sm=function(a,b,x){var t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)};
    function cnv(w,h,draw){var c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h);return c}
    function ctex(c,rep,srgb){var t=new T.CanvasTexture(c);if(srgb!==false)t.encoding=T.sRGBEncoding;if(rep){t.wrapS=t.wrapT=T.RepeatWrapping;t.repeat.set(rep[0],rep[1])}t.anisotropy=4;return t}
    function noise(g,w,h,base,amp,n){g.fillStyle=base;g.fillRect(0,0,w,h);var im=g.getImageData(0,0,w,h),d=im.data;for(var i=0;i<n;i++){var a=Math.random()*amp,c=Math.random()<.5?0:255,z=Math.max(1,Math.round(Math.random()*2.2+.6)),x0=Math.random()*w|0,y0=Math.random()*h|0,x1=Math.min(w,x0+z),y1=Math.min(h,y0+z);for(var y=y0;y<y1;y++)for(var x=x0;x<x1;x++){var k=(y*w+x)*4;d[k]+=(c-d[k])*a;d[k+1]+=(c-d[k+1])*a;d[k+2]+=(c-d[k+2])*a}}g.putImageData(im,0,0)}
    function box(w,h,d,mat,x,y,z,parent){var m=new T.Mesh(new T.BoxGeometry(w,h,d),mat);m.position.set(x,y,z);(parent||scene).add(m);return m}
    function plane(w,h,mat,x,y,z,ry,rx,parent){var m=new T.Mesh(new T.PlaneGeometry(w,h),mat);m.position.set(x,y,z);if(ry)m.rotation.y=ry;if(rx)m.rotation.x=rx;(parent||scene).add(m);return m}
    function glow(col,size,x,y,z,op){var s=new T.Sprite(new T.SpriteMaterial({map:W3.glowTex,color:col,transparent:true,opacity:op||1,blending:T.AdditiveBlending,depthWrite:false}));s.scale.set(size,size,1);s.position.set(x,y,z);scene.add(s);return s}

    /* ---- the room ---- */
    var ZB=-11.5,RW=3.6,CH=3.4;   /* back wall z, half width of the room, ceiling height */
    function build(){
      R=new T.WebGLRenderer({canvas:cv,antialias:true,powerPreference:'high-performance'});
      R.outputEncoding=T.sRGBEncoding;R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=.92;R.shadowMap.enabled=true;R.shadowMap.type=T.PCFSoftShadowMap;R.shadowMap.autoUpdate=false;R.shadowMap.needsUpdate=true;
      R.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));
      scene=new T.Scene();
      cam=new T.PerspectiveCamera(40,1,.05,90);
      /* a soft reflection environment built from a simple lit box (no extra download) */
      var es=new T.Scene(),eb=new T.Mesh(new T.BoxGeometry(20,8,20),new T.MeshBasicMaterial({color:0x3a322c,side:T.BackSide}));es.add(eb);
      [[0,3.8,0,8,.3,8,1.3],[ -9.5,2,0,.3,3,8,.7],[9.5,2,0,.3,3,8,.9],[0,2,-9.5,8,3,.3,.6]].forEach(function(a){var m=new T.Mesh(new T.BoxGeometry(a[3],a[4],a[5]),new T.MeshBasicMaterial({color:new T.Color(1,.92,.82).multiplyScalar(a[6])}));m.position.set(a[0],a[1],a[2]);es.add(m)});
      var pm=new T.PMREMGenerator(R);scene.environment=pm.fromScene(es,.04).texture;pm.dispose();
      /* textures */
      W3.glowTex=ctex(cnv(128,128,function(g,w,h){var r=g.createRadialGradient(64,64,0,64,64,64);r.addColorStop(0,'rgba(255,255,255,1)');r.addColorStop(.25,'rgba(255,255,255,.45)');r.addColorStop(1,'rgba(255,255,255,0)');g.fillStyle=r;g.fillRect(0,0,w,h)}),null,false);
      var plaster=ctex(cnv(512,512,function(g,w,h){noise(g,w,h,'#cdb9a0',.04,14000);for(var i=0;i<9;i++){var x=Math.random()*w,y=Math.random()*h,r=g.createRadialGradient(x,y,0,x,y,140);r.addColorStop(0,'rgba(255,248,236,.10)');r.addColorStop(1,'rgba(255,248,236,0)');g.fillStyle=r;g.fillRect(0,0,w,h)}}),[1,1]);
      var inWall=ctex(cnv(512,512,function(g,w,h){noise(g,w,h,'#5f5047',.035,14000)}),[5,1.5]);
      var wood=ctex(cnv(512,128,function(g,w,h){g.fillStyle='#3e2a1e';g.fillRect(0,0,w,h);for(var i=0;i<70;i++){var y=Math.random()*h;g.strokeStyle='rgba('+(Math.random()<.5?'18,10,6':'96,70,50')+','+(Math.random()*.22+.05).toFixed(2)+')';g.lineWidth=Math.random()*2+.5;g.beginPath();g.moveTo(0,y);for(var x=0;x<=w;x+=32)g.lineTo(x,y+Math.sin(x/60+i)*2.5);g.stroke()}}),[1,1]);
      var floor=ctex(cnv(512,512,function(g,w,h){noise(g,w,h,'#57514b',.07,28000);g.strokeStyle='rgba(40,34,30,.22)';g.lineWidth=1.5;for(var i=0;i<=4;i++){g.beginPath();g.moveTo(i*w/4,0);g.lineTo(i*w/4,h);g.stroke();g.beginPath();g.moveTo(0,i*h/4);g.lineTo(w,i*h/4);g.stroke()}}),[2,3]);
      var stone=ctex(cnv(512,512,function(g,w,h){noise(g,w,h,'#a69d91',.07,14000);g.strokeStyle='rgba(90,80,70,.25)';g.lineWidth=2;for(var i=0;i<=4;i++){g.beginPath();g.moveTo(0,i*h/4);g.lineTo(w,i*h/4);g.stroke()}for(var j=0;j<4;j++)for(var k=0;k<=2;k++){var x=(k+(j%2)*.5)*w/2;g.beginPath();g.moveTo(x,j*h/4);g.lineTo(x,(j+1)*h/4);g.stroke()}}),[6,4]);
      var sign=ctex(cnv(1024,192,function(g,w,h){g.fillStyle='#e7dccb';g.fillRect(0,0,w,h);g.font='500 96px "Bodoni Moda","Bodoni 72",Didot,Georgia,serif';g.textAlign='center';g.textBaseline='middle';
        var t='A D   S T Y L E S';g.fillStyle='rgba(0,0,0,.18)';g.fillText(t,w/2+3,h/2+5);g.fillStyle='#4a2b22';g.fillText(t,w/2,h/2)}));
      var sky=ctex(cnv(8,256,function(g,w,h){var r=g.createLinearGradient(0,0,0,h);r.addColorStop(0,'#9fb3c4');r.addColorStop(.6,'#dfe3e3');r.addColorStop(1,'#efe9df');g.fillStyle=r;g.fillRect(0,0,w,h)}));
      scene.background=sky;
      var M={
        plaster:new T.MeshStandardMaterial({map:plaster,roughness:.92,color:0xffffff,envMapIntensity:.35}),
        base:new T.MeshStandardMaterial({color:0x3b3532,roughness:.6}),
        metal:new T.MeshStandardMaterial({color:0x151413,roughness:.35,metalness:.85}),
        brass:new T.MeshStandardMaterial({color:0xb08a55,roughness:.3,metalness:1}),
        glass:new T.MeshStandardMaterial({color:0xcfe0e6,roughness:.04,metalness:0,transparent:true,opacity:.16,envMapIntensity:1.6,depthWrite:false}),
        inWall:new T.MeshStandardMaterial({map:inWall,roughness:.95,envMapIntensity:.4}),
        ceil:new T.MeshStandardMaterial({color:0x1d1815,roughness:.9}),
        floor:new T.MeshStandardMaterial({map:floor,roughness:.26,metalness:0,envMapIntensity:.7}),
        stone:new T.MeshStandardMaterial({map:stone,roughness:.85}),
        wood:new T.MeshStandardMaterial({map:wood,roughness:.5,envMapIntensity:.5}),
        white:new T.MeshStandardMaterial({color:0xd9d2c7,roughness:.55}),
        kraft:new T.MeshStandardMaterial({color:0xb99a76,roughness:.85}),
        kraftLid:new T.MeshStandardMaterial({color:0xa98a68,roughness:.85}),
        led:new T.MeshBasicMaterial({color:0xffe2bd}),
        sign:new T.MeshStandardMaterial({map:sign,roughness:.8}),
        rug:new T.MeshStandardMaterial({color:0x2b231e,roughness:1,envMapIntensity:.15}),
        dark:new T.MeshStandardMaterial({color:0x221c18,roughness:.85})
      };
      W3.M=M;var castAll=function(){scene.traverse(function(o){if(o.isMesh&&!(o.material&&o.material.transparent)){o.castShadow=o.position.z>-1.5;o.receiveShadow=true}})};W3.castAll=castAll;
      /* ----- outside: street, facade with two display windows and a glass door ----- */
      plane(40,18,M.stone,0,0,9,0,-Math.PI/2);
      var fw=18,fh=7.2,sh=new T.Shape();sh.moveTo(-fw/2,0);sh.lineTo(fw/2,0);sh.lineTo(fw/2,fh);sh.lineTo(-fw/2,fh);sh.lineTo(-fw/2,0);
      function hole(x0,y0,x1,y1){var p=new T.Path();p.moveTo(x0,y0);p.lineTo(x0,y1);p.lineTo(x1,y1);p.lineTo(x1,y0);p.lineTo(x0,y0);sh.holes.push(p)}
      hole(-.95,0,.95,2.75);hole(-3.95,.75,-1.55,2.75);hole(1.55,.75,3.95,2.75);
      var fg=new T.ExtrudeGeometry(sh,{depth:.35,bevelEnabled:false});
      var uv=fg.attributes.uv;for(var i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)/4,uv.getY(i)/4);
      var fac=new T.Mesh(fg,M.plaster);fac.position.z=0;scene.add(fac);
      box(fw,.42,.45,M.base,0,.21,.2);
      [-8.6,-5.2,5.2,8.6].forEach(function(x){box(.55,6.6,.22,M.plaster,x,3.3,.45)});
      box(fw+.4,.32,.6,M.plaster,0,6.95,.45);box(fw+.2,.12,.5,M.plaster,0,6.7,.42);box(fw,.1,.42,M.plaster,0,4.35,.4);
      plane(6.2,1.0,M.sign,0,3.45,.36);
      box(6.4,.06,.12,M.metal,0,2.92,.4);box(6.4,.06,.12,M.metal,0,3.98,.4);
      /* sconces either side of the door */
      W3.sconce=[];[-1.25,1.25].forEach(function(x){box(.12,.32,.12,M.metal,x,2.25,.43);W3.sconce.push(glow(0xffd9a8,.9,x,2.25,.55,0))});
      /* window frames, glass, display niches with one pair each */
      W3.win=[];
      [[-2.75,0],[2.75,3]].forEach(function(a,wi){
        var x=a[0];box(2.5,.06,.08,M.metal,x,2.75,.33);box(2.5,.06,.08,M.metal,x,.75,.33);box(.06,2.06,.08,M.metal,x-1.22,1.75,.33);box(.06,2.06,.08,M.metal,x+1.22,1.75,.33);
        plane(2.4,2.0,M.glass,x,1.75,.31);
        box(2.4,.05,1.3,M.dark,x,.74,-.65);box(2.4,2.1,.05,M.inWall,x,1.75,-1.3);box(.05,2.1,1.3,M.inWall,x-1.2,1.75,-.65);box(.05,2.1,1.3,M.inWall,x+1.2,1.75,-.65);box(2.4,.05,1.3,M.ceil,x,2.78,-.65);
        box(.8,.42,.5,M.white,x,.97,-.6);
        var sp=new T.SpotLight(0xffe6c8,0,4,.55,.7,1.6);sp.position.set(x,2.7,-.3);sp.target.position.set(x,1.1,-.6);scene.add(sp);scene.add(sp.target);
        W3.win.push({spot:sp,glow:glow(0xffe2bd,1.6,x,2.65,-.35,0),shoe:shoeAt(a[1],x,1.18,-.6,.62,true)});
      });
      /* door frame and two sliding glass panels */
      box(.08,2.8,.12,M.metal,-.97,1.4,.33);box(.08,2.8,.12,M.metal,.97,1.4,.33);box(2.02,.08,.12,M.metal,0,2.78,.33);
      W3.door=[];[-1,1].forEach(function(s){var g=new T.Group();var gp=new T.Mesh(new T.PlaneGeometry(.9,2.66),M.glass);g.add(gp);
        [[-.45,0,.04,2.7],[.45,0,.04,2.7],[0,1.33,.94,.04],[0,-1.33,.94,.04]].forEach(function(f){var m=new T.Mesh(new T.BoxGeometry(f[2],f[3],.05),M.metal);m.position.set(f[0],f[1],0);g.add(m)});
        var hnd=new T.Mesh(new T.BoxGeometry(.03,.9,.04),M.brass);hnd.position.set(-s*.36,0,.05);g.add(hnd);
        g.position.set(s*.46,1.38,.2);scene.add(g);W3.door.push({g:g,s:s})});
      /* ----- inside ----- */
      plane(RW*2,-ZB,M.floor,0,.002,ZB/2,0,-Math.PI/2);
      plane(RW*2,-ZB,M.ceil,0,CH,ZB/2,0,Math.PI/2);
      plane(-ZB,CH,M.inWall,-RW,CH/2,ZB/2,Math.PI/2);plane(-ZB,CH,M.inWall,RW,CH/2,ZB/2,-Math.PI/2);
      plane(2.0,5.0,M.rug,0,.006,-4.4,0,-Math.PI/2);
      /* ceiling track and spots */
      box(.05,.04,8.4,M.metal,-1.7,CH-.03,-5);box(.05,.04,8.4,M.metal,1.7,CH-.03,-5);
      /* two pendant globes over the aisle */
      W3.pend=[];[-3,-6.2].forEach(function(z){box(.01,.9,.01,M.metal,0,CH-.45,z);var b=new T.Mesh(new T.SphereGeometry(.09,24,16),new T.MeshBasicMaterial({color:0x3a3028}));b.position.set(0,CH-.95,z);scene.add(b);W3.pend.push({b:b,g:glow(0xffdcb0,1.0,0,CH-.95,z,0)})});
      /* wall racks: walnut back panel, black uprights, three wood shelves with a light strip under each */
      W3.rackShoes=[];W3.led=[];W3.spill=[];
      W3.spillMat=new T.MeshBasicMaterial({map:ctex(cnv(16,128,function(g,w,h){var r=g.createLinearGradient(0,0,0,h);r.addColorStop(0,'rgba(255,210,160,.85)');r.addColorStop(1,'rgba(255,210,160,0)');g.fillStyle=r;g.fillRect(0,0,w,h)}),null,false),transparent:true,blending:T.AdditiveBlending,depthWrite:false,opacity:0});
      [-1,1].forEach(function(s){
        var x=s*(RW-.02);
        box(.04,2.5,5.6,M.wood,x-s*.02,1.45,-4.9);
        for(var u=0;u<4;u++)box(.05,2.6,.05,M.metal,x-s*.3,1.4,-2.1-u*1.86);
        [.62,1.28,1.94].forEach(function(y){
          box(.34,.04,5.6,M.wood,x-s*.19,y,-4.9);
          var l=box(.02,.012,5.4,M.led,x-s*.3,y-.03,-4.9);W3.led.push(l);
          var sp2=plane(5.4,.42,W3.spillMat,x-s*.035,y-.22,-4.9,-s*Math.PI/2);W3.spill.push(sp2);
        });
        /* plain kraft shoe boxes as props on the low shelves */
        [-2.6,-3.05,-4.6,-5.5,-6.9,-7.3].forEach(function(z,i){if((i+(s>0?1:0))%2===0)return;var b=box(.3,.12,.2,M.kraft,x-s*.2,.70+.0,z);var l2=box(.31,.03,.21,M.kraftLid,x-s*.2,.775,z);
          if(i%3===0){box(.3,.12,.2,M.kraft,x-s*.2,.84,z);box(.31,.03,.21,M.kraftLid,x-s*.2,.915,z)}});
        /* a small white vase on a top shelf */
        var v=new T.Mesh(new T.CylinderGeometry(.06,.08,.26,24),M.white);v.position.set(x-s*.19,2.09,s<0?-6.6:-3.1);scene.add(v);
      });
      /* the four pairs on the racks (eye-level shelf), each with its own spot */
      [[0,-1,-3.4],[1,-1,-5.6],[2,1,-4.2],[3,1,-6.4]].forEach(function(a){
        var x=a[1]*(RW-.21),z=a[2],y=1.30;
        var sp=new T.SpotLight(0xffe8cc,0,3.6,.42,.75,1.8);sp.position.set(a[1]*1.7,CH-.08,z);sp.target.position.set(x,y+.1,z);scene.add(sp);scene.add(sp.target);
        var fx=new T.Mesh(new T.CylinderGeometry(.045,.06,.16,16),M.metal);fx.position.set(a[1]*1.7,CH-.13,z);fx.rotation.z=a[1]*.7;scene.add(fx);
        W3.rackShoes.push({spot:sp,shoe:shoeAt(a[0],x,y+.02,z,.5,false)});
      });
      /* the back wall: a plain wall plus a "screen" that matches the shop's lit wall exactly at the end of the walk */
      plane(RW*2,CH,M.inWall,0,CH/2,ZB-.02);
      W3.backCanvas=document.createElement('canvas');W3.backTex=ctex(W3.backCanvas);
      W3.screen=plane(1,1,new T.MeshBasicMaterial({map:W3.backTex,toneMapped:false}),0,1.6,ZB);
      W3.wallShoes=items.map(function(it,k){return shoeAt(k,0,0,ZB+.02,.3,false,true)});
      /* light */
      W3.hemi=new T.HemisphereLight(0xdfe8f0,0x6a5a4a,.42);scene.add(W3.hemi);
      W3.sun=new T.DirectionalLight(0xfff1dc,1.5);W3.sun.position.set(-7,9,10);W3.sun.castShadow=true;var sc=W3.sun.shadow.camera;sc.left=-11;sc.right=11;sc.top=9;sc.bottom=-3;sc.near=1;sc.far=30;var sMap=innerWidth<760?1024:1536;W3.sun.shadow.mapSize.set(sMap,sMap);W3.sun.shadow.bias=-.0006;W3.sun.shadow.radius=3;scene.add(W3.sun);
      W3.amb=new T.AmbientLight(0xffe7cf,0);scene.add(W3.amb);
      castAll();
      W3.inPoint=[new T.PointLight(0xffdcb0,0,7,1.6),new T.PointLight(0xffdcb0,0,7,1.6)];W3.inPoint[0].position.set(0,2.4,-3);W3.inPoint[1].position.set(0,2.4,-6.4);W3.inPoint.forEach(function(l){scene.add(l)});
    }
    var TXC={};function wallTex(u,cb){var e=TXC[u];if(!e){e=TXC[u]={t:null,q:[]};var fin=function(t){t.encoding=T.sRGBEncoding;t.anisotropy=4;e.t=t;var q=e.q;e.q=[];q.forEach(function(f){f(t)})};
      /* match the wall <img> cache entry: only request CORS when truly cross-origin */
      var existingImg=sec.querySelector('.sw-shoe img[src="'+u.replace(/"/g,'\\"')+'"]');
      if(existingImg&&existingImg.complete&&existingImg.naturalWidth>0&&(!/^https?:\/\//i.test(u)||u.startsWith(location.origin))){var ct=new T.Texture(existingImg);ct.needsUpdate=true;fin(ct)}
      else{var L=new T.TextureLoader();L.setCrossOrigin(/^https?:\/\//i.test(u)&&!u.startsWith(location.origin)?'anonymous':undefined);L.load(u,fin)}}if(e.t)Promise.resolve().then(function(){cb(e.t)});else e.q.push(cb)}
    /* a shoe photo standing on a shelf: a cut-out photo that turns to face the visitor, with a soft contact shadow */
    function shoeAt(k,x,y,z,width,win,flat){
      var it=items.length?items[((k%items.length)+items.length)%items.length]:null;
      var g=new T.Group();g.position.set(x,y,z);scene.add(g);
      var mat=new T.MeshBasicMaterial({transparent:true,alphaTest:.04,color:0x777777,toneMapped:false});
      var m=new T.Mesh(new T.PlaneGeometry(1,1),mat);g.add(m);
      var o={g:g,m:m,mat:mat,w:width,flat:!!flat};
      if(it){wallTex(wallImg(it),function(t){mat.map=t;mat.needsUpdate=true;
        var a=t.image.height/t.image.width;o.a=a;if(o.fixW){m.scale.set(o.fixW,o.fixH,1);m.position.y=o.fixH/2}else{m.scale.set(width,width*a,1);m.position.y=width*a/2}dirty=true;req()});}
      if(!flat){var st=new T.Mesh(new T.PlaneGeometry(width*1.1,width*.36),new T.MeshBasicMaterial({transparent:true,depthWrite:false,opacity:.6,color:0x000000,alphaMap:shadowAlpha()}));st.rotation.x=-Math.PI/2;st.position.y=.003;g.add(st)}
      return o;
    }
    var _sa=null;function shadowAlpha(){if(_sa)return _sa;_sa=new T.CanvasTexture(cnv(128,64,function(g,w,h){g.fillStyle='#000';g.fillRect(0,0,w,h);g.translate(64,32);g.scale(1,.5);var r=g.createRadialGradient(0,0,0,0,0,60);r.addColorStop(0,'rgba(255,255,255,.9)');r.addColorStop(1,'rgba(255,255,255,0)');g.fillStyle=r;g.fillRect(-64,-64,128,128)}));return _sa}

    /* ---- the end frame: copy the shop's lit wall (Preview 1) onto the back wall so the hand-off is seamless ---- */
    var F={};
    function layout(){
      var w=stage.clientWidth,h=stage.clientHeight;if(!w||!h)return;
      var asp=w/h;F.asp=asp;F.fov=asp<1?56:40;cam.fov=F.fov;cam.aspect=asp;cam.updateProjectionMatrix();
      R.setSize(w,h,false);
      var t=Math.tan(F.fov*Math.PI/360),sh=3.2,sw=sh*asp;if(sw>RW*2-.3){sw=RW*2-.3;sh=sw/asp}
      F.sw=sw;F.sh=sh;F.cy=sh/2+.04;F.dist=(sh/2)/t;F.end=new T.Vector3(0,F.cy,ZB+F.dist);
      W3.screen.scale.set(sw,sh,1);W3.screen.position.set(0,F.cy,ZB);
      var hw=t*asp;F.z0=Math.min(15,Math.max(9.5,2.7/hw));
      paintBack(w,h);
      dirty=true;
    }
    function paintBack(w,h){
      var c=W3.backCanvas,s=Math.min(2,2048/Math.max(w,h));c.width=Math.round(w*s);c.height=Math.round(h*s);var g=c.getContext('2d');g.setTransform(s,0,0,s,0,0);
      g.fillStyle='#231c17';g.fillRect(0,0,w,h);
      function ell(cx,cy,rx,ry,stops){g.save();g.translate(cx,cy);g.scale(rx,ry);var r=g.createRadialGradient(0,0,0,0,0,1);stops.forEach(function(st){r.addColorStop(st[0],st[1])});g.fillStyle=r;g.fillRect(-4,-4,8,8);g.restore()}
      ell(w*.5,h*(1.8*.47-.4),w*1.8*.52,h*1.8*.46,[[0,'#68594f'],[.4,'#58493f'],[.74,'#3b3029'],[1,'#231c17']]);
      ell(w*(1.8*.48-.4),h*(1.8*.45-.4),w*1.8*.30,h*1.8*.28,[[0,'rgba(150,128,110,.42)'],[.7,'rgba(150,128,110,0)'],[1,'rgba(150,128,110,0)']]);
      var S=stage.getBoundingClientRect(),rel=function(el){var r=el.getBoundingClientRect();return {x:r.left-S.left,y:r.top-S.top,w:r.width,h:r.height}};
      var ni=sec.querySelector('.sw-niche');if(ni){var n=rel(ni),rad=Math.min(210,Math.max(90,w*.14));
        g.save();g.strokeStyle='rgba(255,221,182,.95)';g.lineWidth=2;g.shadowColor='rgba(255,186,120,.8)';g.shadowBlur=18;
        var gr=g.createLinearGradient(n.x,0,n.x+n.w,0);gr.addColorStop(0,'rgba(255,221,182,0)');gr.addColorStop(.46,'rgba(255,221,182,.95)');gr.addColorStop(1,'rgba(255,221,182,.95)');g.strokeStyle=gr;
        g.beginPath();g.moveTo(n.x,n.y);g.lineTo(n.x+n.w-rad,n.y);g.arcTo(n.x+n.w,n.y,n.x+n.w,n.y+rad,rad);g.lineTo(n.x+n.w,h+10);g.stroke();g.restore()}
      var fl=h*.7;var fg=g.createLinearGradient(0,fl,0,h);fg.addColorStop(0,'rgba(20,16,13,0)');fg.addColorStop(.85,'rgba(20,16,13,.5)');g.fillStyle=fg;g.fillRect(0,fl,w,h-fl);
      g.save();g.shadowColor='rgba(255,186,120,.6)';g.shadowBlur=16;var lg=g.createLinearGradient(w*.04,0,w*.96,0);lg.addColorStop(0,'rgba(255,214,170,0)');lg.addColorStop(.2,'rgba(255,214,170,.55)');lg.addColorStop(.55,'rgba(255,214,170,.7)');lg.addColorStop(1,'rgba(255,214,170,0)');g.fillStyle=lg;g.fillRect(w*.04,h-h*.3*.09-2,w*.92,2);g.restore();
      /* each pair: spotlight pool, clear ledge, and the photo placed exactly where the wall shows it */
      pairs.forEach(function(p,k){
        var L=rel(p.querySelector('.sw-light')),G=rel(p.querySelector('.sw-ledge')),I=p.querySelector('.sw-shoe img'),Ir=rel(I);
        ell(L.x+L.w/2,L.y+L.h*.58,L.w*.36,L.h*.40,[[0,'rgba(255,228,196,.32)'],[.52,'rgba(255,222,188,.12)'],[1,'rgba(255,220,190,0)']]);
        var lg2=g.createLinearGradient(0,G.y,0,G.y+G.h);lg2.addColorStop(0,'rgba(255,255,255,.34)');lg2.addColorStop(.45,'rgba(255,255,255,.08)');lg2.addColorStop(1,'rgba(255,255,255,.18)');g.fillStyle=lg2;g.fillRect(G.x,G.y,G.w,G.h);
        g.save();g.shadowColor='rgba(0,0,0,.55)';g.shadowBlur=14;g.shadowOffsetY=8;g.fillStyle='rgba(0,0,0,.25)';g.fillRect(G.x+6,G.y+G.h-3,G.w-12,3);g.restore();var sg=g.createLinearGradient(0,G.y+G.h,0,G.y+G.h+16);sg.addColorStop(0,'rgba(255,236,214,.12)');sg.addColorStop(1,'rgba(255,236,214,0)');g.fillStyle=sg;g.fillRect(G.x+G.w*.02,G.y+G.h,G.w*.96,16);
        var ws=W3.wallShoes[k];if(ws&&Ir.w){var px=function(x){return (x/w-.5)*F.sw},py=function(y){return F.cy+(.5-y/h)*F.sh};
          ws.g.position.set(px(Ir.x+Ir.w/2),py(Ir.y+Ir.h),ZB+.01);ws.fixW=Ir.w/w*F.sw;ws.fixH=Ir.h/h*F.sh;ws.m.scale.set(ws.fixW,ws.fixH,1);ws.m.position.y=ws.fixH/2}
      });
      W3.backTex.needsUpdate=true;
    }

    /* ---- the walk: camera keyframes (position, look-at) by scroll progress ---- */
    function keys(){
      var z0=F.z0,e=F.end,k=F.asp<1?1.55:.5,kt=F.asp<1?1:.62,q=F.asp<1?0:1.2;
      var K=[
        [0,   [0,1.75,z0],       [0,2.35,0]],
        [.16, [0,1.72,z0*.82],   [0,2.15,0]],
        [.32, [0,1.68,z0*.5],    [0,1.95,0]],
        [.46, [0,1.64,1.6],      [0,1.7,-3]],
        [.56, [.9*k,1.62,-1.4],  [-3.3*kt,1.4,-3.4-q]],
        [.64, [-.9*k,1.62,-2.6], [3.3*kt,1.4,-4.2-q]],
        [.72, [.9*k,1.62,-3.8],  [-3.3*kt,1.45,-5.6-q]],
        [.80, [-.7*k,1.62,-4.9], [3.3*kt,1.45,-6.4-q]],
        [.90, [e.x,e.y,e.z],     [0,e.y,ZB]],
        [1,   [e.x,e.y,e.z],     [0,e.y,ZB]]
      ];
      /* portrait: the view is narrow, so square up to the wall a little earlier and finish with a straight walk in (no blank side walls) */
      if(F.asp<1)K.splice(8,0,[.855,[0,(1.62+e.y)/2,Math.max(e.z+1.6,-6.2)],[0,e.y,ZB]]);
      return K;
    }
    function cr(p0,p1,p2,p3,t){var t2=t*t,t3=t2*t;return .5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t2+(-p0+3*p1-3*p2+p3)*t3)}
    function along(K,p,idx){
      var i=0;while(i<K.length-2&&p>K[i+1][0])i++;if(p>=K[K.length-2][0])return K[K.length-2][idx].slice();
      var a=K[Math.max(0,i-1)],b=K[i],c=K[i+1],d=K[Math.min(K.length-1,i+2)],t=(p-b[0])/((c[0]-b[0])||1);t=Math.max(0,Math.min(1,t));
      return [0,1,2].map(function(j){return cr(a[idx][j],b[idx][j],c[idx][j],d[idx][j],t)});
    }
    var tmpV;
    function frame(p){
      var K=keys(),pe=Math.min(p,.9),pos=along(K,pe,1),tgt=along(K,pe,2);
      cam.position.set(pos[0],pos[1],pos[2]);cam.lookAt(tmpV.set(tgt[0],tgt[1],tgt[2]));
      /* lights: the windows first, then the room */
      var lw=sm(.15,.24,p),lr=sm(.2,.33,p);
      W3.win.forEach(function(o){o.spot.intensity=lw*2.2;o.glow.material.opacity=lw*.9;o.shoe.mat.color.setScalar(.38+.62*lw)});
      W3.sconce.forEach(function(s){s.material.opacity=lw*.85});
      W3.rackShoes.forEach(function(o){o.spot.intensity=lr*2.6;o.shoe.mat.color.setScalar(.35+.62*lr)});
      W3.pend.forEach(function(o){o.g.material.opacity=lr*.9;o.b.material.color.setRGB(.23+.77*lr,.19+.67*lr,.16+.52*lr)});
      W3.inPoint.forEach(function(l){l.intensity=lr*1.3});W3.amb.intensity=.08+lr*.22;
      W3.led.forEach(function(l){l.material.color.setRGB(.25+.75*lr,.21+.67*lr,.17+.57*lr)});W3.spillMat.opacity=lr*.32;
      W3.wallShoes.forEach(function(o){o.mat.color.setScalar(.45+.52*lr)});
      W3.M.floor.envMapIntensity=.5+.5*lr;
      var inside=sm(.43,.54,p);W3.sun.intensity=1.5*(1-inside);W3.hemi.intensity=.42-.24*inside;
      /* the glass doors slide open as you arrive */
      var o=sm(.36,.47,p);W3.door.forEach(function(d){d.g.position.x=d.s*(.46+o*.9)});
      /* photos turn to face the visitor (rack pairs only; the back-wall pairs stay flat like the wall) */
      W3.rackShoes.concat(W3.win).forEach(function(r){var g=r.shoe.g;g.rotation.y=Math.atan2(cam.position.x-g.position.x,cam.position.z-g.position.z)});
      if(W3.sun.intensity>.001&&(o>0.001&&o<0.999||W3._doorO!==o)){W3._doorO=o;R.shadowMap.needsUpdate=true}
      R.render(scene,cam);
    }
    /* ---- scroll -> camera, captions, hand-off ---- */
    function ui(p){
      caps.forEach(function(c,i){var on=i===0?p<.15:i===1?(p>=.17&&p<.33):(p>=.35&&p<.5);c.classList.toggle('on',on)});
      hintEl.classList.toggle('off',p>.025);
      var fade=sm(.9,.985,p);si.style.opacity=(1-fade).toFixed(3);
      si.classList.toggle('done',p>=.985);skip.classList.toggle('off',p>=.88);
      sec.classList.toggle('intro-on',p<.985);
      if(p>=.86){introHold=false;lightsOn()}
      if(p<.985&&sel>=0)close(true);
    }
    function tick(){
      ticking=false;var p=prog();ui(p);
      if(!ready)return;
      if(window.__adsCovered&&window.__adsCovered()){dirty=true;return}
      if(Math.abs(p-lastP)<1e-4&&!dirty)return;lastP=p;dirty=false;
      if(p<.995)frame(p);
    }
    var ticking=false;
    function req(){if(!ticking){ticking=true;requestAnimationFrame(tick)}}
    var nearS=true;if('IntersectionObserver' in window)new IntersectionObserver(function(en){nearS=en[0].isIntersecting;req()},{rootMargin:'100% 0px'}).observe(sec);
    window.addEventListener('scroll',function(){if(nearS)req()},{passive:true});
    window.addEventListener('ads:uncover',function(){dirty=true;req()});
    window.addEventListener('resize',function(){if(ready){layout();lastP=-1}req()});
    ui(prog());
    /* load the 3D library when the shoes come near, then build */
    /* One shared copy of three.js r147 for the shoe-store walk and the 3D Studio: whichever needs it first loads it, the other reuses it (no second copy). A failed load is forgotten so a retry starts fresh. */
    function adsThree(src){
      if(window.THREE&&window.THREE.REVISION==='147')return Promise.resolve(window.THREE);
      if(!window.__adsThree)window.__adsThree=new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.onload=function(){window.THREE?res(window.THREE):rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};s.onerror=function(){rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};document.head.appendChild(s)})
        .catch(function(e){window.__adsThree=null;throw e});
      return window.__adsThree;
    }
    function start(){
      if(T||failed)return;
      adsThree('https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js')
      .then(function(){return new Promise(function(res){(window.__adsIdle||setTimeout)(res,2000)})})
      .then(function(){T=window.THREE;tmpV=new T.Vector3();build();layout();try{R.compile(scene,cam);scene.traverse(function(o){var m=o.material;if(m&&R.initTexture)[m.map,m.alphaMap,m.envMap].forEach(function(t){if(t)R.initTexture(t)})})}catch(e){}ready=true;si.classList.add('ready');lastP=-1;tick()})
      .catch(function(){failed=true;giveUp()});
    }
    function giveUp(){introHold=false;run.style.display='none';si.remove();skip.remove();sec.classList.remove('intro-on');lightsOn()}
    if('IntersectionObserver' in window)new IntersectionObserver(function(en){if(en[0].isIntersecting)start()},{rootMargin:'600px 0px'}).observe(sec);else start();
    window.addEventListener('ads:enter-shoes',function(){
      if(document.body.classList.contains('page-shoes')){
        lastP=-1;dirty=true;start();req();
      }
    });
    if(document.body.classList.contains('page-shoes'))start();
    onWindowLoad(function(){if(ready){layout();lastP=-1;req()}});
    /* re-measure the wall once its photos have loaded, so the end frame matches it exactly */
    sec.querySelectorAll('.sw-shoe img').forEach(function(im){im.addEventListener('load',function(){if(ready){paintBack(stage.clientWidth,stage.clientHeight);dirty=true;req()}})});
  })();
}

