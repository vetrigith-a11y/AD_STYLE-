import { $, reduce } from './core/utils.js';


/* ---------- HERO: the letters of the logo glide together as you scroll ---------- */
export var heroState={p:0,done:false};
export function initHero(){
  var sec=$('hero'),stage=$('logo-stage'),hint=$('hint'),inner=$('hero-body'),veil=sec.querySelector('.hl-veil');
  var els=Array.prototype.slice.call(stage.querySelectorAll('.lp'));
  var VW=692,ASM=.5;
  /* where each piece waits before you scroll, as a share of the logo width: x, y, tilt.
     Order: A, D with its swoosh, left foot, S, ty, l, e, s. Small moves so it never turns messy. */
  var OFF=[[-.055,-.085,-2.5],[-.05,.055,-1.5],[-.07,.075,-3],[-.095,.045,-3],[-.01,-.075,2.5],[.025,-.06,3],[.05,.058,-3],[.075,-.045,4]];
  var kx=1,sc=1,kyU=1,kyD=1,eye=sec.querySelector('.hero-eye'),tag=sec.querySelector('.hero-tag'),rule=sec.querySelector('.hero-rule');
  function fit(){
    /* keep the moves inside the screen and clear of the text around the logo */
    var r=stage.getBoundingClientRect(),sw=r.width||1;
    sc=sw/VW;
    var mobileScale=window.innerWidth<=640?0.45:1;
    kx=Math.min(mobileScale,Math.max(.2,((window.innerWidth-sw)/2-6)/(.1*sw)));
    var below=(rule&&rule.offsetParent?rule:tag).getBoundingClientRect().top-r.bottom;
    kyU=Math.min(mobileScale,Math.max(.2,(r.top-eye.getBoundingClientRect().bottom-8)/(.085*sw)));
    kyD=Math.min(mobileScale,Math.max(.2,(below-8)/(.075*sw)));
  }
  fit();
  var pcs=els.map(function(el,i){
    var o=OFF[i]||[0,0,0],s0=i*.04;
    return {el:el,x:o[0]*VW,y:o[1]*VW,r:o[2],s0:s0,s1:s0+.22};
  });
  var intro=pcs.map(function(){return 1});
  var target=0,cur=0,raf=0,shone=false;
  function paint(p){
    heroState.p=p;
    pcs.forEach(function(q,i){
      var t=Math.min(1,Math.max(0,(p-q.s0)/(q.s1-q.s0))),k=Math.pow(1-t,3);
      q.el.style.transform=k<.0004?'none':'translate3d('+(q.x*k*kx*sc).toFixed(2)+'px,'+(q.y*k*sc*(q.y<0?kyU:kyD)).toFixed(2)+'px,0) rotate('+(q.r*k).toFixed(2)+'deg)';
      q.el.style.opacity=intro[i].toFixed(3);
    });
    var done=p>=ASM-.004;
    heroState.done=done;
    stage.classList.toggle('final',done);
    if(done&&!shone){shone=true;stage.classList.add('shine')}
    if(p<.2&&shone){shone=false;stage.classList.remove('shine')}
    hint.style.opacity=(1-Math.min(1,p/.08)).toFixed(3);hint.classList.toggle('gone',p>=.08);
    var ex=reduce?0:Math.min(1,Math.max(0,(p-.62)/.38));
    veil.style.opacity=ex.toFixed(3);
    veil.style.display=ex?'':'none';
    inner.style.transform=ex?'translate3d(0,'+(-ex*3.5).toFixed(2)+'vh,0)':'';
  }
  function step(){
    raf=0;var d=target-cur;cur=Math.abs(d)<.0004?target:cur+d*.14;
    paint(cur);if(cur!==target)raf=requestAnimationFrame(step);
  }
  function read(){
    var r=sec.getBoundingClientRect(),span=r.height-window.innerHeight;
    target=span>0?Math.min(1,Math.max(0,-r.top/span)):1;
    if(!raf)raf=requestAnimationFrame(step);
  }
  heroState.read=read;
  window.addEventListener('resize',function(){fit();paint(cur)});
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){fit();paint(cur)});
  if(reduce){sec.classList.add('still');cur=target=1;paint(1);return}
  /* the pieces fade in one after another when the page opens */
  if(window.scrollY<40){
    intro=pcs.map(function(){return 0});
    var t0=0;
    (function run(now){
      if(!t0)t0=now;
      var all=true;
      pcs.forEach(function(q,i){
        var t=Math.min(1,Math.max(0,(now-t0-80-i*90)/780));
        intro[i]=1-Math.pow(1-t,3);if(t<1)all=false;
      });
      paint(cur);
      if(!all)requestAnimationFrame(run);
    })(performance.now());
  }
  paint(0);read();
  initMagneticButtons();
}

function initMagneticButtons(){
  if(reduce)return;
  var fine=window.matchMedia&&window.matchMedia('(pointer: fine)').matches;
  if(!fine)return;
  var btns=Array.prototype.slice.call(document.querySelectorAll('.hero-cta .mag-btn'));
  btns.forEach(function(btn){
    var rafId=0,tx=0,ty=0,px=0,py=0;
    function apply(){
      rafId=0;
      btn.style.setProperty('--mx',tx.toFixed(2)+'px');
      btn.style.setProperty('--my',ty.toFixed(2)+'px');
      btn.style.setProperty('--rx',(-py*9).toFixed(2)+'deg');
      btn.style.setProperty('--ry',(px*11).toFixed(2)+'deg');
      btn.style.setProperty('--lx',(px*4.5).toFixed(2)+'px');
      btn.style.setProperty('--ly',(py*3).toFixed(2)+'px');
    }
    btn.addEventListener('pointermove',function(e){
      var r=btn.getBoundingClientRect();
      if(!r.width||!r.height)return;
      px=Math.max(-1,Math.min(1,((e.clientX-r.left)/r.width)*2-1));
      py=Math.max(-1,Math.min(1,((e.clientY-r.top)/r.height)*2-1));
      tx=px*11;
      ty=py*7;
      btn.classList.add('mag-hover');
      if(!rafId)rafId=requestAnimationFrame(apply);
    });
    function reset(){
      if(rafId){cancelAnimationFrame(rafId);rafId=0;}
      tx=0;ty=0;px=0;py=0;
      btn.classList.remove('mag-hover');
      btn.style.setProperty('--mx','0px');
      btn.style.setProperty('--my','0px');
      btn.style.setProperty('--rx','0deg');
      btn.style.setProperty('--ry','0deg');
      btn.style.setProperty('--lx','0px');
      btn.style.setProperty('--ly','0px');
    }
    btn.addEventListener('pointerleave',reset);
    btn.addEventListener('pointercancel',reset);
    btn.addEventListener('blur',reset);
  });
}

