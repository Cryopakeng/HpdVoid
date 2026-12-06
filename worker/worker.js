// Sign in with GitHub for hpdvoid.com. Runs as a Cloudflare Worker on api.hpdvoid.com.
// Secrets: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, SESSION_SECRET
const SITE = 'https://hpdvoid.com';
const API = 'https://api.hpdvoid.com';
const DAYS = 30;
const enc = new TextEncoder();
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function key(env) { return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
async function sign(env, obj) { const p = b64u(enc.encode(JSON.stringify(obj))); const s = await crypto.subtle.sign('HMAC', await key(env), enc.encode(p)); return p + '.' + b64u(s); }
async function verify(env, tok) {
  if (!tok || !tok.includes('.')) return null; const [p, s] = tok.split('.');
  let ok = false; try { ok = await crypto.subtle.verify('HMAC', await key(env), unb64u(s), enc.encode(p)); } catch (e) {}
  if (!ok) return null; try { const o = JSON.parse(new TextDecoder().decode(unb64u(p))); return o.exp > Date.now() ? o : null; } catch (e) { return null; }
}
const cookie = (req, n) => { const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + n + '=([^;]*)')); return m ? m[1] : null; };
const setC = (n, v, age) => `${n}=${v}; Domain=hpdvoid.com; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const cors = { 'Access-Control-Allow-Origin': SITE, 'Access-Control-Allow-Credentials': 'true', 'Vary': 'Origin' };
const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors, ...extra } });

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'content-type' } });

    if (u.pathname === '/auth/login') {
      const state = b64u(crypto.getRandomValues(new Uint8Array(16)));
      const dest = new URL('https://github.com/login/oauth/authorize');
      dest.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: API + '/auth/callback', scope: 'read:user', state }).toString();
      return new Response(null, { status: 302, headers: { Location: dest.toString(), 'Set-Cookie': setC('oauth_state', state, 600) } });
    }

    if (u.pathname === '/auth/callback') {
      const code = u.searchParams.get('code'), state = u.searchParams.get('state');
      if (!code || !state || state !== cookie(req, 'oauth_state')) return new Response('Login failed: bad state. Go back and try again.', { status: 400 });
      const tr = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST', headers: { Accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: API + '/auth/callback' })
      });
      const t = await tr.json();
      if (!t.access_token) return new Response('Login failed: GitHub did not accept the code.', { status: 400 });
      const ur = await fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer ' + t.access_token, 'User-Agent': 'hpdvoid-login', Accept: 'application/vnd.github+json' } });
      const g = await ur.json();
      if (!g.id) return new Response('Login failed: could not read your GitHub profile.', { status: 400 });
      const session = await sign(env, { id: g.id, login: g.login, avatar: g.avatar_url, exp: Date.now() + DAYS * 864e5 });
      const h = new Headers({ Location: SITE + '/#account' });
      h.append('Set-Cookie', setC('session', session, DAYS * 86400));
      h.append('Set-Cookie', setC('oauth_state', '', 0));
      return new Response(null, { status: 302, headers: h });
    }

    if (u.pathname === '/auth/me') {
      const s = await verify(env, cookie(req, 'session'));
      return json(s ? { user: { id: s.id, login: s.login, avatar: s.avatar } } : { user: null });
    }

    if (u.pathname === '/auth/logout' && req.method === 'POST') {
      return json({ ok: true }, 200, { 'Set-Cookie': setC('session', '', 0) });
    }

    return new Response('Not found', { status: 404 });
  }
};
