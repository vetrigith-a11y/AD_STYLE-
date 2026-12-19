import { RACKS, buildRack } from '../shop/showrooms.js';
import { reduce, esc, inr } from '../core/utils.js';
import { priceHTML, hasPrice } from '../shop/products.js';
import { openProduct } from '../shop/productViewer.js';
import { ITEMS, IMGDIR } from '../../data/store.js';

/* ---------- T-shirts: the 3D clothesline (Three.js + GSAP ScrollTrigger) ----------
   Added 2026-12-08 from the staging build of 7 Dec 2026 (approved change 4). The previous 3D garment rail stays
   untouched in tshirtRail3D.js; switching back is the one import line in ../shop/rooms.js.
   Products come only from the admin API (ITEMS, filled by src/data/catalog.js). A tee hangs on the line only when a
   published product with one of the ids below exists; with fewer than two, the photo rail is shown (fallback).
   Prices follow the shop rules: the caption uses priceHTML and the hanger tag uses hasPrice, so an unconfirmed price
   shows "Ask for price", never a number. Reads the existing GLB and manifest; changes no 3D file.
   Adapted from staging: export + imports, /assets/ paths for the manifest and GLB, the hanger tag price rule. */
export function buildClothesline3D(key,host){
  /* T-shirts: a 3D clothesline. Each tee hangs on its own hanger from a thin wire. Scrolling slides the tees along the wire;
     the one in the middle turns to face you, comes forward and shows its name and price below. Drag it to turn it.
     Only tees with a complete front photo (or a real 3D model) hang here; every tee is still in the product list below. */
  var Q=location.search,cfg=RACKS[key];
  function fallback(why){
    if(why)console.warn('[rail] '+why+'; showing the photo rail');
    host.className='rackwrap';host.removeAttribute('style');host.innerHTML='';if(host.parentNode&&host.parentNode.className==='r3hold'&&host.nextSibling)host.nextSibling.style.height='0px';buildRack(key,host);
    var h=host.closest('.room')&&host.closest('.room').querySelector('.rhint');if(h)h.innerHTML='Slide along the rail &middot; tap any piece for photos, sizes and price';
  }
  var gl0=false;try{var c0=document.createElement('canvas');gl0=!!(window.WebGLRenderingContext&&(c0.getContext('webgl2')||c0.getContext('webgl')))}catch(e){}
  if(/[?&]railoff\b/.test(Q)||!gl0||!window.Promise||!window.ResizeObserver)return fallback(gl0?'':'WebGL is not available');

  var CLOCK=/[?&]railclock\b/.test(Q),RM=reduce;
  var cl=function(v,a,b){return v<a?a:v>b?b:v},sstep=function(t){return t*t*(3-2*t)},ease3=function(t){return 1-Math.pow(1-t,3)};
  /* the tees that have a complete front: photo cut-outs (two with their own photographed hanger) and the real 3D tee.
     px values are measured on the photos: hook = tip of the hanger hook, neck = where the hook meets the hanger,
     top/bot = collar and hem, used to give every tee the same length */
  var DEF=[
    {id:'tee-brooklyn',src:IMGDIR+'rack-tee-brooklyn.webp',hook:[228,10],neck:[229,98],top:150,bot:777},
    {id:'tee-teddy',src:IMGDIR+'rail-tee-teddy.webp',collar:[183,12],top:12,bot:409},
    {id:'tee-script',src:IMGDIR+'rack-tee-ad-script.webp',hook:[201,10],neck:[208,104],top:150,bot:725},
    {id:'tee-black-oversized',glb:true}
  ];
  var pcs=DEF.filter(function(d){return ITEMS[d.id]}).map(function(d){var it=ITEMS[d.id];return {d:d,it:it,ci:0}});
  if(pcs.length<2)return fallback('not enough tees with a full front photo');
  var N=pcs.length,LEN=118,WMAX=112,HOOK=26;           /* world units: every tee 118 long (collar to hem), at most 112 wide */

  host.className='rackwrap cl';
  var dots='';for(var i=0;i<N;i++)dots+='<i></i>';
  host.innerHTML='<div class="cl-stage" tabindex="0" role="group" aria-roledescription="carousel" aria-label="'+cfg.label+' on hangers. Scroll or use the arrow keys to move along; Enter opens the tee in the middle.">'+
    '<canvas class="cl-cv" aria-hidden="true"></canvas><p class="cl-load" aria-hidden="true">Hanging the tees&hellip;</p></div>'+
    '<div class="cl-cap" aria-live="polite"><div class="cl-txt"><p class="cl-n"></p><h3 class="cl-t"></h3><p class="cl-p"></p><div class="cl-dots" aria-hidden="true">'+dots+'</div></div>'+
    '<div class="cl-side cl-txt"><p class="cl-turn"></p><button type="button" class="cl-go">View details &nearr;</button></div></div>'+
    '<button class="round rarrow prev" type="button" aria-label="Previous tee">&larr;</button><button class="round rarrow next" type="button" aria-label="Next tee">&rarr;</button>';
  var stage=host.querySelector('.cl-stage'),cv=host.querySelector('.cl-cv'),cap=host.querySelector('.cl-cap');
  var capN=cap.querySelector('.cl-n'),capT=cap.querySelector('.cl-t'),capP=cap.querySelector('.cl-p'),capTurn=cap.querySelector('.cl-turn'),dotEls=[].slice.call(cap.querySelectorAll('.cl-dots i'));
  var hint=host.parentNode.querySelector('.rhint');
  var holdEl=document.createElement('div');holdEl.className='r3hold';host.parentNode.insertBefore(holdEl,host);holdEl.appendChild(host);var holdSp=document.createElement('div');holdSp.setAttribute('aria-hidden','true');holdEl.appendChild(holdSp);

  /* ---- layout ---- */
  var L={};
  function navH(){return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav'))||62}
  function layout(){
    var W=host.clientWidth||window.innerWidth,vh=window.innerHeight,phone=W<700,capH=phone?150:132;
    L.W=W;L.phone=phone;L.cap=capH;
    L.ch=Math.round(cl(vh-navH()-capH-(phone?28:48),phone?380:440,phone?620:740));
    L.vh=phone?226:174;                                   /* world units visible top to bottom */
    L.x1=phone?76:104;L.x2=phone?22:50;                  /* spacing: middle to first neighbour, then the rest */
    L.step=Math.round(cl(vh*.55,340,560));                /* scroll distance from one tee to the next */
    host.style.setProperty('--clch',L.ch+'px');host.style.setProperty('--clcap',capH+'px');
    if(hint)hint.innerHTML=pinned()?'Scroll to move along the line &middot; drag the tee in the middle to turn it &middot; tap it for photos, sizes and price':'Use the arrows or swipe to move along the line &middot; drag the tee in the middle to turn it &middot; tap it for photos, sizes and price';
  }
  var S=null;
  function pinned(){return !!(S&&S.ST&&!RM)}
  layout();
  setTimeout(function(){caption(true)},0);
  if(window.__adsScroll)window.__adsScroll.ready.then(function(api){if(api&&api.ST&&!S){S=api;layout();scrollSetup()}});

  /* ---- state ---- */
  var st={ready:false,vis:false,introT:-1,introDone:RM,c:0,cT:0,v:0,acc:0,yaw:0,yawT:0,pit:0,pitT:0,pitS:0,hot:-1,dirty:true,lowQ:false,frames:0,ft:[],shown:-1};
  var three=null,R=null,scene,cam,wire,wireLen=0,G=[],tex=[],geo=[],mats=[];

  /* ---- shaders: a photo on a gently curved, lit surface that darkens as it turns away ---- */
  var VS=['uniform float uBulge,uW,uH,uRot,uTop;varying vec2 vUv;varying float vShade;',
    'void main(){vUv=uv;vec3 p=position;float below=max(0.,uTop-p.y),t=below/uH;',
    ' float body=smoothstep(.1,.3,t),ac=sin(3.14159*uv.x);',
    ' p.z+=uBulge*ac*body*(1.-.35*t);',
    ' float slope=uBulge*3.14159*cos(3.14159*uv.x)*body/uW,side=sin(uRot)*(uv.x-.5)*2.;',
    ' vShade=(1.+clamp(-slope*.8,-.08,.05)-.025*body*t)*(.84+.16*cos(uRot))*(1.-.15*side);',
    ' gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}'].join('\n');
  var FS=['uniform sampler2D map;uniform float uAlpha,uHot;varying vec2 vUv;varying float vShade;',
    'void main(){vec4 c=texture2D(map,vUv);c.rgb*=vShade*(1.+.05*uHot);c*=uAlpha;if(c.a<.004)discard;gl_FragColor=c;}'].join('\n');
  var FSH=['uniform sampler2D map;uniform float uAlpha;varying vec2 vUv;',
    'void main(){float a=texture2D(map,vUv).a*uAlpha;if(a<.004)discard;gl_FragColor=vec4(.18,.14,.1,1.)*a;}'].join('\n');
  var VSH='varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';

  /* blurred alpha (three box passes inside a clear margin) for the soft shadow on the wall */
  function blurAlpha(T,a,w,h){
    var P=10,sw=w+2*P,sh=h+2*P,b=new Float32Array(sw*sh),b2=new Float32Array(sw*sh),R0=4;
    for(var y=0;y<h;y++)for(var x=0;x<w;x++)b[(y+P)*sw+x+P]=a[y*w+x]/255;
    for(var pass=0;pass<3;pass++){
      for(var y=0;y<sh;y++){var s=0;for(var x=-R0;x<sw+R0;x++){var ia=x+R0,io=x-R0-1;if(ia<sw&&ia>=0)s+=b[y*sw+ia];if(io>=0&&io<sw)s-=b[y*sw+io];if(x>=0&&x<sw)b2[y*sw+x]=s/(2*R0+1)}}
      for(var x=0;x<sw;x++){var s=0;for(var y=-R0;y<sh+R0;y++){var ia=y+R0,io=y-R0-1;if(ia<sh&&ia>=0)s+=b2[ia*sw+x];if(io>=0&&io<sh)s-=b2[io*sw+x];if(y>=0&&y<sh)b[y*sw+x]=s/(2*R0+1)}}
    }
    var d=new Uint8Array(sw*sh*4);for(var y=0;y<sh;y++)for(var x=0;x<sw;x++)d[((sh-1-y)*sw+x)*4+3]=Math.round(b[y*sw+x]*255);
    var t=new T.DataTexture(d,sw,sh,T.RGBAFormat);t.magFilter=t.minFilter=T.LinearFilter;t.needsUpdate=true;
    return {t:t,padX:P/w,padY:P/h};
  }
  function loadImg(src){return new Promise(function(res,rej){var im=new Image();im.decoding='async';im.onload=function(){res(im)};im.onerror=function(){rej(new Error('Could not load '+src))};im.src=src})}

  /* ---- a wooden hanger with a steel hook (for tees photographed without one, and the 3D tee). Origin = hook tip ---- */
  function col(T,h){return new T.Color(h).convertSRGBToLinear()}
  function hanger(T,bar,depth,flat){
    var g=new T.Group(),dt=!flat;
    var hangMat={steel:new T.MeshStandardMaterial({color:col(T,0xa7aaae),metalness:.5,roughness:.3,transparent:true,depthTest:dt,depthWrite:dt}),wood:new T.MeshStandardMaterial({color:col(T,0xb88a5e),metalness:0,roughness:.55,transparent:true,depthTest:dt,depthWrite:dt})};mats.push(hangMat.steel,hangMat.wood);
    var hk=new T.CatmullRomCurve3([new T.Vector3(0,-HOOK+4,0),new T.Vector3(0,-12,0),new T.Vector3(.15,-6.5,0),new T.Vector3(-.6,-1.6,-.4),new T.Vector3(-3,0,-.9),new T.Vector3(-5.4,-1.5,-1.2),new T.Vector3(-5.9,-4.4,-1.2),new T.Vector3(-5.1,-6.1,-1)]);   /* a question-mark hook, like the ones in the shop photos */
    var hg=new T.TubeGeometry(hk,40,.58,8,false);geo.push(hg);g.add(new T.Mesh(hg,hangMat.steel));
    if(!flat){
      var half=bar/2,drop=bar*.16,bc=new T.CatmullRomCurve3([new T.Vector3(-half,-HOOK-drop,0),new T.Vector3(-half*.5,-HOOK-drop*.62,0),new T.Vector3(0,-HOOK+1.2,0),new T.Vector3(half*.5,-HOOK-drop*.62,0),new T.Vector3(half,-HOOK-drop,0)]);
      var bg=new T.TubeGeometry(bc,32,depth,10,false);geo.push(bg);g.add(new T.Mesh(bg,hangMat.wood));
    }else{
      var nk=new T.CylinderGeometry(.95,1.15,2.4,12);nk.translate(0,-HOOK+5.2,0);geo.push(nk);g.add(new T.Mesh(nk,hangMat.steel));   /* only the hook shows above a flat-laid collar */
    }
    return g;
  }
  /* a paper price tag on a thread, hanging from the hanger's neck */
  function priceTag(T,it){
    var c=document.createElement('canvas');c.width=128;c.height=200;var x=c.getContext('2d');
    x.fillStyle='#f4efe6';x.beginPath();x.moveTo(20,0);x.lineTo(108,0);x.lineTo(128,22);x.lineTo(128,200);x.lineTo(0,200);x.lineTo(0,22);x.closePath();x.fill();
    x.fillStyle='rgba(0,0,0,.08)';x.fillRect(0,196,128,4);
    x.fillStyle='#b9ab95';x.beginPath();x.arc(64,22,7,0,7);x.fill();
    x.fillStyle='#1a1a1a';x.textAlign='center';x.font='600 17px "DM Mono",ui-monospace,monospace';x.fillText('AD',64,70);
    /* React price rule: a confirmed price only; otherwise "Ask for price" (never a sample number) */
    if(hasPrice(it)){x.font='500 26px "DM Mono",ui-monospace,monospace';x.fillText(inr(it.price).replace(/\s/g,''),64,128)}
    else{x.font='500 17px "DM Mono",ui-monospace,monospace';x.fillText('Ask for',64,116);x.fillText('price',64,138)}
    x.fillStyle='#8a8070';x.font='500 14px "DM Mono",ui-monospace,monospace';x.fillText(it.code||'',64,168);
    var t=new T.CanvasTexture(c);t.anisotropy=4;t.encoding=T.sRGBEncoding;tex.push(t);
    var m=new T.MeshBasicMaterial({map:t,transparent:true,depthTest:false,depthWrite:false});mats.push(m);
    var pg=new T.PlaneGeometry(9,14);pg.translate(0,-7,0);geo.push(pg);
    var tag=new T.Mesh(pg,m);
    var sg=new T.BufferGeometry().setFromPoints([new T.Vector3(0,0,0),new T.Vector3(0,-6,0)]);geo.push(sg);
    var lm=new T.LineBasicMaterial({color:col(T,0x6d655b),transparent:true,depthTest:false});mats.push(lm);
    var g=new T.Group(),line=new T.Line(sg,lm);g.add(line);tag.position.y=-6;g.add(tag);g.userData={tag:tag,line:line};
    return g;
  }

  function buildPhoto(T,p,im){
    var d=p.d,iw=im.naturalWidth,ih=im.naturalHeight,u=LEN/(d.bot-d.top);
    /* measure the width actually covered by the tee (photos differ in framing) */
    var w=Math.max(1,Math.round(iw/4)),h=Math.max(1,Math.round(ih/4)),c=document.createElement('canvas');c.width=w;c.height=h;
    var x=c.getContext('2d');x.drawImage(im,0,0,w,h);var dd=x.getImageData(0,0,w,h).data,a=new Uint8Array(w*h),x0=w,x1=0;
    for(var i=0;i<a.length;i++){a[i]=dd[i*4+3];if(a[i]>128){var cx=i%w;if(cx<x0)x0=cx;if(cx>x1)x1=cx}}
    var tw=(x1-x0+1)*4;if(tw*u>WMAX)u=WMAX/tw;
    var hx=d.hook?d.hook[0]:d.collar[0],hy=d.hook?d.hook[1]:d.collar[1]-HOOK/u;     /* hook tip in photo px */
    var t=new T.Texture(im);t.premultiplyAlpha=true;t.anisotropy=R?Math.min(8,R.capabilities.getMaxAnisotropy()):1;t.minFilter=T.LinearMipmapLinearFilter;t.needsUpdate=true;tex.push(t);
    var PW=iw*u,PH=ih*u,ox=-hx*u,oy=hy*u;                    /* plane corner relative to the hook tip */
    var g=new T.PlaneGeometry(PW,PH,10,24);g.translate(ox+PW/2,oy-PH/2,0);geo.push(g);
    /* uTop: the bulge starts at the collar, not at the hook; uH: collar to hem */
    var U={map:{value:t},uBulge:{value:10},uW:{value:PW},uH:{value:(d.bot-d.top)*u},uTop:{value:-(d.top-hy)*u},uRot:{value:0},uAlpha:{value:RM?1:0},uHot:{value:0}};
    var m=new T.ShaderMaterial({uniforms:U,vertexShader:VS,fragmentShader:FS,transparent:true,premultipliedAlpha:true,depthTest:false,depthWrite:false});mats.push(m);
    var mesh=new T.Mesh(g,m);mesh.frustumCulled=false;
    var turn=new T.Group();turn.add(mesh);
    if(!d.hook){var hgr=hanger(T,0,1.2,true);hgr.traverse(function(o){if(o.material){o.renderOrder=-1}});turn.add(hgr);p.hang=hgr}
    var tg=priceTag(T,p.it),nk=d.neck?[(d.neck[0]-hx)*u,-(d.neck[1]-hy)*u]:[0,-HOOK+3];
    tg.position.set(nk[0]+1.5,nk[1],2);turn.add(tg);
    /* wall shadow from the tee's own outline */
    var sb=blurAlpha(T,a,w,h);tex.push(sb.t);
    var sgeo=new T.PlaneGeometry(PW*(1+2*sb.padX),PH*(1+2*sb.padY));sgeo.translate(ox+PW/2,oy-PH/2,0);geo.push(sgeo);
    var su={map:{value:sb.t},uAlpha:{value:0}},sm=new T.ShaderMaterial({uniforms:su,vertexShader:VSH,fragmentShader:FSH,transparent:true,premultipliedAlpha:true,depthTest:false,depthWrite:false});mats.push(sm);
    var shadow=new T.Mesh(sgeo,sm);shadow.frustumCulled=false;
    p.mesh=mesh;p.U=U;p.mask={w:w,h:h,a:a,ox:ox,oy:oy,PW:PW,PH:PH};p.tag=tg;p.shadow=shadow;p.su=su;p.turn=turn;
    p.w=tw*u;p.photo=true;
  }

  function buildGLB(T,p,gltf){
    var root=gltf.scene,box=new T.Box3().setFromObject(root),sz=box.getSize(new T.Vector3());
    var k=LEN/sz.y;if(sz.x*k>WMAX)k=WMAX/sz.x;
    var inner=new T.Group();inner.add(root);
    root.scale.setScalar(k);root.position.set(-(box.min.x+box.max.x)/2*k,-(box.max.y)*k-HOOK+5,-(box.min.z+box.max.z)/2*k);
    var mlist=[];
    root.traverse(function(o){
      if(!o.isMesh)return;o.frustumCulled=false;o.renderOrder=0;
      var m=o.material.clone();m.side=T.DoubleSide;m.transparent=true;m.depthWrite=true;m.opacity=RM?1:0;mlist.push(m);mats.push(m);o.material=m;
      /* a tee about 300 px wide on screen does not need 2048 px textures: halve them before they go to the graphics card */
      ['map','normalMap','roughnessMap','metalnessMap','aoMap'].forEach(function(n){var t=m[n];if(!t||!t.image||t.userData.small)return;
        var im=t.image,W2=Math.min(1024,im.width||1024),H2=Math.round(W2*(im.height||1024)/(im.width||1024));
        if((im.width||0)>W2){var c=document.createElement('canvas');c.width=W2;c.height=H2;c.getContext('2d').drawImage(im,0,0,W2,H2);t.image=c;t.needsUpdate=true}
        t.userData.small=true;tex.push(t)});
      if(o.geometry)geo.push(o.geometry);
    });
    var bar=Math.min(sz.x*k*.42,48),hg=hanger(T,bar,1.5,false);inner.add(hg);
    var tg=priceTag(T,p.it);tg.visible=false;tg.position.set(2,-HOOK+3,(box.max.z-(box.min.z+box.max.z)/2)*k+1.5);inner.add(tg);
    /* wall shadow: the tee's outline, drawn once from the front into a small target, then blurred */
    var w=72,h=Math.max(8,Math.round(72*sz.y/sz.x)),top0=-HOOK+5,rt=new T.WebGLRenderTarget(w,h),sc=new T.Scene(),oc=new T.OrthographicCamera(-sz.x*k/2,sz.x*k/2,top0,top0-sz.y*k,-500,500);
    hg.visible=false;sc.add(inner);sc.overrideMaterial=new T.MeshBasicMaterial({color:0xffffff,side:T.DoubleSide});
    R.setRenderTarget(rt);R.setClearColor(0,0);R.clear();R.render(sc,oc);var px=new Uint8Array(w*h*4);R.readRenderTargetPixels(rt,0,0,w,h,px);R.setRenderTarget(null);
    sc.remove(inner);hg.visible=true;sc.overrideMaterial.dispose();rt.dispose();
    var a=new Uint8Array(w*h);for(var y=0;y<h;y++)for(var x=0;x<w;x++)a[(h-1-y)*w+x]=px[(y*w+x)*4];
    tg.visible=true;var sb=blurAlpha(T,a,w,h);tex.push(sb.t);
    var PW=sz.x*k,PH=sz.y*k,top=-HOOK+5;
    var sgeo=new T.PlaneGeometry(PW*(1+2*sb.padX),PH*(1+2*sb.padY));sgeo.translate(0,top-PH/2,0);geo.push(sgeo);
    var su={map:{value:sb.t},uAlpha:{value:0}},sm=new T.ShaderMaterial({uniforms:su,vertexShader:VSH,fragmentShader:FSH,transparent:true,premultipliedAlpha:true,depthTest:false,depthWrite:false});mats.push(sm);
    var shadow=new T.Mesh(sgeo,sm);shadow.frustumCulled=false;
    p.glb=true;p.mlist=mlist;p.tag=tg;p.shadow=shadow;p.su=su;p.turn=inner;p.w=PW;p.box={x0:-PW/2,x1:PW/2,y0:top-PH,y1:top};
    p.hang=hg;
  }

  /* ---- the wire: a thin cable sagging between the edges of the screen ---- */
  var WIRE={y0:0,sag:0,half:0};
  function wireY(x){var t=cl(x/WIRE.half,-1,1);return WIRE.y0-WIRE.sag*(1-t*t)}
  /* drawn as a flat strip whose edges fade over about a pixel, so the thin cable stays smooth on every screen */
  var WVS=['uniform float uY0,uSag,uSpan,uHalf;varying float vE,vX;',
    'void main(){vE=position.y;vX=position.x;float x=position.x*uSpan,y=uY0-uSag*(1.-position.x*position.x)+position.y*uHalf;',
    ' gl_Position=projectionMatrix*modelViewMatrix*vec4(x,y,0.,1.);}'].join('\n');
  var WFS=['uniform vec3 uColor;uniform float uDraw;varying float vE,vX;',
    'void main(){if(vX>uDraw*2.-1.)discard;float a=1.-smoothstep(.38,1.,abs(vE));gl_FragColor=vec4(uColor*a,a);}'].join('\n');
  function buildWire(T){
    var n=160,pos=new Float32Array((n+1)*2*3),idx=[];
    for(var i=0;i<=n;i++){var x=-1+2*i/n;pos.set([x,-1,0,x,1,0],i*6);if(i<n){var k=i*2;idx.push(k,k+2,k+1,k+1,k+2,k+3)}}
    var g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(pos,3));g.setIndex(idx);geo.push(g);
    var c=col(T,0x2b2825);
    var m=new T.ShaderMaterial({uniforms:{uY0:{value:0},uSag:{value:0},uSpan:{value:400},uHalf:{value:.4},uDraw:{value:RM?1:0},uColor:{value:new T.Vector3(c.r,c.g,c.b)}},
      vertexShader:WVS,fragmentShader:WFS,transparent:true,premultipliedAlpha:true,depthTest:false,depthWrite:false});mats.push(m);
    wire=new T.Mesh(g,m);wire.renderOrder=-100;wire.frustumCulled=false;wire.position.z=-2.5;scene.add(wire);
  }
  function shapeWire(){
    var u=wire.material.uniforms,upx=L.vh/L.ch;          /* world units per CSS pixel */
    u.uY0.value=WIRE.y0;u.uSag.value=WIRE.sag;u.uSpan.value=WIRE.half;u.uHalf.value=1.35*upx;
  }

  function build(T){
    three=T;
    R=new T.WebGLRenderer({canvas:cv,alpha:true,antialias:(window.devicePixelRatio||1)<1.5,powerPreference:'high-performance'});
    R.setClearColor(0,0);R.outputEncoding=T.sRGBEncoding;
    cv.addEventListener('webglcontextlost',function(e){e.preventDefault();destroy();fallback('The graphics context was lost')},false);
    scene=new T.Scene();cam=new T.PerspectiveCamera(26,1,10,6000);
    scene.add(new T.HemisphereLight(0xfffaf2,0x8d857b,.62));
    var key=new T.DirectionalLight(0xffffff,1.05);key.position.set(-.55,.75,1);scene.add(key);
    var rim=new T.DirectionalLight(0xfff1e0,.55);rim.position.set(.9,.3,-.6);scene.add(rim);
    buildWire(T);
    var glbP=null;
    var jobs=pcs.map(function(p){
      if(p.d.glb)return (glbP=loadGLB(T).then(function(gl){buildGLB(T,p,gl);return p}).catch(function(e){console.warn('[rail] 3D tee: '+(e&&e.message));return null}));
      return loadImg(p.d.src).then(function(im){buildPhoto(T,p,im);return p});
    });
    return Promise.all(jobs).then(function(r){
      pcs=r.filter(Boolean);N=pcs.length;if(N<2)throw new Error('not enough tees loaded');
      dotEls.forEach(function(e,i){if(i>=N)e.remove()});dotEls=dotEls.slice(0,N);
      pcs.forEach(function(p,i){
        var item=new T.Group();item.add(p.turn);scene.add(item);scene.add(p.shadow);
        p.item=item;p.i=i;p.sw=0;p.swv=0;p.drop=RM?1:0;p.landed=RM;p.turnA=0;p.turnT=0;p.turnV=0;
      });
    });
  }
  function loadGLB(T){
    var lib=T.GLTFLoader?Promise.resolve():(window.__adsGLTF||(window.__adsGLTF=new Promise(function(res,rej){var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/loaders/GLTFLoader.js';
      s.onload=function(){THREE.GLTFLoader?res():rej(new Error('GLTFLoader missing'))};s.onerror=function(){rej(new Error('Could not load the 3D loader'))};document.head.appendChild(s)}).catch(function(e){window.__adsGLTF=null;throw e})));
    var man=fetch('/assets/models/manifest.json').then(function(r){return r.ok?r.json():{}}).catch(function(){return {}});
    return Promise.all([lib,man]).then(function(r){
      var url=(r[1]&&r[1].garments&&r[1].garments['tee-black-oversized'])||'/assets/models/garments/tee-black-oversized.glb';
      return new Promise(function(res,rej){new THREE.GLTFLoader().load(url,res,null,function(e){rej(new Error('Could not load the 3D tee'))})});
    });
  }

  /* ---- camera and screen fit ---- */
  function sizeR(){
    if(!R)return;
    var dpr=Math.min(window.devicePixelRatio||1,st.lowQ?1:2);
    R.setPixelRatio(dpr);R.setSize(L.W,L.ch,false);
    cam.aspect=L.W/L.ch;cam.updateProjectionMatrix();
    var halfW=L.vh/2*cam.aspect;
    WIRE.half=halfW+40;WIRE.y0=L.vh/2-L.vh*(L.phone?.075:.085);WIRE.sag=Math.min(9,halfW*.05);
    if(wire)shapeWire();
    st.dirty=true;
  }
  function place(){
    var d=(L.vh/2)/Math.tan(cam.fov*Math.PI/360),cy=0,yw=st.yaw,pt=st.pit;
    cam.position.set(Math.sin(yw)*d,cy+Math.sin(pt)*d,Math.cos(yw)*Math.cos(pt)*d);cam.lookAt(0,cy,0);
    var c=st.c;
    for(var i=0;i<N;i++){
      var p=pcs[i],o=i-c,a=Math.abs(o),s=o<0?-1:1,a1=Math.min(a,1);
      var x=s*(a<=1?a*L.x1:L.x1+(a-1)*L.x2);
      var sc=(1-.27*a1-.05*Math.max(0,Math.min(a,3)-1))*(L.phone?1.04:1);
      var rot=-s*a1*1.02;
      var y=wireY(x)+2.2;                                   /* the wire sits inside the hook */
      var dropY=(1-p.drop)*(L.vh*.75);
      p.item.position.set(x,y+dropY,0);p.item.scale.setScalar(sc);p.item.rotation.set(0,0,p.sw);
      p.turn.rotation.y=rot+p.turnA;p.rot=rot+p.turnA;
      var order=1000-Math.round(a*100);
      p.item.renderOrder=order;
      p.turn.traverse(function(ob){if(ob.isMesh||ob.isLine){ob.renderOrder=order+(ob===p.mesh?1:ob.parent===p.tag||ob.parent&&ob.parent.parent===p.tag?3:0)+(p.glb?0:0)}});
      if(p.hang&&p.photo)p.hang.traverse(function(ob){if(ob.isMesh)ob.renderOrder=order-1});
      var vis=a<3.4;p.item.visible=vis;p.shadow.visible=vis;
      var alpha=cl(p.drop*1.6,0,1)*(a>2.6?cl((3.4-a)/.8,0,1):1);
      if(p.photo){p.U.uRot.value=p.rot;p.U.uAlpha.value=alpha;p.U.uHot.value=st.hot===i?1:0}
      else p.mlist.forEach(function(m){m.opacity=alpha;m.depthWrite=alpha>.999});
      p.tag.children.forEach(function(ob){ob.material.opacity=alpha});
      p.tag.rotation.z=-p.sw*.6+(p.tagSw||0);
      /* shadow on the wall behind: follows the tee, narrower as it turns */
      p.shadow.position.set(x+7*sc,y+dropY-9*sc,-60);p.shadow.scale.set(sc*(.3+.7*Math.abs(Math.cos(p.rot))),sc,1);p.shadow.rotation.z=p.sw;
      p.su.uAlpha.value=alpha*.34*(1-.35*a1);p.shadow.renderOrder=-50;
    }
    host.classList.toggle('at-start',st.cT<=.02);host.classList.toggle('at-end',st.cT>=N-1.02);
  }
  function caption(force){
    var i=cl(Math.round(st.c),0,N-1);
    var p=pcs[i],turned=p&&p.glb&&Math.cos(p.turnA)<0;
    var key2=i+(p&&p.glb?(turned?'b':'f'):'');
    if(!p||(!force&&key2===st.shown))return;
    var first=st.shown===-1,same=String(st.shown).charAt(0)===String(i);st.shown=key2;
    var fill=function(){
      var it=p.it,col=it.cols[p.ci]||{};
      capN.textContent=('0'+(i+1)).slice(-2)+' / '+('0'+N).slice(-2)+' · T-shirts';
      capT.innerHTML=esc(it.name)+(col.n?' <em>in '+esc(col.n)+'</em>':'');
      capP.innerHTML=priceHTML(it);
      capTurn.textContent=p.glb?((turned?'Back':'Front')+' · drag to turn'):'Front photo · drag to tilt';
      dotEls.forEach(function(e,k){e.classList.toggle('on',k===i)});
    };
    if(first||same||RM){fill();return}
    cap.classList.add('swap');clearTimeout(caption.t);caption.t=setTimeout(function(){fill();cap.classList.remove('swap')},200);
  }

  /* ---- one frame ---- */
  var K=2*Math.PI/1.6,ZE=.16;
  function frame(ms){
    if(!st.ready)return false;
    var dt=Math.min(.05,Math.max(0,ms/1000));if(!dt)return true;
    var moving=false;
    if(st.introT>=0&&!st.introDone){
      st.introT+=dt;var T=st.introT;moving=true;
      wire.material.uniforms.uDraw.value=ease3(cl(T/.6,0,1));
      var order=pcs.map(function(p,i){return i}).sort(function(a,b){return Math.abs(a-st.c)-Math.abs(b-st.c)});
      order.forEach(function(i,k){var p=pcs[i],a=cl((T-.35-k*.13)/.55,0,1);p.drop=ease3(a);if(a>=1&&!p.landed){p.landed=true;p.swv+=(k%2?-.05:.06)}});
      if(T>=.35+.13*(N-1)+.6){st.introDone=true;wire.material.uniforms.uDraw.value=1;pcs.forEach(function(p){p.drop=1;p.landed=true})}
    }
    /* slide along the wire */
    var dc=st.cT-st.c;
    if(Math.abs(dc)>.0004){var nc=st.c+dc*(1-Math.exp(-dt*(S&&S.lenis?9:7)));var v=(nc-st.c)/dt;st.acc+=((v-st.v)/dt-st.acc)*(1-Math.exp(-dt*10));st.v=v;st.c=nc;moving=true}
    else if(st.c!==st.cT||st.v){st.c=st.cT;st.v=0;moving=true}
    else st.acc*=Math.exp(-dt*10);
    /* look-around */
    var dy=st.yawT-st.yaw,dq=st.pitT-st.pit;
    if(Math.abs(dy)>1e-5||Math.abs(dq)>1e-5){var k1=1-Math.exp(-dt*5);st.yaw+=dy*k1;st.pit+=dq*k1;moving=true}
    /* turning the tee in the middle (drag), and springing back */
    pcs.forEach(function(p,i){
      var tgt=p.turnT;
      if(!drag||drag.i!==i){
        if(p.glb){if(!p.snap){p.snap=true;p.turnT=Math.round((p.turnA+p.turnV*.25)/Math.PI)*Math.PI;p.turnV=0}tgt=p.turnT;if(i!==Math.round(st.cT))tgt=p.turnT=Math.round(p.turnA/(2*Math.PI))*2*Math.PI}
        else tgt=p.turnT=0;
        var dd=tgt-p.turnA;if(Math.abs(dd)>.0005){p.turnA+=dd*(1-Math.exp(-dt*(RM?30:6)));moving=true}else if(p.turnA!==tgt){p.turnA=tgt;moving=true}
      }
    });
    /* sway: each hanger is its own pendulum, pushed when the line moves */
    if(!RM)pcs.forEach(function(p,i){
      var acc=-K*K*p.sw-2*ZE*K*p.swv-st.acc*.0042*(1+.15*(i%2));
      p.swv+=acc*dt;p.sw+=p.swv*dt;p.sw=cl(p.sw,-.09,.09);
      p.tagSw=(p.tagSw||0)+((-p.swv*.25)-(p.tagSw||0))*(1-Math.exp(-dt*6));
      if(Math.abs(p.sw)>4e-4||Math.abs(p.swv)>4e-4*K||Math.abs(st.acc)>.05)moving=true;else if(p.sw||p.swv){p.sw=0;p.swv=0;p.tagSw=0;moving=true}
    });
    if((moving||st.dirty)&&!(window.__adsCovered&&window.__adsCovered())){
      place();caption(false);
      R.render(scene,cam);st.dirty=false;st.frames++;
      if(!st.lowQ&&!CLOCK&&moving){st.ft.push(ms);if(st.ft.length>24){st.ft.shift();var av=st.ft.reduce(function(a,b){return a+b},0)/st.ft.length;if(av>48){st.lowQ=true;sizeR()}}}
    }
    if(!moving)st.ft.length=0;
    return moving;
  }
  var rafId=0,lastT=0;
  function loop(now){
    var d=lastT?now-lastT:16;lastT=now;rafId=0;
    if(!st.vis||!st.ready){lastT=0;return}
    if(frame(d))rafId=requestAnimationFrame(loop);else lastT=0;
  }
  function wake(){if(!rafId&&!CLOCK&&st.ready&&st.vis)rafId=requestAnimationFrame(loop)}
  function need(){st.dirty=true;wake()}
  window.addEventListener('ads:uncover',need);
  function intro(){if(st.introT<0&&!st.introDone){st.introT=0;need()}}

  /* ---- input ---- */
  var ray=null,v3=null,mInv=null;
  function pick(px,py){
    if(!R||!st.ready)return -1;
    var r=cv.getBoundingClientRect(),nx=(px-r.left)/r.width*2-1,ny=-((py-r.top)/r.height*2-1);
    if(!ray){ray=new three.Raycaster();v3=new three.Vector3();mInv=new three.Matrix4()}
    ray.setFromCamera({x:nx,y:ny},cam);
    var best=-1,bo=-1;
    for(var i=0;i<N;i++){
      var p=pcs[i];if(!p.item.visible||!p.landed)continue;
      p.turn.updateMatrixWorld(true);mInv.copy(p.turn.matrixWorld).invert();
      var o=ray.ray.origin.clone().applyMatrix4(mInv),dir=ray.ray.direction.clone().transformDirection(mInv);
      if(Math.abs(dir.z)<1e-6)continue;var t=-o.z/dir.z;var lx=o.x+dir.x*t,ly=o.y+dir.y*t,hit=false;
      if(p.photo){var m=p.mask,u=(lx-m.ox)/m.PW,vv=(m.oy-ly)/m.PH;if(u>=0&&u<=1&&vv>=0&&vv<=1){hit=m.a[Math.min(m.h-1,Math.floor(vv*m.h))*m.w+Math.min(m.w-1,Math.floor(u*m.w))]>110}}
      else{var b=p.box;hit=lx>b.x0*.9&&lx<b.x1*.9&&ly>b.y0&&ly<b.y1}
      var ord=1000-Math.abs(i-st.c)*100;
      if(hit&&ord>bo){bo=ord;best=i}
    }
    return best;
  }
  function setHot(i){if(i===st.hot)return;st.hot=i;cv.style.cursor=i>=0?(i===Math.round(st.cT)?'grab':'pointer'):'';need()}
  var down=null,drag=null;
  cv.addEventListener('pointerdown',function(e){
    if(!st.ready)return;var i=pick(e.clientX,e.clientY);
    down={x:e.clientX,y:e.clientY,i:i,t:performance.now(),a:i>=0?pcs[i].turnA:0,lx:e.clientX,lt:performance.now(),moved:false};
  });
  window.addEventListener('pointermove',function(e){
    if(down){
      var dx=e.clientX-down.x,dy=e.clientY-down.y;
      if(!down.moved&&Math.abs(dx)>7&&Math.abs(dx)>Math.abs(dy)*1.2){down.moved=true;
        var ci=Math.round(st.cT);
        if(down.i===ci){drag={i:ci};pcs[ci].snap=false;cv.style.cursor='grabbing'}
        else if(!pinned())drag={swipe:true,c:st.cT};
      }
      if(drag&&drag.i!=null){var p=pcs[drag.i],k=(p.glb?Math.PI*1.15:Math.PI*.55)/Math.max(220,L.W*.4);
        var na=down.a+dx*k;if(p.photo)na=cl(na,-.62,.62);
        var now=performance.now();p.turnV=(na-p.turnA)/Math.max(.008,(now-down.lt)/1000);down.lt=now;p.turnA=p.turnT=na;need()}
      else if(drag&&drag.swipe){st.cT=cl(drag.c-dx/(L.W*.45),0,N-1);need()}
      return;
    }
    if(e.pointerType==='mouse'&&e.target===cv){
      setHot(pick(e.clientX,e.clientY));
      if(!RM){var r=cv.getBoundingClientRect();st.yawT=((e.clientX-r.left)/r.width-.5)*.05;st.pitT=st.pitS+((e.clientY-r.top)/r.height-.5)*-.03;wake()}
    }
  });
  cv.addEventListener('pointerleave',function(){if(!down){setHot(-1);st.yawT=0;st.pitT=st.pitS||0;wake()}});
  function endDown(e,cancel){
    if(!down)return;var d=down,dr=drag;down=null;drag=null;
    if(dr){if(dr.swipe){goTo(Math.round(st.cT))}else{cv.style.cursor='grab';need()}return}
    if(cancel||e.target!==cv||Math.hypot(e.clientX-d.x,e.clientY-d.y)>8)return;
    var i=pick(e.clientX,e.clientY);if(i<0)return;
    if(i===Math.round(st.cT))openProduct(pcs[i].it,pcs[i].ci,false);else goTo(i);
  }
  window.addEventListener('pointerup',function(e){endDown(e,false)});
  window.addEventListener('pointercancel',function(e){endDown(e,true)});
  cap.querySelector('.cl-go').onclick=function(){var p=pcs[cl(Math.round(st.cT),0,N-1)];if(p)openProduct(p.it,p.ci,false)};
  host.querySelector('.prev').onclick=function(){goTo(Math.round(st.cT)-1)};
  host.querySelector('.next').onclick=function(){goTo(Math.round(st.cT)+1)};
  stage.addEventListener('keydown',function(e){
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();goTo(Math.round(st.cT)+(e.key==='ArrowRight'?1:-1))}
    else if(e.key==='Enter'||e.key===' '){e.preventDefault();var p=pcs[cl(Math.round(st.cT),0,N-1)];if(p)openProduct(p.it,p.ci,false)}
  });
  function goTo(i){
    i=cl(i,0,N-1);
    if(pinned()&&trig){var y=trig.start+(i/(N-1))*(trig.end-trig.start);window.__adsScroll.to(y)}
    else{st.cT=i;if(RM)st.c=i;need()}
  }

  /* ---- scroll: hold the line on screen and move one tee per step, resting a moment on each ---- */
  var trig=null,trigIn=null,trigTilt=null,holdHooked=false;
  function holdTop(){var h=host.offsetHeight,vh=window.innerHeight,n=navH();return Math.round(n+Math.max(0,(vh-n-h)/2))}
  function holdDist(){return (N-1)*L.step}
  function hold(){if(pinned()){host.style.position='sticky';host.style.top=holdTop()+'px';holdSp.style.height=holdDist()+'px'}else{host.style.position='';host.style.top='';holdSp.style.height='0px'}}
  function dwell(pr){var r=pr*(N-1),i=Math.floor(r),f=r-i;if(i>=N-1)return N-1;return i+sstep(cl((f-.16)/.68,0,1))}
  function scrollSetup(){
    [trig,trigIn,trigTilt].forEach(function(t){if(t)t.kill()});trig=trigIn=trigTilt=null;
    if(!S||!S.ST)return;
    var ST=S.ST;
    trigIn=ST.create({trigger:holdEl,start:'top 78%',once:true,onEnter:intro});
    if(!RM)trigTilt=ST.create({trigger:holdEl,start:'top bottom',end:'bottom top',onUpdate:function(s){st.pitS=(s.progress-.5)*.06;if(!down)st.pitT=st.pitS;wake()}});
    hold();
    if(!holdHooked){holdHooked=true;ST.addEventListener('refreshInit',hold)}
    if(pinned()){
      trig=ST.create({trigger:holdEl,invalidateOnRefresh:true,
        start:function(){return 'top '+holdTop()},
        end:function(){return '+='+holdDist()},
        onUpdate:function(s){st.cT=dwell(s.progress);need()}});
      st.cT=dwell(trig.progress);if(!R)st.c=st.cT;
    }
  }

  /* ---- boot: start loading about two screens before the line ---- */
  var booted=false;
  function boot(){
    if(booted)return;booted=true;
    var T3=window.THREE&&window.THREE.REVISION==='147'?Promise.resolve(window.THREE):(window.__adsThree||(window.__adsThree=new Promise(function(res,rej){
      var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js';
      s.onload=function(){window.THREE?res(window.THREE):rej(new Error('Could not load the 3D library'))};s.onerror=function(){rej(new Error('Could not load the 3D library'))};document.head.appendChild(s)}).catch(function(e){window.__adsThree=null;throw e})));
    var SC=window.__adsScroll?window.__adsScroll.ready:Promise.resolve(null);
    var N0=N;
    Promise.all([T3.then(function(T){return build(T)}),SC]).then(function(r){
      var had=!!S;S=r[1]&&r[1].ST?r[1]:null;
      layout();sizeR();
      st.c=st.cT=cl(st.cT,0,N-1);
      st.ready=true;host.classList.add('ready');
      if(!had||N!==N0)scrollSetup();
      if(had&&N!==N0&&S.ST)S.ST.refresh();                 /* only when a tee could not load and the hold got shorter: a refresh mid-scroll would cancel a menu jump */
      (function warm(){(window.__adsIdle||setTimeout)(function(){if(!R)return;if(window.__adsCovered&&window.__adsCovered()){window.addEventListener('ads:uncover',warm,{once:true});return}try{R.compile(scene,cam);tex.forEach(function(t){R.initTexture(t)})}catch(e){}})})();
      if(RM){st.introDone=true;wire.material.uniforms.uDraw.value=1;pcs.forEach(function(p){p.drop=1;p.landed=true})}
      else if(!S){new IntersectionObserver(function(en,ob){if(en[0].isIntersecting){intro();ob.disconnect()}},{threshold:.25}).observe(stage)}
      else{var rr=holdEl.getBoundingClientRect();if(rr.top<window.innerHeight*.78)intro()}
      caption(true);need();
      if(CLOCK)frame(16);
    }).catch(function(e){destroy();fallback(e&&e.message||'3D rail failed')});
  }
  new IntersectionObserver(function(en,ob){if(en[0].isIntersecting){ob.disconnect();boot()}},{rootMargin:'1600px 0px'}).observe(host);
  if(window.__adsWarm)__adsWarm(boot,2,host);
  new IntersectionObserver(function(en){st.vis=en[0].isIntersecting;if(st.vis)need()},{rootMargin:'120px 0px'}).observe(host);
  var rz=0;
  new ResizeObserver(function(){clearTimeout(rz);rz=setTimeout(function(){
    var w=host.clientWidth;if(Math.abs(w-L.W)<1&&L.ready2)return;L.ready2=true;
    var ws=L.step,wc=L.ch;layout();
    if(S&&(ws!==L.step||wc!==L.ch))scrollSetup();
    if(R)sizeR();
    if(S&&S.ST)S.ST.refresh();
    need();
  },120)}).observe(host);

  function toScreen(x,y,z){var v=new three.Vector3(x,y,z||0).project(cam),r=cv.getBoundingClientRect();return [r.left+(v.x*.5+.5)*r.width,r.top+(-v.y*.5+.5)*r.height]}
  function destroy(){
    [trig,trigIn,trigTilt].forEach(function(t){if(t)t.kill()});
    if(rafId)cancelAnimationFrame(rafId);rafId=0;
    geo.forEach(function(g){g.dispose()});mats.forEach(function(m){m.dispose()});tex.forEach(function(t){t.dispose&&t.dispose()});
    if(R){R.dispose();R.forceContextLoss&&R.forceContextLoss()}
    st.ready=false;R=null;
  }
  window.__rail={
    state:function(){return {ready:st.ready,introT:st.introT,introDone:st.introDone,c:st.c,cT:st.cT,centre:Math.round(st.c),n:N,ids:pcs.map(function(p){return p.it.id}),
      pinned:pinned(),holdStart:trig?trig.start:null,holdEnd:trig?trig.end:null,step:L.step,ch:L.ch,phone:L.phone,
      turns:pcs.map(function(p){return +(p.turnA||0).toFixed(3)}),sway:pcs.map(function(p){return +(p.sw||0).toFixed(4)}),landed:pcs.map(function(p){return !!p.landed}),
      glb:pcs.some(function(p){return p.glb}),hot:st.hot,lowQ:st.lowQ,frames:st.frames,lenis:!!(S&&S.lenis),gsap:!!S,caption:capT.textContent}},
    info:function(){return R?{calls:R.info.render.calls,tris:R.info.render.triangles,tex:R.info.memory.textures,geo:R.info.memory.geometries,pr:R.getPixelRatio(),lowQ:st.lowQ}:null},
    pick:function(x,y){return pick(x,y)},
    /* screen point near the middle of tee i (for tests) */
    project:function(i){if(!R)return null;var p=pcs[i];p.item.updateMatrixWorld(true);var y=p.photo?p.mask.oy-p.mask.PH*.5:(p.box.y0+p.box.y1)/2;
      var v=new three.Vector3(0,y,0).applyMatrix4(p.turn.matrixWorld);return toScreen(v.x,v.y,v.z)},
    step:function(ms){if(!CLOCK)return false;frame(ms);return true},
    goTo:goTo,intro:intro,destroy:function(){destroy();fallback('')}
  };
}
