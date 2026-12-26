import { STORE } from '../../data/store.js';
import { sizesOf, offOf, oosOf, priceTxt } from '../shop/products.js';
import { WA_NUM, srcOf } from '../../data/catalog.js';
import { inr, esc, shake, toast } from '../core/utils.js';
import { wish, toggleWish } from '../shop/wishlist.js';
import { sizeTxt, addToCart } from '../shop/cart.js';

/* =====================================================================================
   THE RACK (prototype): real 3D garments on real 3D hangers, on a rail.
   Inspired by the first 12 seconds of the reference: the rail is drawn, the first piece drops on,
   the others slide in, the first steps forward; scrolling moves through the pieces; a click opens
   the detail view where the garment can be turned and inspected in 3D.
   Only garments with a real 3D file are hung here (now: the Black Oversized Tee). Empty slots on
   the rail hold real empty hangers. No product photo is used as a stand-in for a 3D garment.
   Test switches (never used by the site itself): ?rackperf shows live performance figures,
   ?rackdemo=3 hangs 3 COPIES of the same tee to exercise the next-piece transition (labelled TEST).
   ===================================================================================== */
export function initRack3D(){
  var sec=document.getElementById('sec-rack');if(!sec)return;
  var stage=sec.querySelector('.rk-stage'),cv=sec.querySelector('.rk-cv'),run=sec.querySelector('.rk-run');
  function q(s){return sec.querySelector(s)}
  var RM=!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var PERF=/[?&]rackperf\b/.test(location.search),HQ=/[?&]rackhq\b/.test(location.search);
  var DEMO=/[?&]rackdemo=(\d)/.exec(location.search);
  /* ?rackclock (test only): the rack's clock only moves when a test calls __rack.step(ms), so videos can be captured frame by frame at true speed */
  var VCLK=/[?&]rackclock\b/.test(location.search),vt=0;function now(){return VCLK?vt:performance.now()}
  var THREE_URL='https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js';
  var GLTF_URL='https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/loaders/GLTFLoader.js';
  var GARMENTS=[{id:'tee-black-oversized',file:'/assets/models/garments/tee-black-oversized.glb'}];
  var CATN={shirts:'Shirts',tshirts:'T-shirts',pants:'Trousers',jeans:'Jeans',shoes:'Shoes'};

  function findItem(id){var r=null;Object.keys(STORE).forEach(function(k){var a=STORE[k];if(Array.isArray(a))a.forEach(function(it){if(it&&it.id===id)r=it})});return r}
  /* the rail hangs every published product the admin marked "Featured on the rail" that has a checked 3D model
     (models are built in the avatar's frame, like the tee), in rail order; the old tee is the fallback */
  var LIST=[];
  Object.keys(STORE).forEach(function(k){var a=STORE[k];if(Array.isArray(a))a.forEach(function(it){
    if(it&&it.rail&&it.cat!=='shoes'&&it.model3d&&it.model3d.glbUrl)LIST.push({g:{id:it.id,file:srcOf(it.model3d.glbUrl)},it:it})})});
  LIST.sort(function(a,b){return (a.it.railOrder||0)-(b.it.railOrder||0)});
  if(!LIST.length)GARMENTS.forEach(function(g){var it=findItem(g.id);if(it)LIST.push({g:g,it:it})});
  if(!LIST.length){sec.style.display='none';return}
  if(DEMO){var nd=Math.max(2,Math.min(4,+DEMO[1]||3));while(LIST.length<nd)LIST.push({g:LIST[0].g,it:LIST[0].it,copy:true});
    var tag=document.createElement('p');tag.className='rk-demo';tag.textContent='Test only: '+nd+' copies of the same tee';stage.appendChild(tag)}
  var G=LIST.length,EMPTY=Math.max(2,4-G);
  sec.style.setProperty('--rk-run',(0.9+0.9*G).toFixed(2));

  /* ---------- text ---------- */
  function two(n){return (n<10?'0':'')+n}
  function firstSentence(t){var m=/^[^.]*\./.exec(t||'');return m?m[0]:t}
  function sizesText(it){var s=sizesOf(it);return s[0]+'–'+s[s.length-1]}
  function priceRow(it){var o=offOf(it);return inr(it.price)+(it.mrp>it.price?' <s>'+inr(it.mrp)+'</s> <em>'+o+'% off</em>':'')}
  var info=q('.rk-info'),det=q('.rk-det'),ind=-1;
  function renderInfo(i,instant){
    var it=LIST[i].it,col=it.cols[0]&&it.cols[0].n;
    var specRows=[];
    if(String(it.fabric||'').trim())specRows.push('<dt>Fabric</dt><dd>'+esc(it.fabric)+'</dd>');
    if(String(it.fit||'').trim())specRows.push('<dt>Fit</dt><dd>'+esc(it.fit)+'</dd>');
    var szTxt=sizesText(it);
    if(szTxt)specRows.push('<dt>Size</dt><dd>'+esc(szTxt)+'</dd>');
    var specHtml=specRows.length?'<dl class="rk-spec">'+specRows.join('')+'</dl>':'';
    var html='<p class="rk-count">'+two(i+1)+' / '+two(G)+' · '+(CATN[it.cat]||'').toUpperCase()+'</p>'+
      '<h3 class="rk-name">'+esc(it.name)+(col?' <em>in '+esc(col)+'</em>':'')+'</h3>'+
      '<p class="rk-desc">'+esc(firstSentence(it.desc))+'</p>'+
      specHtml+
      '<div class="rk-row"><p class="rk-price">'+priceRow(it)+'</p><button class="rk-view" type="button">View details ↗</button></div>';
    if(instant||ind<0){info.innerHTML=html;ind=i;return}
    info.classList.add('swap');clearTimeout(renderInfo.t);
    renderInfo.t=setTimeout(function(){info.innerHTML=html;ind=i;info.classList.remove('swap')},RM?0:260);
  }
  var size=null;
  function renderDet(i){
    var it=LIST[i].it,szs=sizesOf(it),oos=oosOf(it),col=it.cols[0]&&it.cols[0].n;size=null;
    det.innerHTML='<p class="rk-count">'+two(i+1)+' / '+two(G)+' · '+(CATN[it.cat]||'').toUpperCase()+'</p>'+
      '<h3 class="rk-name">'+esc(it.name)+(col?' <em>in '+esc(col)+'</em>':'')+'</h3>'+
      '<p class="rk-price">'+priceRow(it)+'</p>'+
      '<p class="rk-desc">'+esc(it.desc)+'</p>'+
      '<p class="rk-szl"><span>Size <b class="rk-szsel"></b></span><span>'+(it.fit?esc(it.fit)+' fit':'')+'</span></p>'+
      '<div class="rk-sizes" role="group" aria-label="Size">'+szs.map(function(s){var safe=esc(s);return '<button type="button" aria-pressed="false" data-s="'+safe+'"'+(oos.indexOf(s)>=0?' disabled':'')+'>'+safe+'</button>'}).join('')+'</div>'+
      '<button class="rk-add" type="button" aria-disabled="true"><span>Select a size</span><span>'+inr(it.price)+'</span></button>'+
      '<div class="rk-links"><button type="button" class="rk-save" data-wish="'+esc(it.id)+'" aria-pressed="'+(wish.indexOf(it.id)>=0)+'">'+(wish.indexOf(it.id)>=0?'Saved':'Save')+'</button>'+
      '<a class="rk-wa" target="_blank" rel="noopener" href="'+waHref(it,null)+'">Ask on WhatsApp</a></div>'+
      '<dl class="rk-dl">'+(it.det||[]).map(function(d){return '<dt>'+esc(d[0])+'</dt><dd>'+esc(d[1])+'</dd>'}).join('')+'</dl>'+
      '<p class="rk-note">Sample prices, discounts and sizes. Ask at the shop for today’s stock.</p>';
  }
  function waHref(it,s){var col=it.cols[0]&&it.cols[0].n;return 'https://wa.me/'+WA_NUM+'?text='+encodeURIComponent('Hi AD STYLES, I am interested in '+it.code+' '+it.name+(col?' ('+col+')':'')+(s?', size '+sizeTxt(it,s):'')+', '+priceTxt(it)+'.')}
  det.addEventListener('click',function(e){
    var it=LIST[cur.f].it,b=e.target.closest('button');if(!b)return;
    if(b.dataset.s){size=b.dataset.s;det.querySelectorAll('.rk-sizes button').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});
      det.querySelector('.rk-szsel').textContent='· '+sizeTxt(it,size);var a=det.querySelector('.rk-add');a.classList.add('ready');a.classList.remove('done');a.setAttribute('aria-disabled','false');
      a.firstChild.textContent='Add to bag';det.querySelector('.rk-wa').href=waHref(it,size);return}
    if(b.classList.contains('rk-add')){
      if(!size){shake(det.querySelector('.rk-sizes'));toast('Pick a size first');return}
      if(!addToCart(it,0,size,1))return;b.classList.add('done');b.firstChild.textContent='Added';
      clearTimeout(b.t);b.t=setTimeout(function(){b.classList.remove('done');b.firstChild.textContent='Add to bag'},1800);return}
    if(b.classList.contains('rk-save')){toggleWish(it.id);var on=wish.indexOf(it.id)>=0;b.setAttribute('aria-pressed',String(on));b.textContent=on?'Saved':'Save';return}
  });
  info.addEventListener('click',function(e){if(e.target.closest('.rk-view'))openDet()});
  renderInfo(0,true);

  /* ---------- shared 3D library (one copy for the whole page) ---------- */
  function adsThree(src){
    if(window.THREE&&window.THREE.REVISION==='147')return Promise.resolve(window.THREE);
    if(!window.__adsThree)window.__adsThree=new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.onload=function(){window.THREE?res(window.THREE):rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};s.onerror=function(){rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};document.head.appendChild(s)})
      .catch(function(e){window.__adsThree=null;throw e});
    return window.__adsThree;
  }
  function gltfLoaderLib(){
    if(window.THREE&&THREE.GLTFLoader)return Promise.resolve();
    if(!window.__adsGLTF)window.__adsGLTF=new Promise(function(res,rej){var s=document.createElement('script');s.src=GLTF_URL;s.onload=function(){THREE.GLTFLoader?res():rej(new Error('GLTFLoader missing'))};s.onerror=function(){rej(new Error('Could not load the 3D loader'))};document.head.appendChild(s)})
      .catch(function(e){window.__adsGLTF=null;throw e});
    return window.__adsGLTF;
  }

  /* ---------- state ---------- */
  var T,R,scene,cam,pieces=[],rod,rodLen,post,clockT0=0,ready=false,raf=0,dirty=true,lastP=-1;
  var loadEl=q('.rk-load'),perfEl=null;
  var cur={f:0,ff:0,turn:0,det:0},tgt={ff:0,turn:0,det:0};
  var intro={on:false,t0:0,done:RM},detTw=null,yawUser=0,yawVel=0,pitch=0,zoom=1,yawTw=null;
  var W={rodY:1.62,sp:.2};

  /* ---------- geometry: a lacquered wooden hanger with a chrome hook ---------- */
  function sweep(pts,prof,seg,rad){
    /* tube with an elliptical, varying cross-section along a curve lying in the x-y plane (hanger plane); z is the hanger thickness */
    var curve=new T.CatmullRomCurve3(pts,false,'centripetal');var pos=[],nor=[],uv=[],idx=[];
    var P=new T.Vector3(),Tn=new T.Vector3(),N=new T.Vector3(),B=new T.Vector3(0,0,1);
    for(var i=0;i<=seg;i++){
      var t=i/seg;curve.getPointAt(t,P);curve.getTangentAt(t,Tn);N.crossVectors(B,Tn).normalize();
      var pr=prof(t),hw=pr[0],hh=pr[1];
      for(var j=0;j<=rad;j++){var a=j/rad*Math.PI*2,c=Math.cos(a),s=Math.sin(a);
        pos.push(P.x+N.x*hh*c,P.y+N.y*hh*c,P.z+hw*s);
        var nx=N.x*c/hh,ny=N.y*c/hh,nz=s/hw,l=Math.hypot(nx,ny,nz)||1;nor.push(nx/l,ny/l,nz/l);uv.push(t*6,j/rad)}
    }
    for(i=0;i<seg;i++)for(var j2=0;j2<rad;j2++){var a0=i*(rad+1)+j2,b0=a0+rad+1;idx.push(a0,b0,a0+1,b0,b0+1,a0+1)}
    var g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('normal',new T.Float32BufferAttribute(nor,3));
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(idx);return g;
  }
  function woodTex(){
    var c=document.createElement('canvas');c.width=512;c.height=64;var g=c.getContext('2d');
    var gr=g.createLinearGradient(0,0,0,64);gr.addColorStop(0,'#b7783f');gr.addColorStop(.5,'#c98a4f');gr.addColorStop(1,'#a96a36');g.fillStyle=gr;g.fillRect(0,0,512,64);
    for(var i=0;i<46;i++){var y=Math.random()*64,a=.05+Math.random()*.12,w=.6+Math.random()*1.6;g.strokeStyle='rgba(90,45,15,'+a.toFixed(3)+')';g.lineWidth=w;g.beginPath();g.moveTo(0,y);
      for(var x=0;x<=512;x+=32)g.lineTo(x,y+Math.sin(x/70+i)*2.2+(Math.random()-.5)*1.2);g.stroke()}
    var t=new T.CanvasTexture(c);t.encoding=T.sRGBEncoding;t.wrapS=t.wrapT=T.RepeatWrapping;t.anisotropy=4;return t;
  }
  var MAT={},HG={};
  var HR=.0100;   /* hook wire centre radius around the rod: rod radius .0075 + wire radius .0024, so the hook rests on the rod */
  var ARMS0=[[-.275,-.199],[-.22,-.186],[-.14,-.158],[-.07,-.135],[0,-.128],[.07,-.135],[.14,-.158],[.22,-.186],[.275,-.199]];
  function hangerGeoms(){HG=buildHanger(ARMS0)}
  function buildHanger(A){
    /* hanger arms (group origin = centre of the rod; hanger plane = x-y); A = arm points, the middle one is where the hook meets the wood */
    var HG={},yc=A[(A.length-1)/2][1];
    var pts=A.map(function(p){return new T.Vector3(HR+p[0],p[1],0)});
    HG.wood=sweep(pts,function(t){var e=Math.min(t,1-t),r=Math.min(1,e/.03),k=Math.sqrt(Math.max(.02,1-Math.pow(1-r,2)));var mid=1-Math.abs(t-.5)*2;
      return [(.0062+.0026*mid)*k,(.0112+.0048*mid)*k]},96,18);
    /* hook: up from the wood, over the rod, a short tip */
    var hp=[new T.Vector3(HR,yc+.01,0),new T.Vector3(HR,Math.max(yc+.04,-.09),0),new T.Vector3(HR,-.05,0),new T.Vector3(HR,-.015,0)];
    for(var a=0;a<=205;a+=15){var r=a*Math.PI/180;hp.push(new T.Vector3(HR*Math.cos(r),HR*Math.sin(r),0))}
    var e=205*Math.PI/180;hp.push(new T.Vector3(HR*Math.cos(e)-.006*Math.sin(e),HR*Math.sin(e)+.006*Math.cos(e),0));
    HG.hook=new T.TubeGeometry(new T.CatmullRomCurve3(hp,false,'centripetal',.2),90,.0024,8,false);
    HG.tip=new T.SphereGeometry(.0027,10,8);HG.tip.translate(hp[hp.length-1].x,hp[hp.length-1].y,0);
    HG.ferrule=new T.CylinderGeometry(.0052,.0058,.012,14);HG.ferrule.translate(HR,yc+.012,0);
    return HG;
  }
  /* a hanger shaped to the garment hung on it: the arms follow its shoulder line just underneath and stop before the shoulder
     points, so the hanger stays hidden inside (an oversized tee is wide and high, a fitted polo is narrow and sloped) */
  function hangerFor(geo,oy){
    var P=geo.attributes.position,n=P.count,top={},STEP=.025;
    for(var i=0;i<n;i++){var x=P.getX(i),y=P.getY(i),k=Math.round(x/STEP);if(top[k]===undefined||y>top[k])top[k]=y}
    if(top[0]===undefined)return null;
    var yc=top[0],half=0;
    for(var k=1;k*STEP<=.30;k++){var a=top[k],b=top[-k];if(a===undefined||b===undefined||yc-Math.min(a,b)>.11)break;half=k*STEP}
    half=Math.min(.275,half*.86);if(half<.12)return null;
    /* the collar lies higher than the shoulders: near the neck follow the shoulder slope carried inward (under the collar), not the collar */
    var k1=6,k2=8,s1=(top[k1]+top[-k1])/2,s2=(top[k2]+top[-k2])/2,slope=(s1-s2)/((k2-k1)*STEP);
    var prof=function(x){var kk=Math.round(x/STEP),t=top[kk]!==undefined?top[kk]:yc;if(Math.abs(x)<k1*STEP&&isFinite(slope))t=Math.min(t,s1+(k1*STEP-Math.abs(x))*Math.max(0,slope));return Math.min(t,yc)};
    var A=[];for(var j=-4;j<=4;j++){var x=half*j/4;A.push([x,prof(x)])}
    /* smooth; highest in the middle (under the back of the collar); sit 3.6 cm under the top of the cloth (collar included) */
    A=A.map(function(p,i){var l=A[Math.max(0,i-1)][1],r=A[Math.min(8,i+1)][1];return [p[0],(l+2*p[1]+r)/4]});
    for(var j=3;j>=0;j--){A[j][1]=Math.min(A[j][1],A[j+1][1]);A[8-j][1]=Math.min(A[8-j][1],A[7-j][1])}
    return buildHanger(A.map(function(p){return [p[0],p[1]+oy-.036]}));
  }
  function makeHanger(){
    var g=new T.Group();
    var w=new T.Mesh(HG.wood,MAT.wood),h=new T.Mesh(HG.hook,MAT.chrome),tp=new T.Mesh(HG.tip,MAT.chrome),f=new T.Mesh(HG.ferrule,MAT.chrome);
    [w,h,tp,f].forEach(function(m){g.add(m)});g.userData.parts={wood:w,hook:h,tip:tp,ferrule:f};return g;
  }

  /* ---------- scene ---------- */
  function makeEnv(){
    var s=new T.Scene();
    s.add(new T.Mesh(new T.SphereGeometry(10,32,16),new T.ShaderMaterial({side:T.BackSide,vertexShader:'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:'varying vec3 p;void main(){float h=normalize(p).y*.5+.5;gl_FragColor=vec4(mix(vec3(.42,.41,.40),vec3(.95,.94,.93),h),1.);}'})));
    function box(w,h,x,y,z,i){var b=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:new T.Color(i,i,i),side:T.DoubleSide}));b.position.set(x,y,z);b.lookAt(0,1,0);s.add(b)}
    box(5,3,-3,4,5,6);box(3,4,5,3,-2,3);box(6,2,0,8,0,3.5);
    var pm=new T.PMREMGenerator(R),rt=pm.fromScene(s,.04);pm.dispose();return rt.texture;
  }
  var lowQ=false;
  function build(){
    T=window.THREE;
    /* start downloading the garments first, while the scene is set up (errors are handled below); one download per file */
    var files=[];LIST.forEach(function(e){if(files.indexOf(e.g.file)<0)files.push(e.g.file)});
    var ldr=new T.GLTFLoader();
    var glbP=Promise.all(files.map(function(f){return ldr.loadAsync(f)}));glbP.catch(function(){});
    try{R=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:false,powerPreference:'high-performance'})}catch(e){return giveUp('This 3D view needs WebGL, which this browser has switched off.')}
    var coarse=window.matchMedia&&window.matchMedia('(pointer:coarse)').matches;
    R.setPixelRatio(Math.min(window.devicePixelRatio||1,coarse?1.5:1.75));
    R.setClearColor(0xecebe8,1);R.outputEncoding=T.sRGBEncoding;R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=1.05;
    scene=new T.Scene();scene.environment=makeEnv();
    cam=new T.PerspectiveCamera(30,1,.05,40);
    scene.add(new T.HemisphereLight(0xffffff,0xb8b4ad,.55));
    var key=new T.DirectionalLight(0xfff4e8,1.35);key.position.set(-1.4,3.2,2.6);key.target.position.set(.3,1.2,-.4);scene.add(key,key.target);   /* no shadow maps: nothing to cast onto, and cheaper on phones */
    var rim=new T.DirectionalLight(0xe6ecff,.75);rim.position.set(2.2,2.4,-2.6);scene.add(rim);
    var fill=new T.DirectionalLight(0xffffff,.35);fill.position.set(2.5,1.2,2.5);scene.add(fill);
    MAT.wood=new T.MeshPhysicalMaterial({map:woodTex(),roughness:.42,clearcoat:.55,clearcoatRoughness:.35,envMapIntensity:.8});
    MAT.chrome=new T.MeshStandardMaterial({color:0xd6d6d8,metalness:1,roughness:.22,envMapIntensity:1.2});
    MAT.rod=new T.MeshStandardMaterial({color:0x121213,metalness:.6,roughness:.38,envMapIntensity:.55});
    hangerGeoms();
    /* the rail: a black metal rod running from near-left into the room on the right */
    W.D=new T.Vector3(.58,0,-1).normalize();W.near=new T.Vector3(-.18,W.rodY,.42);
    var rodStart=W.near.clone().addScaledVector(W.D,-1.2);rodLen=1.2+.42+(G+EMPTY)*W.sp+.5;
    var rg=new T.CylinderGeometry(.0075,.0075,1,16,1);rg.rotateX(Math.PI/2);rg.translate(0,0,-.5);   /* unit length along -z, starting at its origin */
    rod=new T.Mesh(rg,MAT.rod);rod.position.copy(rodStart);rod.lookAt(rodStart.clone().sub(W.D));rod.scale.set(1,1,rodLen);scene.add(rod);
    W.rodStart=rodStart;
    var cap=new T.Mesh(new T.SphereGeometry(.0095,14,10),MAT.rod);rod.add(cap);cap.position.set(0,0,-1);cap.scale.set(1,1,1/rodLen);W.cap=cap;
    /* as in the reference, the rail is a single thin dark line with no visible supports */
    post=new T.Group();
    for(var i=0;i<G+EMPTY;i++){var p={g:new T.Group(),hanger:makeHanger(),garment:null,i:i,kind:i<G?'g':'empty',op:1,mats:[]};p.g.add(p.hanger);scene.add(p.g);pieces.push(p);collectMats(p)}
    window.addEventListener('resize',layout);layout();
    R.compile(scene,cam);
    return glbP.then(function(gls){
      var byFile={},allMats=[];
      files.forEach(function(f,n){
        var src=null;gls[n].scene.traverse(function(o){if(o.isMesh&&!src)src=o});if(!src)throw new Error('No garment mesh in '+f);
        var geo=new T.BufferGeometry();['position','normal','uv'].forEach(function(a){if(src.geometry.attributes[a])geo.setAttribute(a,src.geometry.attributes[a])});geo.setIndex(src.geometry.index);
        var m=src.material;m.side=T.DoubleSide;m.envMapIntensity=.9;
        [m.map,m.normalMap,m.aoMap,m.roughnessMap,m.metalnessMap].forEach(function(t){if(t)t.anisotropy=Math.min(8,R.capabilities.getMaxAnisotropy())});
        if(m.aoMap&&!geo.attributes.uv2)geo.setAttribute('uv2',geo.attributes.uv);
        byFile[f]={geo:geo,m:m,used:false,hg:hangerFor(geo,-1.62)};allMats.push(m);
      });
      for(var k=0;k<G;k++){var b=byFile[LIST[k].g.file];var mesh=new T.Mesh(b.geo,b.used?b.m.clone():b.m);b.used=true;mesh.position.set(HR,-1.62,-.02);pieces[k].garment=mesh;
        if(b.hg){var hp_=pieces[k].hanger.userData.parts;Object.keys(hp_).forEach(function(nm){hp_[nm].geometry=b.hg[nm]})}pieces[k].g.add(mesh);collectMats(pieces[k])}
      ready=true;loadEl.classList.add('off');
      R.compile(scene,cam);onScroll();
      (window.__adsIdle||setTimeout)(function(){try{allMats.forEach(function(m){[m.map,m.normalMap,m.aoMap,m.roughnessMap,m.metalnessMap].forEach(function(t){if(t&&R.initTexture)R.initTexture(t)})})}catch(e){}});
      if(sectionInView()>.25)startIntro();
      dirty=true;req();
    });
  }
  function collectMats(p){p.mats=[];p.g.traverse(function(o){if(o.isMesh){if(o.material.__own!==p.i){o.material=o.material.clone();o.material.__own=p.i;o.material.__op=o.material.opacity}p.mats.push(o.material)}})}
  function setOp(p,op){op=Math.max(0,Math.min(1,op));if(Math.abs(op-p.op)<.002)return;p.op=op;p.g.visible=op>.004;
    p.mats.forEach(function(m){m.transparent=op<.999;m.opacity=op;m.depthWrite=op>.6})}

  /* ---------- camera framing (rail view and detail view) ---------- */
  var V={rail:{},det:{}};
  function layout(){
    if(!R)return;var w=cv.clientWidth,h=cv.clientHeight;if(!w||!h)return;
    R.setSize(w,h,false);cam.aspect=w/h;var sw=stage.clientWidth,ph=sw<=760||(sw<=1100&&stage.clientHeight>sw);W.ph=ph;   /* phones and portrait tablets share the stacked layout (same rule as the CSS) */
    cam.fov=ph?40:30;cam.updateProjectionMatrix();
    /* rail view: camera in front-left, a little below the rod, looking into the rail */
    var tgtR=W.near.clone().add(new T.Vector3(ph?.16:.36,ph?-.52:-.36,ph?-.2:-.32));
    var dR=ph?2.65:3.15,dirR=new T.Vector3(-.12,.02,1).normalize();
    V.rail={pos:tgtR.clone().addScaledVector(dirR,dR*(ph?Math.max(1,.62/cam.aspect):1)),tgt:tgtR};
    /* detail view: square on to the featured piece, the rod reads as a horizontal line from the left edge */
    var perp=new T.Vector3(-W.D.z,0,W.D.x);if(perp.dot(new T.Vector3(0,0,1))<0)perp.negate();
    var c=W.near.clone().add(new T.Vector3(0,-.4,0)),dd=ph?2.25:2.4;
    var right=new T.Vector3().crossVectors(new T.Vector3(0,1,0),perp).normalize();
    V.det={c:c.clone(),tgt:c.clone().addScaledVector(right,ph?0:.5).add(new T.Vector3(0,ph?-.02:0,0)),pos:null,perp:perp};
    V.det.pos=V.det.tgt.clone().addScaledVector(perp,dd);
    dirty=true;req();
  }

  /* ---------- where each piece sits ---------- */
  function railYaw(){return Math.atan2(-W.D.x,-W.D.z)}                    /* front of the garment faces back along the rail (toward the near end) */
  function faceYaw(fromPos,camPos){return Math.atan2(camPos.x-fromPos.x,camPos.z-fromPos.z)}
  function slotPos(k){return W.near.clone().addScaledVector(W.D,.36+k*W.sp)}
  function poseFor(j,ff){
    /* j = piece index, ff = (fractional) featured index; returns {p, yaw, op, s} */
    var rel=j-ff;
    if(rel<=-1)return {p:W.near.clone().addScaledVector(W.D,-.9),yaw:faceYaw(W.near,V.rail.pos),op:0};
    if(rel<0){var a=-rel;var A=W.near.clone(),B=W.near.clone().addScaledVector(W.D,-.9);   /* the outgoing piece slides off along the rail, as in the reference */
      return {p:A.lerp(B,ease(a)),yaw:faceYaw(W.near,V.rail.pos),op:1-ease(Math.min(1,a*1.4))}}
    if(rel<1){var b=rel;var F=W.near.clone(),S=slotPos(0);
      return {p:F.lerp(S,ease(b)),yaw:lerpA(faceYaw(W.near,V.rail.pos),railYaw(),ease(b)),op:1}}
    var k=rel-1,k0=Math.floor(k),f=k-k0,P0=slotPos(k0),P1=slotPos(k0+1);
    return {p:P0.lerp(P1,f),yaw:railYaw(),op:1};
  }
  function ease(t){t=Math.max(0,Math.min(1,t));return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2}
  function lerp(a,b,t){return a+(b-a)*t}
  function lerpA(a,b,t){var d=((b-a+Math.PI)%(2*Math.PI)+2*Math.PI)%(2*Math.PI)-Math.PI;return a+d*t}
  function sm(a,b,x){var t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)}

  /* ---------- intro (0.0–2.5 s, as in the reference) ---------- */
  function startIntro(){if(intro.on||intro.done)return;intro.on=true;intro.t0=now();dirty=true;req()}
  function introState(t){
    /* t in seconds; returns per-piece overrides */
    var o={rod:sm(0,.55,t),pieces:[]};
    for(var j=0;j<pieces.length;j++){
      if(j===0){var d=sm(.5,1.05,t);o.pieces.push({drop:(1-d),swing:t>.5?Math.exp(-(t-.5)*3.2)*Math.sin((t-.5)*11)*.16:0,show:sm(.5,.72,t),fwd:sm(1.85,2.5,t)})}
      else{var s=sm(.85+j*.11,1.35+j*.11,t);o.pieces.push({slide:1-s,show:s})}
    }
    o.done=t>2.55;return o;
  }

  /* ---------- scroll ---------- */
  function sectionInView(){var r=sec.getBoundingClientRect(),vh=innerHeight;return Math.max(0,Math.min(r.bottom,vh)-Math.max(r.top,0))/vh}
  function progress(){var nav=document.getElementById('nav').getBoundingClientRect().bottom,rh=run.getBoundingClientRect().height||1;return Math.max(0,Math.min(1,(nav-sec.getBoundingClientRect().top)/rh))}
  function onScroll(){
    if(!ready||nearR===false)return;if(sectionInView()>.25)startIntro();   /* the intro plays as soon as a quarter of the rack is on screen */
    if(cur.det>0)return;var p=progress();if(Math.abs(p-lastP)<1e-4)return;lastP=p;
    /* runway: a short lead-in, then one step per piece; each step: the piece is featured, turning gently as you scroll */
    var x=p*G,f=Math.min(G-1,Math.floor(x)),fr=x-f;
    var stepIn=G>1&&f<G-1?sm(.62,1,fr):0;                    /* the last 38 % of a step hands over to the next piece */
    tgt.ff=f+stepIn;tgt.turn=RM?0:lerp(-.42,.42,Math.min(1,fr/.62));
    var shown=Math.round(tgt.ff);if(shown!==ind)renderInfo(shown);
    progBar(tgt.ff);arrows();
    dirty=true;req();
  }
  var PBC={};function setTxt(s,v){if(PBC[s]!==v){PBC[s]=v;q(s).textContent=v}}
  function progBar(ff){var pb=q('.rk-prog'),pl=(100/G).toFixed(2)+'%',pt=(ff*100).toFixed(3)+'%';if(PBC.pl!==pl){PBC.pl=pl;pb.style.setProperty('--rk-pl',pl)}if(PBC.pt!==pt){PBC.pt=pt;pb.style.setProperty('--rk-pt',pt)}
    setTxt('.rk-pa','01');setTxt('.rk-pb',two(G));setTxt('.rk-arw span',two(Math.round(ff)+1)+' / '+two(G))}
  function arrows(){var f=Math.round(cur.det>0?cur.f:tgt.ff);q('.rk-arw [data-d="-1"]').disabled=f<=0;q('.rk-arw [data-d="1"]').disabled=f>=G-1;
    var dp=q('.rk-dnav [data-d="-1"]'),dn=q('.rk-dnav [data-d="1"]');if(dp){dp.disabled=G<2;dn.disabled=G<2}}
  function goTo(i){i=Math.max(0,Math.min(G-1,i));var rh=run.getBoundingClientRect().height,nav=document.getElementById('nav').getBoundingClientRect().bottom;
    var y=sec.getBoundingClientRect().top+scrollY-nav+rh*((i+.3)/G);window.scrollTo({top:y,behavior:RM?'auto':'smooth'})}
  q('.rk-arw').addEventListener('click',function(e){var b=e.target.closest('button');if(b)goTo(Math.round(tgt.ff)+(+b.dataset.d))});
  window.addEventListener('scroll',onScroll,{passive:true});
  var nearR=true;if('IntersectionObserver' in window)new IntersectionObserver(function(en){nearR=en[0].isIntersecting;onScroll()},{rootMargin:'50% 0px'}).observe(sec);

  /* ---------- detail view (6.0–10.25 s in the reference) ---------- */
  function openDet(){
    if(!ready||cur.det>0.5)return;cur.f=Math.round(tgt.ff);renderDet(cur.f);sec.classList.add('det');document.body.classList.add('lock');
    yawUser=0;pitch=0;zoom=1;yawVel=0;fb(0);tgt.det=1;detTw={from:cur.det,to:1,t0:now(),dur:RM?1:1000};arrows();layoutSoon();
    setTimeout(function(){var c=q('.rk-close');c&&c.focus({preventScroll:true})},RM?0:500);dirty=true;req();
  }
  function closeDet(){
    if(tgt.det===0)return;tgt.det=0;detTw={from:cur.det,to:0,t0:now(),dur:RM?1:900};yawTw={from:yawUser,to:0,t0:now(),dur:RM?1:700};
    sec.classList.remove('det');document.body.classList.remove('lock');layoutSoon();lastP=-1;onScroll();dirty=true;req();
  }
  function layoutSoon(){setTimeout(layout,30);setTimeout(layout,650)}
  q('.rk-close').addEventListener('click',closeDet);
  /* while the detail view is open it owns Esc and the arrow keys (capture phase), so the page's other key handlers (Shoes wall, viewer) do not also react */
  window.addEventListener('keydown',function(e){if(!sec.classList.contains('det')||e.target.closest&&e.target.closest('input,select,textarea'))return;
    var k=e.key;if(k!=='Escape'&&k!=='ArrowLeft'&&k!=='ArrowRight')return;e.stopImmediatePropagation();e.preventDefault();
    if(k==='Escape')closeDet();else spinTo(yawUser+(k==='ArrowLeft'?-1:1)*Math.PI/4)},true);
  function spinTo(y){yawTw={from:yawUser,to:y,t0:now(),dur:RM?1:650};yawVel=0;dirty=true;req()}
  function fb(back){q('.rk-fb [data-v="front"]').setAttribute('aria-pressed',String(!back));q('.rk-fb [data-v="back"]').setAttribute('aria-pressed',String(!!back))}
  q('.rk-dnav').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;
    if(b.dataset.v==='front'){var y=Math.round(yawUser/(2*Math.PI))*2*Math.PI;spinTo(y);fb(0)}
    else if(b.dataset.v==='back'){var y2=Math.round((yawUser-Math.PI)/(2*Math.PI))*2*Math.PI+Math.PI;spinTo(y2);fb(1)}
    else if(b.dataset.z){zoom=Math.max(.58,Math.min(1,zoom*(b.dataset.z==='in'?.8:1.25)));dirty=true;req()}
    else if(b.dataset.d&&G>1){cur.f=(cur.f+(+b.dataset.d)+G)%G;tgt.ff=cur.f;renderDet(cur.f);renderInfo(cur.f,true);yawUser=0;fb(0);dirty=true;req()}
  });

  /* ---------- pointer: click the featured piece to open; in the detail view drag to turn, pinch / wheel to zoom ---------- */
  var ptrs={},drag=null,ray=null,mv=null;
  cv.addEventListener('pointerdown',function(e){ptrs[e.pointerId]={x:e.clientX,y:e.clientY};
    if(cur.det>.5){cv.setPointerCapture(e.pointerId);cv.classList.add('drag');drag={x:e.clientX,y:e.clientY,t:now(),moved:0,y0:yawUser,p0:pitch,pinch:pinchD()};yawTw=null;yawVel=0}
    else drag={x:e.clientX,y:e.clientY,moved:0,rail:true}});
  cv.addEventListener('pointermove',function(e){if(!ptrs[e.pointerId])return;ptrs[e.pointerId]={x:e.clientX,y:e.clientY};if(!drag)return;
    var dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.moved=Math.max(drag.moved,Math.abs(dx)+Math.abs(dy));if(drag.rail)return;
    var n=Object.keys(ptrs).length;
    if(n>=2){var d=pinchD();if(drag.pinch&&d){zoom=Math.max(.58,Math.min(1,zoom*drag.pinch/d));drag.pinch=d}dirty=true;req();return}
    var w=stage.clientWidth;var ny=drag.y0+dx/w*Math.PI*2.2;var tn=now();yawVel=(ny-yawUser)/Math.max(8,tn-(drag.lt||drag.t))*16;drag.lt=tn;yawUser=ny;
    pitch=Math.max(-.32,Math.min(.32,drag.p0+dy/stage.clientHeight*1.2));fb(Math.cos(yawUser)<0);dirty=true;req()});
  function up(e){delete ptrs[e.pointerId];cv.classList.remove('drag');
    if(drag&&drag.moved<6&&cur.det<.5&&ready){if(hitFeatured(e))openDet()}
    if(Object.keys(ptrs).length===0)drag=null;else if(drag)drag.pinch=pinchD()}
  cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
  function pinchD(){var k=Object.keys(ptrs);if(k.length<2)return 0;var a=ptrs[k[0]],b=ptrs[k[1]];return Math.hypot(a.x-b.x,a.y-b.y)}
  cv.addEventListener('wheel',function(e){if(cur.det<.5)return;e.preventDefault();zoom=Math.max(.58,Math.min(1,zoom*(e.deltaY>0?1.08:.92)));dirty=true;req()},{passive:false});
  function hitFeatured(e){var r=cv.getBoundingClientRect();if(!ray)ray=new T.Raycaster();ray.setFromCamera({x:(e.clientX-r.left)/r.width*2-1,y:-(e.clientY-r.top)/r.height*2+1},cam);
    var f=pieces[Math.round(cur.ff)];return f&&f.op>.5&&ray.intersectObject(f.g,true).length>0}
  var hoverRaf=0,lastHoverEv=null;
  cv.addEventListener('pointermove',function(e){if(cur.det>.5||!ready||e.pointerType!=='mouse')return;lastHoverEv=e;if(!hoverRaf)hoverRaf=requestAnimationFrame(function(){hoverRaf=0;if(lastHoverEv&&cur.det<=.5&&ready)cv.style.cursor=hitFeatured(lastHoverEv)?'pointer':''})});

  /* ---------- per frame ---------- */
  var V3=null,lastT=0;
  function apply(now){
    var dtm=lastT?Math.max(1,Math.min(100,now-lastT)):16.7;lastT=now;   /* time-based smoothing: the same feel at 60 Hz, 120 Hz or on a slow device */
    var t=intro.on?(now-intro.t0)/1000:(intro.done?9:0),io=intro.done&&!intro.on?null:introState(t);
    if(io&&io.done){intro.on=false;intro.done=true;io=null}
    /* detail tween */
    if(detTw){var k=Math.min(1,(now-detTw.t0)/detTw.dur);cur.det=lerp(detTw.from,detTw.to,ease(k));if(k>=1)detTw=null}
    if(yawTw){var k2=Math.min(1,(now-yawTw.t0)/yawTw.dur);yawUser=lerp(yawTw.from,yawTw.to,ease(k2));if(k2>=1){yawTw=null;if(tgt.det===0)yawUser=0}}
    else if(cur.det>.5&&!drag&&Math.abs(yawVel)>1e-4){yawUser+=yawVel*dtm/16.7;yawVel*=Math.pow(.92,dtm/16.7);fb(Math.cos(yawUser)<0)}
    /* smooth scroll following */
    var a=RM?1:1-Math.exp(-dtm/110);cur.ff+=(tgt.ff-cur.ff)*a;cur.turn+=(tgt.turn-cur.turn)*a;if(Math.abs(tgt.ff-cur.ff)<1e-4)cur.ff=tgt.ff;
    var dt=cur.det,ff=dt>0?lerp(cur.ff,cur.f,Math.min(1,dt*1.5)):cur.ff;
    /* camera */
    if(!V3)V3={p:new T.Vector3(),t:new T.Vector3(),railP:new T.Vector3(),railT:new T.Vector3(),dP:new T.Vector3(),dTg:new T.Vector3(),tmp:new T.Vector3(),off:new T.Vector3(),up:new T.Vector3(0,1,0),axis:new T.Vector3()};
    var railP=V3.railP.copy(V.rail.pos),railT=V3.railT.copy(V.rail.tgt);
    var p=progress();railP.x+=(p-.5)*.12;   /* a slight dolly while scrolling */
    var dP=V3.dP.copy(V.det.pos),dTg=V3.dTg.copy(V.det.tgt);var zk=(1-zoom)/.42*.5;
    V3.tmp.copy(V.det.perp).multiplyScalar(dP.distanceTo(dTg)).add(V.det.c);
    dP.lerp(V3.tmp,zk);dTg.lerp(V.det.c,zk);   /* zooming in also brings the garment toward the middle of the free area */
    var off=V3.off.copy(dP).sub(dTg).multiplyScalar(zoom);var el=pitch;off.applyAxisAngle(V3.axis.crossVectors(off,V3.up).normalize(),el);dP.copy(dTg).add(off);
    var e=ease(dt);cam.position.copy(railP).lerp(dP,e);V3.t.copy(railT).lerp(dTg,e);cam.lookAt(V3.t);
    /* rod: drawn in during the intro, shortened to end at the featured hook in the detail view */
    var rodS=io?io.rod:1,full=rodLen,toHook=1.2+.03;rod.scale.z=Math.max(.001,dt>0?lerp(full,toHook,e):full*rodS);W.cap.scale.set(1,1,1/rod.scale.z);
    rod.visible=rodS>.003;post.visible=dt<.05&&rodS>.98;
    var fYawCam=faceYaw(W.near,cam.position);
    for(var j=0;j<pieces.length;j++){
      var pc=pieces[j],ps=poseFor(j,ff),pos=ps.p,yaw=ps.yaw,op=ps.op,swing=0;
      if(io){var o=io.pieces[j];
        if(j===0){var rail0=slotPos(0);pos=rail0.clone().lerp(W.near,ease(o.fwd));yaw=lerpA(railYaw(),faceYaw(W.near,V.rail.pos),ease(o.fwd));pos.y+=o.drop*.12;   /* a short drop: the hook comes down onto the rail */swing=o.swing;op=o.show}
        else{pos=pos.clone().addScaledVector(W.D,o.slide*1.1);op=Math.min(op,o.show)}}
      var isF=Math.abs(j-ff)<.5&&pc.kind==='g';
      if(isF){yaw+=cur.turn*(1-e);yaw=lerpA(yaw,fYawCam,e)+yawUser*e}
      else if(dt>0)op*=1-Math.min(1,e*1.6);
      if(pc.kind==='g'&&!pc.garment)op=0;
      pc.g.position.copy(pos);pc.g.rotation.set(0,yaw,swing,'YXZ');setOp(pc,op);
    }
  }
  var PS={prev:0,ints:[],fps:0,ms:0,cpu:0,frames:0,windows:0,lastUi:0};
  function frame(ts){
    raf=0;if(!R)return;if(window.__adsCovered&&window.__adsCovered()){dirty=true;return}var now=VCLK?vt:ts;
    var t0=performance.now();apply(now);R.render(scene,cam);var cpu=performance.now()-t0;
    if(PS.prev&&now-PS.prev<1000)PS.ints.push(now-PS.prev);    /* only continuous frames count (the counter restarts after every idle pause) */
    PS.prev=now;PS.cpu=PS.frames?PS.cpu*.9+cpu*.1:cpu;PS.frames++;
    if(PS.ints.length>=30){var sum=0;PS.ints.forEach(function(v){sum+=v});PS.ms=sum/PS.ints.length;PS.fps=1000/PS.ms;PS.ints=[];PS.windows++;
      if(!lowQ&&!HQ&&PS.ms>48){lowQ=true;R.setPixelRatio(1);layout()}}
    if(perfEl&&now-PS.lastUi>500){PS.lastUi=now;perf()}
    var moving=intro.on||detTw||yawTw||(Math.abs(tgt.ff-cur.ff)>1e-4)||Math.abs(tgt.turn-cur.turn)>1e-4||(cur.det>.5&&Math.abs(yawVel)>1e-4);
    if(!moving){PS.prev=0;lastT=0}
    if(moving||dirty||PERF){dirty=false;req()}
  }
  var visible=false;
  function req(){if(!raf&&R&&visible&&!VCLK)raf=requestAnimationFrame(frame)}
  window.addEventListener('ads:uncover',function(){dirty=true;req()});
  function perf(){var i=R.info;perfEl.textContent='3D rack · '+(PS.fps?PS.fps.toFixed(0):'–')+' fps · '+(PS.ms?PS.ms.toFixed(1):'–')+' ms between frames\nCPU per frame '+PS.cpu.toFixed(1)+' ms · '+
    'draw calls '+i.render.calls+' · triangles '+i.render.triangles+'\ntextures '+i.memory.textures+' · geometries '+i.memory.geometries+'\npixel ratio '+R.getPixelRatio()+(lowQ?' · reduced quality':'')+' · '+stage.clientWidth+'×'+stage.clientHeight}
  window.__rack={perf:PS,lowQ:function(){return lowQ},info:function(){return R?{calls:R.info.render.calls,tris:R.info.render.triangles,tex:R.info.memory.textures,geo:R.info.memory.geometries,pr:R.getPixelRatio(),lowQ:lowQ}:null},
    state:function(){return {ready:ready,introDone:intro.done,introT:intro.on?(now()-intro.t0)/1000:-1,rod:rod?+rod.scale.z.toFixed(4):0,rodLen:rodLen,lock:document.body.classList.contains('lock'),ff:cur.ff,tff:tgt.ff,det:cur.det,yaw:yawUser,zoom:zoom,G:G,pieces:pieces.map(function(p){return {kind:p.kind,op:+p.op.toFixed(3),x:+p.g.position.x.toFixed(4),y:+p.g.position.y.toFixed(4),z:+p.g.position.z.toFixed(4),yaw:+p.g.rotation.y.toFixed(4),rz:+p.g.rotation.z.toFixed(4),vis:p.g.visible}})}},
    hookOnRod:function(){/* distance from each hanger's rod-contact point to the rod axis */
      var A=W.rodStart,D=W.D,out=[];pieces.forEach(function(p){var c=p.g.position.clone().sub(A);var along=c.dot(D);var perp=c.sub(D.clone().multiplyScalar(along)).length();out.push(+perp.toFixed(5))});return out},
    step:function(ms){if(!VCLK)return false;vt+=ms;if(R)frame(vt);return true},open:openDet,close:closeDet,spinTo:function(v){var b=q('.rk-fb [data-v="'+v+'"]');if(b)b.click();else spinTo(+v)},project:function(){var v=pieces[Math.round(cur.ff)].g.position.clone().add(new T.Vector3(0,-.55,0)).project(cam),r=cv.getBoundingClientRect();return {x:r.left+(v.x+1)/2*r.width,y:r.top+(1-v.y)/2*r.height}}};

  /* ---------- boot: load the library only when the rack comes near ---------- */
  function giveUp(msg){loadEl.textContent=msg;loadEl.classList.remove('off');ready=false;return null}
  var booted=false;
  function boot(){if(booted)return;booted=true;
    if(location.protocol==='file:'){giveUp('3D needs a web server. Double-click START-WEBSITE.bat instead of opening index.html directly.');return}
    adsThree(THREE_URL).then(gltfLoaderLib).then(build).catch(function(e){giveUp('The 3D rack could not start. '+(e&&e.message?e.message:''))})}
  if(PERF){perfEl=document.createElement('p');perfEl.className='rk-perf';stage.appendChild(perfEl)}
  new IntersectionObserver(function(en){en.forEach(function(x){if(x.isIntersecting)(window.__adsIdle||setTimeout)(boot,800)})},{rootMargin:'450px 0px'}).observe(sec);
  new IntersectionObserver(function(en){visible=en[0].isIntersecting;if(visible){dirty=true;req();onScroll()}},{threshold:0}).observe(stage);
  if(RM)intro.done=true;
  arrows();progBar(0);
}



