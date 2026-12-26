import { $, esc, inr, toast, shake, reduce } from '../core/utils.js';
import { ITEMS, STORE } from '../../data/store.js';
import { sizesOf, oosOf, viewsOf, SECL, priceHTML, dotsHTML, sizeWord, sizeBtns, hasPrice } from '../shop/products.js';
import { ASKP, srcOf } from '../../data/catalog.js';
import { sizeTxt, addToCart } from '../shop/cart.js';
import { openProduct } from '../shop/productViewer.js';

/* =====================================================================================
   3D STUDIO
   Shows a real rigged avatar (assets/models/avatar.glb) wearing real 3D garments
   (assets/models/garments/<product id>.glb). Nothing is drawn if those files are missing.
   Optional assets/models/manifest.json:
     {"avatar":"assets/models/avatar.glb",
      "garments":{"sh-black":"assets/models/garments/sh-black.glb"},
      "textures":{"pt-cargo:1":"assets/models/tex/pt-cargo-black.jpg"}}
   See the project doc 3d-tryon-asset-spec for how the files must be made.
   Three.js r147 is loaded from jsDelivr only when the section comes near the screen.
   ===================================================================================== */
export function initStudio3D(){
var app=$('st-app');if(!app)return;
var stage=$('st-stage'),cv=$('st-canvas');
/* a shirt is worn OVER a T-shirt (two layers), plus a bottom and shoes: up to 4 pieces at once */
var SLOT={shirts:'outer',tshirts:'top',pants:'bottom',jeans:'bottom',shoes:'shoes'};
var SLOTS=['outer','top','bottom','shoes'],SLOTL={outer:'Shirt',top:'T-shirt',bottom:'Bottom',shoes:'Shoes'};
var TABS=['shirts','tshirts','pants','jeans','shoes'];
var CDN='https://cdn.jsdelivr.net/npm/three@0.147.0/';
var AVATAR_URL='/assets/models/avatar.glb';
/* A product's own try-on model from the admin (3d-models/<SigmaID>.glb, sent only once marked validated) comes first. */
function ownModel(id){var it=ITEMS[id],m=it&&it.model3d;return m&&m.glbUrl&&m.kind!=='display'?srcOf(m.glbUrl):''}
/* the slot a piece is worn in: what its 3D model says (garment_slot extra, learnt when it loads), else its category */
function slotOf(id){var it=ITEMS[id];return slotHint[id]||(it?SLOT[it.cat]:'top')}
function garmentUrl(id){return ownModel(id)||man&&man.garments&&man.garments[id]||('/assets/models/garments/'+id+'.glb')}

var look={outer:null,top:null,bottom:null,shoes:null},slotHint={},colOf={},sizeOf={},tab='shirts',focus=null;
var man=null,missing={},local={avatar:null,garments:{}};

/* remember the outfit between visits */
try{
  var sv=JSON.parse(localStorage.getItem('adsLook')||'null');
  if(sv){
    Object.keys(sv.slot||{}).forEach(function(id){if(SLOTS.indexOf(sv.slot[id])>=0)slotHint[id]=sv.slot[id]});
    SLOTS.forEach(function(s){var id=sv.look&&sv.look[s];if(id&&ITEMS[id]&&slotOf(id)===s)look[s]=id});
    if(look.outer&&look.top)look.top=null; /* never stack Shirt + T-shirt from an older saved look */
    Object.keys(sv.col||{}).forEach(function(id){var it=ITEMS[id];if(it&&it.cols[sv.col[id]])colOf[id]=sv.col[id]});
    Object.keys(sv.size||{}).forEach(function(id){var it=ITEMS[id];if(it&&sizesOf(it).indexOf(sv.size[id])>=0&&oosOf(it).indexOf(sv.size[id])<0)sizeOf[id]=sv.size[id]});
  }
}catch(e){}
function saveLook(){try{localStorage.setItem('adsLook',JSON.stringify({look:look,col:colOf,size:sizeOf,slot:slotHint}))}catch(e){}}

/* ---------- inventory UI ---------- */
function hasModel(id){return !!local.garments[id]||!!ownModel(id)||(man&&man.garments?!!man.garments[id]:true)}
function thumb(it,ci){var v=viewsOf(it,ci)[0];return '<img class="'+(v.m==='fit'?'fit':'fill')+'" src="'+esc(v.f)+'" alt="" loading="lazy" decoding="async" draggable="false">'}
function keepFocus(fn){
  var a=document.activeElement,q=null;
  if(a&&a!==document.body&&app.contains(a)){
    var host=a.closest('#st-grid,#st-detail,#st-fit,#st-tabs'),k=['data-id','data-z','data-ci','data-act','data-tab','data-off','data-sel'].filter(function(x){return a.hasAttribute(x)})[0];
    if(host&&k){var v=a.getAttribute(k);q=['#'+host.id,(k==='data-act'&&(v==='wear'||v==='take'))?'[data-act="wear"],#'+host.id+' [data-act="take"]':'['+k+'="'+v+'"]']}
  }
  fn();
  if(q){var n=document.querySelector(q[0]+' '+q[1]);n&&n.focus({preventScroll:true})}
}
function paintTabs(){
  $('st-tabs').innerHTML=TABS.map(function(k){return '<button type="button" class="st-tab" role="tab" data-tab="'+k+'" aria-selected="'+(k===tab)+'">'+SECL[k]+'<b>'+STORE[k].length+'</b></button>'}).join('');
}
function paintGrid(){
  var g=$('st-grid'),top=g.scrollTop;
  g.innerHTML=STORE[tab].map(function(it){
    var w=look[slotOf(it.id)]===it.id,no=missing[it.id]||!hasModel(it.id);
    return '<button type="button" class="st-item'+(w?' worn':'')+(no?' no3d':'')+'" data-id="'+esc(it.id)+'" aria-pressed="'+w+'" aria-current="'+(focus===it.id)+'" title="'+esc(it.name)+'" aria-label="'+esc(it.name+(w?', worn':'')+(no?', 3D model not available yet':''))+'">'+thumb(it,colOf[it.id]||0)+'</button>';
  }).join('');
  g.scrollTop=top;
}
function paintDetail(){
  var el=$('st-detail'),it=focus&&ITEMS[focus];
  if(!it){el.innerHTML='<p class="st-lbl"><span>Choose a piece from the inventory</span></p>';return}
  var ci=colOf[it.id]||0,sz=sizeOf[it.id]||'',w=look[slotOf(it.id)]===it.id;
  el.innerHTML=
    '<div class="st-dname"><h4>'+esc(it.name)+'</h4><span>'+esc(it.code)+'</span></div>'+
    '<div class="st-pr"><div class="st-price">'+priceHTML(it)+'</div><button type="button" class="st-link" data-act="full">Full details</button></div>'+
    '<div class="st-lbl">Colour <span>'+esc(it.cols[ci].n)+'</span></div>'+
    (it.cols.length>1?'<div class="st-dots">'+dotsHTML(it,ci,'st-dot')+'</div>':'')+
    '<div class="st-lbl">'+sizeWord(it)+' <span>'+(sz?sizeTxt(it,sz):'Select')+'</span></div>'+
    '<div class="st-szs" id="st-szs">'+sizeBtns(it,'st-sz',sz)+'</div>'+
    '<button type="button" class="btn brand" data-act="add">Add to cart</button>';
}
function paintFit(){
  var rows=SLOTS.map(function(s){
    var id=look[s],it=id&&ITEMS[id];
    if(!it)return '<div class="st-row empty"><div class="th">'+SLOTL[s]+'</div><div class="tx"><b>No '+SLOTL[s].toLowerCase()+' yet</b><span>Pick one from the inventory</span></div><div></div></div>';
    var ci=colOf[id]||0,sz=sizeOf[id]||'';
    var opts='<option value="">'+(it.cat==='shoes'?'UK':sizeWord(it)==='Waist (inches)'?'Waist':'Size')+'</option>'+sizesOf(it).map(function(z){return '<option value="'+esc(z)+'"'+(z===sz?' selected':'')+(oosOf(it).indexOf(z)>=0?' disabled':'')+'>'+esc(z)+'</option>'}).join('');
    return '<div class="st-row" data-slot="'+s+'"><div class="th">'+thumb(it,ci)+'</div>'+
      '<button type="button" class="tx go" data-id="'+esc(id)+'"><b>'+esc(it.name)+'</b><span>'+esc([it.cols[ci].n,hasPrice(it)?inr(it.price):ASKP].filter(Boolean).join(' · '))+'</span></button>'+
      '<div class="rt"><select data-sel="'+esc(id)+'" aria-label="'+esc(sizeWord(it)+' for '+it.name)+'">'+opts+'</select><button type="button" class="x" data-off="'+s+'" aria-label="Take off '+esc(it.name)+'">&times;</button></div></div>';
  }).join('');
  var n=SLOTS.filter(function(s){return look[s]}).length,tot=SLOTS.reduce(function(t,s){return t+(look[s]&&hasPrice(ITEMS[look[s]])?ITEMS[look[s]].price:0)},0),unpriced=SLOTS.some(function(s){return look[s]&&!hasPrice(ITEMS[look[s]])});
  $('st-fit').innerHTML='<div class="st-lbl"><span>Your outfit</span>'+(n?n+(n>1?' pieces':' piece'):'Nothing selected')+'</div>'+rows+
    '<div class="st-foot"><div class="st-tot">Total<span>'+(unpriced?ASKP:inr(tot))+'</span></div>'+
    '<button type="button" class="btn brand" data-act="addall"'+(n?'':' disabled')+'>Add outfit to cart</button></div>';
}
function paintAll(){keepFocus(function(){paintTabs();paintGrid();paintDetail();paintFit()})}
function repaint(){keepFocus(function(){paintGrid();paintDetail();paintFit()})}

/* ---------- actions ---------- */
/* Only one upper-body garment (Shirt OR T-shirt) may be worn at a time so meshes never overlap. */
function setLook(slot,id){
  look[slot]=id;
  if(id){
    if(slot==='outer')look.top=null;
    else if(slot==='top')look.outer=null;
  }
  saveLook();
}
function wearToggle(id){
  var it=ITEMS[id],s=slotOf(id);focus=id;tab=it.cat;
  if(look[s]===id){setLook(s,null)}
  else if(!hasModel(id)){toast('The 3D model for '+it.name+' is not in the studio yet')}
  else{setLook(s,id)}
  paintAll();E.sync();if(look[s]===id)E.focusSlot(s);
}
function takeOff(s){setLook(s,null);repaint();E.sync()}
function addOne(id){
  var it=ITEMS[id],sz=sizeOf[id];
  if(!sz){toast('Please select a '+(it.cat==='shoes'?'shoe size':(it.cat==='pants'||it.cat==='jeans')?'waist size':'size'));shake($('st-szs'));var b=$('st-szs');b&&b.classList.add('need');return}
  if(addToCart(it,colOf[id]||0,sz,1))toast(it.name+' added to your bag');
}
function addAll(){
  var ids=SLOTS.map(function(s){return look[s]}).filter(Boolean);
  if(!ids.length){toast('Pick something to wear first');return}
  var lack=ids.filter(function(id){return !sizeOf[id]});
  if(lack.length){
    repaint();
    lack.forEach(function(id){var r=app.querySelector('.st-row [data-sel="'+id+'"]');if(r){r.closest('.st-row').classList.add('need');shake(r)}});
    toast('Choose a size for '+ITEMS[lack[0]].name+(lack.length>1?' and '+(lack.length-1)+' more':''));return;
  }
  ids=ids.filter(function(id){return addToCart(ITEMS[id],colOf[id]||0,sizeOf[id],1)});
  if(ids.length)toast(ids.length>1?'Outfit added to your bag':ITEMS[ids[0]].name+' added to your bag');
}

app.addEventListener('click',function(e){
  var t=e.target.closest('button');if(!t||!app.contains(t))return;
  if(t.dataset.tab){tab=t.dataset.tab;keepFocus(function(){app.querySelectorAll('.st-tab').forEach(function(b){b.setAttribute('aria-selected',String(b===t))});paintGrid()});E.focusSlot(SLOT[tab]);return}
  if(t.classList.contains('st-item')){wearToggle(t.dataset.id);return}
  if(t.classList.contains('go')){focus=t.dataset.id;tab=ITEMS[focus].cat;paintAll();E.focusSlot(SLOT[tab]);return}
  if(t.dataset.off){takeOff(t.dataset.off);return}
  if(t.classList.contains('st-dot')&&focus){colOf[focus]=+t.dataset.ci;saveLook();repaint();E.look3d();return}
  if(t.classList.contains('st-sz')&&focus){sizeOf[focus]=t.dataset.z;saveLook();repaint();E.look3d();return}
  var a=t.dataset.act;
  if(a==='add'&&focus)addOne(focus);
  else if(a==='wear'&&focus)wearToggle(focus);
  else if(a==='take'&&focus)takeOff(slotOf(focus));
  else if(a==='full'&&focus)openProduct(ITEMS[focus],colOf[focus]||0,false,sizeOf[focus]);
  else if(a==='addall')addAll();
  else if(t.id==='st-clear'){SLOTS.forEach(function(s){look[s]=null});focus=null;saveLook();repaint();E.sync()}
  else if(t.dataset.view!==undefined)E.view(+t.dataset.view);
  else if(t.id==='st-spin')E.spin(!E.spinning);
  else if(t.id==='st-zin')E.zoom(.78);
  else if(t.id==='st-zout')E.zoom(1.28);
  else if(t.id==='st-reset')E.home();
  else if(t.id==='st-pick-av')$('st-file-av').click();
  else if(t.id==='st-pick-gm')$('st-file-gm').click();
  else if(t.id==='st-retry'){boot(true)}
});
app.addEventListener('change',function(e){
  var s=e.target.closest('select[data-sel]');
  if(s){var id=s.dataset.sel;if(s.value)sizeOf[id]=s.value;else delete sizeOf[id];s.closest('.st-row').classList.remove('need');saveLook();keepFocus(function(){paintDetail()});E.look3d();return}
  if(e.target.id==='st-file-av'&&e.target.files[0]){local.avatar=e.target.files[0];e.target.value='';$('st-badge').hidden=false;$('st-pick-gm').hidden=false;boot(true)}
  if(e.target.id==='st-file-gm'&&e.target.files.length){
    var n=0;Array.prototype.forEach.call(e.target.files,function(f){
      var id=f.name.replace(/\.glb$/i,'').toLowerCase();
      if(ITEMS[id]){local.garments[id]=f;missing[id]=false;delete E.cache[id];n++;
        SLOTS.forEach(function(s){if(E.worn[s]&&E.worn[s].id===id){removeGarment(E.worn[s]);E.worn[s]=null}})}
    });
    e.target.value='';toast(n?n+' garment file'+(n>1?'s':'')+' added for preview. Name files like sh-black.glb.':'No match. Name each file after its product id, for example sh-black.glb');
    repaint();E.sync();
  }
});

/* ---------- 3D engine ---------- */
var E={started:false,ready:false,vis:false,raf:0,cache:{},worn:{},tw:null,spinning:false,rig:null,bones:{},avMeshes:[],footCoverMaterials:[],A:1.75,T:null};
window.adsStudio=E;

function setState(s){app.dataset.state=s}
function progress(p,txt){$('st-bar').style.setProperty('--pg',Math.round(Math.max(.06,Math.min(1,p))*100)+'%');if(txt)$('st-loadtx').textContent=txt}
function webglOK(){try{var c=document.createElement('canvas');return !!(window.WebGLRenderingContext&&(c.getContext('webgl2')||c.getContext('webgl')))}catch(e){return false}}
/* One shared copy of three.js r147 for the shoe-store walk and the 3D Studio: whichever needs it first loads it, the other reuses it (no second copy). A failed load is forgotten so a retry starts fresh. */
function adsThree(src){
  if(window.THREE&&window.THREE.REVISION==='147')return Promise.resolve(window.THREE);
  if(!window.__adsThree)window.__adsThree=new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.onload=function(){window.THREE?res(window.THREE):rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};s.onerror=function(){rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};document.head.appendChild(s)})
    .catch(function(e){window.__adsThree=null;throw e});
  return window.__adsThree;
}
function loadJS(src,ordered){return new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.async=!ordered;s.onload=res;s.onerror=function(){rej(new Error('Could not load the 3D library from '+src.split('/')[2]))};document.head.appendChild(s)})}
function fetchBuf(src,onp){
  if(typeof src!=='string')return src.arrayBuffer();
  return fetch(src).then(function(r){
    if(!r.ok){var e=new Error('HTTP '+r.status);e.http=r.status;throw e}
    var total=+r.headers.get('Content-Length')||0;
    if(!onp||!total||!r.body||!r.body.getReader)return r.arrayBuffer();
    var rd=r.body.getReader(),got=0,parts=[];
    return (function pump(){return rd.read().then(function(x){
      if(x.done){var out=new Uint8Array(got),o=0;parts.forEach(function(p){out.set(p,o);o+=p.length});return out.buffer}
      parts.push(x.value);got+=x.value.length;onp(got/total);return pump();
    })})();
  });
}
function parseGLB(buf){return new Promise(function(res,rej){E.loader.parse(buf,'',res,function(e){rej(e instanceof Error?e:new Error((e&&e.message)||'The file is not a valid .glb'))})})}

