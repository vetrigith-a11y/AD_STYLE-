/* ===== #perf: an on-screen frame meter for checking smoothness on a real Mac or iPhone =====
   Add #perf to the end of the page address and reload. Nothing runs without it. It shows the frame rate, the share of
   dropped frames and the slowest frame over the last 5 seconds, plus the totals per section since the page opened. */
export function initPerfMeter(){
  if(!/^#perf$/.test(location.hash))return;
  var el=document.createElement('div');
  el.style.cssText='position:fixed;left:8px;bottom:calc(8px + env(safe-area-inset-bottom,0px));z-index:2147483647;font:11px/1.4 ui-monospace,Menlo,monospace;color:#fff;background:rgba(0,0,0,.8);padding:8px 10px;border-radius:8px;pointer-events:none;white-space:pre;max-width:92vw';
  (function add(){if(document.body)document.body.appendChild(el);else setTimeout(add,50)})();
  var ids=['hero','sec-rack','sec-shirts','sec-tshirts','sec-pants','sec-jeans','sec-shoes','sec-studio','contact'],names=['Home','3D rack','Shirts','T-shirts rail','Trousers','Jeans','Shoes','3D Studio','Contact'];
  var last=0,win=[],cur='',tot={},nextSec=0,nextUi=0,base=16.7;
  function section(){var y=innerHeight*.5,s=0;for(var i=0;i<ids.length;i++){var e=document.getElementById(ids[i]);if(e&&e.getBoundingClientRect().top<=y)s=i}return names[s]}
  function f(now){
    requestAnimationFrame(f);
    if(last){var dt=now-last;win.push([now,dt]);
      var t=tot[cur]||(tot[cur]={n:0,d:0,w:0});t.n++;var miss=Math.max(0,Math.round(dt/base)-1);t.d+=miss;t.w=Math.max(t.w,dt)}
    last=now;
    while(win.length&&win[0][0]<now-5000)win.shift();
    if(now>nextSec){nextSec=now+400;cur=section()}
    if(now>nextUi&&win.length>20){nextUi=now+500;
      var ds=win.map(function(x){return x[1]}).sort(function(a,b){return a-b});base=Math.max(6,ds[Math.floor(ds.length*.1)]);
      var miss=0;win.forEach(function(x){miss+=Math.max(0,Math.round(x[1]/base)-1)});
      var fps=1000*win.length/(win[win.length-1][0]-win[0][0]);
      var lines=['AD STYLES frame meter  ('+Math.round(1000/base)+' Hz screen)','now: '+fps.toFixed(0)+' fps · dropped '+(100*miss/(win.length+miss)).toFixed(1)+'% · slowest '+ds[ds.length-1].toFixed(0)+' ms','section: '+cur,'— since opening —'];
      Object.keys(tot).forEach(function(k){var t=tot[k];if(k)lines.push((k+'            ').slice(0,14)+' dropped '+(100*t.d/(t.n+t.d)).toFixed(1)+'%  slowest '+t.w.toFixed(0)+' ms')});
      el.textContent=lines.join('\n')}
  }
  requestAnimationFrame(f);
}
