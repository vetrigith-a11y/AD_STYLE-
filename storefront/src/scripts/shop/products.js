import { SZS, SZW, SZ } from '../../data/store.js';
import { inr, esc } from '../core/utils.js';
import { ASKP, WA_NUM, NOPHOTO } from '../../data/catalog.js';

/* ---------- product helpers ---------- */
export var SECL={shirts:'Shirts',tshirts:'T-Shirts',pants:'Trousers',jeans:'Jeans',shoes:'Shoes'};
export var HEART='<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 20.6 4.6 13.4a4.9 4.9 0 0 1 0-7 5 5 0 0 1 7 0l.4.4.4-.4a5 5 0 0 1 7 0 4.9 4.9 0 0 1 0 7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
export function sizesOf(it){return it.sizes&&it.sizes.length?it.sizes:it.cat==='shoes'?SZS:(it.cat==='pants'||it.cat==='jeans')?SZW:SZ}
export function sizeWord(it){
  if(it.cat==='shoes')return 'Size (UK)';
  if(it.cat==='pants'||it.cat==='jeans'){
    var sz=sizesOf(it);
    var numeric=sz.length&&sz.every(function(z){return /^\d+(?:\.\d+)?$/.test(String(z).trim())});
    return numeric?'Waist (inches)':'Size';
  }
  return 'Size';
}
export function oosOf(it){return it.oos===null?sizesOf(it):(it.oos||[])}
export function hasPrice(it){return it.price!=null&&!isNaN(it.price)}
/* WhatsApp text for a product's price: the confirmed price, or a request for it. */
export function priceTxt(it){return hasPrice(it)?inr(it.price):'please share the price'}
export function offOf(it){return hasPrice(it)&&it.mrp>it.price?Math.round((1-it.price/it.mrp)*100):0}
export function priceHTML(it){if(!hasPrice(it))return '<a class="askp" href="'+waAsk(it)+'" target="_blank" rel="noopener">'+ASKP+'</a>';return '<b>'+inr(it.price)+'</b>'+(it.mrp>it.price?' <s>'+inr(it.mrp)+'</s> <em>'+offOf(it)+'% off</em>':'')}
export function waAsk(it){return 'https://wa.me/'+WA_NUM+'?text='+encodeURIComponent('Hi AD STYLES, please share the price of '+it.code+' '+it.name+'.')}
export function viewsOf(it,ci){var v=it&&it.cols&&(it.cols[ci||0]||it.cols[0]);var arr=v&&v.v||[];return arr.length?arr:[{l:'Photo coming soon',f:NOPHOTO,m:'fit'}]}
export function imgHTML(v,cls,alt){return '<img class="'+(v.m==='fit'?'fit':'fill')+(cls?' '+cls:'')+'" src="'+esc(v.f)+'" alt="'+esc(alt||'')+'" decoding="async" draggable="false">'}
export function sizeBtns(it,cls,sel){
  var o=oosOf(it);
  return sizesOf(it).map(function(z){
    var x=o.indexOf(z)>=0,s=esc(z);
    return '<button type="button" class="'+cls+'" data-z="'+s+'" aria-pressed="'+(z===sel)+'"'+(x?' disabled title="Out of stock"':'')+'>'+s+'</button>';
  }).join('');
}
export function dotsHTML(it,sel,cls){
  return it.cols.map(function(c,i){return '<button type="button" class="'+cls+'" data-ci="'+i+'" title="'+esc(c.n)+'" aria-label="'+esc(c.n)+'" aria-pressed="'+(i===sel)+'" style="--sw:'+c.c+'"></button>'}).join('');
}