function boot(force){
  if(E.started&&!force)return;
  E.started=true;setState('loading');progress(.06,'Starting the 3D view');
  if(!webglOK()){setState('nogl');return}
  var manP=man!==null?Promise.resolve(man):fetch('/assets/models/manifest.json').then(function(r){return r.ok?r.json():{}}).catch(function(){return {}}).then(function(m){man=m||{};return man});
  var libP=E.inited?Promise.resolve():(function(){
    var needThree=!(window.THREE&&window.THREE.REVISION==='147');
    var tP=needThree?adsThree(CDN+'build/three.min.js'):Promise.resolve(window.THREE);
    var gltfP=window.THREE&&THREE.GLTFLoader?Promise.resolve():(window.__adsGLTF||(window.__adsGLTF=loadJS(CDN+'examples/js/loaders/GLTFLoader.js',needThree)));
    var ocP=window.THREE&&THREE.OrbitControls?Promise.resolve():(window.__adsOC||(window.__adsOC=loadJS(CDN+'examples/js/controls/OrbitControls.js',needThree)));
    return Promise.all([tP,gltfP,ocP]).then(function(){progress(.25,'Loading 3D tools');initScene()});
  })();
  Promise.all([libP,manP])
   .then(function(){var s=avatarSrc(),d=(man&&man.avatar)||AVATAR_URL;return loadAvatar(s).catch(function(err){if(s!==d&&!local.avatar)return loadAvatar(d);throw err})})
   .catch(function(err){
     if(err&&err.http===404&&!local.avatar){setState('noavatar');return}
     console.error('[studio]',err);$('st-errtx').textContent=(err&&err.message)||'Unknown error';setState('error');
   });
}

