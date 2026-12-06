(function () {
var S = Storage.prototype, RG = S.getItem, RS = S.setItem;
function get(k) { try { return RG.call(localStorage, k); } catch (e) { return null; } }
function set(k, v) { try { RS.call(localStorage, k, v); } catch (e) {} }
const STEPS = [
  { k:'cut', id:'gear',   name:'CALLED TO WAR',                 era:'1916' },
  { k:'game', g:'ww1',    name:'BATTLE FRONT 1',                era:'1916' },
  { k:'cut', id:'home1',  name:'THE WALK HOME',                 era:'1918' },
  { k:'cut', id:'years',  name:'A FEW YEARS LATER',             era:'1939' },
  { k:'game', g:'ww2',    name:'BATTLE FRONT 2',                era:'1939' },
  { k:'cut', id:'cold',   name:'THE COLD WAR BEGINS',           era:'1947' },
  { k:'game', g:'ww3',    name:'BATTLE FRONT 3 · THE COLD WAR', era:'1947' },
  { k:'cut', id:'home2',  name:'THE LONG WALK HOME',            era:'THE END OF AN ERA' },
  { k:'cut', id:'decades',name:'DECADES LATER',                 era:'A NEW GENERATION' },
  { k:'game', g:'ww4',    name:'BATTLE FRONT NUCLEAR WARFARE',  era:'THE NUCLEAR WAR' },
  { k:'cut', id:'lose',   name:'YOUR COUNTRY FALLS',            era:'THE NUCLEAR WAR' },
  { k:'cut', id:'ww',     name:'THE WORLD AT WAR',              era:'WORLDWIDE WARFARE' },
  { k:'game', g:'ww5',    name:'BATTLE FRONT WORLDWIDE WARFARE',era:'WORLDWIDE WARFARE' }
];
var KEY = 'bfstory.slots.v1', NSLOT = 5;
var BF = { STEPS: STEPS, NSLOT: NSLOT, mem: false };
BF.slots = function () { var a = []; try { a = JSON.parse(get(KEY) || 'null') || []; } catch (e) {} if (!Array.isArray(a)) a = []; while (a.length < NSLOT) a.push(null); return a.slice(0, NSLOT); };
BF.save = function (a) { set(KEY, JSON.stringify(a)); };
BF.cur = function () { return +get('bfstory.cur') || 0; };
BF.target = function (i) { var st = STEPS[i]; return st.k === 'cut' ? 'cutscene.html?id=' + st.id : st.g + '.html'; };
BF.go = function (i) { var n = BF.cur(), a = BF.slots(); if (!n || !a[n - 1]) { location.href = 'index.html'; return; } i = Math.max(0, Math.min(i, STEPS.length - 1)); a[n - 1].step = i; a[n - 1].updated = Date.now(); BF.save(a); location.href = BF.target(i); };
BF.step = function () { var n = BF.cur(), a = BF.slots(); return n && a[n - 1] ? a[n - 1].step : 0; };
BF.next = function () { var i = BF.step(); if (i >= STEPS.length - 1) { location.href = 'index.html'; return; } BF.go(i + 1); };
BF.open = function (n) { var a = BF.slots(); if (!a[n - 1]) { a[n - 1] = { step: 0, created: Date.now(), updated: Date.now() }; BF.save(a); } set('bfstory.cur', String(n)); BF.go(a[n - 1].step); };
BF.wipe = function (n) { try { var P = 'bfs' + n + ':', ks = []; for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k.indexOf(P) === 0) ks.push(k); } ks.forEach(function (k) { localStorage.removeItem(k); }); } catch (e) {} };
window.BF = BF;
})();
