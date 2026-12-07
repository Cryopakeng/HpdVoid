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
      if (r.status === 409 && !force) return push(true, keepalive); // another device saved; this device is the active one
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
        var unchanged = get(K.hash) === hash(snapshot());
        if (unchanged || base === 0) {
          var snapChanged = apply(d);
          done(up, snapshot());
          if (snapChanged && !sessionStorage.getItem('vg_reloaded')) {
            try { sessionStorage.setItem('vg_reloaded', '1') } catch (e) {}
            location.reload();
          }
          return;
        }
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
    register: function (u, p, website) { return auth('/auth/register', u, p, website) },
    login: function (u, p) { return auth('/auth/login', u, p) },
    google: function (credential) { return authBody('/auth/google', { credential: credential }) },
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

  function auth(path, u, p, website) { return authBody(path, { username: u, password: p, website: website || '' }) }
  function authBody(path, body) {
    return call('POST', path, body).then(function (r) {
      if (!r.ok) return { ok: false, error: r.body.error || 'Something went wrong. Try again.' };
      set(K.token, r.body.token); set(K.user, r.body.username); del(K.base); del(K.hash);
      emit();
      return { ok: true, username: r.body.username };
    }).catch(function () { return { ok: false, error: 'Could not reach the server. Check your connection.' } });
  }

  // Keep the cloud copy fresh while playing.
  setInterval(function () { if (get(K.token) && !busy && get(K.hash) !== hash(snapshot())) push(false) }, 20000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && get(K.token) && get(K.hash) !== hash(snapshot())) push(false, true) });
  window.addEventListener('pagehide', function () { if (get(K.token) && get(K.hash) !== hash(snapshot())) push(false, true) });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', reconcile); else reconcile();
})();
