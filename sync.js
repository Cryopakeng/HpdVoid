/* Void Games cloud saves. Loaded by the hub and by every game page.
   Mirrors every localStorage key that does not start with "vg_" (hub preferences) to the
   signed-in account at api.hpdvoid.com. Does nothing when nobody is signed in. */
(function () {
  'use strict';
  if (window.VoidSync) return;
  var API = 'https://api.hpdvoid.com';
  var K = { token: 'vg_token', user: 'vg_user', base: 'vg_base', hash: 'vg_hash', at: 'vg_synced_at' };
  var busy = false, listeners = [];

  function get(k) { try { return localStorage.getItem(k) } catch (e) { return null } }
  function set(k, v) { try { localStorage.setItem(k, v) } catch (e) {} }
  function del(k) { try { localStorage.removeItem(k) } catch (e) {} }
  function emit() { listeners.forEach(function (f) { try { f(api.status()) } catch (e) {} }) }

  function snapshot() {
    var o = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k.indexOf('vg_') !== 0) o[k] = localStorage.getItem(k);
      }
    } catch (e) {}
    return o;
  }
  function stable(o) { return JSON.stringify(Object.keys(o).sort().map(function (k) { return [k, o[k]] })) }
  function hash(o) { // small non-crypto fingerprint, only used to notice local changes
    var s = stable(o), h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return String(h) + ':' + s.length;
  }
  function apply(data) {
    var cur = snapshot(), changed = false, k;
    for (k in cur) if (!(k in data)) { del(k); changed = true }
    for (k in data) if (typeof data[k] === 'string' && cur[k] !== data[k]) { set(k, data[k]); changed = true }
    return changed;
  }

  // How far along a Void Ops Arena save is (rank XP, every job's XP, friend XP, matches played).
  // Used so a device with an old save can never overwrite a newer one in the cloud.
  function prog(d) {
    try {
      var v = JSON.parse((d && d.voa2) || 'null'); if (!v) return 0;
      var t = (v.xp || 0) + ((v.fr && v.fr.xp) || 0) + ((v.st && v.st.m) || 0) + (v.fr && v.fr.on ? 1 : 0), j = v.jx || {}, k;
      for (k in j) t += j[k] || 0;
      return t;
    } catch (e) { return 0 }
  }
  function applyAndReload(d, up) {
    var changed = apply(d);
    done(up, snapshot());
    if (changed && !sessionStorage.getItem('vg_reloaded')) {
      try { sessionStorage.setItem('vg_reloaded', '1') } catch (e) {}
      location.reload();
    }
  }

  function call(method, path, body, keepalive) {
    var h = { 'content-type': 'application/json' }, t = get(K.token);
    if (t) h.Authorization = 'Bearer ' + t;
    return fetch(API + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, keepalive: !!keepalive })
      .then(function (r) {
        return r.json().catch(function () { return {} }).then(function (j) {
          if (r.status === 401 && t && path.indexOf('/auth/') !== 0) { signedOut() }
          return { ok: r.ok, status: r.status, body: j };
        });
      });
  }
  function signedOut() { del(K.token); del(K.user); del(K.base); del(K.hash); emit() }
  function done(updated, snap) { set(K.base, String(updated)); set(K.hash, hash(snap)); set(K.at, String(Date.now())); emit() }

  function push(force, keepalive) {
    if (!get(K.token)) return Promise.resolve(false);
    var snap = snapshot();
    if (stable(snap).length > 850000) return Promise.resolve(false);
    return call('PUT', '/save', { data: snap, base: Number(get(K.base)) || 0, force: !!force }, keepalive).then(function (r) {
      if (r.ok) { done(r.body.updated, snap); return true }
      if (r.status === 409 && !force) {   // another device saved: never replace a more advanced cloud save with an older one
        return call('GET', '/save').then(function (g) {
          var d = g.ok && g.body.data;
          if (d && prog(d) > prog(snap)) { applyAndReload(d, g.body.updated || 0); return false }
          return push(true, keepalive);
        }).catch(function () { return push(true, keepalive) });
      }
      return false;
    }).catch(function () { return false });
  }

  // Passive check on page load: pull newer cloud data, or push local changes.
  function reconcile() {
    if (!get(K.token) || busy) return Promise.resolve();
    busy = true;
    return call('GET', '/save').then(function (r) {
      if (!r.ok) return;
      var d = r.body.data, up = r.body.updated || 0, base = Number(get(K.base)) || 0;
      if (d && up !== base) {
        var unchanged = get(K.hash) === hash(snapshot()), mine = snapshot();
        if (base !== 0 && prog(d) < prog(mine)) { set(K.base, String(up)); return push(true) }   // the cloud has an older save: restore it from this device
        if (unchanged || base === 0) { applyAndReload(d, up); return }
        if (prog(d) > prog(mine)) { applyAndReload(d, up); return }   // the cloud save is further along
        set(K.base, String(up));
        return push(true);
      }
      if (get(K.hash) !== hash(snapshot())) return push(false);
    }).catch(function () {}).then(function () { busy = false });
  }

  var api = window.VoidSync = {
    API: API,
    req: function (m, path, body) { return call(m, path, body) },
    user: function () { return get(K.user) },
    signedIn: function () { return !!get(K.token) },
    status: function () { return { user: get(K.user), at: Number(get(K.at)) || 0 } },
    onchange: function (f) { listeners.push(f) },
    syncNow: function () { return push(false) },
    localCount: function () { return Object.keys(snapshot()).length },
    // reCAPTCHA v3: resolves with a token for the given action, rejects when the check cannot run
    captcha: function (action) { return captcha(action) },
    captchaReady: function () { return capReady() },
    register: function (u, p, website) {
      return captcha('signup').then(function (tok) { return auth('/auth/register', u, p, website, tok) },
        function () { return { ok: false, error: 'The robot check could not run. Turn off any blocker and try again.' } });
    },
    config: function () { return call('GET', '/auth/config').then(function (r) { return r.ok ? r.body : {} }).catch(function () { return {} }) },
    // email sign-up: step 1 sends a 6-digit code, step 2 checks it and signs you in
    registerStart: function (u, p, email, website) {
      return captcha('signup').then(function (tok) {
        return call('POST', '/auth/register/start', { username: u, password: p, email: email, website: website || '', captcha: tok }).then(function (r) { return r.ok ? { ok: true } : { ok: false, error: r.body.error || 'Something went wrong. Try again.' } }).catch(function () { return { ok: false, error: 'Could not reach the server. Check your connection.' } });
      }, function () { return { ok: false, error: 'The robot check could not run. Turn off any blocker and try again.' } });
    },
    forgot: function (email) {
      return captcha('forgot').then(function (tok) {
        return call('POST', '/auth/forgot', { email: email, captcha: tok }).then(function (r) { return r.ok ? { ok: true } : { ok: false, error: r.body.error || 'Something went wrong. Try again.' } }).catch(function () { return { ok: false, error: 'Could not reach the server. Check your connection.' } });
      }, function () { return { ok: false, error: 'The robot check could not run. Turn off any blocker and try again.' } });
    },
    reset: function (email, code, password) { return authBody('/auth/reset', { email: email, code: code, password: password }) },
    registerVerify: function (email, code) { return authBody('/auth/register/verify', { email: email, code: code }) },
    login: function (u, p) { return auth('/auth/login', u, p) },
    google: function (credential) {
      return captcha('signup').catch(function () { return '' }).then(function (tok) { return authBody('/auth/google', { credential: credential, captcha: tok }) });
    },
    logout: function () { return push(false).then(function () { signedOut() }) },
    // After a sign-in: resolve differences between this device and the cloud.
    // choose(cloudUpdated) is called only when both sides have progress; return 'cloud' or 'device'.
    adopt: function (choose) {
      return call('GET', '/save').then(function (r) {
        if (!r.ok) return 'error';
        var d = r.body.data, up = r.body.updated || 0, snap = snapshot(), have = Object.keys(snap).length > 0;
        if (!d) { set(K.base, '0'); return have ? push(false).then(function () { return 'uploaded' }) : 'empty' }
        if (stable(d) === stable(snap)) { done(up, snap); return 'same' }
        var pick = have ? choose(up) : 'cloud';
        if (pick === 'cloud') { apply(d); done(up, snapshot()); return 'downloaded' }
        set(K.base, String(up));
        return push(true).then(function () { return 'uploaded' });
      }).catch(function () { return 'error' });
    }
  };

  function auth(path, u, p, website, tok) { return authBody(path, { username: u, password: p, website: website || '', captcha: tok || '' }) }

  // ---- robot check (Google reCAPTCHA v3, invisible) ----
  var RCK = '6Lct-EIuAAAAAMAXuVCABHVOKaQda1d7AX7sHmoA', capLoad = null;
  function capReady() {
    if (window.grecaptcha && window.grecaptcha.execute) return Promise.resolve();
    if (capLoad) return capLoad;
    capLoad = new Promise(function (ok, no) {
      var sc = document.createElement('script'); sc.src = 'https://www.google.com/recaptcha/api.js?render=' + RCK; sc.async = true;
      sc.onload = function () { ok() }; sc.onerror = function () { capLoad = null; no(new Error('load')) };
      document.head.appendChild(sc);
    });
    return capLoad;
  }
  function captcha(action) {
    return capReady().then(function () {
      return new Promise(function (ok, no) {
        window.grecaptcha.ready(function () { window.grecaptcha.execute(RCK, { action: action }).then(ok, no) });
      });
    });
  }
  function authBody(path, body) {
    return call('POST', path, body).then(function (r) {
      if (!r.ok) return { ok: false, error: r.body.error || 'Something went wrong. Try again.' };
      set(K.token, r.body.token); set(K.user, r.body.username); del(K.base); del(K.hash);
      if (path === '/auth/register' || path === '/auth/register/verify' || r.body.fresh) set('vg_tour', '1');   // a brand new account: offer the tour once
      emit(); checkBan();
      return { ok: true, username: r.body.username };
    }).catch(function () { return { ok: false, error: 'Could not reach the server. Check your connection.' } });
  }


  // ---- ban lock-out: a banned, signed-in person sees only this screen on every page ----
  var PERM = 4102444800000, banEl = null, banTick = null;
  function human(ms) {
    var s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return d ? d + 'd ' + h + 'h ' + m + 'm ' + x + 's' : h ? h + 'h ' + m + 'm ' + x + 's' : m + 'm ' + x + 's';
  }
  function headline(ms) {
    var d = Math.ceil(ms / 864e5); if (ms > 864e5 - 1) return 'You are banned for ' + d + (d === 1 ? ' day' : ' days');
    var h = Math.ceil(ms / 36e5); if (ms > 36e5) return 'You are banned for ' + h + (h === 1 ? ' hour' : ' hours');
    var m = Math.max(1, Math.ceil(ms / 6e4)); return 'You are banned for ' + m + (m === 1 ? ' minute' : ' minutes');
  }
  function hideBan() {
    if (banTick) { clearInterval(banTick); banTick = null; }
    if (banEl) { banEl.remove(); banEl = null; }
    del('vg_ban');
    if (document.body) { document.body.removeAttribute('inert'); document.body.style.visibility = ''; }
  }
  function showBan(b) {
    set('vg_ban', JSON.stringify({ until: b.until, reason: b.reason || '' }));
    if (banEl) return;
    function build() {
      if (banEl) return;
      var perm = b.until >= PERM;
      var el = document.createElement('div'); el.id = 'vgBan'; el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'vgBanT');
      el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0b0618;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#fff;cursor:default';
      var box = document.createElement('div');
      box.style.cssText = 'max-width:440px;width:100%;box-sizing:border-box;text-align:center;background:#1b0f33;border:2px solid #b3261e;border-radius:16px;padding:28px 24px;box-shadow:0 20px 60px #000a';
      var t = document.createElement('h1'); t.id = 'vgBanT'; t.style.cssText = 'margin:0 0 12px;font-size:26px;line-height:1.25;color:#ff6b6b';
      var left = document.createElement('p'); left.style.cssText = 'margin:8px 0;font-size:18px;font-variant-numeric:tabular-nums';
      var end = document.createElement('p'); end.style.cssText = 'margin:8px 0;font-size:14px;opacity:.8';
      var why = document.createElement('p'); why.style.cssText = 'margin:12px 0 0;font-size:15px;overflow-wrap:anywhere';
      var note = document.createElement('p'); note.style.cssText = 'margin:16px 0 0;font-size:13px;opacity:.65';
      note.textContent = 'You cannot use Void Games while you are banned.';
      box.appendChild(t); box.appendChild(left); box.appendChild(end); if (b.reason) { why.textContent = 'Reason: ' + b.reason; box.appendChild(why); } box.appendChild(note); el.appendChild(box);
      document.documentElement.appendChild(el); banEl = el;
      if (document.body) { document.body.setAttribute('inert', ''); document.body.style.visibility = 'hidden'; }
      [].forEach.call(document.querySelectorAll('audio,video'), function (m) { try { m.pause(); } catch (e) {} });
      [].forEach.call(document.querySelectorAll('dialog[open]'), function (d) { try { d.close(); } catch (e) {} });
      el.addEventListener('keydown', function (e) { e.stopPropagation(); });
      function paint() {
        var ms = b.until - Date.now();
        if (!perm && ms <= 0) { hideBan(); location.reload(); return; }
        t.textContent = perm ? 'You are banned permanently' : headline(ms);
        left.textContent = perm ? '' : 'Time left: ' + human(ms);
        end.textContent = perm ? '' : 'Your ban ends on ' + new Date(b.until).toLocaleString();
      }
      paint(); banTick = setInterval(paint, 1000);
    }
    if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
  }
  function checkBan() {
    if (!get(K.token)) { hideBan(); return Promise.resolve(); }
    return call('GET', '/auth/me').then(function (r) {
      if (!r.ok) return; // offline or expired login: keep whatever is showing
      if (r.body.ban && r.body.ban.until > Date.now()) showBan(r.body.ban); else hideBan();
    }).catch(function () {});
  }
  (function () { // show it instantly from the last known ban, before the network answers
    var c = null; try { c = JSON.parse(get('vg_ban') || 'null'); } catch (e) {}
    if (c && get(K.token) && c.until > Date.now()) showBan(c); else if (c) del('vg_ban');
  })();
  setInterval(function () { if (get(K.token) && document.visibilityState !== 'hidden') checkBan(); }, 60000);

  // Keep the cloud copy fresh while playing.
  setInterval(function () { if (get(K.token) && !busy && get(K.hash) !== hash(snapshot())) push(false) }, 20000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && get(K.token) && get(K.hash) !== hash(snapshot())) push(false, true) });
  window.addEventListener('pagehide', function () { if (get(K.token) && get(K.hash) !== hash(snapshot())) push(false, true) });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { reconcile(); checkBan(); }); else { reconcile(); checkBan(); }
})();
