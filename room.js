/* Online room adapter for Void's Adventure.
   The game was written for the claude.ai room API (claude.use('room')). This provides the same four calls
   (join, peers, onPeers, presence, leave) on top of the Void Games room server at api.hpdvoid.com. */
(function () {
  'use strict';
  if (window.claude) return;
  var BASE = window.__ROOM_BASE || 'wss://api.hpdvoid.com/room/'; // override is for local testing only
  /* Voice chat for every game that uses this room adapter: loads /voice.js and talks to the other players in the room.
     Setup messages travel as private room messages named '__voice' (throttled so they never crowd out the game's own messages). */
  function loadVoice(cb) {
    if (window.VoidVoice) { cb(); return; }
    if (window.__voiceLoading) { window.__voiceLoading.push(cb); return; }
    window.__voiceLoading = [cb];
    var sc = document.createElement('script'); sc.src = '/voice.js';
    sc.onload = function () { var L = window.__voiceLoading || []; window.__voiceLoading = null; L.forEach(function (f) { try { f(); } catch (e) {} }); };
    sc.onerror = function () { window.__voiceLoading = null; };
    (document.head || document.documentElement).appendChild(sc);
  }
  function voiceOn(room, ws, getMe, getPeers) {
    var sess = null, q = [], tm = null, dead = false;
    function pump() { if (!q.length || ws.readyState !== 1) { if (!q.length) { clearInterval(tm); tm = null; } return; } var it = q.shift(), m = {}; m[it.to] = { _e: '__voice', d: it.d }; try { ws.send(JSON.stringify({ t: 'm', m: m })); } catch (e) {} }
    loadVoice(function () {
      if (dead || !window.VoidVoice) return;
      sess = window.VoidVoice.start({
        range: Infinity, max: 3,
        me: function () { return { id: getMe() }; },
        peers: function () { return getPeers().filter(function (p) { return !p.isMe; }).map(function (p) { var pr = p.presence || {}; return { id: p.id, name: pr.name || pr.n || '' }; }); },
        send: function (to, d) { if (q.length > 40) q.shift(); q.push({ to: to, d: d }); if (!tm) tm = setInterval(pump, 110); },
        onMsg: function (m) { try { var t = document.createElement('div'); t.textContent = m; t.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147482001;background:rgba(10,5,25,.9);color:#fff;border:1px solid #b36bff;border-radius:8px;padding:8px 12px;font:13px monospace;max-width:90%;text-align:center'; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3500); } catch (e) {} }
      });
      room.on('__voice', function (ev) { if (sess) sess.signal(ev.peer, ev.data); });
    });
    return function stop() { dead = true; clearInterval(tm); if (sess) { sess.stop(); sess = null; } };
  }
  function join(name) {
    return new Promise(function (resolve, reject) {
      var ws, me = '', peers = [], subs = [], msgSubs = [], opened = false, closed = false, timer, stopVoice = null;
      function fail(msg) { clearTimeout(timer); if (!opened) reject(new Error(msg)); }
      try { ws = new WebSocket(BASE + encodeURIComponent(name)); } catch (e) { reject(new Error('Could not connect to the online server.')); return; }
      var evSubs = {};
      var room = {
        on: function (type, f) { (evSubs[type] = evSubs[type] || []).push(f); return function () { evSubs[type] = (evSubs[type] || []).filter(function (x) { return x !== f; }); }; },
        emit: function (type, data) { var map = {}; peers.forEach(function (p) { if (!p.isMe) map[p.id] = { _e: type, d: data }; }); if (!closed && ws.readyState === 1 && Object.keys(map).length) ws.send(JSON.stringify({ t: 'm', m: map })); return Promise.resolve(); },
        peers: function () { return peers; },
        onPeers: function (f) { subs.push(f); return function () { subs = subs.filter(function (x) { return x !== f; }); }; },
        presence: function (o) { if (!closed && ws.readyState === 1) ws.send(JSON.stringify({ t: 'p', d: o })); return Promise.resolve(); },
        id: function () { return me; },
        // private messages to specific players: send({ <peerId>: data, ... }) and onMessage(function (fromId, data) {})
        send: function (map) { if (!closed && ws.readyState === 1) ws.send(JSON.stringify({ t: 'm', m: map })); },
        onMessage: function (f) { msgSubs.push(f); return function () { msgSubs = msgSubs.filter(function (x) { return x !== f; }); }; },
        leave: function () { closed = true; if (stopVoice) { stopVoice(); stopVoice = null; } try { ws.close(); } catch (e) {} }
      };
      function emit() { subs.slice().forEach(function (f) { try { f(peers); } catch (e) {} }); }
      timer = setTimeout(function () { if (!opened) { try { ws.close(); } catch (e) {} fail('Could not reach the online server. Try again.'); } }, 8000);
      ws.onmessage = function (ev) {
        var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'hi') { me = m.id; if (!opened) { opened = true; clearTimeout(timer); resolve(room); try { stopVoice = voiceOn(room, ws, function () { return me; }, function () { return peers; }); } catch (e) {} } }
        else if (m.t === 'm' && m.d && m.d._e) { (evSubs[m.d._e] || []).slice().forEach(function (f) { try { f({ isMe: false, peer: m.from, data: m.d.d }); } catch (e) {} }); }
        else if (m.t === 'm') { msgSubs.slice().forEach(function (f) { try { f(m.from, m.d); } catch (e) {} }); }
        else if (m.t === 'peers') { var old = peers; peers = m.peers.map(function (p) { return { id: p.id, isMe: p.id === me, presence: p.presence }; }); old.forEach(function (o) { if (!o.isMe && !peers.some(function (n) { return n.id === o.id; })) (evSubs.bye || []).slice().forEach(function (f) { try { f({ isMe: false, peer: o.id }); } catch (e) {} }); }); emit(); }
      };
      ws.onerror = function () { fail('Could not connect to the online server.'); };
      ws.onclose = function () { closed = true; if (stopVoice) { stopVoice(); stopVoice = null; } if (!opened) fail('Could not join the room. It may be full.'); else { peers = []; emit(); } };
    });
  }
  window.claude = { use: function (n) { return Promise.resolve(n === 'room' ? { join: join } : null); } };
})();
