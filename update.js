/* Shows "New update available - click to update" when a newer version of the site has been pushed. */
(function(){
  if(window.__updJ||window.top!==window.self)return;window.__updJ=1;
  var base=null,shown=false;
  function ver(){return fetch('/sw.js?'+Date.now(),{cache:'no-store'}).then(function(r){return r.text()}).then(function(t){var m=t.match(/VERSION\s*=\s*'(v\d+)'/);return m&&m[1]})}
  function fresh(){
    var done=function(){location.reload()};
    try{
      Promise.all([
        navigator.serviceWorker?navigator.serviceWorker.getRegistrations().then(function(rs){return Promise.all(rs.map(function(r){return r.unregister()}))}):0,
        window.caches?caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k)}))}):0
      ]).then(done,done);
    }catch(e){done()}
  }
  function show(){
    if(shown)return;shown=true;
    var b=document.createElement('button');b.type='button';b.setAttribute('data-updbar','1');
    b.textContent='New update available - click to update';
    b.style.cssText='position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483600;background:linear-gradient(#9b4dff,#6a2fd0);color:#fff;border:2px solid #ffd84d;border-radius:10px;padding:9px 16px;font:bold 14px/1.2 monospace;letter-spacing:.5px;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.6);touch-action:manipulation';
    b.onclick=function(){b.textContent='Updating...';b.disabled=true;fresh()};
    (document.body||document.documentElement).appendChild(b);
  }
  function chk(){ver().then(function(v){if(!v)return;var cur=window.__BUILD||base;if(!cur){base=v;return}if(v!==cur)show()}).catch(function(){})}
  /* manual check: resolves {latest,current,newer} */
  window.__updCheck=function(){
    return ver().then(function(v){
      if(!v)return {latest:null,current:null,newer:false,err:1};
      var cur=window.__BUILD||null;
      var p=cur?Promise.resolve(cur):(window.caches?caches.keys().then(function(ks){var n=ks.filter(function(k){return /^void-games-v\d+$/.test(k)}).map(function(k){return +k.replace(/\D/g,'')}).sort(function(a,b){return a-b});return n.length?'v'+n[0]:null}):Promise.resolve(null));
      return p.then(function(c){c=c||base;return {latest:v,current:c,newer:!!c&&c!==v}});
    });
  };
  setInterval(chk,60000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)chk()});
  window.addEventListener('focus',chk);
  setTimeout(chk,1500);
})();
