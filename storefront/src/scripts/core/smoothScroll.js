import { onWindowLoad, onDomReady } from './utils.js';

/* ===== smooth scrolling: GSAP ScrollTrigger + Lenis =====
   One copy of each library, pinned versions, loaded without blocking the page. If a library cannot load, the site keeps
   working on native scrolling (nothing below depends on them being there).
   - Lenis smooths mouse-wheel and trackpad scrolling on computers. Phones and tablets keep their own native momentum
     scrolling (Lenis does not smooth touch by default; it is not started on touch screens at all).
   - Lenis feeds ScrollTrigger on every smoothed scroll step, so scroll-linked animations stay in step with it. It runs
     on animation frames only while it is gliding (no loop when the page is still).
   - Reduced motion: no Lenis (native scrolling).
   - While an overlay locks the page (product page, bag, rack detail...), Lenis stops; panels that scroll on their own
     keep their native scrolling.
   Test switches: ?nolenis (no Lenis), ?nogsap (simulates GSAP failing to load). */
export function initSmoothScroll(){
  var q=location.search,CDN='https://cdn.jsdelivr.net/npm/';
  var GSAP=CDN+'gsap@3.12.5/dist/gsap.min.js',ST=CDN+'gsap@3.12.5/dist/ScrollTrigger.min.js',LENIS=CDN+'lenis@1.1.13/dist/lenis.min.js';
  var RM=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  var FINE=window.matchMedia&&matchMedia('(hover: hover) and (pointer: fine)').matches;
  /* run heavy one-off work (building a 3D scene, compiling its shaders, uploading textures) when the browser is idle, not in
     the middle of a scroll frame. Safari has no requestIdleCallback: a short timer is used there. */
  /* only sections still below the visitor are prepared (one already passed or on screen starts on its own when it is reached);
     the visitor counts as busy for 1.5 s after any scroll, tap, click or key, and while a product page, the bag or another
     overlay is open: warm-up work waits for a quiet moment so it never lands on top of something the visitor is doing */
  var WQ=[],lastAct=0,warmOn=false;['scroll','wheel','touchstart','pointerdown','keydown'].forEach(function(t){window.addEventListener(t,function(){lastAct=performance.now()},{passive:true,capture:true})});
  function quiet(){return performance.now()-lastAct>1500&&!(document.body&&document.body.classList.contains('lock'))}
  function pump(){if(!WQ.length||!warmOn)return;setTimeout(function(){if(!quiet())return pump();window.__adsIdle(function(){if(!quiet())return pump();WQ=WQ.filter(function(j){return !j.el||j.el.getBoundingClientRect().top>innerHeight});var j=WQ.shift();if(j)try{j.fn()}catch(e){}if(WQ.length)setTimeout(pump,1500)},3000)},1200)}
  window.__adsWarm=function(fn,prio,el){WQ.push({fn:fn,p:prio||9,el:el});WQ.sort(function(a,b){return a.p-b.p});pump()};
  onWindowLoad(function(){setTimeout(function(){warmOn=true;pump()},1500)});
  /* the full-screen product page (not the quick view, which shows the page through it) covers everything behind it */
  var VW=null,wasCov=false;window.__adsCovered=function(){VW=VW||document.getElementById('viewer');return !!(VW&&VW.classList.contains('on')&&!VW.classList.contains('quick'))};
  onDomReady(function(){var v=document.getElementById('viewer');if(!v||!window.MutationObserver)return;new MutationObserver(function(){var c=window.__adsCovered();if(wasCov&&!c)window.dispatchEvent(new Event('ads:uncover'));wasCov=c}).observe(v,{attributes:true,attributeFilter:['class']})});
  window.__adsIdle=function(fn,t){if(window.requestIdleCallback)requestIdleCallback(function(){fn()},{timeout:t||1500});else setTimeout(fn,60)};
  var api=window.__adsScroll={gsap:null,ST:null,lenis:null,failed:false,
    /* scroll the page to y (smoothly unless reduced motion); used by the menu and the rails */
    to:function(y,instant){window.scrollTo(instant||RM?{top:y,behavior:'auto'}:{top:y,behavior:'smooth'})}};
  function js(src,ordered){return new Promise(function(res,rej){
    var s=document.createElement('script');s.src=src;s.async=!ordered;
    s.onload=res;s.onerror=function(){rej(new Error('Could not load '+src.split('/npm/')[1]))};document.head.appendChild(s)})}
  /* Download GSAP and ScrollTrigger in parallel while preserving execution order via async=false */
  var gs=/[?&]nogsap\b/.test(q)?Promise.reject(new Error('GSAP switched off (?nogsap)')):Promise.all([js(GSAP,true),js(ST,true)]);
  /* Lenis drives document.documentElement, so it needs standards mode (the doctype the site is always served with) */
  var wantLenis=FINE&&!RM&&!/[?&]nolenis\b/.test(q)&&document.compatMode==='CSS1Compat';
  var ln=wantLenis?js(LENIS).catch(function(e){console.warn('[scroll] '+e.message+'; native scrolling');return null}):Promise.resolve(null);

  /* a panel that scrolls by itself keeps the wheel (product page, bag, Studio lists, shoe panel...) */
  function ownScroll(el){
    if(el===document.body||el===document.documentElement)return false;
    if(el.hasAttribute('data-lenis-prevent'))return true;
    if(el.scrollHeight<=el.clientHeight+1)return false;
    var oy=getComputedStyle(el).overflowY;return oy==='auto'||oy==='scroll';
  }
  function startLenis(){
    if(!window.Lenis||!window.gsap)return;
    var L=api.lenis=new window.Lenis({lerp:.16,smoothWheel:true,wheelMultiplier:1,prevent:ownScroll});
    document.documentElement.classList.add('smooth-wheel');   /* (a class name without "lenis" in it: Lenis strips those) */
    L.on('scroll',window.ScrollTrigger.update);
    /* Lenis only needs frames while it is gliding: the loop starts on a wheel/trackpad move or a smooth scroll request
       and stops when the glide ends, so an idle page does no work every frame */
    var rid=0;
    function loop(t){L.raf(t);rid=L.animate.isRunning||L.isScrolling==='smooth'?requestAnimationFrame(loop):0}
    function kick(){if(!rid){L.time=0;rid=requestAnimationFrame(loop)}}
    L.on('virtual-scroll',kick);api.kick=kick;
    /* overlays lock the page with body.lock: stop Lenis while one is open */
    var b=document.body;
    function sync(){if(b.classList.contains('lock'))L.stop();else L.start()}
    new MutationObserver(sync).observe(b,{attributes:true,attributeFilter:['class']});sync();
    /* code that scrolls the page itself (menu, shoe-store "skip", the 3D rack) goes through Lenis when it asks for a
       smooth scroll; instant jumps (scroll anchoring after a layout change) are applied at once and Lenis follows them */
    var nTo=window.scrollTo,nBy=window.scrollBy;
    function smoothY(a){return a&&typeof a==='object'&&a.behavior==='smooth'&&!L.isStopped?a:null}
    window.scrollTo=function(a,b2){
      var o=smoothY(a);
      if(o){var y=o.top!=null?o.top:window.scrollY,d=Math.abs(y-window.scrollY);L.scrollTo(y,{duration:Math.min(1.6,.6+d/4000)});kick();return}
      var r=nTo.apply(window,arguments);L.reset();return r;
    };
    window.scrollBy=function(a,b2){
      var o=smoothY(a);
      if(o){window.scrollTo({top:window.scrollY+(o.top||0),behavior:'smooth'});return}
      var r=nBy.apply(window,arguments);L.reset();return r;
    };
  }
  api.ready=Promise.all([gs.then(function(){return true},function(e){console.warn('[scroll] '+e.message+'; scroll effects off');api.failed=true;return false}),ln])
    .then(function(r){
      if(r[0]&&window.gsap&&window.ScrollTrigger){
        gsap.registerPlugin(ScrollTrigger);
        /* ScrollTrigger measures by jumping the scroll position; CSS smooth scrolling (html{scroll-behavior:smooth}) would
           turn those jumps into animations and every trigger would be measured in the wrong place. Smooth scrolls the site
           asks for are requested in script (behavior:'smooth'), so they stay smooth. */
        document.documentElement.classList.add('gsap-on');
        ScrollTrigger.config({ignoreMobileResize:true});
        api.gsap=window.gsap;api.ST=window.ScrollTrigger;
        if(r[1]!==null&&window.Lenis)startLenis();
        /* the page grows as images, the shoe store and the Studio settle: re-measure the scroll triggers when it does */
        var sig0=null,tm=0;
        /* where the triggers sit in the page: only a change there needs ScrollTrigger to re-measure (a refresh is costly: it
           un-pins and measures every trigger); growth below the last trigger (photos, the shoe store, the Studio) does not */
        function sig(){var s='';ScrollTrigger.getAll().forEach(function(t){var el=t.pin?t.pin.parentNode:t.trigger;if(el){var r=el.getBoundingClientRect();s+=Math.round(r.top+window.scrollY)+':'+Math.round(r.height)+';'}});return s}
        new ResizeObserver(function(){clearTimeout(tm);tm=setTimeout(function(){
          if(!ScrollTrigger.getAll().length)return;
          var s=sig();if(sig0!==null&&s!==sig0){ScrollTrigger.refresh();s=sig()}sig0=s;
        },250)}).observe(document.body);
      }
      return api;
    });
}

