// Accounts + cloud saves for hpdvoid.com. Cloudflare Worker + D1, served at api.hpdvoid.com
// Secret: SESSION_SECRET
const SITE = 'https://hpdvoid.com';
const DAYS = 60, MAX_SAVE = 900000;
const enc = new TextEncoder();
const cors = { 'Access-Control-Allow-Origin': SITE, 'Vary': 'Origin' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

async function hmacKey(env) { return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
async function makeToken(env, u) {
  const p = b64u(enc.encode(JSON.stringify({ id: u.id, name: u.username, exp: Date.now() + DAYS * 864e5 })));
  return p + '.' + b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(p)));
}
async function readToken(env, req) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!t.includes('.')) return null;
  const [p, s] = t.split('.');
  let ok = false; try { ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(s), enc.encode(p)); } catch (e) {}
  if (!ok) return null;
  try { const o = JSON.parse(new TextDecoder().decode(unb64u(p))); return o.exp > Date.now() ? o : null; } catch (e) { return null; }
}
async function hashPw(pw, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, k, 256));
}
const same = (a, b) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
async function tooMany(env, key, max, windowMs) {
  const since = Date.now() - windowMs;
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM attempts WHERE k = ? AND ts > ?').bind(key, since).first();
  return r.n >= max;
}
const note = (env, key) => env.DB.prepare('INSERT INTO attempts (k, ts) VALUES (?, ?)').bind(key, Date.now()).run();

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url), ip = req.headers.get('CF-Connecting-IP') || '?';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET,POST,PUT', 'Access-Control-Allow-Headers': 'content-type,authorization', 'Access-Control-Max-Age': '86400' } });
    ctx.waitUntil(env.DB.prepare('DELETE FROM attempts WHERE ts < ?').bind(Date.now() - 864e5).run());

    if (u.pathname === '/auth/register' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (b.website) return json({ error: 'Bad request.' }, 400);
      const name = String(b.username || '').trim(), pw = String(b.password || '');
      if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
      if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
      if (await tooMany(env, 'reg:' + ip, 5, 36e5)) return json({ error: 'Too many sign-ups from here. Try again later.' }, 429);
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      try {
        const r = await env.DB.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)').bind(name, salt, await hashPw(pw, salt), Date.now()).run();
        await note(env, 'reg:' + ip);
        const user = { id: r.meta.last_row_id, username: name };
        return json({ token: await makeToken(env, user), username: name });
      } catch (e) { return json({ error: 'That username is taken.' }, 409); }
    }

    if (u.pathname === '/auth/login' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const name = String(b.username || '').trim(), pw = String(b.password || '');
      const key = 'login:' + name.toLowerCase() + ':' + ip;
      if (await tooMany(env, key, 8, 600000)) return json({ error: 'Too many tries. Wait 10 minutes and try again.' }, 429);
      const row = await env.DB.prepare('SELECT id, username, salt, hash FROM users WHERE username = ?').bind(name).first();
      const h = await hashPw(pw.slice(0, 200), row ? row.salt : '00'.repeat(16));
      if (!row || !same(h, row.hash)) { await note(env, key); return json({ error: 'Wrong username or password.' }, 401); }
      return json({ token: await makeToken(env, row), username: row.username });
    }

    if (u.pathname === '/auth/me' && req.method === 'GET') {
      const t = await readToken(env, req); return t ? json({ username: t.name }) : json({ error: 'Not signed in.' }, 401);
    }

    if (u.pathname === '/save') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Not signed in.' }, 401);
      if (req.method === 'GET') {
        const r = await env.DB.prepare('SELECT data, updated FROM saves WHERE user_id = ?').bind(t.id).first();
        return json(r ? { data: JSON.parse(r.data), updated: r.updated } : { data: null, updated: 0 });
      }
      if (req.method === 'PUT') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        if (!b || typeof b.data !== 'object' || b.data === null || Array.isArray(b.data)) return json({ error: 'Bad save.' }, 400);
        const s = JSON.stringify(b.data); if (s.length > MAX_SAVE) return json({ error: 'Save is too large to store.' }, 413);
        const cur = await env.DB.prepare('SELECT updated FROM saves WHERE user_id = ?').bind(t.id).first();
        if (cur && !b.force && Number(b.base) !== cur.updated) return json({ error: 'conflict', updated: cur.updated }, 409);
        const now = Math.max(Date.now(), (cur ? cur.updated : 0) + 1);
        await env.DB.prepare('INSERT INTO saves (user_id, data, updated) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated = excluded.updated').bind(t.id, s, now).run();
        return json({ ok: true, updated: now });
      }
    }
    return new Response('Not found', { status: 404 });
  }
};
