export var $=function(id){return document.getElementById(id)};
export var clamp=function(v,a,b){return Math.min(b,Math.max(a,v))};
export var inr=function(n){return (n==null||isNaN(n))?'Ask for price on WhatsApp':'₹'+Number(n).toLocaleString('en-IN')};
export var pad=function(n){return (n<10?'0':'')+n};
export var esc=function(t){return String(t).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};

/* ---------- UI ---------- */
export var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function toast(msg){
  var t=$('toast');t.textContent=msg;t.classList.add('on');
  clearTimeout(toast.h);toast.h=setTimeout(function(){t.classList.remove('on')},2200);
}
export function copyText(txt,msg){
  var done=function(){toast(msg)};
  var fallback=function(){
    var ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';
    document.body.appendChild(ta);ta.select();try{document.execCommand('copy')}catch(e){}ta.remove();done();
  };
  try{navigator.clipboard.writeText(txt).then(done,fallback)}catch(e){fallback()}
}
export function shake(el){el&&el.animate&&!reduce&&el.animate([{transform:'translateX(0)'},{transform:'translateX(-6px)'},{transform:'translateX(6px)'},{transform:'translateX(-3px)'},{transform:'translateX(0)'}],{duration:340})}


/* React mounts the page after the browser has parsed the HTML, so these run the callback at once
   when the event they wait for has already happened (the original inline scripts ran before it). */
export function onDomReady(fn){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fn);else fn()}
export function onWindowLoad(fn){if(document.readyState==='complete')setTimeout(fn,0);else window.addEventListener('load',fn)}
