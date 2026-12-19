import { $ } from './core/utils.js';

/* ---------- marquee + contact ---------- */
export function initMarquee(){
  var words=['Shirts','T-Shirts','Trousers','Jeans','Shoes','Cotton','Linen','Denim','Leather','Everyday'];
  var one=words.map(function(w){return '<span>'+w+'</span><span>✕</span>'}).join('');
  $('track').innerHTML=one+one;
  var mq=document.querySelector('.marq');if(mq&&'IntersectionObserver' in window)new IntersectionObserver(function(en){mq.classList.toggle('paused',!en[0].isIntersecting)}).observe(mq);
}
