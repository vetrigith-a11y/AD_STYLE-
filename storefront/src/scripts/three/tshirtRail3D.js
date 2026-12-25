import { RACKS, buildRack, rackPieces } from '../shop/showrooms.js';
import { reduce, esc, inr } from '../core/utils.js';
import { priceHTML } from '../shop/products.js';
import { openProduct } from '../shop/productViewer.js';
import { ITEMS } from '../../data/store.js';

/* ---------- T-shirts: the 3D garment rail (Three.js + GSAP ScrollTrigger) ----------
   The shop's own rail photographs (the same cut-outs the photo rail used, in the same order and overlap) hang in a
   real-time 3D scene: a steel rail, the wall behind with soft shadows, each tee bowed out from the wall and shaded by
   the light. When the rail comes into view the rail draws in and the tees drop onto it one after another and swing to
   rest. Where the rail is wider than the screen, the section holds in place and scrolling slides along the rail; the
   tees sway as it moves. Tap a tee or its price tag to open it.
   The tees are photographs on curved surfaces, not modelled garments: neighbouring tees overlap exactly as in the shop
   photo, so each row moves as one packed group (a shared sway about the rail line) and no hidden edge can show.
   Falls back to the photo rail when WebGL or the 3D library is not available.
   Test switches: ?railoff (photo rail), ?railclock (frame-stepped clock for recordings, window.__rail.step(ms)). */
