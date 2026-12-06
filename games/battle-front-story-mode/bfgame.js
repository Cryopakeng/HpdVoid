(function () {
var s = BF.cur(); if (!s) return; window.__bfStoryMode = true;
var P = 'bfs' + s + ':', S = Storage.prototype, g = S.getItem, st = S.setItem, rm = S.removeItem;
S.getItem = function (k) { return g.call(this, P + k); }; S.setItem = function (k, v) { return st.call(this, P + k, v); }; S.removeItem = function (k) { return rm.call(this, P + k); };
window.__bfAdvance = function () { if (window.__bfA) return; window.__bfA = 1; setTimeout(function () { BF.next(); }, 3200); };
setTimeout(function () { try { var b = document.createElement('button'); b.textContent = '\u2630 STORY MENU'; b.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483000;background:rgba(10,14,8,.78);color:#cfc9b0;border:1px solid #4a5a34;border-top:0;border-radius:0 0 8px 8px;padding:3px 14px;font:11px sans-serif;letter-spacing:.2em;cursor:pointer;opacity:.55'; b.onclick = function () { location.href = 'index.html'; }; document.body.appendChild(b); } catch (e) {} }, 800);
function panel() { var sec = document.getElementById('secret'); if (!sec || sec.querySelector('#bfjump')) return; var box = sec.querySelector('.box'); if (!box) return;
  var w = document.createElement('div'); w.id = 'bfjump'; w.style.cssText = 'border-top:1px solid #4a5a34;margin-top:6px;padding-top:8px';
  var h = document.createElement('div'); h.style.cssText = 'font-size:12px;letter-spacing:.2em;color:#c8a24a;margin:4px 0'; h.textContent = 'STORY MODE: JUMP TO ANY CHAPTER OR MISSION'; w.appendChild(h);
  var kb = document.createElement('button'); kb.className = 'b'; kb.id = 'bfkill'; kb.style.cssText = 'width:100%;margin:6px 0;border-color:#b0382a;color:#f0b0a0'; kb.textContent = 'KILL EVERY ENEMY'; kb.onclick = function () { try { window.__bfMission.killAll(); } catch (e) {} }; w.appendChild(kb);
  var h1 = document.createElement('div'); h1.style.cssText = 'font-size:12px;letter-spacing:.2em;color:#9aa66a;margin:4px 0'; h1.textContent = 'MISSION (THIS GAME)'; w.appendChild(h1);
  var ms = document.createElement('div'); ms.id = 'bfmis'; ms.className = 'lo'; w.appendChild(ms);
  var h2 = document.createElement('div'); h2.style.cssText = h1.style.cssText; h2.textContent = 'CHAPTERS'; w.appendChild(h2);
  var cs = document.createElement('div'); cs.id = 'bfchap'; cs.className = 'lo'; w.appendChild(cs);
  var done = box.querySelector('#secdone'); box.insertBefore(w, done || null); box.style.maxHeight = '92vh'; box.style.overflowY = 'auto';
  function fill() { var cn = 0; ms.innerHTML = ''; cs.innerHTML = ''; var M = window.__bfMission, names = []; try { names = M.names(); } catch (e) {}
    names.forEach(function (n, i) { var b = document.createElement('button'); b.className = 'b' + (M && M.cur() === i ? ' on' : ''); b.textContent = (i + 1) + '. ' + n; b.onclick = function () { try { M.go(i); } catch (e) {} }; ms.appendChild(b); });
    var here = location.pathname.split('/').pop(); BF.STEPS.forEach(function (st, i) { if (st.k !== 'game') return; var n = ++cn; var b = document.createElement('button'); b.className = 'b' + (st.g + '.html' === here ? ' on' : ''); b.textContent = 'CHAPTER ' + n + ': ' + st.name; b.onclick = function () { BF.go(i); }; cs.appendChild(b); }); }
  new MutationObserver(function () { if (!sec.hidden) fill(); }).observe(sec, { attributes: true, attributeFilter: ['hidden'] }); fill(); }
setTimeout(panel, 900);
})();