function initScene(){
  var T=E.T=window.THREE;
  var r=E.r=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true,powerPreference:'high-performance'});
  var coarse=window.matchMedia&&window.matchMedia('(pointer:coarse)').matches;
  r.setPixelRatio(Math.min(window.devicePixelRatio||1,coarse?1.5:2));
  r.setClearColor(0x000000,0);
  r.outputEncoding=T.sRGBEncoding;r.toneMapping=T.ACESFilmicToneMapping;r.toneMappingExposure=.95;
  r.shadowMap.enabled=true;r.shadowMap.type=T.PCFSoftShadowMap;
  var sc=E.scene=new T.Scene();
  sc.environment=makeEnv(T,r);
  sc.add(new T.HemisphereLight(0xffffff,0x8a8780,.3));
  var key=new T.DirectionalLight(0xfff1e2,1.15);key.position.set(1.8,3.6,3.2);key.castShadow=true;
  key.shadow.mapSize.set(1024,1024);key.shadow.bias=-.0005;key.shadow.radius=5;
  var sh=key.shadow.camera;sh.left=-1.5;sh.right=1.5;sh.top=2.5;sh.bottom=-.5;sh.near=.5;sh.far=10;
  key.target.position.set(0,.9,0);sc.add(key,key.target);
  var rim=new T.DirectionalLight(0xdde6ff,.55);rim.position.set(-2.4,2.6,-3);sc.add(rim);
  var floor=new T.Mesh(new T.PlaneGeometry(8,8),new T.ShadowMaterial({opacity:.2}));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;sc.add(floor);
  var blob=new T.Mesh(new T.PlaneGeometry(1.5,1.5),new T.MeshBasicMaterial({map:blobTex(T),transparent:true,depthWrite:false}));blob.rotation.x=-Math.PI/2;blob.position.y=.003;sc.add(blob);
  E.rig=new T.Group();sc.add(E.rig);
  var cam=E.cam=new T.PerspectiveCamera(28,1,.1,60);cam.position.set(0,1.1,5);
  /* wheel zooms only with Ctrl/Cmd so the page can still scroll over the model */
  cv.addEventListener('wheel',function(e){if(!(e.ctrlKey||e.metaKey)){e.stopImmediatePropagation();var L=window.__adsScroll&&__adsScroll.lenis;if(L&&!L.isStopped&&!e.deltaX){e.preventDefault();L.scrollTo(L.targetScroll+e.deltaY*(e.deltaMode===1?16.67:e.deltaMode===2?innerHeight:1),{programmatic:false});__adsScroll.kick()}}},{capture:true,passive:false});
  var ctl=E.ctl=new T.OrbitControls(cam,cv);
  ctl.enablePan=false;ctl.enableDamping=true;ctl.dampingFactor=.09;ctl.rotateSpeed=.7;ctl.zoomSpeed=.7;
  ctl.minPolarAngle=Math.PI*.22;ctl.maxPolarAngle=Math.PI*.54;
  if(window.matchMedia&&window.matchMedia('(pointer:coarse)').matches)cv.style.touchAction='pan-y';   /* phones: swipe sideways to turn, up and down still scrolls the page */
  ctl.addEventListener('start',function(){E.tw=null;E.userMoved=true;if(E.spinning)E.spin(false)});
  ctl.addEventListener('change',syncViewBtns);
  ctl.addEventListener('start',function(){E.drag=true});ctl.addEventListener('end',function(){E.drag=false;E.act=performance.now()});
  E.loader=new T.GLTFLoader();E.clock=new T.Clock();E.maxAniso=r.capabilities.getMaxAnisotropy?r.capabilities.getMaxAnisotropy():4;
  if(window.ResizeObserver)new ResizeObserver(resize).observe(stage);else window.addEventListener('resize',resize);
  resize();
  new IntersectionObserver(function(en){E.vis=en[0].isIntersecting;wake()},{threshold:0}).observe(stage);
  document.addEventListener('visibilitychange',wake);
  E.inited=true;
  cv.addEventListener('webglcontextlost',function(e){e.preventDefault();E.ready=false;$('st-errtx').textContent='The graphics context was lost. Press Try again.';setState('error')});
}
function makeEnv(T,r){
  var s=new T.Scene();
  s.add(new T.Mesh(new T.SphereGeometry(10,32,16),new T.ShaderMaterial({side:T.BackSide,
    vertexShader:'varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec3 p;void main(){float h=normalize(p).y*.5+.5;gl_FragColor=vec4(mix(vec3(.30,.29,.28),vec3(.86,.86,.88),h),1.);}'})));
  function box(w,h,x,y,z,i){var b=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:new T.Color(i,i,i),side:T.DoubleSide}));b.position.set(x,y,z);b.lookAt(0,1,0);s.add(b)}
  box(4,3,4,5,5,7);box(3,4,-5,3,-3,3.5);box(6,2,0,8,0,4);
  var pm=new T.PMREMGenerator(r),rt=pm.fromScene(s,.03);pm.dispose();return rt.texture;
}
function blobTex(T){
  var c=document.createElement('canvas');c.width=c.height=128;var x=c.getContext('2d'),g=x.createRadialGradient(64,64,4,64,64,62);
  g.addColorStop(0,'rgba(0,0,0,.5)');g.addColorStop(.55,'rgba(0,0,0,.18)');g.addColorStop(1,'rgba(0,0,0,0)');x.fillStyle=g;x.fillRect(0,0,128,128);
  return new T.CanvasTexture(c);
}
function resize(){
  if(!E.r)return;var w=stage.clientWidth,h=stage.clientHeight;if(!w||!h)return;
  E.r.setSize(w,h,false);E.cam.aspect=w/h;E.cam.updateProjectionMatrix();
  if(E.ready){limits();if(!E.userMoved&&!E.tw)E.fly({dur:1,d:fitD()})}
  wake();
}

/* ---------- avatar ---------- */
/* Size of the avatar as it is DRAWN. A skinned mesh is drawn without its own node transform (the glTF loader binds it with an
   identity matrix), but Box3.setFromObject applies that transform to the raw vertices. For a file whose armature is scaled 0.01
   (common in FBX or Mixamo conversions) that reads 100x too small and the avatar was then enlarged 100x. So skinned meshes are
   measured from their skinned vertices, the same maths the GPU uses. Any failure falls back to the plain box. */
function measure(T,root){
  var box=null;
  try{
    root.updateMatrixWorld(true);
    var b=new T.Box3(),v=new T.Vector3(),a=new T.Vector3(),t=new T.Vector3(),m=new T.Matrix4(),n=0;
    root.traverse(function(o){
      var g=o.geometry,p=g&&g.attributes&&g.attributes.position;
      if(!o.isMesh||!p)return;
      var si=g.attributes.skinIndex,sw=g.attributes.skinWeight;
      if(o.isSkinnedMesh&&o.skeleton&&si&&sw){
        o.skeleton.update();
        var bm=o.skeleton.boneMatrices,step=Math.max(1,Math.floor(p.count/30000));
        for(var i=0;i<p.count;i+=step){
          var id=[si.getX(i),si.getY(i),si.getZ(i),si.getW(i)],wt=[sw.getX(i),sw.getY(i),sw.getZ(i),sw.getW(i)],sum=wt[0]+wt[1]+wt[2]+wt[3];
          if(!(sum>0))continue;
          v.fromBufferAttribute(p,i).applyMatrix4(o.bindMatrix);a.set(0,0,0);
          for(var k=0;k<4;k++){if(wt[k]>0){m.fromArray(bm,id[k]*16);a.add(t.copy(v).applyMatrix4(m).multiplyScalar(wt[k]/sum))}}
          b.expandByPoint(a.applyMatrix4(o.bindMatrixInverse).applyMatrix4(o.matrixWorld));n++;
        }
      }else{
        if(!g.boundingBox)g.computeBoundingBox();
        b.union(g.boundingBox.clone().applyMatrix4(o.matrixWorld));n++;
      }
    });
    if(n&&isFinite(b.min.y)&&isFinite(b.max.y)&&b.max.y>b.min.y)box=b;
  }catch(e){console.warn('[studio] measure',e)}
  return box||new T.Box3().setFromObject(root);
}
/* camera distance that shows the whole body, arms included, at the current stage shape */
function fitD(){return distFor(E.A*1.14,Math.max((E.W||0)*1.04,E.A*.5))}
function limits(){E.ctl.minDistance=Math.max(.55,distFor(E.A*.22,E.A*.3));E.ctl.maxDistance=fitD()*1.7}
function avatarSrc(){
  if(local.avatar)return local.avatar;
  var phone=false;try{phone=matchMedia('(pointer:coarse)').matches&&Math.min(screen.width,screen.height)<=820}catch(e){}
  return (phone&&man&&man.avatarMobile)||(man&&man.avatar)||AVATAR_URL;
}
function loadAvatar(src){
  setState('loading');progress(.35,'Loading the avatar');
  return fetchBuf(src,function(p){progress(.35+p*.5)}).then(function(b){progress(.88,'Preparing the avatar');return parseGLB(b)}).then(setupAvatar);
}
function setupAvatar(g){
  var T=E.T,root=g.scene;
  if(E.avatar){E.cache={};SLOTS.forEach(function(s){if(E.worn[s]){removeGarment(E.worn[s]);E.worn[s]=null}});E.rig.remove(E.avatar)}
  E.avatar=root;E.bones={};E.avMeshes=[];E.fitGrid=null;E.footCoverMaterials=[];
  root.traverse(function(o){
    if(o.isBone)E.bones[o.name]=o;
    if(o.isMesh){
      E.avMeshes.push(o);o._v0=o.visible;o.castShadow=true;o.frustumCulled=false;
      [].concat(o.material).forEach(function(m){['map','normalMap','roughnessMap','metalnessMap','aoMap'].forEach(function(k){if(m[k])m[k].anisotropy=Math.min(8,E.maxAniso)})});
    }
  });
  E.rig.add(root);
  E.rig.scale.setScalar(1);E.rig.position.set(0,0,0);E.rig.updateMatrixWorld(true);   /* measure at unit scale */
  var box=measure(T,root),size=new T.Vector3(),mid=new T.Vector3();box.getSize(size);box.getCenter(mid);
  var H=size.y>.01?size.y:1.75,s=(H<.5||H>4)?1.75/H:1;   /* fix files exported in cm or other units */
  /* feet on the floor, body centred; the model itself is never stretched (s stays 1 for a normal 1.7 m avatar) */
  E.rig.scale.setScalar(s);E.rig.position.set(-mid.x*s,-box.min.y*s,-mid.z*s);E.rig.updateMatrixWorld(true);
  E.A=H*s;E.W=size.x*s;
  E.footCoverMaterials=prepareFootMask();
  if(E.mixer){E.mixer.stopAllAction();E.mixer=null}
  /* play an idle-like clip; never a walk or run clip (a file with only those gets the small procedural breathing instead) */
  var clips=g.animations||[],moving=/walk|run|jog|sprint|jump|dance|attack|fall|swim|climb|kick|punch|crouch|roll|turn/i,
      clip=clips.filter(function(a){return /idle|stand|breath/i.test(a.name)})[0]||clips.filter(function(a){return !moving.test(a.name)})[0]||null;
  if(clip){E.mixer=new T.AnimationMixer(root);E.mixer.clipAction(clip).play();E.idle=null}else E.idle=makeIdle();
  limits();
  E.ready=true;E.userMoved=false;var p0=E.preset();E.fly({dur:1,po:1.5,az:0,ty:p0.ty,d:p0.d});
  setState('ready');E.sync();resize();wake();
}
function makeIdle(){
  var names=Object.keys(E.bones);if(!names.length)return null;
  E.avatar.updateMatrixWorld(true);
  function high(re,skip){var best=null,y=-1e9,v=new E.T.Vector3();names.forEach(function(n){if(!re.test(n)||(skip&&skip.test(n)))return;E.bones[n].getWorldPosition(v);if(v.y>y){y=v.y;best=E.bones[n]}});return best}
  var chest=high(/spine|chest/i),head=E.bones.Head||high(/head/i,/end|top|nub|front/i);
  return {chest:chest,head:head,c0:chest&&chest.rotation.x,h0:head&&head.rotation.x,s0:chest&&chest.scale.x};
}
function tickIdle(t){
  var d=E.idle;if(!d||reduce)return;
  var b=Math.sin(t*1.55);
  if(d.chest){d.chest.rotation.x=d.c0+b*.012;d.chest.scale.setScalar(d.s0*(1+b*.006))}
  if(d.head)d.head.rotation.x=d.h0-b*.006+Math.sin(t*.7)*.004;
}

