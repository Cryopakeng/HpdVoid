/* Void Games: invite friends to an online room, and read ?join=CODE from an invite link.
   Loaded by games that have online rooms. Needs sync.js. */
(function () {
  'use strict';
  var V = window.VoidSync;
  if (!V || window.VoidInvite) return;
  var box = null;
  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function close() { if (box) { box.remove(); box = null; } }
  function open(game, getCode) {
    close();
    var code = String(getCode() || '');
    box = el('div', 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,Segoe UI,Arial,sans-serif');
    var card = el('div', 'position:relative;max-width:380px;width:100%;max-height:80vh;overflow:auto;box-sizing:border-box;background:#1b0f33;color:#fff;border:1px solid #5b3da8;border-radius:16px;padding:22px 20px;box-shadow:0 20px 60px #000a');
    var x = el('button', 'position:absolute;top:8px;right:12px;background:none;border:0;color:#bbb;font-size:26px;cursor:pointer;line-height:1', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.onclick = close;
    var h = el('h2', 'margin:0 0 4px;font-size:20px', 'Invite friends');
    var sub = el('p', 'margin:0 0 12px;font-size:13px;opacity:.75', 'Room ' + code);
    var msg = el('p', 'margin:0 0 8px;min-height:1.2em;font-size:13px;color:#ff8a8a');
    var list = el('div', 'display:grid;gap:8px');
    card.appendChild(x); card.appendChild(h); card.appendChild(sub); card.appendChild(msg); card.appendChild(list); box.appendChild(card);
    box.addEventListener('pointerdown', function (e) { if (e.target === box) close(); });
    box.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Escape') close(); });
    document.body.appendChild(box);
    if (!V.signedIn()) { msg.style.color = '#fff'; msg.textContent = 'Sign in on the Void Games home page to invite your friends.'; return; }
    list.appendChild(el('p', 'margin:0;font-size:14px;opacity:.7', 'Loading your friends…'));
    V.req('GET', '/friends').then(function (r) {
      list.textContent = '';
      if (!r.ok) { msg.textContent = r.body.error || 'Could not load your friends.'; return; }
      var fs = r.body.friends || [];
      if (!fs.length) { list.appendChild(el('p', 'margin:0;font-size:14px;opacity:.8', 'You have no friends yet. Add some from the Friends button on the home page.')); return; }
      fs.forEach(function (n) {
        var row = el('div', 'display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid #3a2870;border-radius:10px');
        row.appendChild(el('b', 'font-size:15px;overflow-wrap:anywhere', n));
        var b = el('button', 'background:#7c3aed;color:#fff;border:0;border-radius:8px;padding:6px 12px;font-size:14px;cursor:pointer', 'Invite'); b.type = 'button';
        b.onclick = function () {
          b.disabled = true; b.textContent = 'Sending…'; msg.textContent = '';
          V.req('POST', '/friends/invite', { username: n, game: game, code: String(getCode() || '') }).then(function (r2) {
            if (r2.ok) { b.textContent = 'Invited ✓'; b.style.background = '#2e7d32'; }
            else { b.disabled = false; b.textContent = 'Invite'; msg.textContent = r2.body.error || 'Could not send the invite.'; }
          }).catch(function () { b.disabled = false; b.textContent = 'Invite'; });
        };
        row.appendChild(b); list.appendChild(row);
      });
    });
  }
  function join() {
    var m = /[?&]join=([A-Za-z0-9]{4,5})(?:&|$)/.exec(location.search), c = m ? m[1].toUpperCase() : null;
    if (c) { try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {} }
    return c;
  }
  window.VoidInvite = { open: open, join: join };
})();
