/* Online room adapter for Void's Adventure.
   The game was written for the claude.ai room API (claude.use('room')). This provides the same four calls
   (join, peers, onPeers, presence, leave) on top of the Void Games room server at api.hpdvoid.com. */
(function () {
  'use strict';
  if (window.claude) return;
  var BASE = window.__ROOM_BASE || 'wss://api.hpdvoid.com/room/'; // override is for local testing only
  function join(name) {
    return new Promise(function (resolve, reject) {
      var ws, me = '', peers = [], subs = [], msgSubs = [], opened = false, closed = false, timer;
      function fail(msg) { clearTimeout(timer); if (!opened) reject(new Error(msg)); }
      try { ws = new WebSocket(BASE + encodeURIComponent(name)); } catch (e) { reject(new Error('Could not connect to the online server.')); return; }
      var room = {
        peers: function () { return peers; },
        onPeers: function (f) { subs.push(f); return function () { subs = subs.filter(function (x) { return x !== f; }); }; },
        presence: function (o) { if (!closed && ws.readyState === 1) ws.send(JSON.stringify({ t: 'p', d: o })); return Promise.resolve(); },
        id: function () { return me; },
        // private messages to specific players: send({ <peerId>: data, ... }) and onMessage(function (fromId, data) {})
        send: function (map) { if (!closed && ws.readyState === 1) ws.send(JSON.stringify({ t: 'm', m: map })); },
        onMessage: function (f) { msgSubs.push(f); return function () { msgSubs = msgSubs.filter(function (x) { return x !== f; }); }; },
        leave: function () { closed = true; try { ws.close(); } catch (e) {} }
      };
      function emit() { subs.slice().forEach(function (f) { try { f(peers); } catch (e) {} }); }
      timer = setTimeout(function () { if (!opened) { try { ws.close(); } catch (e) {} fail('Could not reach the online server. Try again.'); } }, 8000);
      ws.onmessage = function (ev) {
        var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'hi') { me = m.id; if (!opened) { opened = true; clearTimeout(timer); resolve(room); } }
        else if (m.t === 'm') { msgSubs.slice().forEach(function (f) { try { f(m.from, m.d); } catch (e) {} }); }
        else if (m.t === 'peers') { peers = m.peers.map(function (p) { return { id: p.id, isMe: p.id === me, presence: p.presence }; }); emit(); }
      };
      ws.onerror = function () { fail('Could not connect to the online server.'); };
      ws.onclose = function () { closed = true; if (!opened) fail('Could not join the room. It may be full.'); else { peers = []; emit(); } };
    });
  }
  window.claude = { use: function (n) { return Promise.resolve(n === 'room' ? { join: join } : null); } };
})();