/* ---------- garments ---------- */
function getGarment(id){
  if(E.cache[id])return E.cache[id];
  var p=fetchBuf(local.garments[id]||garmentUrl(id)).then(parseGLB).then(function(g){return prep(id,g)});
  E.cache[id]=p;p.catch(function(){delete E.cache[id]});return p;
}
function prep(id,g){
  var T=E.T,meshes=[],hide=[],mats=[],bad=[],gslot='';
  g.scene.updateMatrixWorld(true);
  g.scene.traverse(function(o){
    if(o.userData&&o.userData.garment_slot&&!gslot)gslot=String(o.userData.garment_slot).toLowerCase();
    if(o.userData&&o.userData.hide)String(o.userData.hide).split(/[\s,;]+/).forEach(function(z){if(z)hide.push(z.toLowerCase())});
    if(o.isMesh)meshes.push(o);
  });
  if(!meshes.length)throw new Error('The garment file has no mesh');
  if(slotOf(id)==='shoes'&&meshes.every(function(m){return !m.isSkinnedMesh}))return prepUnriggedShoes(id,g,meshes,hide,gslot);
  meshes.forEach(function(m){if(m.isSkinnedMesh)m.skeleton.bones.forEach(function(b){if(!E.bones[b.name]&&bad.indexOf(b.name)<0)bad.push(b.name)})});
  if(bad.length)throw new Error('Not fitted to this avatar. Missing bones: '+bad.slice(0,4).join(', ')+(bad.length>4?'...':''));
  meshes.forEach(function(m){
    if(m.isSkinnedMesh){
      var sk=new T.Skeleton(m.skeleton.bones.map(function(b){return E.bones[b.name]}),m.skeleton.boneInverses);
      m.bind(sk,m.bindMatrix);
    }
    fitToBody(m,g.scene,slotOf(id)==='outer'?.022:0);   /* a shirt sits a little further out, over a T-shirt */   /* before it leaves its file scene: reads fit/clearance extras up the node chain */
    m.updateWorldMatrix(true,false);
    var w=m.matrixWorld.clone();if(m.parent)m.parent.remove(m);
    w.decompose(m.position,m.quaternion,m.scale);m.updateMatrix();
    m.castShadow=true;m.frustumCulled=false;
    [].concat(m.material).forEach(function(x){if(mats.indexOf(x)<0){mats.push(x);x.userData=x.userData||{};x.userData._map0=x.map||null;['map','normalMap','roughnessMap'].forEach(function(k){if(x[k])x[k].anisotropy=Math.min(8,E.maxAniso)})}});
  });
  return {id:id,meshes:meshes,hide:hide,mats:mats,tex:null,slot:gslot};
}
var activeFades=[];
var swapSeq={};
var stageEl=app.querySelector('.st-stage');
var swapFxEl=null;
function ensureSwapFx(){
  if(swapFxEl||!stageEl)return swapFxEl;
  swapFxEl=document.createElement('div');
  swapFxEl.className='st-swap-fx';
  swapFxEl.setAttribute('aria-hidden','true');
  stageEl.appendChild(swapFxEl);
  return swapFxEl;
}
function triggerSwapFx(){
  if(reduce)return;
  var el=ensureSwapFx();
  if(el){
    el.classList.remove('run');
    void el.offsetWidth;
    el.classList.add('run');
  }
  E.sway={t0:performance.now(),dur:680};
  E.act=performance.now();
  wake();
}
function captureBaseMat(en){
  en.mats.forEach(function(m){
    if(!m.userData._baseMat){
      m.userData._baseMat={
        opacity:typeof m.opacity==='number'?m.opacity:1,
        transparent:Boolean(m.transparent),
        depthWrite:typeof m.depthWrite==='boolean'?m.depthWrite:true,
      };
    }
  });
}
function setGarmentAlpha(en,alpha){
  captureBaseMat(en);
  var a=Math.max(0,Math.min(1,alpha));
  en.alpha=a;
  en.mats.forEach(function(m){
    var b=m.userData._baseMat;
    var nextTr=a>=0.999?b.transparent:true;
    var nextDw=a>=0.999?b.depthWrite:(a>0.45?b.depthWrite:false);
    var changed=m.transparent!==nextTr||m.depthWrite!==nextDw;
    m.opacity=a>=0.999?b.opacity:b.opacity*a;
    m.transparent=nextTr;
    m.depthWrite=nextDw;
    if(changed)m.needsUpdate=true;
  });
}
function cancelFade(en){
  if(!en)return;
  for(var i=activeFades.length-1;i>=0;i--){
    if(activeFades[i].en===en)activeFades.splice(i,1);
  }
}
function animateGarmentFade(en,toAlpha,durMs,onDone){
  if(!en)return;
  cancelFade(en);
  if(reduce||durMs<=0){
    setGarmentAlpha(en,toAlpha);
    if(onDone)onDone();
    return;
  }
  var from=typeof en.alpha==='number'?en.alpha:(toAlpha>0.5?0:1);
  activeFades.push({en:en,from:from,to:toAlpha,t0:performance.now(),dur:durMs,onDone:onDone||null});
  E.act=performance.now();
  wake();
}
function tickFades(now){
  if(!activeFades.length)return false;
  for(var i=activeFades.length-1;i>=0;i--){
    var f=activeFades[i];
    var k=Math.min(1,(now-f.t0)/f.dur);
    var e=1-Math.pow(1-k,3);
    setGarmentAlpha(f.en,f.from+(f.to-f.from)*e);
    if(k>=1){
      activeFades.splice(i,1);
      if(f.onDone)f.onDone();
    }
  }
  E.act=now;
  return true;
}
function removeGarment(en){
  cancelFade(en);
  var objects=en.roots?en.roots.map(function(root){return root.object}):en.meshes;
  objects.forEach(function(o){if(o.parent)o.parent.remove(o)});
  setGarmentAlpha(en,1);
}
function detachGarmentSmooth(en,durMs){
  if(!en)return;
  animateGarmentFade(en,0,durMs||260,function(){
    var stillWorn=SLOTS.some(function(s){return E.worn[s]===en});
    if(!stillWorn)removeGarment(en);
  });
}
function findFootBone(side,part){
  var exact=part+'_'+side;
  if(E.bones[exact])return E.bones[exact];
  var names=Object.keys(E.bones);
  for(var i=0;i<names.length;i++){
    var n=names[i].toLowerCase(),isSide=side==='l'?(/left/.test(n)||/(^|[_\-.])l$/.test(n)):(/right/.test(n)||/(^|[_\-.])r$/.test(n));
    if(!isSide)continue;
    if(part==='foot'&&/(foot|ankle)/.test(n))return E.bones[names[i]];
    if(part==='ball'&&/(ball|toe)/.test(n))return E.bones[names[i]];
  }
  return null;
}
function oneDimensionalSplit(values){
  if(values.length<20)return null;
  var low=Math.min.apply(null,values),high=Math.max.apply(null,values),mid=(low+high)*.5;
  for(var pass=0;pass<12;pass++){
    var sumA=0,sumB=0,countA=0,countB=0;
    for(var i=0;i<values.length;i++){if(values[i]<mid){sumA+=values[i];countA++}else{sumB+=values[i];countB++}}
    if(!countA||!countB)return null;
    var next=(sumA/countA+sumB/countB)*.5;
    if(Math.abs(next-mid)<1e-7)break;
    mid=next;
  }
  var meanA=0,meanB=0,countA=0,countB=0;
  for(var i=0;i<values.length;i++){if(values[i]<mid){meanA+=values[i];countA++}else{meanB+=values[i];countB++}}
  if(!countA||!countB)return null;
  meanA/=countA;meanB/=countB;
  var variance=0;
  for(var i=0;i<values.length;i++){var d=values[i]<(meanA+meanB)*.5?values[i]-meanA:values[i]-meanB;variance+=d*d}
  variance/=values.length;
  return {axis:0,threshold:(meanA+meanB)*.5,score:(meanB-meanA)/Math.sqrt(Math.max(variance,1e-12)),balance:Math.min(countA,countB)/values.length};
}
function componentSides(geo,coords,axis,threshold){
  var idx=geo.index;if(!idx)return null;
  var count=geo.attributes.position.count,parent=new Uint32Array(count),rank=new Uint8Array(count),used=new Uint8Array(count);
  for(var i=0;i<count;i++)parent[i]=i;
  function root(i){while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}return i}
  function join(a,b){var ra=root(a),rb=root(b);if(ra===rb)return;if(rank[ra]<rank[rb])parent[ra]=rb;else{parent[rb]=ra;if(rank[ra]===rank[rb])rank[ra]++}}
  for(var i=0;i+2<idx.count;i+=3){
    var a=idx.getX(i),b=idx.getX(i+1),c=idx.getX(i+2);
    used[a]=used[b]=used[c]=1;join(a,b);join(a,c);
  }
  var sums=new Float64Array(count),vertices=new Uint32Array(count);
  for(var i=0;i<count;i++)if(used[i]){var r=root(i);sums[r]+=coords[i*3+axis];vertices[r]++}
  var sides=new Uint8Array(count);
  for(var i=0;i<count;i++)if(used[i]){var r=root(i);sides[i]=sums[r]/vertices[r]<threshold?0:1}
  return sides;
}
function splitShape(meshes,worldPositions,axis,threshold,targetAspect){
  var longAxis=axis===0?2:0,parts=new Map(),bounds=[0,1].map(function(){return {min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]}});
  meshes.forEach(function(m){
    var geo=m.geometry,P=geo.attributes.position,coords=worldPositions.get(m),sides=componentSides(geo,coords,axis,threshold);
    parts.set(m,sides);
    for(var i=0;i<P.count;i++){
      var side=sides?sides[i]:(coords[i*3+axis]<threshold?0:1),b=bounds[side];
      for(var d=0;d<3;d++){var v=coords[i*3+d];b.min[d]=Math.min(b.min[d],v);b.max[d]=Math.max(b.max[d],v)}
    }
  });
  var aspectError=0;
  bounds.forEach(function(b){
    var length=b.max[longAxis]-b.min[longAxis],width=b.max[axis]-b.min[axis];
    aspectError+=Math.abs(Math.log((length/width)/targetAspect));
  });
  return {parts:parts,aspectError:aspectError/2};
}
function prepareFootFrames(){
  var T=E.T,body=E.avMeshes.filter(function(m){return m.isSkinnedMesh&&/body/i.test(m.name)})[0];
  if(!body||!body.geometry.attributes.skinIndex||!body.geometry.attributes.skinWeight)return null;
  var frames={},P=body.geometry.attributes.position,si=body.geometry.attributes.skinIndex,sw=body.geometry.attributes.skinWeight;
  body.skeleton.update();
  var bones=body.skeleton.bones,bm=body.skeleton.boneMatrices,v=new T.Vector3(),a=new T.Vector3(),t=new T.Vector3(),mat=new T.Matrix4();
  ['l','r'].forEach(function(side){
    var foot=findFootBone(side,'foot'),ball=findFootBone(side,'ball');
    if(!foot||!ball)throw new Error('The avatar must provide left/right foot and ball/toe bones for shoe try-on.');
    var footIndex=bones.indexOf(foot),ballIndex=bones.indexOf(ball);
    if(footIndex<0||ballIndex<0)throw new Error('The avatar shoe bones are not connected to its skinned body.');
    var points=[],min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(var i=0;i<P.count;i++){
      var ids=[si.getX(i),si.getY(i),si.getZ(i),si.getW(i)],weights=[sw.getX(i),sw.getY(i),sw.getZ(i),sw.getW(i)],weight=0,total=weights[0]+weights[1]+weights[2]+weights[3];
      for(var k=0;k<4;k++)if(ids[k]===footIndex||ids[k]===ballIndex)weight+=weights[k];
      if(weight<.35||!(total>0))continue;
      v.fromBufferAttribute(P,i).applyMatrix4(body.bindMatrix);a.set(0,0,0);
      for(var j=0;j<4;j++)if(weights[j]>0){mat.fromArray(bm,ids[j]*16);a.add(t.copy(v).applyMatrix4(mat).multiplyScalar(weights[j]/total))}
      a.applyMatrix4(body.bindMatrixInverse).applyMatrix4(body.matrixWorld);
      points.push(a.clone());
      for(var d=0;d<3;d++){var n=a.getComponent(d);min[d]=Math.min(min[d],n);max[d]=Math.max(max[d],n)}
    }
    if(!points.length)throw new Error('Could not measure the avatar '+(side==='l'?'left':'right')+' foot from its skin weights.');
    var forward=ball.getWorldPosition(new T.Vector3()).sub(foot.getWorldPosition(new T.Vector3()));
    var up=new T.Vector3(0,1,0);
    forward.addScaledVector(up,-forward.dot(up));
    if(forward.lengthSq()<1e-8)throw new Error('The avatar foot direction could not be measured.');
    forward.normalize();
    var lateral=forward.clone().cross(up).normalize();
    var lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    points.forEach(function(p){var v=[p.dot(forward),p.dot(up),p.dot(lateral)];for(var d=0;d<3;d++){lo[d]=Math.min(lo[d],v[d]);hi[d]=Math.max(hi[d],v[d])}});
    var length=hi[0]-lo[0],height=hi[1]-lo[1],width=hi[2]-lo[2];
    if(!(length>.03&&height>.015&&width>.015))throw new Error('The avatar '+(side==='l'?'left':'right')+' foot dimensions are invalid.');
    var targetHeight=height*1.04,center=forward.clone().multiplyScalar((lo[0]+hi[0])*.5)
      .addScaledVector(lateral,(lo[2]+hi[2])*.5)
      .addScaledVector(up,lo[1]+targetHeight*.5);
    frames[side]={foot:foot,ball:ball,points:points,forward:forward,up:up,lateral:lateral,center:center,length:length,width:width,height:height};
  });
  return frames;
}
function prepUnriggedShoes(id,g,meshes,hide,gslot){
  var T=E.T,all=new T.Box3(),samples=[[],[],[]],worldPositions=new Map();
  g.scene.updateMatrixWorld(true);
  meshes.forEach(function(m){
    var P=m.geometry.attributes.position,step=Math.max(1,Math.floor(P.count/12000)),v=new T.Vector3();
    m.updateWorldMatrix(true,false);
    for(var i=0;i<P.count;i+=step){
      v.fromBufferAttribute(P,i).applyMatrix4(m.matrixWorld);all.expandByPoint(v);
      samples[0].push(v.x);samples[2].push(v.z);
    }
    var coords=new Float32Array(P.count*3);
    for(var j=0;j<P.count;j++){v.fromBufferAttribute(P,j).applyMatrix4(m.matrixWorld);coords[j*3]=v.x;coords[j*3+1]=v.y;coords[j*3+2]=v.z}
    worldPositions.set(m,coords);
  });
  var frames=prepareFootFrames();
  if(!frames)throw new Error('The avatar body needs foot skin weights before shoes can be fitted.');
  var splitX=oneDimensionalSplit(samples[0]),splitZ=oneDimensionalSplit(samples[2]);
  if(splitX)splitX.axis=0;if(splitZ)splitZ.axis=2;
  var splits=[splitX,splitZ].filter(function(s){return s&&s.balance>=.25&&s.score>=2.2});
  if(!splits.length)throw new Error('The shoe GLB must contain a clearly separated left/right pair to fit the avatar.');
  var targetAspect=(frames.l.length/frames.l.width+frames.r.length/frames.r.width)*.5;
  splits.forEach(function(s){
    var candidate=splitShape(meshes,worldPositions,s.axis,s.threshold,targetAspect);
    s.parts=candidate.parts;s.aspectError=candidate.aspectError;
  });
  splits.sort(function(a,b){return a.aspectError-b.aspectError||b.score-a.score});
  var pairAxis=splits[0].axis===0?0:2,threshold=splits[0].threshold,longAxis=pairAxis===0?2:0;
  var partitions=splits[0].parts;
  var bounds=[0,1].map(function(){return {min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity],count:0,top:new Array(16).fill(-Infinity)}});
  meshes.forEach(function(m){
    var geo=m.geometry,P=geo.attributes.position,idx=geo.index,indices=idx&&idx.array,total=idx?idx.count:P.count;
    var groups=geo.groups.length?geo.groups:[{start:0,count:total,materialIndex:0}],coords=worldPositions.get(m),component=partitions.get(m),globalMin=all.min.getComponent(longAxis),globalRange=all.max.getComponent(longAxis)-globalMin;
    groups.forEach(function(group){
      var end=Math.min(total,group.start+group.count);
      for(var i=group.start;i+2<end;i+=3){
        var ia=indices?indices[i]:i,ib=indices?indices[i+1]:i+1,ic=indices?indices[i+2]:i+2;
        var split=(coords[ia*3+pairAxis]+coords[ib*3+pairAxis]+coords[ic*3+pairAxis])/3,side=component?component[ia]:(split<threshold?0:1),b=bounds[side];
        b.count+=3;
        [ia,ib,ic].forEach(function(vertex){
          var x=coords[vertex*3],y=coords[vertex*3+1],z=coords[vertex*3+2],p=[x,y,z];
          for(var d=0;d<3;d++){b.min[d]=Math.min(b.min[d],p[d]);b.max[d]=Math.max(b.max[d],p[d])}
          var value=p[longAxis],bin=Math.max(0,Math.min(15,Math.floor((value-globalMin)/Math.max(globalRange,1e-8)*16)));
          b.top[bin]=Math.max(b.top[bin],y);
        });
      }
    });
  });
  if(bounds.some(function(b){return b.count===0}))throw new Error('The shoe GLB did not contain geometry for both shoes.');
  var heelStart=0,heelEnd=0,profileCount=0;
  bounds.forEach(function(b){
    var start=[],end=[];
    for(var i=1;i<5;i++)if(isFinite(b.top[i]))start.push(b.top[i]);
    for(var j=11;j<15;j++)if(isFinite(b.top[j]))end.push(b.top[j]);
    if(start.length&&end.length){heelStart+=start.reduce(function(a,v){return a+v},0)/start.length;heelEnd+=end.reduce(function(a,v){return a+v},0)/end.length;profileCount++}
  });
  var toeSign=profileCount&&heelEnd/profileCount>heelStart/profileCount+.004?-1:1;
  var frameMid=frames.l.center.clone().add(frames.r.center).multiplyScalar(.5);
  var meanPair=(all.min.getComponent(pairAxis)+all.max.getComponent(pairAxis))*.5;
  var roots=[],outMeshes=[],mats=[];
  ['l','r'].forEach(function(sourceSide){
    var side=sourceSide==='l'?0:1,b=bounds[side],sourceCenter=new T.Vector3((b.min[0]+b.max[0])*.5,(b.min[1]+b.max[1])*.5,(b.min[2]+b.max[2])*.5);
    var sourceLong=b.max[longAxis]-b.min[longAxis],sourceHeight=b.max[1]-b.min[1],sourceWidth=b.max[pairAxis]-b.min[pairAxis];
    if(!(sourceLong>.03&&sourceHeight>.01&&sourceWidth>.01))throw new Error('Could not measure one shoe in the product GLB (length '+sourceLong.toFixed(3)+' m, height '+sourceHeight.toFixed(3)+' m, width '+sourceWidth.toFixed(3)+' m).');
    var groupSide=sourceCenter.getComponent(pairAxis)-meanPair;
    var lateralSign=(longAxis===0?toeSign:-toeSign);
    var sourceLateral=frames.l.lateral.clone().multiplyScalar(lateralSign*groupSide);
    var target=(frames.l.center.clone().sub(frameMid).dot(sourceLateral)>frames.r.center.clone().sub(frameMid).dot(sourceLateral))?frames.l:frames.r;
    var forward=target.forward.clone().multiplyScalar(toeSign),lateral=target.forward.clone().cross(target.up).normalize().multiplyScalar(lateralSign);
    var xAxis=longAxis===0?forward:lateral,zAxis=longAxis===2?forward:lateral;
    var rotation=new T.Matrix4().makeBasis(xAxis,target.up,zAxis),scale=[1,1,1];
    scale[longAxis]=target.length*1.04/sourceLong;scale[1]=target.height*1.04/sourceHeight;scale[pairAxis]=target.width*1.08/sourceWidth;
    var targetMatrix=new T.Matrix4().makeTranslation(target.center.x,target.center.y,target.center.z)
      .multiply(rotation).multiply(new T.Matrix4().makeScale(scale[0],scale[1],scale[2]))
      .multiply(new T.Matrix4().makeTranslation(-sourceCenter.x,-sourceCenter.y,-sourceCenter.z));
    target.foot.updateWorldMatrix(true,false);
    var parentInverse=target.foot.matrixWorld.clone().invert(),shoeRoot=new T.Group();
    shoeRoot.name='AD_TryOn_'+(target===frames.l?'Left':'Right')+'_Shoe';
    shoeRoot.matrixAutoUpdate=false;shoeRoot.matrix.copy(parentInverse.multiply(targetMatrix));
    meshes.forEach(function(source){
      var geo=source.geometry,idx=geo.index,indices=idx&&idx.array,total=idx?idx.count:geo.attributes.position.count;
      var groups=geo.groups.length?geo.groups:[{start:0,count:total,materialIndex:0}],counts=groups.map(function(){return 0}),coords=worldPositions.get(source),component=partitions.get(source);
      groups.forEach(function(group,gi){var end=Math.min(total,group.start+group.count);for(var i=group.start;i+2<end;i+=3){
        var ia=indices?indices[i]:i,ib=indices?indices[i+1]:i+1,ic=indices?indices[i+2]:i+2;
        var c=(coords[ia*3+pairAxis]+coords[ib*3+pairAxis]+coords[ic*3+pairAxis])/3;
        if((component?component[ia]:(c<threshold?0:1))===side)counts[gi]+=3;
      }});
      var size=counts.reduce(function(a,v){return a+v},0);if(!size)return;
      var out=new Uint32Array(size),cursor=0,partGeo=new T.BufferGeometry();
      Object.keys(geo.attributes).forEach(function(name){partGeo.setAttribute(name,geo.attributes[name])});
      Object.keys(geo.morphAttributes||{}).forEach(function(name){partGeo.morphAttributes[name]=geo.morphAttributes[name]});
      partGeo.morphTargetsRelative=geo.morphTargetsRelative;
      groups.forEach(function(group,gi){
        var start=cursor,end=Math.min(total,group.start+group.count);
        for(var i=group.start;i+2<end;i+=3){
          var ia=indices?indices[i]:i,ib=indices?indices[i+1]:i+1,ic=indices?indices[i+2]:i+2;
          var c=(coords[ia*3+pairAxis]+coords[ib*3+pairAxis]+coords[ic*3+pairAxis])/3;
          if((component?component[ia]:(c<threshold?0:1))===side){out[cursor++]=ia;out[cursor++]=ib;out[cursor++]=ic}
        }
        if(cursor>start)partGeo.addGroup(start,cursor-start,group.materialIndex);
      });
      partGeo.setIndex(new T.BufferAttribute(out,1));
      var part=new T.Mesh(partGeo,source.material);
      part.name=source.name+'_'+(target===frames.l?'Left':'Right')+'_Shoe';
      part.matrixAutoUpdate=false;part.matrix.copy(source.matrixWorld);part.castShadow=true;part.receiveShadow=true;part.frustumCulled=false;
      shoeRoot.add(part);outMeshes.push(part);
      [].concat(part.material).forEach(function(mat){if(mats.indexOf(mat)<0){mats.push(mat);['map','normalMap','roughnessMap'].forEach(function(k){if(mat[k])mat[k].anisotropy=Math.min(8,E.maxAniso)})}});
    });
    roots.push({object:shoeRoot,bone:target.foot});
  });
  return {id:id,meshes:outMeshes,roots:roots,hide:hide,mats:mats,tex:null,slot:gslot||'shoes',footAttached:true};
}
function prepareFootMask(){
  var T=E.T,body=E.avMeshes.filter(function(m){return m.isSkinnedMesh&&/body/i.test(m.name)})[0];
  if(!body||!body.geometry.attributes.skinIndex||!body.geometry.attributes.skinWeight)return [];
  var geo=body.geometry,si=geo.attributes.skinIndex,sw=geo.attributes.skinWeight,idx=geo.index,total=idx?idx.count:geo.attributes.position.count,bones=body.skeleton.bones;
  var jointIndices={};
  ['l','r'].forEach(function(side){['foot','ball'].forEach(function(part){var bone=findFootBone(side,part);jointIndices[side+part]=bone?bones.indexOf(bone):-1})});
  if(Object.keys(jointIndices).some(function(k){return jointIndices[k]<0})){console.warn('[studio] The avatar foot mesh could not be matched to its foot bones.');return []}
  var calfIndices={l:bones.indexOf(E.bones.calf_l),r:bones.indexOf(E.bones.calf_r)},ankleLimits={},P=geo.attributes.position;
  body.skeleton.update();
  var boneMatrices=body.skeleton.boneMatrices,worldY=new Float32Array(P.count),v=new T.Vector3(),a=new T.Vector3(),t=new T.Vector3(),mat=new T.Matrix4();
  for(var p=0;p<P.count;p++){
    v.fromBufferAttribute(P,p).applyMatrix4(body.bindMatrix);a.set(0,0,0);
    var joint=[si.getX(p),si.getY(p),si.getZ(p),si.getW(p)],weight=[sw.getX(p),sw.getY(p),sw.getZ(p),sw.getW(p)],weightTotal=weight[0]+weight[1]+weight[2]+weight[3];
    if(weightTotal>0)for(var j=0;j<4;j++)if(weight[j]>0){mat.fromArray(boneMatrices,joint[j]*16);a.add(t.copy(v).applyMatrix4(mat).multiplyScalar(weight[j]/weightTotal))}
    a.applyMatrix4(body.bindMatrixInverse).applyMatrix4(body.matrixWorld);worldY[p]=a.y;
  }
  ['l','r'].forEach(function(side){var foot=findFootBone(side,'foot');if(foot)ankleLimits[side]=foot.getWorldPosition(new T.Vector3()).y+E.A*.08});
  var groups=geo.groups.length?geo.groups:[{start:0,count:total,materialIndex:0}],kept=[],covered=[];
  groups.forEach(function(group){
    var keep=[],hide=[],end=Math.min(total,group.start+group.count);
    for(var i=group.start;i+2<end;i+=3){
      var ids=[idx?idx.getX(i):i,idx?idx.getX(i+1):i+1,idx?idx.getX(i+2):i+2],scoreL=0,scoreR=0,lowerLegL=0,lowerLegR=0,centerY=0;
      ids.forEach(function(vertex){
        var ji=[si.getX(vertex),si.getY(vertex),si.getZ(vertex),si.getW(vertex)],jw=[sw.getX(vertex),sw.getY(vertex),sw.getZ(vertex),sw.getW(vertex)];
        centerY+=worldY[vertex]/3;
        for(var k=0;k<4;k++){
          if(ji[k]===jointIndices.lfoot||ji[k]===jointIndices.lball){scoreL+=jw[k]/3;lowerLegL+=jw[k]/3}
          if(ji[k]===jointIndices.rfoot||ji[k]===jointIndices.rball){scoreR+=jw[k]/3;lowerLegR+=jw[k]/3}
          if(calfIndices.l>=0&&ji[k]===calfIndices.l)lowerLegL+=jw[k]/3;
          if(calfIndices.r>=0&&ji[k]===calfIndices.r)lowerLegR+=jw[k]/3;
        }
      });
      var ankleMask=lowerLegL>=.55&&centerY<=ankleLimits.l||lowerLegR>=.55&&centerY<=ankleLimits.r;
      var dest=Math.max(scoreL,scoreR)>=.45||ankleMask?hide:keep;
      dest.push(ids[0],ids[1],ids[2]);
    }
    kept.push({indices:keep,materialIndex:group.materialIndex});
    covered.push({indices:hide,materialIndex:group.materialIndex});
  });
  var hiddenCount=covered.reduce(function(a,g){return a+g.indices.length},0);
  if(!hiddenCount){console.warn('[studio] No foot-only triangles were found for shoe masking.');return []}
  var materials=Array.isArray(body.material)?body.material.slice():[body.material],next=[],footMaterials=[];
  geo.clearGroups();next=[];
  kept.forEach(function(group){var start=next.length;next=next.concat(group.indices);if(group.indices.length)geo.addGroup(start,group.indices.length,group.materialIndex)});
  covered.forEach(function(group){var start=next.length;next=next.concat(group.indices);if(group.indices.length)geo.addGroup(start,group.indices.length,group.materialIndex+materials.length)});
  geo.setIndex(next);
  materials.forEach(function(mat){var copy=mat.clone();copy.visible=false;footMaterials.push(copy)});
  body.material=materials.concat(footMaterials);
  return footMaterials;
}
/* Auto-fit: garment vertices that would sit inside the avatar's body (or closer than a few mm to the skin) are pushed out
   along the body surface normal, then smoothed, so skin never shows through cloth. Loose parts (baggy legs, oversized tops)
   are not touched: the garment keeps its own cut. Works in bind space (same skeleton), once per garment load.
   Opt out per garment with node extras {"fit":"none"}; change the gap with {"clearance":0.012} (metres). */
