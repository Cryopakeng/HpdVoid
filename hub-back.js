(function(){try{if(!window.__updJ){var u=document.createElement('script');u.src='/update.js';(document.head||document.documentElement).appendChild(u)}}catch(e){}})();
(function(){try{if(window.top!==window.self)return;if(document.querySelector('[data-hubback]'))return;
var a=document.createElement('a');a.href='/';a.setAttribute('data-hubback','1');a.textContent='\u2190 HUB';a.title='Back to the Void Games menu';
a.style.cssText='position:fixed;left:50%;transform:translateX(-50%);bottom:3px;z-index:2147483000;background:rgba(10,5,25,.72);color:#cfe8ff;border:1px solid rgba(179,107,255,.7);border-radius:8px;padding:5px 10px;font:bold 12px/1 monospace;letter-spacing:1px;text-decoration:none;opacity:.55;touch-action:manipulation';
a.onmouseenter=function(){a.style.opacity=1};a.onmouseleave=function(){a.style.opacity=.55};
a.onclick=function(e){try{if(document.exitPointerLock)document.exitPointerLock()}catch(x){}
try{var V=window.VoidSync;if(V&&V.signedIn&&V.signedIn()&&V.syncNow&&!e.defaultPrevented&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){e.preventDefault();var go=function(){location.href=a.href},t=setTimeout(go,1500);V.syncNow().then(function(){clearTimeout(t);go()},function(){clearTimeout(t);go()})}}catch(x){}};
(document.body||document.documentElement).appendChild(a)}catch(e){}})();
