/* =====================================================================================
   STORE DATA
   Every product photograph is a real photo file inside the  public/assets/images/  folder.
   To change a photo, put the new file in public/assets/images/ and change its file name below.
   Product photos, prices, sizes and descriptions are managed in the admin dashboard.
   V(label, file, mode)   mode 'fit'  = cut-out garment (shown whole, on the studio background)
                          mode 'fill' = full photograph (fills the frame)
   Each colour of a product has its own set of photos (c.v). The first photo is the card
   image, the second one is shown when the card is hovered.
   ===================================================================================== */
export var IMGDIR='/assets/images/';
export function V(l,f,m){return {l:l,f:IMGDIR+f,m:m||'fill'}}
export var SZ=['S','M','L','XL','XXL'],SZW=['28','30','32','34','36','38'],SZS=['6','7','8','9','10','11'];
export var CARE={
  shirts:'Machine wash cold, iron on medium. Do not bleach. Hang to dry in shade.',
  tshirts:'Machine wash cold with similar colours, inside out. Tumble dry low.',
  pants:'Machine wash cold, iron on medium. Dry in shade.',
  jeans:'Wash inside out in cold water. Dry in shade to keep the colour.',
  shoes:'Wipe with a soft damp cloth. Keep away from direct heat and water.'
};
/* =====================================================================================
   PRODUCTS
   The products are not typed in here any more. They come from the AD STYLE admin API
   (only products published in the admin), loaded by src/data/catalog.js before the shop is
   drawn. STORE and ITEMS start empty and are filled in place, so every module that imports
   them sees the published products.
   ===================================================================================== */
export var STORE={shirts:[],tshirts:[],pants:[],jeans:[],shoes:[]};
export var ITEMS={};
/* fills STORE and ITEMS in place (the objects stay the same, so existing imports keep working) */
export function setProducts(S){
  Object.keys(STORE).forEach(function(k){STORE[k].length=0;(S[k]||[]).forEach(function(it){STORE[k].push(it)})});
  Object.keys(ITEMS).forEach(function(id){delete ITEMS[id]});
  Object.keys(STORE).forEach(function(k){STORE[k].forEach(function(it){ITEMS[it.id]=it})});
}
/* photo geometry: pixel sizes of each cutout and where its hanger hook meets the rail (see manifest) */
export var GEO={"shirt-white-striped":{"w":626,"h":896,"hx":324,"rail":40},"shirt-black":{"w":628,"h":910,"hx":314,"rail":40},"shirt-olive-check":{"w":620,"h":912,"hx":310,"rail":40},"shirt-beige-linen":{"w":616,"h":918,"hx":308,"rail":40},"shirt-navy-linen":{"w":640,"h":926,"hx":320,"rail":40},"pants-beige-cargo":{"w":544,"h":1086,"hx":282,"rail":38},"pants-black-cargo":{"w":472,"h":1086,"hx":224,"rail":38},"pants-grey-straight":{"w":436,"h":1094,"hx":202,"rail":38},"pants-navy-straight":{"w":482,"h":1088,"hx":218,"rail":38},"jeans-charcoal-wash":{"w":494,"h":1092,"hx":232,"rail":38},"rack":{"tee-brooklyn":{"x":0,"w":488,"h":790,"hx":236,"rail":33,"z":5,"row":"r1"},"tee-teddy":{"x":372,"w":308,"h":790,"hx":66,"rail":33,"z":4,"row":"r1"},"tee-la-varsity":{"x":578,"w":344,"h":806,"hx":80,"rail":33,"z":3,"row":"r1"},"tee-sand":{"x":792,"w":320,"h":822,"hx":72,"rail":33,"z":2,"row":"r1"},"tee-triangle":{"x":992,"w":308,"h":810,"hx":72,"rail":33,"z":1,"row":"r1"},"tee-ad-script":{"x":0,"w":368,"h":738,"hx":208,"rail":36,"z":4,"row":"r2"},"tee-bk-varsity":{"x":320,"w":332,"h":740,"hx":102,"rail":36,"z":3,"row":"r2"},"tee-emblem":{"x":538,"w":290,"h":742,"hx":74,"rail":38,"z":2,"row":"r2"},"tee-sand-print":{"x":708,"w":292,"h":740,"hx":74,"rail":38,"z":1,"row":"r2"}},"pants-khaki-chino":{"w":346,"h":486}};