function bodyGrid(){
  if(E.fitGrid!==null)return E.fitGrid;
  var T=E.T,body=null;E.avMeshes.forEach(function(m){if(!body&&m.isSkinnedMesh&&/body/i.test(m.name))body=m});
  if(!body){E.fitGrid=false;return false}
  var g=body.geometry,P=g.attributes.position,N=g.attributes.normal;if(!P||!N){E.fitGrid=false;return false}
  var C=.03,cells=new Map(),n=P.count,pos=new Float32Array(n*3),nor=new Float32Array(n*3),v=new T.Vector3(),nm=new T.Matrix3().getNormalMatrix(body.bindMatrix);
  for(var i=0;i<n;i++){
    v.fromBufferAttribute(P,i).applyMatrix4(body.bindMatrix);pos[i*3]=v.x;pos[i*3+1]=v.y;pos[i*3+2]=v.z;
    var k=Math.floor(v.x/C)+','+Math.floor(v.y/C)+','+Math.floor(v.z/C);(cells.get(k)||cells.set(k,[]).get(k)).push(i);
    v.fromBufferAttribute(N,i).applyMatrix3(nm).normalize();nor[i*3]=v.x;nor[i*3+1]=v.y;nor[i*3+2]=v.z;
  }
  return (E.fitGrid={C:C,cells:cells,pos:pos,nor:nor});
}
function fitToBody(m,scene,gap){
  var opt={};for(var o=m;o;o=o.parent){var u=o.userData||{};if(u.fit!==undefined&&opt.fit===undefined)opt.fit=u.fit;if(u.clearance!==undefined&&opt.cl===undefined)opt.cl=+u.clearance;if(o===scene)break}
  if(String(opt.fit).toLowerCase()==='none'||!m.isSkinnedMesh)return;
  var G=bodyGrid();if(!G)return;
  var T=E.T,geo=m.geometry,P=geo.attributes.position,n=P.count,CL=opt.cl>0?opt.cl:(gap||.009),R=2;
  var bp=new Float32Array(n*3),v=new T.Vector3(),inv=new T.Matrix4().copy(m.bindMatrix).invert();
  for(var i=0;i<n;i++){v.fromBufferAttribute(P,i).applyMatrix4(m.bindMatrix);bp[i*3]=v.x;bp[i*3+1]=v.y;bp[i*3+2]=v.z}
  var push=function(dl){var moved=0;
    for(var i=0;i<n;i++){
      var x=bp[i*3]+dl[i*3],y=bp[i*3+1]+dl[i*3+1],z=bp[i*3+2]+dl[i*3+2],cx=Math.floor(x/G.C),cy=Math.floor(y/G.C),cz=Math.floor(z/G.C),best=-1,bd=1e9;
      for(var a=-R;a<=R;a++)for(var b=-R;b<=R;b++)for(var c=-R;c<=R;c++){var L=G.cells.get((cx+a)+','+(cy+b)+','+(cz+c));if(!L)continue;
        for(var j=0;j<L.length;j++){var q=L[j]*3,dx=x-G.pos[q],dy=y-G.pos[q+1],dz=z-G.pos[q+2],d2=dx*dx+dy*dy+dz*dz;if(d2<bd){bd=d2;best=q}}}
      if(best<0)continue;
      var d=(x-G.pos[best])*G.nor[best]+(y-G.pos[best+1])*G.nor[best+1]+(z-G.pos[best+2])*G.nor[best+2],need=CL-d;
      if(need>0&&need<.05){dl[i*3]+=G.nor[best]*need;dl[i*3+1]+=G.nor[best+1]*need;dl[i*3+2]+=G.nor[best+2]*need;moved++}
    }return moved};
  var dl=new Float32Array(n*3),moved=push(dl);if(!moved)return;
  /* smooth the corrections over the garment's own surface (no dents), then one more push so nothing ends up inside */
  var idx=geo.index,nb=[];for(var i=0;i<n;i++)nb.push([]);
  var tri=idx?idx.count:n;for(var t=0;t+2<tri;t+=3){var A=idx?idx.getX(t):t,B=idx?idx.getX(t+1):t+1,Cc=idx?idx.getX(t+2):t+2;nb[A].push(B,Cc);nb[B].push(A,Cc);nb[Cc].push(A,B)}
  /* points split at seams (same position, separate vertices) must move as one, or the seam opens and skin shows */
  /* points within 1 mm of each other (any grid cell around) are joined: union-find over a 1 mm grid */
  var cell=new Map(),par=new Int32Array(n);for(var i=0;i<n;i++){par[i]=i;var ck=Math.floor(bp[i*3]*1e3)+','+Math.floor(bp[i*3+1]*1e3)+','+Math.floor(bp[i*3+2]*1e3);(cell.get(ck)||cell.set(ck,[]).get(ck)).push(i)}
  function rt(a){while(par[a]!==a){par[a]=par[par[a]];a=par[a]}return a}
  for(var i=0;i<n;i++){var cx=Math.floor(bp[i*3]*1e3),cy=Math.floor(bp[i*3+1]*1e3),cz=Math.floor(bp[i*3+2]*1e3);
    for(var a=-1;a<=1;a++)for(var b=-1;b<=1;b++)for(var c=-1;c<=1;c++){var L=cell.get((cx+a)+','+(cy+b)+','+(cz+c));if(!L)continue;
      for(var j=0;j<L.length;j++){var k=L[j];if(k<=i)continue;var dx=bp[i*3]-bp[k*3],dy=bp[i*3+1]-bp[k*3+1],dz=bp[i*3+2]-bp[k*3+2];if(dx*dx+dy*dy+dz*dz<1e-6)par[rt(k)]=rt(i)}}}
  var tw=new Map(),seams=[];for(var i=0;i<n;i++){var r=rt(i);(tw.get(r)||tw.set(r,[]).get(r)).push(i)}
  tw.forEach(function(g){if(g.length>1){seams.push(g);var all=[];g.forEach(function(a){all=all.concat(nb[a])});g.forEach(function(a){nb[a]=all})}});
  function weld(d){seams.forEach(function(g){var x=0,y=0,z=0;g.forEach(function(a){x+=d[a*3];y+=d[a*3+1];z+=d[a*3+2]});x/=g.length;y/=g.length;z/=g.length;g.forEach(function(a){d[a*3]=x;d[a*3+1]=y;d[a*3+2]=z})})}
  for(var it=0;it<4;it++){var s=new Float32Array(n*3);
    for(var i=0;i<n;i++){var L=nb[i],w=1,sx=dl[i*3],sy=dl[i*3+1],sz=dl[i*3+2];for(var j=0;j<L.length;j++){sx+=dl[L[j]*3];sy+=dl[L[j]*3+1];sz+=dl[L[j]*3+2];w++}
      s[i*3]=sx/w;s[i*3+1]=sy/w;s[i*3+2]=sz/w}
    dl=s;weld(dl)}
  push(dl);
  /* the last push moves seam points one by one: move each seam as one, by the largest push (so nothing goes back inside) */
  seams.forEach(function(g){var b=g[0],bl=-1;g.forEach(function(a){var l=dl[a*3]*dl[a*3]+dl[a*3+1]*dl[a*3+1]+dl[a*3+2]*dl[a*3+2];if(l>bl){bl=l;b=a}});g.forEach(function(a){dl[a*3]=dl[b*3];dl[a*3+1]=dl[b*3+1];dl[a*3+2]=dl[b*3+2]})});
  for(var i=0;i<n;i++){v.set(bp[i*3]+dl[i*3],bp[i*3+1]+dl[i*3+1],bp[i*3+2]+dl[i*3+2]).applyMatrix4(inv);P.setXYZ(i,v.x,v.y,v.z)}
  P.needsUpdate=true;geo.computeBoundingSphere();geo.computeBoundingBox();
  m.userData.autoFit={moved:moved,clearance:CL};
}
function texLoad(url){return new Promise(function(res,rej){new E.T.TextureLoader().load(url,function(t){t.flipY=false;t.encoding=E.T.sRGBEncoding;t.anisotropy=Math.min(8,E.maxAniso);res(t)},undefined,function(){rej(new Error('Texture not found: '+url))})})}
function applyVariant(en){
  var it=ITEMS[en.id],ci=colOf[en.id]||0,tk=man&&man.textures&&man.textures[en.id+':'+ci];
  en.mats.forEach(function(m){if(m.userData.tint&&m.color)m.color.set(it.cols[ci].c)});
  if(en.tex===(tk||null))return;en.tex=tk||null;
  if(!tk){en.mats.forEach(function(m){m.map=m.userData._map0;m.needsUpdate=true});return}
  texLoad(tk).then(function(t){
    if(en.tex!==tk)return;
    en.mats.forEach(function(m){if(m.userData.tint||/fabric|cloth|main/i.test(m.name)||en.mats.length===1){m.map=t;m.needsUpdate=true}});
    E.need=true;
  }).catch(function(e){console.warn('[studio]',e.message)});
}
function applySize(en){
  var sz=(sizeOf[en.id]||'').toLowerCase();
  en.meshes.forEach(function(m){
    var d=m.morphTargetDictionary,inf=m.morphTargetInfluences;if(!d||!inf)return;
    Object.keys(d).forEach(function(k){if(/^size[_-]/i.test(k))inf[d[k]]=(sz&&k.toLowerCase().replace('-','_')==='size_'+sz)?1:0});
  });
}
function applyHides(){
  E.avMeshes.forEach(function(m){m.visible=m._v0!==false});
  SLOTS.forEach(function(s){var en=E.worn[s];if(en)en.hide.forEach(function(z){E.avMeshes.forEach(function(m){if(m.name.toLowerCase().indexOf(z)>=0)m.visible=false})})});
  E.footCoverMaterials.forEach(function(m){m.visible=!E.worn.shoes});
}
/* garment_slot from the model wins when it names another body part (e.g. jeans filed under Shirts);
   a 'top' model keeps its category's layer (shirt = over, T-shirt = under) */