export function buildRail3D(key,host){
  var Q=location.search,cfg=RACKS[key];
  function fallback(why){
    if(why)console.warn('[rail] '+why+'; showing the photo rail');
    host.className='rackwrap';host.removeAttribute('style');host.innerHTML='';if(host.parentNode&&host.parentNode.className==='r3hold'&&host.nextSibling)host.nextSibling.style.height='0px';buildRack(key,host);
    var h=host.closest('.room')&&host.closest('.room').querySelector('.rhint');if(h)h.innerHTML='Slide along the rail &middot; tap any piece for photos, sizes and price';
  }
  var gl0=false;try{var c0=document.createElement('canvas');gl0=!!(window.WebGLRenderingContext&&(c0.getContext('webgl2')||c0.getContext('webgl')))}catch(e){}
  if(/[?&]railoff\b/.test(Q)||!gl0||!window.Promise)return fallback(gl0?'':'WebGL is not available');

  var CLOCK=/[?&]railclock\b/.test(Q),RM=reduce;
  var cl=function(v,a,b){return v<a?a:v>b?b:v};
  var pcs=rackPieces(key),total=0,maxB=0,maxUp=0;
  pcs.forEach(function(p){total=Math.max(total,p.x+p.w);maxB=Math.max(maxB,p.h-p.rail);maxUp=Math.max(maxUp,p.rail)});
  /* rows: pieces that touch on the rail swing together */
  var rows=[];pcs.forEach(function(p,i){var r=rows[rows.length-1];if(!r||p.x>r.end+2){r={i:[],end:0,s:0,v:0};rows.push(r)}r.i.push(i);r.end=Math.max(r.end,p.x+p.w);p.row=rows.length-1});
  var cx=pcs.map(function(p){return p.x+p.hx});

  host.className='rackwrap r3';
  var tags='';
  pcs.forEach(function(p,i){
    var near=Infinity;cx.forEach(function(c,j){if(j!==i)near=Math.min(near,Math.abs(c-cx[i]))});
    p.tw=cl(near-10,150,330);
    var nm=p.it.name+(p.it.cols.length>1?' · '+p.it.cols[p.ci].n:'');
    tags+='<button type="button" class="ttag" data-id="'+esc(p.it.id)+'" data-ci="'+p.ci+'" data-k="'+i+'" aria-label="'+esc(nm)+', '+inr(p.it.price)+'. Open details"><span class="tn">'+esc(nm)+'</span><span class="tp">'+priceHTML(p.it)+'</span></button>';
  });
  host.innerHTML='<div class="r3stage" role="group" aria-label="'+cfg.label+' hanging on a rail. Each price tag opens the tee."><canvas class="r3cv" aria-hidden="true"></canvas>'+
    '<p class="r3load" aria-hidden="true">Hanging the rail&hellip;</p><div class="r3tags">'+tags+'</div></div>'+
    '<button class="round rarrow prev" type="button" aria-label="Previous '+cfg.label+'">&larr;</button><button class="round rarrow next" type="button" aria-label="Next '+cfg.label+'">&rarr;</button>';
  var stage=host.querySelector('.r3stage'),cv=host.querySelector('.r3cv'),tagEls=[].slice.call(host.querySelectorAll('.ttag'));
  var hint=host.parentNode.querySelector('.rhint');
  var holdEl=document.createElement('div');holdEl.className='r3hold';host.parentNode.insertBefore(holdEl,host);holdEl.appendChild(host);var holdSp=document.createElement('div');holdSp.setAttribute('aria-hidden','true');holdEl.appendChild(holdSp);   /* the sticky rail travels inside this box: the spacer is the distance it is held for */

  /* ---- layout (CSS px per photo px = s) ---- */
  var L={};
  function layout(){
    var W=host.clientWidth||window.innerWidth,padF=cl(W*.045,20,72),sFit=(W-2*padF)/total;
    L.W=W;L.fit=W>=900&&sFit>=.44;
    L.s=L.fit?Math.min(sFit,.62):(W>=1100?.56:W>=700?.52:.46);
    L.rt=Math.round(cl(L.s*120,48,72));                 /* room above the rail for the hooks */
    L.ch=Math.round(L.rt+L.s*maxB+cl(L.s*70,26,44));    /* canvas height: hooks + longest tee + shadow */
    var pad=(L.fit?padF:22)/L.s,half=W/2/L.s;
    L.min=L.fit?total/2:-pad+half;L.max=L.fit?total/2:total+pad-half;
    L.pan=L.max>L.min+1;
    stage.style.setProperty('--r3ch',L.ch+'px');
    tagEls.forEach(function(t,i){t.style.width=(L.s*pcs[i].tw).toFixed(1)+'px'});
    host.classList.toggle('pan',L.pan);
    if(hint)hint.innerHTML=L.pan?(pinned()?'Scroll to slide along the rail':'Drag or use the arrows to slide along the rail')+' &middot; tap any tee for photos, sizes and price':'Tap any tee or price tag for photos, sizes and price';
  }
  var S=null;            /* scroll plumbing (GSAP), when it loads */
  function pinned(){return !!(S&&S.ST&&L.pan&&!RM)}
  layout();
  /* the hold is set up as soon as GSAP is there, before the 3D files load, so the page's height (and every section below
     the rail) is final early: a menu jump to Shoes or the Studio is measured on the final layout */
  if(window.__adsScroll)window.__adsScroll.ready.then(function(api){if(api&&api.ST&&!S){S=api;layout();scrollSetup()}});

  /* ---- state ---- */
  var st={ready:false,vis:false,introT:-1,introDone:RM,pan:L.min,panT:L.min,panV:0,panA:0,yaw:0,yawT:0,pit:0,pitT:0,pitS:0,hot:-1,dirty:true,lowQ:false,frames:0,ft:[]};
  var three=null,R=null,scene,cam,rod,G=[],tex=[],masks=[],geo=[],mats=[];
  var ORDER=pcs.map(function(p,i){return i});           /* drop order: left to right */
  var DROP0=.42,STAG=.11,FALL=.5;
  var introEnd=DROP0+STAG*(pcs.length-1)+FALL+.1;

  /* ---- shaders: a photo on a curved, lit surface; the row's shared sway is a shear about the rail line ---- */
  var VS=[
    'uniform float uShear,uLag,uDrop,uBulge,uW,uH;varying vec2 vUv;varying float vShade;',
    'void main(){vUv=uv;vec3 p=position;float below=max(0.,-p.y),t=below/uH;',
    ' float body=smoothstep(.05,.3,t),ac=sin(3.14159*uv.x);',
    ' p.z+=uBulge*ac*body*(1.-.35*t);',
    ' p.x+=uShear*below+uLag*below*below/uH;p.y+=uDrop;',
    ' float slope=uBulge*3.14159*cos(3.14159*uv.x)*body/uW;',
    ' vShade=1.+clamp(-slope*.8,-.08,.05)-.025*body*t;',
    ' gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}'].join('\n');
  var FS=[
    'uniform sampler2D map;uniform float uAlpha,uBlur,uHot;varying vec2 vUv;varying float vShade;',
    'void main(){vec4 c=texture2D(map,vUv);',
    ' if(uBlur>0.){vec2 d=vec2(0.,uBlur/7.);c=c*.16;for(int k=1;k<8;k++){float f=float(k);c+=texture2D(map,vUv+d*f,1.)*(.12*(1.-f/9.)+.02);}c/=.7667;}',
    ' c.rgb*=vShade*(1.+.06*uHot);c*=uAlpha;if(c.a<.004)discard;gl_FragColor=c;}'].join('\n');
  var FSH=[
    'uniform sampler2D map;uniform float uAlpha,uSh;varying vec2 vUv;varying float vShade;',
    'void main(){float a=texture2D(map,vUv).a*uSh*uAlpha;if(a<.004)discard;gl_FragColor=vec4(0.,0.,0.,a);}'].join('\n');

  function loadTex(T,src){return new Promise(function(res,rej){
    var img=new Image();img.decoding='async';
    img.onload=function(){
      var t=new T.Texture(img);t.premultiplyAlpha=true;t.anisotropy=R?Math.min(8,R.capabilities.getMaxAnisotropy()):1;
      t.minFilter=T.LinearMipmapLinearFilter;t.needsUpdate=true;
      /* a small alpha map so taps and hovers only count on the tee itself, not the empty corners of the photo */
      var w=Math.max(1,Math.round(img.naturalWidth/8)),h=Math.max(1,Math.round(img.naturalHeight/8)),c=document.createElement('canvas');c.width=w;c.height=h;
      var x=c.getContext('2d');x.drawImage(img,0,0,w,h);var d=x.getImageData(0,0,w,h).data,a=new Uint8Array(w*h);for(var i=0;i<a.length;i++)a[i]=d[i*4+3];
      /* the wall shadow: that alpha, blurred (three box passes) inside a transparent margin so no edge shows */
      var P=6,sw=w+2*P,shh=h+2*P,b=new Float32Array(sw*shh),b2=new Float32Array(sw*shh),R0=2;
      for(var y=0;y<h;y++)for(var x2=0;x2<w;x2++)b[(y+P)*sw+x2+P]=a[y*w+x2]/255;
      for(var pass=0;pass<3;pass++){
        for(var y=0;y<shh;y++){var acc=0;for(var x2=-R0;x2<sw+R0;x2++){var ia=x2+R0,io=x2-R0-1;if(ia<sw&&ia>=0)acc+=b[y*sw+ia];if(io>=0&&io<sw)acc-=b[y*sw+io];if(x2>=0&&x2<sw)b2[y*sw+x2]=acc/(2*R0+1)}}
        for(var x2=0;x2<sw;x2++){var acc=0;for(var y=-R0;y<shh+R0;y++){var ia=y+R0,io=y-R0-1;if(ia<shh&&ia>=0)acc+=b2[ia*sw+x2];if(io>=0&&io<shh)acc-=b2[io*sw+x2];if(y>=0&&y<shh)b[y*sw+x2]=acc/(2*R0+1)}}
      }
      var sd=new Uint8Array(sw*shh*4);for(var y=0;y<shh;y++)for(var x2=0;x2<sw;x2++)sd[((shh-1-y)*sw+x2)*4+3]=Math.round(b[y*sw+x2]*255);   /* bottom row first, as WebGL expects */
      var st2=new T.DataTexture(sd,sw,shh,T.RGBAFormat);st2.magFilter=st2.minFilter=T.LinearFilter;st2.needsUpdate=true;
      res({t:t,m:{w:w,h:h,a:a},sh:st2,pad:P*img.naturalWidth/w,padY:P*img.naturalHeight/h});
    };
    img.onerror=function(){rej(new Error('Could not load '+src))};img.src=src;
  })}

  function build(T){
    three=T;
    R=new T.WebGLRenderer({canvas:cv,alpha:true,antialias:(window.devicePixelRatio||1)<1.5,powerPreference:'high-performance'});
    R.setClearColor(0,0);R.sortObjects=true;
    cv.addEventListener('webglcontextlost',function(e){e.preventDefault();destroy();fallback('The graphics context was lost')},false);
    scene=new T.Scene();cam=new T.PerspectiveCamera(24,1,10,20000);
    scene.add(new T.HemisphereLight(0xffffff,0x8a8580,.75));
    var sun=new T.DirectionalLight(0xffffff,.9);sun.position.set(-.5,.8,1);scene.add(sun);
    /* the rail: a slim steel tube, drawn in from the left */
    var rg=new T.CylinderGeometry(4.2,4.2,1,18,1,false);rg.rotateZ(Math.PI/2);rg.translate(.5,0,0);geo.push(rg);
    var rm=new T.MeshStandardMaterial({color:0x2b2c30,metalness:.55,roughness:.32});mats.push(rm);
    rod=new T.Mesh(rg,rm);rod.position.set(-4000,-1,-6);rod.renderOrder=2;rod.userData.len=total+8000;rod.scale.x=RM?rod.userData.len:1e-3;scene.add(rod);
    return Promise.all(pcs.map(function(p){return loadTex(T,p.src)})).then(function(r){
      r.forEach(function(x,i){
        var p=pcs[i];tex.push(x.t);masks.push(x.m);
        var g=new T.PlaneGeometry(p.w,p.h,10,22);g.translate(p.w/2-p.hx,-p.h/2+p.rail,0);geo.push(g);
        var u={map:{value:x.t},uShear:{value:0},uLag:{value:0},uDrop:{value:0},uBulge:{value:16},uW:{value:p.w},uH:{value:p.h},uAlpha:{value:RM?1:0},uBlur:{value:0},uHot:{value:0}};
        var m=new T.ShaderMaterial({uniforms:u,vertexShader:VS,fragmentShader:FS,transparent:true,premultipliedAlpha:true,depthWrite:false});
        var us={map:{value:x.sh},uShear:u.uShear,uLag:u.uLag,uDrop:u.uDrop,uBulge:{value:0},uW:u.uW,uH:u.uH,uAlpha:u.uAlpha,uSh:{value:.34}};
        tex.push(x.sh);var gs=new T.PlaneGeometry(p.w+2*x.pad,p.h+2*x.padY,10,22);gs.translate(p.w/2-p.hx,-p.h/2+p.rail,0);geo.push(gs);
        var ms=new T.ShaderMaterial({uniforms:us,vertexShader:VS,fragmentShader:FSH,transparent:true,depthWrite:false,
          blending:T.CustomBlending,blendEquation:T.MaxEquation,blendEquationAlpha:T.MaxEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor});   /* overlapping shadows merge instead of darkening */
        mats.push(m,ms);
        var z=(p.z||1)*.6;                                     /* overlap order of the shop photo */
        var mesh=new T.Mesh(g,m);mesh.position.set(p.x+p.hx,0,z);mesh.renderOrder=10+(p.z||1);mesh.frustumCulled=false;
        var sh=new T.Mesh(gs,ms);sh.position.set(p.x+p.hx+20,-26,-118);sh.renderOrder=1;sh.frustumCulled=false;   /* on the wall behind */
        scene.add(sh);scene.add(mesh);
        G.push({m:mesh,sh:sh,u:u,drop:RM?1:0,landed:RM});
      });
    });
  }

  /* ---- camera: 1 photo px = s CSS px on the rail plane ---- */
  var coarseScreen=window.matchMedia&&window.matchMedia('(pointer:coarse)').matches;
  function sizeR(){
    if(!R)return;
    var dpr=Math.min(window.devicePixelRatio||1,st.lowQ?1:(coarseScreen?1.5:2));
    R.setPixelRatio(dpr);R.setSize(L.W,L.ch,false);
    cam.aspect=L.W/L.ch;cam.updateProjectionMatrix();st.dirty=true;
  }
  var tagVec=null;
  function place(){
    var d=(L.ch/L.s/2)/Math.tan(cam.fov*Math.PI/360),cy=-(L.ch/2-L.rt)/L.s;
    var tx=st.pan,yw=st.yaw,pt=st.pit;
    cam.position.set(tx+Math.sin(yw)*d,cy+Math.sin(pt)*d,Math.cos(yw)*Math.cos(pt)*d);cam.lookAt(tx,cy,0);
    rod.scale.x=Math.max(1e-3,rod.scale.x);
    /* price tags follow the tees */
    if(!tagVec)tagVec=new three.Vector3();
    for(var i=0;i<pcs.length;i++){
      tagVec.set(cx[i],-maxB,0).project(cam);
      var x=(tagVec.x*.5+.5)*L.W-L.s*pcs[i].tw/2;
      tagEls[i].style.transform='translate3d('+x.toFixed(1)+'px,0,0)';
    }
    host.classList.toggle('at-start',!L.pan||st.pan<=L.min+2);host.classList.toggle('at-end',!L.pan||st.pan>=L.max-2);
  }
  /* layout without the 3D library yet: tags in place, nothing else */
  function placeTags(){
    for(var i=0;i<pcs.length;i++){var x=(cx[i]-st.pan)*L.s+L.W/2-L.s*pcs[i].tw/2;tagEls[i].style.transform='translate3d('+x.toFixed(1)+'px,0,0)'}
  }

  /* ---- one frame: intro clock, pan, sway, render only when something changed ---- */
  var K=2*Math.PI/1.75,ZE=.18;             /* sway: 1.75 s period, settles in a few swings */
  function frame(ms){
    if(!st.ready)return false;
    var dt=Math.min(.05,Math.max(0,ms/1000));if(!dt)return true;
    var moving=false;
    /* intro */
    if(st.introT>=0&&!st.introDone){
      st.introT+=dt;var T=st.introT;moving=true;
      rod.scale.x=rod.userData.len*ease3(cl(T/.55,0,1));
      ORDER.forEach(function(i,k){
        var g=G[i],p=pcs[i],a=cl((T-DROP0-k*STAG)/FALL,0,1),e=a*a*a;          /* accelerates like a dropped hanger */
        var h0=L.rt/L.s+p.rail+60;g.u.uDrop.value=(1-e)*h0*1.15;
        g.u.uAlpha.value=a<=0?0:Math.min(1,Math.pow(a,.7)*1.1);
        g.u.uBlur.value=a>0&&a<1?.05*a*a:0;
        if(a>=1&&!g.landed){g.landed=true;g.u.uDrop.value=0;g.u.uBlur.value=0;g.u.uAlpha.value=1;var r=rows[p.row];r.v+=(k%2?-.04:.05)}
      });
      if(T>=introEnd){st.introDone=true;rod.scale.x=rod.userData.len}
    }
    /* pan along the rail (scroll or drag) */
    var dp=st.panT-st.pan;
    if(Math.abs(dp)>.05){var np=st.pan+dp*(1-Math.exp(-dt*(S&&S.lenis?14:9)));var v=(np-st.pan)/dt;st.panA+=((v-st.panV)/dt-st.panA)*(1-Math.exp(-dt*12));st.panV=v;st.pan=np;moving=true}
    else if(st.pan!==st.panT||st.panV){st.pan=st.panT;st.panV=0;st.panA=0;moving=true}
    else st.panA*=Math.exp(-dt*12);
    /* look-around: pointer (computers) and a slight tilt as the section passes */
    var dy=st.yawT-st.yaw,dq=st.pitT-st.pit;
    if(Math.abs(dy)>1e-5||Math.abs(dq)>1e-5){var k1=1-Math.exp(-dt*5);st.yaw+=dy*k1;st.pit+=dq*k1;moving=true}
    /* sway: the rail moving drags the tees; each row is one packed group */
    if(!RM)rows.forEach(function(r){
      var acc=-K*K*r.s-2*ZE*K*r.v-st.panA*2.4e-5;
      r.v+=acc*dt;r.s+=r.v*dt;r.s=cl(r.s,-.05,.05);
      if(Math.abs(r.s)>1.2e-3||Math.abs(r.v)>1.2e-3*K||Math.abs(st.panA)>1)moving=true;else if(r.s||r.v){r.s=0;r.v=0;moving=true}   /* under half a pixel at the hem: rest */
    });
    G.forEach(function(g,i){var r=rows[pcs[i].row];g.u.uShear.value=r.s;g.u.uLag.value=-r.v*.06});
    if((moving||st.dirty)&&!(window.__adsCovered&&window.__adsCovered())){
      place();
      var t0=performance.now();R.render(scene,cam);st.dirty=false;st.frames++;
      if(!st.lowQ&&!CLOCK&&moving){st.ft.push(ms);if(st.ft.length>24){st.ft.shift();var av=st.ft.reduce(function(a,b){return a+b},0)/st.ft.length;if(av>48){st.lowQ=true;sizeR()}}}
    }
    if(!moving)st.ft.length=0;
    return moving;
  }
  function ease3(t){return 1-Math.pow(1-t,3)}
  /* frames only while something moves and the rail is on screen; any change wakes the loop again */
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
  var sharedRay=null;
  function pick(cx0,cy0){
    if(!R)return -1;
    var r=cv.getBoundingClientRect(),nx=(cx0-r.left)/r.width*2-1,ny=-((cy0-r.top)/r.height*2-1);
    if(!sharedRay)sharedRay=new three.Raycaster();
    sharedRay.setFromCamera({x:nx,y:ny},cam);
    var best=-1,bz=-1e9;
    for(var i=0;i<G.length;i++){
      if(!G[i].landed)continue;
      var g=G[i],p=pcs[i],z=g.m.position.z;
      var t=(z-sharedRay.ray.origin.z)/sharedRay.ray.direction.z;if(!(t>0))continue;
      var wx=sharedRay.ray.origin.x+sharedRay.ray.direction.x*t-g.m.position.x,wy=sharedRay.ray.origin.y+sharedRay.ray.direction.y*t;
      var below=Math.max(0,-wy);wx-=g.u.uShear.value*below;                  /* undo the sway */
      var u=(wx+p.hx)/p.w,vv=(p.rail-wy)/p.h;
      if(u<0||u>1||vv<0||vv>1)continue;
      var m=masks[i],a=m.a[Math.min(m.h-1,Math.floor(vv*m.h))*m.w+Math.min(m.w-1,Math.floor(u*m.w))];
      if(a>110&&z>bz){bz=z;best=i}
    }
    return best;
  }
  function setHot(i,kick){
    if(i===st.hot)return;st.hot=i;
    G.forEach(function(g,k){g.u.uHot.value=k===i?1:0});
    tagEls.forEach(function(t,k){t.classList.toggle('hot',k===i)});
    if(i>=0&&kick&&!RM&&st.introDone)rows[pcs[i].row].v+=.012;
    cv.style.cursor=i>=0?'pointer':'';need();
  }
  var down=null,drag=false,hoverRaf=0,lastHoverEv=null;
  cv.addEventListener('pointermove',function(e){
    if(down&&L.pan&&!pinned()){var dx=e.clientX-down.x;if(Math.abs(dx)>6)drag=true;if(drag){st.panT=cl(down.p-dx/L.s,L.min,L.max);need();return}}
    if(e.pointerType==='mouse'){
      lastHoverEv=e;
      if(!hoverRaf)hoverRaf=requestAnimationFrame(function(){
        hoverRaf=0;var ev=lastHoverEv;if(!ev)return;
        setHot(pick(ev.clientX,ev.clientY),true);
        if(!RM){var r=cv.getBoundingClientRect();st.yawT=((ev.clientX-r.left)/r.width-.5)*.035;st.pitT=st.pitS+((ev.clientY-r.top)/r.height-.5)*-.02;wake()}
      });
    }
  });
  cv.addEventListener('pointerleave',function(){lastHoverEv=null;if(hoverRaf){cancelAnimationFrame(hoverRaf);hoverRaf=0}setHot(-1);st.yawT=0;st.pitT=st.pitS||0;wake()});
  cv.addEventListener('pointerdown',function(e){down={x:e.clientX,y:e.clientY,p:st.panT};drag=false});
  function onWinPointerUp(e){
    if(!down)return;var d=down;down=null;
    if(drag){drag=false;return}
    if(e.target!==cv||Math.hypot(e.clientX-d.x,e.clientY-d.y)>8)return;
    var i=pick(e.clientX,e.clientY);if(i>=0)openProduct(ITEMS[pcs[i].it.id],pcs[i].ci,false);
  }
  window.addEventListener('pointerup',onWinPointerUp);
  host.querySelector('.r3tags').addEventListener('click',function(e){var b=e.target.closest('.ttag');if(b)openProduct(ITEMS[b.dataset.id],+b.dataset.ci,false)});
  host.querySelector('.r3tags').addEventListener('mouseover',function(e){var b=e.target.closest('.ttag');if(b)setHot(+b.dataset.k,true)});
  host.querySelector('.r3tags').addEventListener('mouseout',function(e){var b=e.target.closest('.ttag');if(b&&!b.contains(e.relatedTarget))setHot(-1)});
  /* keyboard: a focused price tag is brought into view */
  host.querySelector('.r3tags').addEventListener('focusin',function(e){var b=e.target.closest('.ttag');if(!b)return;var i=+b.dataset.k;setHot(i);goTo(cx[i],true)});
  host.querySelector('.r3tags').addEventListener('focusout',function(){setHot(-1)});
  function goTo(x,ifOut){
    if(!L.pan)return;
    var half=L.W/2/L.s*.8;if(ifOut&&Math.abs(x-st.panT)<half)return;
    var t=cl(x,L.min,L.max);
    if(pinned()&&trig){var y=trig.start+(t-L.min)/(L.max-L.min)*(trig.end-trig.start);window.__adsScroll.to(y)}
    else{st.panT=t;if(RM)st.pan=t;need()}
  }
  host.querySelector('.prev').onclick=function(){goTo(st.panT-L.W/L.s*.7)};
  host.querySelector('.next').onclick=function(){goTo(st.panT+L.W/L.s*.7)};

  /* ---- scroll: start the drop when the rail comes into view; hold and slide where it is wider than the screen ---- */
  var trig=null,trigIn=null,trigTilt=null;
  function navH(){return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav'))||62}
  var holdHooked=false;
  function holdTop(){var h=host.offsetHeight,vh=window.innerHeight,n=navH();return Math.round(n+Math.max(0,(vh-n-h)/2))}
  function holdDist(){return Math.round((L.max-L.min)*L.s*1.05)}
  function hold(){if(pinned()){host.style.position='sticky';host.style.top=holdTop()+'px';holdSp.style.height=holdDist()+'px'}else{host.style.position='';host.style.top='';holdSp.style.height='0px'}}
  function scrollSetup(){
    [trig,trigIn,trigTilt].forEach(function(t){if(t)t.kill()});trig=trigIn=trigTilt=null;
    if(!S||!S.ST){return}
    var ST=S.ST;
    trigIn=ST.create({trigger:holdEl,start:'top 78%',once:true,onEnter:intro});
    if(!RM)trigTilt=ST.create({trigger:holdEl,start:'top bottom',end:'bottom top',onUpdate:function(s){st.pitS=(s.progress-.5)*.05;if(!down)st.pitT=st.pitS;wake()}});
    hold();
    if(!holdHooked){holdHooked=true;ST.addEventListener('refreshInit',hold)}
    if(pinned()){
      trig=ST.create({trigger:holdEl,invalidateOnRefresh:true,
        start:function(){return 'top '+holdTop()},
        end:function(){return '+='+holdDist()},
        onUpdate:function(s){st.panT=L.min+(L.max-L.min)*s.progress;if(!R){st.pan=st.panT;placeTags()}need()}});
      st.panT=L.min+(L.max-L.min)*trig.progress;if(!R){st.pan=st.panT;placeTags()}
    }
  }

  /* ---- boot: start loading about two screens before the rail ---- */
  var booted=false;
  function boot(){
    if(booted)return;booted=true;
    var T3=window.THREE&&window.THREE.REVISION==='147'?Promise.resolve(window.THREE):(window.__adsThree||(window.__adsThree=new Promise(function(res,rej){
      var s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js';
      s.onload=function(){window.THREE?res(window.THREE):rej(new Error('Could not load the 3D library'))};s.onerror=function(){rej(new Error('Could not load the 3D library'))};document.head.appendChild(s)}).catch(function(e){window.__adsThree=null;throw e})));
    var SC=window.__adsScroll?window.__adsScroll.ready:Promise.resolve(null);
    Promise.all([T3.then(build),SC]).then(function(r){
      var had=!!S;S=r[1]&&r[1].ST?r[1]:null;
      layout();sizeR();
      st.ready=true;host.classList.add('ready');
      if(!had)scrollSetup();
      (function warm(){(window.__adsIdle||setTimeout)(function(){if(!R)return;if(window.__adsCovered&&window.__adsCovered()){window.addEventListener('ads:uncover',warm,{once:true});return}try{R.compile(scene,cam);tex.forEach(function(t){R.initTexture(t)})}catch(e){}})})();
      if(RM){st.introDone=true;rod.scale.x=rod.userData.len}
      else if(!S){new IntersectionObserver(function(en,ob){if(en[0].isIntersecting){intro();ob.disconnect()}},{threshold:.25}).observe(stage)}
      need();
      if(CLOCK)frame(16);
    }).catch(function(e){destroy();fallback(e&&e.message||'3D rail failed')});
  }
  var bootObs=new IntersectionObserver(function(en,ob){if(en[0].isIntersecting){ob.disconnect();boot()}},{rootMargin:'500px 0px'});
  bootObs.observe(host);
  var visObs=new IntersectionObserver(function(en){st.vis=en[0].isIntersecting;if(st.vis)need()},{rootMargin:'120px 0px'});
  visObs.observe(host);
  var rz=0;
  var rzObs=new ResizeObserver(function(){clearTimeout(rz);rz=setTimeout(function(){
    var w=host.clientWidth;if(Math.abs(w-L.W)<1&&L.ready2)return;L.ready2=true;
    var was=L.pan,ws=L.s;layout();
    if(S&&(was!==L.pan||ws!==L.s))scrollSetup();
    if(R)sizeR();else placeTags();
    if(S&&S.ST)S.ST.refresh();
    if(!L.pan)st.pan=st.panT=L.min;else{st.panT=cl(st.panT,L.min,L.max);st.pan=cl(st.pan,L.min,L.max)}
    need();
  },120)});
  rzObs.observe(host);
  placeTags();

  function toScreen(x,y){var v=new three.Vector3(x,y,0).project(cam),r=cv.getBoundingClientRect();return [r.left+(v.x*.5+.5)*r.width,r.top+(-v.y*.5+.5)*r.height]}
  function destroy(){
    window.removeEventListener('ads:uncover',need);
    window.removeEventListener('pointerup',onWinPointerUp);
    if(bootObs)bootObs.disconnect();
    if(visObs)visObs.disconnect();
    if(rzObs)rzObs.disconnect();
    if(rz)clearTimeout(rz);
    if(hoverRaf){cancelAnimationFrame(hoverRaf);hoverRaf=0}
    [trig,trigIn,trigTilt].forEach(function(t){if(t)t.kill()});
    if(rafId)cancelAnimationFrame(rafId);rafId=0;
    geo.forEach(function(g){g.dispose()});mats.forEach(function(m){m.dispose()});tex.forEach(function(t){t.dispose()});
    if(R){R.dispose();R.forceContextLoss&&R.forceContextLoss()}
    st.ready=false;R=null;
  }
  window.__rail={
    state:function(){return {ready:st.ready,introT:st.introT,introDone:st.introDone,pan:st.pan,panT:st.panT,min:L.min,max:L.max,fit:L.fit,panMode:L.pan,pinned:pinned(),holdStart:trig?trig.start:null,holdEnd:trig?trig.end:null,s:L.s,
      rows:rows.map(function(r){return {s:r.s,v:r.v}}),landed:G.map(function(g){return g.landed}),hot:st.hot,lowQ:st.lowQ,frames:st.frames,lenis:!!(S&&S.lenis),gsap:!!S}},
    info:function(){return R?{calls:R.info.render.calls,tris:R.info.render.triangles,tex:R.info.memory.textures,geo:R.info.memory.geometries,pr:R.getPixelRatio(),lowQ:st.lowQ}:null},
    pick:function(x,y){return pick(x,y)},
    /* screen point in the middle of the visible part of tee i (for tests) */
    project:function(i){if(!R)return null;var p=pcs[i],sx=0,sy=0,n=0;
      for(var a=.04;a<1;a+=.06)for(var b=.2;b<.9;b+=.06){var q=toScreen(p.x+p.w*a,p.rail-p.h*b);if(pick(q[0],q[1])===i){sx+=q[0];sy+=q[1];n++}}
      return n?[sx/n,sy/n]:null},
    toScreen:function(x,y){return toScreen(x,y)},
    step:function(ms){if(!CLOCK)return false;frame(ms);return true},
    intro:intro,destroy:function(){destroy();fallback('')}
  };
}
