/* Void Games voice chat: one shared module for every online game and the hub's Settings.
   Players talk directly browser-to-browser (WebRTC); the game's own online connection only carries the setup messages.
   Settings (voice on/off, mic mute key) live in localStorage 'voiceSettings' and are changed in the hub Settings.
   A game starts a session with VoidVoice.start({me, peers, send, range}) and passes incoming 'v' messages to session.signal(from, data). */
(function () {
  'use strict';
  if (window.VoidVoice) return;
  var LS = 'voiceSettings', MU = 'voiceMuted';
  function jget(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  /* Voice chat is OFF by default and needs a birthday that makes the player 12 or older.
     The birthday stays on this device only (the 'vg_' prefix keeps it out of the cloud save). */
  var BD = 'vg_voiceBd';
  function bdGet() { try { var v = localStorage.getItem(BD); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null; } catch (e) { return null; } }
  function ageInfo() {
    var b = bdGet(); if (!b) return { set: false, ok: false, turns: null };
    var p = b.split('-').map(Number), t12 = new Date(p[0] + 12, p[1] - 1, p[2]);
    return { set: true, ok: new Date() >= t12, turns: t12 };
  }
  var S = { on: false, want: false, key: 'KeyM', vol: 1, ptt: false };
  function load() { var o = jget(LS, {}); S.want = o.on === true; S.on = S.want && ageInfo().ok; S.vol = typeof o.vol === 'number' && o.vol >= 0 && o.vol <= 1 ? o.vol : 1; S.key = typeof o.key === 'string' && /^[A-Za-z0-9]{1,16}$/.test(o.key) ? o.key : 'KeyM'; S.ptt = o.ptt === true; }
  load();
  var muted = {}; jget(MU, []).forEach(function (n) { muted[String(n).toLowerCase()] = 1; });
  function saveMu() { try { localStorage.setItem(MU, JSON.stringify(Object.keys(muted).slice(0, 200))); } catch (e) {} }
  var ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  var cur = null, AC = null, btn = null, ls = [];
  function acx() { if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} } if (AC && AC.state === 'suspended') AC.resume(); return AC; }
  function level(an, buf) { an.getByteTimeDomainData(buf); var m = 0; for (var i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i] - 128)); return m / 128; }
  function idNum(id) { return parseInt(String(id).replace(/\D/g, ''), 10) || 0; }
  function keyName(c) { return String(c).replace(/^Key/, '').replace(/^Digit/, ''); }
  var tt = null, tel = null;
  function toast(text) {
    try {
      if (!tel) { tel = document.createElement('div'); tel.setAttribute('data-voicetoast', '1'); tel.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147482002;background:rgba(10,5,25,.92);color:#fff;border:1px solid #b36bff;border-radius:10px;padding:9px 16px;font:bold 14px/1.2 monospace;pointer-events:none;text-align:center;max-width:90%'; document.body.appendChild(tel); }
      tel.textContent = text; tel.style.display = ''; clearTimeout(tt); tt = setTimeout(function () { if (tel) tel.style.display = 'none'; }, 1800);
    } catch (e) {}
  }
  function notify() { ls.forEach(function (f) { try { f(S); } catch (e) {} }); }

  function start(o) {
    if (cur) cur.stop();
    load();
    var range = o.range == null ? 26 : o.range, max = o.max || 6;
    var s = { VC: {}, mic: null, track: null, meAn: null, meBuf: null, meSp: 0, spk: {}, timer: null, dead: false };
    function pos(p) { return { x: +p.x || 0, y: +p.y || 0 }; }
    function dist(a, b) { var A = pos(a), B = pos(b); return Math.hypot(A.x - B.x, A.y - B.y); }
    function find(id) { var L = o.peers() || []; for (var i = 0; i < L.length; i++) if (L[i].id === id) return L[i]; return null; }
    function isMuted(p) { return !!(p && muted[String(p.name || '').toLowerCase()]); }
    function open(id) {
      if (s.VC[id] || typeof RTCPeerConnection === 'undefined') return s.VC[id];
      var pc = new RTCPeerConnection(ICE), v = { pc: pc, audio: null, an: null, buf: null, sp: 0, init: String(o.me().id) < String(id), pend: [], rd: false, snd: null };
      s.VC[id] = v;
      if (v.init) { var tr = pc.addTransceiver('audio', { direction: 'sendrecv' }); v.snd = tr.sender; if (s.track) tr.sender.replaceTrack(s.track).catch(function () {}); }
      pc.onicecandidate = function (e) { if (e.candidate) o.send(id, { k: 'v', t: 'ice', s: e.candidate }); };
      pc.ontrack = function (e) {
        var a = new Audio(); a.autoplay = true; a.srcObject = e.streams[0] || new MediaStream([e.track]); a.volume = 0; v.audio = a; a.play().catch(function () {});
        var c = acx(); if (c) { try { var src = c.createMediaStreamSource(a.srcObject); v.an = c.createAnalyser(); v.an.fftSize = 256; v.buf = new Uint8Array(256); src.connect(v.an); } catch (x) {} }
      };
      pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close(id); };
      if (v.init) pc.createOffer().then(function (d) { return pc.setLocalDescription(d); }).then(function () { o.send(id, { k: 'v', t: 'offer', s: pc.localDescription }); }).catch(function () { close(id); });
      return v;
    }
    function close(id) { var v = s.VC[id]; if (!v) return; delete s.VC[id]; try { v.pc.close(); } catch (e) {} if (v.audio) { v.audio.pause(); v.audio.srcObject = null; } if (s.spk[id]) { s.spk[id] = 0; o.onSpeak && o.onSpeak(id, false); } }
    s.signal = function (from, d) {
      if (s.dead || !S.on || !d || d.k !== 'v') return; var p = find(from); if (!p || isMuted(p)) return;
      if (d.t === 'offer') {
        if (Object.keys(s.VC).length >= max && !s.VC[from]) return;
        if (s.VC[from] && s.VC[from].init) return;
        var v = s.VC[from] || open(from); if (!v) return;
        v.pc.setRemoteDescription(d.s).then(function () { v.rd = true; var t = v.pc.getTransceivers()[0]; if (t) { t.direction = 'sendrecv'; v.snd = t.sender; if (s.track) t.sender.replaceTrack(s.track).catch(function () {}); } return v.pc.createAnswer(); })
          .then(function (a) { return v.pc.setLocalDescription(a); })
          .then(function () { o.send(from, { k: 'v', t: 'answer', s: v.pc.localDescription }); v.pend.splice(0).forEach(function (c) { v.pc.addIceCandidate(c).catch(function () {}); }); })
          .catch(function () { close(from); });
      } else if (d.t === 'answer') {
        var w = s.VC[from]; if (w && w.init && !w.rd) w.pc.setRemoteDescription(d.s).then(function () { w.rd = true; w.pend.splice(0).forEach(function (c) { w.pc.addIceCandidate(c).catch(function () {}); }); }).catch(function () { close(from); });
      } else if (d.t === 'ice') { var x = s.VC[from]; if (!x) return; if (x.rd) x.pc.addIceCandidate(d.s).catch(function () {}); else x.pend.push(d.s); }
    };
    var last = 0;
    function tick() {
      if (s.dead) return; var now = Date.now(), dt = Math.min(.5, (now - last) / 1000); last = now;
      if (!S.on) { for (var k in s.VC) close(k); return; }
      var me = o.me(), L = o.peers() || [], near = [];
      L.forEach(function (p) { if (!p || p.id === me.id || isMuted(p)) return; var d = dist(me, p); if (d < range) near.push([d, p.id]); });
      near.sort(function (a, b) { return a[0] - b[0]; });
      near.slice(0, max).forEach(function (n) { if (!s.VC[n[1]] && String(me.id) < String(n[1])) open(n[1]); });
      for (var id in s.VC) { var p = find(id); if (!p || isMuted(p) || dist(me, p) > range + (range === Infinity ? 0 : range * .6)) close(id); }
      for (var id2 in s.VC) {
        var v = s.VC[id2], p2 = find(id2); if (!p2) continue; var d2 = dist(me, p2);
        if (v.audio) v.audio.volume = S.vol * (range === Infinity ? 1 : Math.max(0, Math.min(1, 1 - (d2 - range * .15) / (range * .85))));
        v.sp = v.an && level(v.an, v.buf) > .06 ? .4 : Math.max(0, v.sp - dt);
        var on = v.sp > 0 ? 1 : 0; if (on !== (s.spk[id2] || 0)) { s.spk[id2] = on; o.onSpeak && o.onSpeak(id2, !!on); }
      }
      if (s.meAn) { var mo = s.track && s.track.enabled && level(s.meAn, s.meBuf) > .06; s.meSp = mo ? .4 : Math.max(0, s.meSp - dt); var son = s.meSp > 0 ? 1 : 0; if (son !== (s.spk.me || 0)) { s.spk.me = son; o.onSpeak && o.onSpeak('me', !!son); paint(); } }
    }
    s.micOn = function () { return !!s.mic; };
    s.toggle = function () { s.setMic(!s.mic); };
    s.setMic = function (want, quiet) {
      if (s.dead) return; s.want = want; load(); if (!S.on) { var why = ageInfo().ok ? 'Voice chat is off. Turn it on in the hub Settings.' : (ageInfo().set ? 'Voice chat unlocks when you turn 12.' : 'Voice chat is off. Enter your birthday in the hub Settings to use it.'); toast(why); return; }
      if (!want && !s.mic) return; if (want && s.mic) return;
      if (s.mic) { s.mic.getTracks().forEach(function (t) { t.stop(); }); s.mic = null; s.track = null; s.meAn = null; for (var k in s.VC) if (s.VC[k].snd) s.VC[k].snd.replaceTrack(null).catch(function () {}); paint(); o.onState && o.onState(false); if (!quiet) toast('Voice chat muted'); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { o.onMsg && o.onMsg('Voice chat is not supported in this browser.'); return; }
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (st) {
        if (s.dead || s.want === false) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
        s.mic = st; s.track = st.getAudioTracks()[0];
        for (var k in s.VC) if (s.VC[k].snd) s.VC[k].snd.replaceTrack(s.track).catch(function () {});
        var c = acx(); if (c) { try { var src = c.createMediaStreamSource(st); s.meAn = c.createAnalyser(); s.meAn.fftSize = 256; s.meBuf = new Uint8Array(256); src.connect(s.meAn); } catch (e) {} }
        paint(); o.onState && o.onState(true); if (!quiet) toast('Voice chat unmuted');
      }).catch(function () { o.onMsg && o.onMsg('Could not use the microphone. Allow it in your browser settings and try again.'); });
    };
    s.stop = function () {
      s.dead = true; clearInterval(s.timer); for (var k in s.VC) close(k);
      if (s.mic) s.mic.getTracks().forEach(function (t) { t.stop(); }); s.mic = null; s.track = null;
      if (btn) { btn.remove(); btn = null; } if (cur === s) cur = null;
    };
    function paint() {
      if (!btn) return; btn.style.display = S.on ? '' : 'none';
      btn.textContent = S.ptt ? (s.mic ? '\uD83C\uDFA4 TALKING' : '\uD83C\uDFA4 HOLD ' + keyName(S.key)) : (s.mic ? '\uD83C\uDFA4 MIC ON' : '\uD83C\uDFA4 MIC OFF') + ' (' + keyName(S.key) + ')';
      btn.style.background = s.mic ? '#1f7a3a' : 'rgba(10,5,25,.78)'; btn.style.outline = s.meSp > 0 ? '3px solid #7dff9a' : 'none';
    }
    if (o.ui !== false) {
      btn = document.createElement('button'); btn.type = 'button'; btn.setAttribute('data-voicebtn', '1');
      btn.style.cssText = (o.pos || 'right:10px;bottom:34px') + ';position:fixed;z-index:2147482000;color:#fff;border:1px solid rgba(179,107,255,.7);border-radius:10px;padding:7px 11px;font:bold 12px/1 monospace;cursor:pointer;touch-action:manipulation;opacity:.85';
      btn.onclick = function (e) { e.stopPropagation(); if (!S.ptt) s.toggle(); };
      btn.onpointerdown = function (e) { if (S.ptt) { e.stopPropagation(); s.setMic(true, true); } };
      btn.onpointerup = btn.onpointerleave = btn.onpointercancel = function () { if (S.ptt && s.mic) s.setMic(false, true); }; document.body.appendChild(btn); paint();
    }
    last = Date.now(); s.timer = setInterval(tick, 400); cur = s; return s;
  }
  addEventListener('keydown', function (e) {
    if (!cur || e.repeat) return; var t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
    if (e.code === S.key && S.on) { if (S.ptt) cur.setMic(true, true); else cur.toggle(); }
  });
  addEventListener('keyup', function (e) { if (cur && S.ptt && e.code === S.key) cur.setMic(false, true); });
  addEventListener('blur', function () { if (cur && S.ptt && cur.mic) cur.setMic(false, true); });
  addEventListener('storage', function (e) { if (e.key === LS) load(); });
  window.VoidVoice = {
    start: start,
    settings: function () { load(); var a = ageInfo(); return { on: S.on, want: S.want, key: S.key, vol: S.vol, ptt: S.ptt, bd: bdGet(), set: a.set, ok: a.ok, turns: a.turns }; },
    set: function (p) {
      load(); var res = { ok: true };
      if (p && typeof p.bd === 'string') {
        var a0 = ageInfo(), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.bd), y = m && +m[1], mo = m && +m[2], d = m && +m[3], dt = m && new Date(y, mo - 1, d);
        if (a0.set && !a0.ok) res = { ok: false, error: 'You can use voice chat when you turn 12.' };
        else if (!m || dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d || y < 1900 || dt > new Date()) res = { ok: false, error: 'That is not a real date. Check the month, day and year.' };
        else { try { localStorage.setItem(BD, p.bd); } catch (e) {} }
      }
      if (p && typeof p.on === 'boolean') S.want = p.on && ageInfo().ok;
      if (p && typeof p.key === 'string' && /^[A-Za-z0-9]{1,16}$/.test(p.key)) S.key = p.key;
      if (p && typeof p.ptt === 'boolean') S.ptt = p.ptt;
      if (p && typeof p.vol === 'number' && p.vol >= 0 && p.vol <= 1) S.vol = Math.round(p.vol * 100) / 100;
      try { localStorage.setItem(LS, JSON.stringify({ on: S.want, key: S.key, vol: S.vol, ptt: S.ptt })); } catch (e) {}
      load(); notify(); return res;
    },
    keyName: keyName,
    isMuted: function (n) { return !!muted[String(n || '').toLowerCase()]; },
    setMuted: function (n, on) { n = String(n || '').toLowerCase(); if (on) muted[n] = 1; else delete muted[n]; saveMu(); },
    onchange: function (f) { ls.push(f); },
    active: function () { return cur; }
  };
})();