function modelSlot(id,gs){var c=SLOT[ITEMS[id].cat];if(gs==='bottom'||gs==='shoes')return gs;if(gs==='top'||gs==='outer')return (c==='top'||c==='outer')?c:'top';return c}
/* layers: the shirt is drawn over the T-shirt where they touch (the T-shirt is pushed back in depth) */
function applyLayers(){
  var two=!!(E.worn.outer&&E.worn.top);
  SLOTS.forEach(function(s){var en=E.worn[s];if(!en)return;en.mats.forEach(function(m){var under=two&&s==='top';if(m.polygonOffset!==under){m.polygonOffset=under;m.polygonOffsetFactor=under?3:0;m.polygonOffsetUnits=under?12:0;m.needsUpdate=true}});
    en.meshes.forEach(function(m){m.renderOrder=s==='outer'?2:s==='top'?1:0})});
}
E.look3d=function(){
  if(!E.ready)return;applyHides();applyLayers();
  SLOTS.forEach(function(s){var en=E.worn[s];if(en){applyVariant(en);applySize(en)}});
  E.need=true;wake();
};
E.sync=function(){
  if(!E.ready)return;
  SLOTS.forEach(function(s){
    var want=look[s],cur=E.worn[s];
    swapSeq[s]=(swapSeq[s]||0)+1;
    var seq=swapSeq[s];
    if(!want){
      if(cur){E.worn[s]=null;detachGarmentSmooth(cur,260);triggerSwapFx()}
      if(stageEl)stageEl.classList.remove('is-swapping');
      return;
    }
    if(cur&&cur.id===want){
      cancelFade(cur);
      animateGarmentFade(cur,1,240);
      if(stageEl)stageEl.classList.remove('is-swapping');
      return;
    }
    // Keep the currently worn piece softly dimmed while the replacement loads so there is no blink.
    if(cur){
      animateGarmentFade(cur,0.42,180);
    }
    if(stageEl)stageEl.classList.add('is-swapping');
    getGarment(want).then(function(en){
      if(swapSeq[s]!==seq||look[s]!==want)return;
      if(stageEl)stageEl.classList.remove('is-swapping');
      var ms=modelSlot(want,en.slot);
      if(ms!==s){slotHint[want]=ms;look[s]=null;setLook(ms,want);repaint();E.sync();return}
      var prev=E.worn[s];
      if(prev&&prev!==en){
        E.worn[s]=null;
        detachGarmentSmooth(prev,280);
      }
      cancelFade(en);
      if(en.roots)en.roots.forEach(function(root){root.bone.add(root.object)});
      else en.meshes.forEach(function(m){E.rig.add(m)});
      setGarmentAlpha(en,0);
      E.worn[s]=en;missing[want]=false;E.look3d();paintGrid();
      animateGarmentFade(en,1,460);
      triggerSwapFx();
    }).catch(function(err){
      if(swapSeq[s]!==seq||look[s]!==want)return;
      if(stageEl)stageEl.classList.remove('is-swapping');
      if(E.worn[s]){detachGarmentSmooth(E.worn[s],220);E.worn[s]=null}
      console.warn('[studio]',want,err);
      missing[want]=true;look[s]=null;saveLook();
      toast(err&&err.http===404?'The 3D model for '+ITEMS[want].name+' is not in the studio yet':ITEMS[want].name+': '+((err&&err.message)||'could not be loaded'));
      repaint();E.look3d();
    });
  });
  E.look3d();
};
E.tryOnProduct=function(id){
  var it=ITEMS[id];
  if(!it||it.cat!=='shoes'||!ownModel(id)||!hasModel(id))return false;
  setLook('shoes',id);focus=id;tab='shoes';paintAll();
  if(E.ready){E.sync();E.focusSlot('shoes')}
  return true;
};

/* ---------- camera ---------- */
function distFor(span,wid){var f=E.cam.fov*Math.PI/180,t=Math.tan(f/2);return Math.max((span/2)/t,(wid/2)/(t*E.cam.aspect))*1.08}
E.preset=function(slot){
  var A=E.A;
  if(slot==='top'||slot==='outer')return {ty:A*.74,d:distFor(A*.44,A*.42)};
  if(slot==='bottom')return {ty:A*.42,d:distFor(A*.64,A*.42)};
  if(slot==='shoes')return {ty:A*.24,d:distFor(A*.48,A*.42)};
  return {ty:A*.5,d:fitD()};
};
E.fly=function(o){
  if(!E.cam)return;
  var T=E.T,s=new T.Spherical().setFromVector3(E.cam.position.clone().sub(E.ctl.target));
  var from={az:s.theta,ty:E.ctl.target.y,d:s.radius,po:s.phi},to={az:from.az,ty:o.ty!=null?o.ty:from.ty,d:o.d!=null?o.d:from.d,po:o.po!=null?o.po:from.po};
  if(o.az!=null){var dl=((o.az-from.az+Math.PI)%(2*Math.PI)+2*Math.PI)%(2*Math.PI)-Math.PI;to.az=from.az+dl}
  E.tw={t0:performance.now(),dur:reduce?1:(o.dur||650),from:from,to:to};wake();
};
E.focusSlot=function(slot){if(E.ready){E.userMoved=true;E.fly(E.preset(slot))}};
E.view=function(deg){if(E.ready){E.userMoved=true;E.fly({az:deg*Math.PI/180})}};
E.home=function(){if(E.ready){E.userMoved=false;var p=E.preset();E.fly({az:0,po:1.5,ty:p.ty,d:p.d})}};
E.zoom=function(f){
  if(!E.ready)return;E.userMoved=true;
  var d=E.cam.position.distanceTo(E.ctl.target);
  E.fly({d:Math.min(E.ctl.maxDistance,Math.max(E.ctl.minDistance,d*f)),dur:320});
};
E.spin=function(on){E.spinning=on;if(E.ctl){E.ctl.autoRotate=on&&!reduce;E.ctl.autoRotateSpeed=2.2}$('st-spin').setAttribute('aria-pressed',String(on));wake()};
var lastV=-1;
function syncViewBtns(){
  var th=Math.atan2(E.cam.position.x-E.ctl.target.x,E.cam.position.z-E.ctl.target.z)*180/Math.PI;th=((th%360)+360)%360;
  var near=[0,90,180,270,360].filter(function(v){return Math.abs(th-v)<10})[0];near=near===360?0:near;
  var k=near===undefined?-1:near;if(k===lastV)return;lastV=k;
  app.querySelectorAll('[data-view]').forEach(function(b){b.setAttribute('aria-pressed',String(+b.dataset.view===k))});
}

/* ---------- loop: only runs while the studio is on screen ---------- */
function wake(){if(E.ready&&E.vis&&!document.hidden&&!E.raf){E.clock.getDelta();E.raf=requestAnimationFrame(frame)}}
function frame(now){
  E.raf=0;if(!(E.ready&&E.vis&&!document.hidden))return;
  var dt=Math.min(E.clock.getDelta(),.05),T=E.T;
  if(E.mixer&&!reduce)E.mixer.update(dt);
  tickIdle(now/1000);
  var w=E.tw;
  if(w){
    var k=Math.min(1,(now-w.t0)/w.dur),e=k<.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2,f=w.from,t=w.to;
    E.ctl.target.y=f.ty+(t.ty-f.ty)*e;
    E.cam.position.copy(E.ctl.target).add(new T.Vector3().setFromSphericalCoords(f.d+(t.d-f.d)*e,f.po+(t.po-f.po)*e,f.az+(t.az-f.az)*e));
    if(k>=1)E.tw=null;
  }
  var fading=tickFades(now);
  var swayOn=false;
  if(E.sway&&E.rig){
    var sk=Math.min(1,(now-E.sway.t0)/E.sway.dur);
    if(sk<1){
      E.rig.rotation.y=Math.sin(sk*Math.PI*2)*(1-sk)*0.055;
      swayOn=true;
    }else{
      E.rig.rotation.y=0;
      E.sway=null;
    }
  }
  var moved=E.ctl.update();
  var busy=w||moved||fading||swayOn||E.drag||now-(E.act||0)<500;
  var idleStep=reduce?Infinity:55;
  if((busy||now-(E.lastR||0)>=idleStep)&&!(window.__adsCovered&&window.__adsCovered())){E.lastR=now;E.r.render(E.scene,E.cam)}
  if(busy||!reduce)E.raf=requestAnimationFrame(frame);
}

/* ---------- start when the section is near ---------- */
paintAll();
if('IntersectionObserver' in window){
  var so=new IntersectionObserver(function(en){if(en[0].isIntersecting){so.disconnect();(window.__adsIdle||setTimeout)(boot,600)}},{rootMargin:'350px 0px'});
  so.observe($('sec-studio'));
}else boot();
}
