// Accounts + cloud saves for hpdvoid.com. Cloudflare Worker + D1, served at api.hpdvoid.com
// Secret: SESSION_SECRET. Var: GOOGLE_CLIENT_ID (public, set in wrangler.toml)
import { JJKWorld } from './jjk.js';
export { JJKWorld };
const SITE = 'https://hpdvoid.com';
const OWNER = 'hpd_void'; // permanent admin; usernames are unique (case-insensitive), so only the real owner can hold this name
const isOwner = n => String(n).toLowerCase() === OWNER;
// Ranks: owner (HPD_void, only one, permanent) > trusted (can add admins) > admin (can use the panel)
async function rankOf(env, t) {
  if (!t) return null;
  if (isOwner(t.name)) return 'owner';
  const r = await env.DB.prepare('SELECT rank FROM admins WHERE user_id = ?').bind(t.id).first();
  return r ? (r.rank === 'trusted' ? 'trusted' : 'admin') : null;
}
const LEVEL = { owner: 3, trusted: 2, admin: 1 };
const lvl = r => LEVEL[r] || 0;
const PERM = 4102444800000; // "permanent" = year 2100
async function activeBan(env, userId) {
  return await env.DB.prepare('SELECT until, reason FROM bans WHERE user_id = ? AND until > ?').bind(userId, Date.now()).first();
}
async function rankOfName(env, row) { return rankOf(env, { id: row.id, name: row.username }); }
function validDuration(d) { d = Number(d); return Number.isFinite(d) && (d === 0 || (d >= 60000 && d <= 3.2e10)) ? d : null; }
function banMsg(b) { return b.until >= PERM ? 'You are banned from commenting.' : 'You are banned from commenting until ' + new Date(b.until).toUTCString() + '.'; }
const isHuman = async (env, id) => !env.RECAPTCHA_V2_SECRET || !!(await env.DB.prepare('SELECT 1 AS o FROM humans WHERE user_id = ?').bind(id).first());
// reCAPTCHA v2 ("I'm not a robot" box) check, used before someone's first comment. Returns an error message or null.
async function verifyCaptchaV2(env, token, ip) {
  if (!env.RECAPTCHA_V2_SECRET) return null;
  token = String(token || '');
  if (token.length < 20 || token.length > 4000) return 'Please tick the box again.';
  let j = null;
  try {
    const r = await fetch(env.RECAPTCHA_VERIFY_URL || 'https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body: new URLSearchParams({ secret: env.RECAPTCHA_V2_SECRET, response: token, remoteip: ip }) });
    j = await r.json();
  } catch (e) { return 'Could not reach the check service. Try again.'; }
  if (!j || !j.success) return 'The check failed. Please try again.';
  if (!env.RECAPTCHA_VERIFY_URL && j.hostname && !/(^|\.)hpdvoid\.com$/.test(String(j.hostname))) return 'The check failed. Please try again.';
  return null;
}
// reCAPTCHA v3 check. Returns an error message, or null when the visitor passed (or no secret is configured).
async function verifyCaptcha(env, token, ip, action) {
  if (!env.RECAPTCHA_SECRET) return null;
  token = String(token || '');
  if (token.length < 20 || token.length > 4000) return 'Please complete the robot check again.';
  let j = null;
  try {
    const r = await fetch(env.RECAPTCHA_VERIFY_URL || 'https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body: new URLSearchParams({ secret: env.RECAPTCHA_SECRET, response: token, remoteip: ip }) });
    j = await r.json();
  } catch (e) { return 'Could not reach the check service. Try again.'; }
  if (!j || !j.success) return 'The robot check failed. Please try again.';
  if (!env.RECAPTCHA_VERIFY_URL && j.hostname && !/(^|\.)hpdvoid\.com$/.test(String(j.hostname))) return 'The robot check failed. Please try again.';
  if ((typeof j.score === 'number' && j.score < 0.5) || (j.action && j.action !== action)) return 'The robot check could not confirm you are human. Try again later.';
  return null;
}
// Comments may not contain links or code (checked after removing hidden characters and look-alike letters)
const TLDS = 'com|net|org|io|gg|ly|xyz|ru|tk|ml|to|tv|app|dev|gl|link|info|biz|uk|de|fr|cc|ws|vip|club|site|online|shop|store|live|fun|top|win|icu|cn|ga|cf|gq|sh|ai|page|cloud|tech|website|space|click|download|zip|mov';
function badComment(text) {
  const t = String(text).normalize('NFKC').replace(/[\u200b-\u200f\u2060\u202a-\u202e\ufeff\u00ad]/g, '').replace(/<3/g, '');
  const flat = t.replace(/\s*(\(dot\)|\[dot\]|\{dot\}|\bdot\b)\s*/gi, '.').replace(/\s+\.\s*/g, '.');
  if (/\b(https?|ftp|ftps|file|data|javascript|vbscript|mailto|wss?|tel|sms|blob):/i.test(t) || /\/\/[a-z0-9]/i.test(t) || /\bwww\s*\./i.test(t)
    || new RegExp('(^|[^a-z0-9])[a-z0-9][a-z0-9-]{0,62}\\.(' + TLDS + ')(?![a-z0-9])', 'i').test(flat)
    || /\b[a-z0-9-]{2,}\.[a-z]{2,}\/\S*/i.test(flat) || /\b\d{1,3}(\.\d{1,3}){3}\b/.test(flat) || /\b(discord|t)\s*\.\s*(gg|me)\b/i.test(flat) || /\b(bit\.ly|tinyurl|goo\.gl|youtu\.be)\b/i.test(flat)) return 'Links are not allowed in comments.';
  if (/[<>`]/.test(t) || /\$\{/.test(t) || /&#?\w+;/.test(t) || /\\(x[0-9a-f]{2}|u[0-9a-f]{4})/i.test(t)
    || (/[{}]/.test(t) && /[;=()]/.test(t))
    || /(\bfunction\s*\w*\s*\(|=>|\b(const|let|var)\s+[\w$]+\s*=|<\?php|\bselect\b.+\bfrom\b|\bdrop\s+table\b|\bunion\s+select\b|\bon(error|load|click|focus|mouseover)\s*=|\beval\s*\(|\balert\s*\(|\bdocument\.|\bwindow\.|\bconsole\.|\bimport\s+.+\s+from\b|#include|\bSystem\.out|\bdef\s+\w+\(|\bprint\s*\(|\bexec\s*\(|;\s*\w+\s*\(.*\)\s*;)/i.test(t)) return 'Code is not allowed in comments.';
  return null;
}
const INVITE_MS = 30 * 60000;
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


// Verify a Google Sign-In ID token (RS256 JWT) against Google's published keys.
async function verifyGoogle(env, cred) {
  const parts = String(cred || '').split('.'); if (parts.length !== 3 || !env.GOOGLE_CLIENT_ID) return null;
  try {
    const head = JSON.parse(new TextDecoder().decode(unb64u(parts[0]))), pay = JSON.parse(new TextDecoder().decode(unb64u(parts[1])));
    if (head.alg !== 'RS256') return null;
    const jw = await (await fetch('https://www.googleapis.com/oauth2/v3/certs', { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
    const jwk = (jw.keys || []).find(k => k.kid === head.kid); if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(parts[2]), enc.encode(parts[0] + '.' + parts[1]))) return null;
    if (pay.aud !== env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(pay.iss)) return null;
    if (!(pay.exp * 1000 > Date.now()) || !pay.sub) return null;
    return pay;
  } catch (e) { return null; }
}


// ---- email sign-up with a 6-digit code ----
const EMAIL_RE = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const mailOn = env => !!env.RESEND_API_KEY;
async function codeHash(env, email, code) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(code + ':' + email + ':' + env.SESSION_SECRET))); }
async function sendMail(env, to, subject, html, text) {
  try {
    const r = await fetch(env.MAIL_URL || 'https://api.resend.com/emails', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY }, body: JSON.stringify({ from: env.MAIL_FROM || 'Void Games <noreply@hpdvoid.com>', to: [to], subject, html, text }) });
    return r.ok;
  } catch (e) { return false; }
}
async function sendCode(env, email, code) {
  const html = '<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto"><h2>Void Games</h2><p>Your verification code is:</p><p style="font-size:34px;letter-spacing:8px;font-weight:800">' + code + '</p><p>It expires in 10 minutes. If you did not try to sign up, you can ignore this email.</p></div>';
  return sendMail(env, email, 'Your Void Games code: ' + code, html, 'Your Void Games verification code is ' + code + '. It expires in 10 minutes.');
}
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// tell someone they have a new friend (only if their account has a verified email)
async function emailNewFriend(env, userId, friendName) {
  if (!mailOn(env)) return;
  try {
    const row = await env.DB.prepare('SELECT username, email FROM users WHERE id = ?').bind(userId).first();
    if (!row || !row.email) return;
    const n = escHtml(friendName);
    await sendMail(env, row.email, n + ' is now your friend on Void Games',
      '<div style="font-family:system-ui,sans-serif;max-width:460px;margin:auto"><h2>You have a new friend!</h2><p>Hi ' + escHtml(row.username) + ', <b>' + n + '</b> is now on your friends list on Void Games.</p><p>Open <a href="https://hpdvoid.com">hpdvoid.com</a> and press <b>Friends</b> to invite them to a game.</p><p style="color:#888;font-size:12px">You get this email because you have an account at hpdvoid.com.</p></div>',
      'Hi ' + row.username + ', ' + friendName + ' is now on your friends list on Void Games. Open https://hpdvoid.com and press Friends to invite them to a game.');
  } catch (e) {}
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url), ip = req.headers.get('CF-Connecting-IP') || '?';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE', 'Access-Control-Allow-Headers': 'content-type,authorization', 'Access-Control-Max-Age': '86400' } });
    ctx.waitUntil(env.DB.prepare('DELETE FROM attempts WHERE ts < ?').bind(Date.now() - 864e5).run());

    if (u.pathname === '/ws') { // Jujutsu RPG online world
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Jujutsu RPG server', { status: 426 });
      const origin = req.headers.get('Origin');
      if (origin !== SITE && origin !== 'https://www.hpdvoid.com' && !(env.EXTRA_ORIGIN && origin === env.EXTRA_ORIGIN)) return new Response('Forbidden', { status: 403 });
      if (await tooMany(env, 'jjk:' + ip, 20, 60000)) return new Response('Slow down', { status: 429 });
      await note(env, 'jjk:' + ip);
      return env.JJK.get(env.JJK.idFromName('main')).fetch(req);
    }

    if (u.pathname.startsWith('/room/') && req.headers.get('Upgrade') === 'websocket') {
      const origin = req.headers.get('Origin');
      if (origin !== SITE && !(env.EXTRA_ORIGIN && origin === env.EXTRA_ORIGIN)) return new Response('Forbidden', { status: 403 });
      const name = decodeURIComponent(u.pathname.slice(6));
      if (!/^(void|hs)-[a-z0-9]{5}$/.test(name)) return new Response('Bad room', { status: 400 });
      if (await tooMany(env, 'room:' + ip, 30, 60000)) return new Response('Slow down', { status: 429 });
      await note(env, 'room:' + ip);
      return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(req);
    }

    if (u.pathname === '/auth/config' && req.method === 'GET') return json({ emailVerify: mailOn(env), google: !!env.GOOGLE_CLIENT_ID });

    if (u.pathname === '/auth/register/start' && req.method === 'POST') {
      if (!mailOn(env)) return json({ error: 'Email sign-up is not available right now.' }, 503);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (b.website) return json({ error: 'Bad request.' }, 400);
      const name = String(b.username || '').trim(), pw = String(b.password || ''), email = String(b.email || '').trim().toLowerCase();
      if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
      if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
      if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
      if (await tooMany(env, 'regs:' + ip, 8, 36e5)) return json({ error: 'Too many sign-ups from here. Try again later.' }, 429);
      if (await tooMany(env, 'mail:' + email, 3, 36e5)) return json({ error: 'A code was already sent to that email a few times. Try again in an hour.' }, 429);
      { const bad = await verifyCaptcha(env, b.captcha, ip, 'signup'); if (bad) return json({ error: bad }, 400); }
      if (await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(name).first()) return json({ error: 'That username is taken.' }, 409);
      if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return json({ error: 'An account with that email already exists. Try signing in.' }, 409);
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      await env.DB.prepare('INSERT OR REPLACE INTO email_pending (email, username, salt, hash, code_hash, expires, tries, created) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
        .bind(email, name, salt, await hashPw(pw, salt), await codeHash(env, email, code), Date.now() + 600000, Date.now()).run();
      await note(env, 'regs:' + ip); await note(env, 'mail:' + email);
      if (!await sendCode(env, email, code)) return json({ error: 'Could not send the email. Check the address and try again.' }, 502);
      return json({ ok: true, pending: true });
    }

    if (u.pathname === '/auth/register/verify' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const email = String(b.email || '').trim().toLowerCase(), code = String(b.code || '').replace(/\s/g, '');
      if (!/^\d{6}$/.test(code)) return json({ error: 'Enter the 6-digit code.' }, 400);
      const row = await env.DB.prepare('SELECT * FROM email_pending WHERE email = ?').bind(email).first();
      if (!row || row.expires < Date.now()) return json({ error: 'That code expired. Go back and request a new one.' }, 400);
      if (row.tries >= 5) { await env.DB.prepare('DELETE FROM email_pending WHERE email = ?').bind(email).run(); return json({ error: 'Too many wrong tries. Request a new code.' }, 429); }
      if (!same(await codeHash(env, email, code), row.code_hash)) {
        await env.DB.prepare('UPDATE email_pending SET tries = tries + 1 WHERE email = ?').bind(email).run();
        return json({ error: 'Wrong code. Check the email and try again.' }, 400);
      }
      try {
        const r = await env.DB.prepare('INSERT INTO users (username, salt, hash, created, email) VALUES (?, ?, ?, ?, ?)').bind(row.username, row.salt, row.hash, Date.now(), email).run();
        await env.DB.prepare('DELETE FROM email_pending WHERE email = ?').bind(email).run();
        const user = { id: r.meta.last_row_id, username: row.username };
        return json({ token: await makeToken(env, user), username: row.username });
      } catch (e) { return json({ error: 'That username or email was just taken. Start again.' }, 409); }
    }

    if (u.pathname === '/auth/register' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (mailOn(env)) return json({ error: 'Please sign up with your email.' }, 400);
      if (b.website) return json({ error: 'Bad request.' }, 400);
      const name = String(b.username || '').trim(), pw = String(b.password || '');
      if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
      if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
      if (await tooMany(env, 'reg:' + ip, 5, 36e5)) return json({ error: 'Too many sign-ups from here. Try again later.' }, 429);
      { const bad = await verifyCaptcha(env, b.captcha, ip, 'signup'); if (bad) return json({ error: bad }, 400); }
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
      const row = await env.DB.prepare(name.includes('@') ? 'SELECT id, username, salt, hash FROM users WHERE email = ?' : 'SELECT id, username, salt, hash FROM users WHERE username = ?').bind(name.includes('@') ? name.toLowerCase() : name).first();
      const h = await hashPw(pw.slice(0, 200), row ? row.salt : '00'.repeat(16));
      if (!row || !same(h, row.hash)) { await note(env, key); return json({ error: 'Wrong username or password.' }, 401); }
      return json({ token: await makeToken(env, row), username: row.username });
    }

    if (u.pathname === '/auth/google' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const g = await verifyGoogle(env, b.credential);
      if (!g) return json({ error: 'Google sign-in failed. Try again.' }, 401);
      let link = await env.DB.prepare('SELECT u.id, u.username FROM google_links l JOIN users u ON u.id = l.user_id WHERE l.sub = ?').bind(g.sub).first();
      if (!link) {
        if (await tooMany(env, 'reg:' + ip, 5, 36e5)) return json({ error: 'Too many sign-ups from here. Try again later.' }, 429);
        { const bad = await verifyCaptcha(env, b.captcha, ip, 'signup'); if (bad) return json({ error: bad }, 400); }
        let base = String(g.given_name || (g.email || '').split('@')[0] || 'player').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14) || 'player';
        if (base.length < 3) base += 'xyz';
        let id = null, name = base;
        for (let i = 0; i < 6 && id === null; i++) {
          name = i === 0 ? base : base + Math.floor(Math.random() * 9000 + 1000);
          try { id = (await env.DB.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)').bind(name, '00'.repeat(16), '!', Date.now()).run()).meta.last_row_id; } catch (e) {}
        }
        if (id === null) return json({ error: 'Could not create your account. Try again.' }, 500);
        await env.DB.prepare('INSERT INTO google_links (sub, user_id) VALUES (?, ?)').bind(g.sub, id).run();
        if (g.email && g.email_verified) { try { await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(String(g.email).toLowerCase(), id).run(); } catch (e) {} }
        await note(env, 'reg:' + ip);
        link = { id, username: name };
      }
      return json({ token: await makeToken(env, link), username: link.username });
    }

    if (u.pathname === '/ratings') { // 1-5 star ratings, one per account per game
      const game = String(u.searchParams.get('game') || '');
      if (req.method === 'GET') {
        if (!/^[a-z0-9-]{1,60}$/.test(game)) return json({ error: 'Bad game.' }, 400);
        const t = await readToken(env, req);
        const rows = await env.DB.prepare('SELECT stars, COUNT(*) AS n FROM ratings WHERE game = ? GROUP BY stars').bind(game).all();
        const dist = [0, 0, 0, 0, 0]; let sum = 0, count = 0;
        for (const r of rows.results) { dist[r.stars - 1] = r.n; sum += r.stars * r.n; count += r.n; }
        const mine = t ? await env.DB.prepare('SELECT stars FROM ratings WHERE game = ? AND user_id = ?').bind(game, t.id).first() : null;
        return json({ avg: count ? Math.round(sum / count * 10) / 10 : 0, count, dist, mine: mine ? mine.stars : 0 });
      }
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to rate this game.' }, 401);
      if (req.method === 'POST') {
        { const b = await activeBan(env, t.id); if (b) return json({ error: banMsg(b), banned: true }, 403); }
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const g = String(b.game || ''), stars = Number(b.stars);
        if (!/^[a-z0-9-]{1,60}$/.test(g)) return json({ error: 'Bad game.' }, 400);
        if (!Number.isInteger(stars) || stars < 1 || stars > 5) return json({ error: 'Pick 1 to 5 stars.' }, 400);
        if (await tooMany(env, 'rate:' + t.id, 30, 36e5)) return json({ error: 'Too many ratings. Try again later.' }, 429);
        await env.DB.prepare('INSERT INTO ratings (game, user_id, stars, created) VALUES (?, ?, ?, ?) ON CONFLICT(game, user_id) DO UPDATE SET stars = excluded.stars, created = excluded.created').bind(g, t.id, stars, Date.now()).run();
        await note(env, 'rate:' + t.id);
        return json({ ok: true });
      }
      if (req.method === 'DELETE') {
        if (!/^[a-z0-9-]{1,60}$/.test(game)) return json({ error: 'Bad game.' }, 400);
        await env.DB.prepare('DELETE FROM ratings WHERE game = ? AND user_id = ?').bind(game, t.id).run();
        return json({ ok: true });
      }
    }

    if (u.pathname === '/comments/report' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to report.' }, 401);
      { const b = await activeBan(env, t.id); if (b) return json({ error: banMsg(b), banned: true }, 403); }
      const id = Number(u.searchParams.get('id'));
      if (await tooMany(env, 'rep:' + t.id, 20, 36e5)) return json({ error: 'Too many reports. Try again later.' }, 429);
      const c = await env.DB.prepare('SELECT user_id FROM comments WHERE id = ?').bind(id).first();
      if (!c) return json({ error: 'Comment not found.' }, 404);
      if (c.user_id === t.id) return json({ error: 'You can delete your own comment instead.' }, 400);
      await env.DB.prepare('INSERT OR IGNORE INTO reports (comment_id, user_id, created) VALUES (?, ?, ?)').bind(id, t.id, Date.now()).run();
      await note(env, 'rep:' + t.id);
      return json({ ok: true });
    }

    if (u.pathname === '/comments') {
      const game = String(u.searchParams.get('game') || '');
      if (req.method === 'GET') {
        if (!/^[a-z0-9-]{1,60}$/.test(game)) return json({ error: 'Bad game.' }, 400);
        const t = await readToken(env, req);
        const rows = await env.DB.prepare('SELECT c.id, c.user_id, u.username, c.body, c.created, (SELECT rank FROM admins a WHERE a.user_id = c.user_id) AS rk FROM comments c JOIN users u ON u.id = c.user_id WHERE c.game = ? AND (SELECT COUNT(*) FROM reports r WHERE r.comment_id = c.id) < 3 ORDER BY c.id DESC LIMIT 50').bind(game).all();
        return json({ comments: rows.results.map(r => ({ id: r.id, user: r.username, text: r.body, at: r.created, rank: isOwner(r.username) ? 'owner' : (r.rk ? (r.rk === 'trusted' ? 'trusted' : 'admin') : null), mine: !!t && t.id === r.user_id })) });
      }
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to comment.' }, 401);
      if (req.method === 'POST') { const b = await activeBan(env, t.id); if (b) return json({ error: banMsg(b), banned: true }, 403); }
      if (req.method === 'POST' && !(await isHuman(env, t.id))) return json({ error: 'Prove you are not a robot before your first comment.', captcha: true }, 403);
      if (req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const g = String(b.game || ''), text = String(b.text || '').replace(/\s+/g, ' ').trim();
        if (!/^[a-z0-9-]{1,60}$/.test(g)) return json({ error: 'Bad game.' }, 400);
        if (!text || text.length > 500) return json({ error: 'Comments must be 1-500 characters.' }, 400);
        { const bad = badComment(text); if (bad) return json({ error: bad }, 400); }
        if (await tooMany(env, 'cmt:' + t.id, 5, 300000)) return json({ error: 'Slow down: wait a few minutes before commenting again.' }, 429);
        const now = Date.now();
        const r = await env.DB.prepare('INSERT INTO comments (game, user_id, body, created) VALUES (?, ?, ?, ?)').bind(g, t.id, text, now).run();
        await note(env, 'cmt:' + t.id);
        return json({ id: r.meta.last_row_id, user: t.name, text, at: now, rank: await rankOf(env, t), mine: true });
      }
      if (req.method === 'DELETE') {
        const id = Number(u.searchParams.get('id'));
        // The author can delete their own comment; any admin, trusted admin or the owner can delete anyone's.
        if (await rankOf(env, t)) await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(id).run();
        else await env.DB.prepare('DELETE FROM comments WHERE id = ? AND user_id = ?').bind(id, t.id).run();
        await env.DB.prepare('DELETE FROM reports WHERE comment_id = ?').bind(id).run();
        return json({ ok: true });
      }
    }

    if (u.pathname === '/announcement' && req.method === 'GET') {
      const r = await env.DB.prepare('SELECT text, created FROM announcements ORDER BY id DESC LIMIT 1').first();
      return json({ text: r ? r.text : '', at: r ? r.created : 0 });
    }

    if (u.pathname.startsWith('/admin/')) {
      const t = await readToken(env, req);
      const me = await rankOf(env, t);
      if (!me) return json({ error: 'Admins only.' }, 403);
      if (u.pathname === '/admin/announcement' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const text = String(b.text || '').trim();
        if (text.length > 300) return json({ error: 'Announcements can be up to 300 characters.' }, 400);
        const now = Date.now();
        await env.DB.prepare('INSERT INTO announcements (text, created, by_user) VALUES (?, ?, ?)').bind(text, now, t.id).run();
        return json({ ok: true, text, at: now });
      }
      if (u.pathname === '/admin/admins') {
        if (req.method === 'GET') {
          const rows = await env.DB.prepare('SELECT u.username, a.rank FROM admins a JOIN users u ON u.id = a.user_id ORDER BY u.username').all();
          const others = rows.results.filter(r => !isOwner(r.username)).map(r => ({ username: r.username, rank: r.rank === 'trusted' ? 'trusted' : 'admin' }));
          others.sort((x, y) => (x.rank === y.rank ? 0 : x.rank === 'trusted' ? -1 : 1));
          return json({ me, admins: [{ username: 'HPD_void', rank: 'owner' }, ...others] });
        }
        if (req.method === 'POST') {
          if (me === 'admin') return json({ error: 'Only trusted admins and the owner can add admins.' }, 403);
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const name = String(b.username || '').trim(), want = b.rank === 'trusted' ? 'trusted' : 'admin';
          if (want === 'trusted' && me !== 'owner') return json({ error: 'Only the owner can make trusted admins.' }, 403);
          const row = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?').bind(name).first();
          if (!row) return json({ error: 'No account has that username.' }, 404);
          if (isOwner(row.username)) return json({ error: 'The owner already has the highest rank.' }, 400);
          const cur = await env.DB.prepare('SELECT rank FROM admins WHERE user_id = ?').bind(row.id).first();
          if (cur && me !== 'owner') return json({ error: row.username + ' is already an admin. Only the owner can change ranks.' }, 403);
          await env.DB.prepare('INSERT INTO admins (user_id, by_user, created, rank) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rank = excluded.rank').bind(row.id, t.id, Date.now(), want).run();
          return json({ ok: true, username: row.username, rank: want });
        }
        if (req.method === 'DELETE') {
          if (me !== 'owner') return json({ error: 'Only the owner can remove admins.' }, 403);
          const name = String(u.searchParams.get('username') || '').trim();
          if (isOwner(name)) return json({ error: 'The owner cannot be removed.' }, 400);
          const row = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(name).first();
          if (row) await env.DB.prepare('DELETE FROM admins WHERE user_id = ?').bind(row.id).run();
          return json({ ok: true });
        }
      }
      if (u.pathname === '/admin/reports' && req.method === 'GET') {
        const rows = await env.DB.prepare('SELECT c.id, c.game, c.body, c.created, u.username, COUNT(r.user_id) AS n FROM reports r JOIN comments c ON c.id = r.comment_id JOIN users u ON u.id = c.user_id GROUP BY c.id ORDER BY n DESC, c.id DESC LIMIT 50').all();
        return json({ me, reports: rows.results.map(r => ({ id: r.id, game: r.game, user: r.username, text: r.body, at: r.created, count: r.n, hidden: r.n >= 3 })) });
      }
      if (u.pathname === '/admin/reports/dismiss' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        await env.DB.prepare('DELETE FROM reports WHERE comment_id = ?').bind(Number(b.id)).run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/bans' && req.method === 'GET') {
        const rows = await env.DB.prepare('SELECT u.username, b.until, b.reason FROM bans b JOIN users u ON u.id = b.user_id WHERE b.until > ? ORDER BY b.until DESC').bind(Date.now()).all();
        return json({ me, bans: rows.results.map(r => ({ username: r.username, until: r.until, permanent: r.until >= PERM, reason: r.reason || '' })) });
      }
      if (u.pathname === '/admin/ban' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const name = String(b.username || '').trim(), dur = validDuration(b.duration), reason = String(b.reason || '').trim().slice(0, 200);
        if (!name) return json({ error: 'Enter a username.' }, 400);
        if (dur === null) return json({ error: 'Choose a ban length.' }, 400);
        const row = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?').bind(name).first();
        if (!row) return json({ error: 'No account has that username.' }, 404);
        if (row.id === t.id) return json({ error: "You can't ban yourself." }, 400);
        const tl = lvl(await rankOfName(env, row));
        if (tl >= 3 || tl >= lvl(me)) return json({ error: "You can't ban someone of that rank." }, 403);
        if (await activeBan(env, row.id)) return json({ error: row.username + ' is already banned.' }, 409);
        if (me === 'admin') {
          if (await env.DB.prepare("SELECT 1 AS x FROM ban_requests WHERE target_id = ? AND status = 'pending'").bind(row.id).first()) return json({ error: 'A request for ' + row.username + ' is already waiting for the owner.' }, 409);
          await env.DB.prepare("INSERT INTO ban_requests (target_id, duration, reason, by_user, created, status) VALUES (?, ?, ?, ?, ?, 'pending')").bind(row.id, dur, reason, t.id, Date.now()).run();
          return json({ ok: true, requested: true, username: row.username });
        }
        const until = dur === 0 ? PERM : Date.now() + dur;
        await env.DB.prepare('INSERT INTO bans (user_id, until, reason, by_user, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, reason = excluded.reason, by_user = excluded.by_user, created = excluded.created').bind(row.id, until, reason, t.id, Date.now()).run();
        return json({ ok: true, requested: false, username: row.username, until });
      }
      if (u.pathname === '/admin/ban' && req.method === 'DELETE') {
        if (lvl(me) < 2) return json({ error: 'Only trusted admins and the owner can lift bans.' }, 403);
        const row = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(String(u.searchParams.get('username') || '').trim()).first();
        if (row) await env.DB.prepare('DELETE FROM bans WHERE user_id = ?').bind(row.id).run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/ban-requests' && req.method === 'GET') {
        const q = me === 'owner'
          ? env.DB.prepare("SELECT r.id, r.duration, r.reason, r.created, r.status, tu.username AS target, bu.username AS by_name FROM ban_requests r JOIN users tu ON tu.id = r.target_id JOIN users bu ON bu.id = r.by_user WHERE r.status = 'pending' ORDER BY r.id")
          : env.DB.prepare("SELECT r.id, r.duration, r.reason, r.created, r.status, tu.username AS target, bu.username AS by_name FROM ban_requests r JOIN users tu ON tu.id = r.target_id JOIN users bu ON bu.id = r.by_user WHERE r.by_user = ? ORDER BY r.id DESC LIMIT 10").bind(t.id);
        const rows = await q.all();
        return json({ me, requests: rows.results });
      }
      if (u.pathname === '/admin/ban-requests/decide' && req.method === 'POST') {
        if (me !== 'owner') return json({ error: 'Only the owner can decide ban requests.' }, 403);
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const r = await env.DB.prepare("SELECT id, target_id, duration, reason FROM ban_requests WHERE id = ? AND status = 'pending'").bind(Number(b.id)).first();
        if (!r) return json({ error: 'That request was already handled.' }, 404);
        const now = Date.now();
        if (b.accept) {
          const until = r.duration === 0 ? PERM : now + r.duration;
          await env.DB.prepare('INSERT INTO bans (user_id, until, reason, by_user, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, reason = excluded.reason, by_user = excluded.by_user, created = excluded.created').bind(r.target_id, until, r.reason, t.id, now).run();
        }
        await env.DB.prepare('UPDATE ban_requests SET status = ?, decided_at = ? WHERE id = ?').bind(b.accept ? 'accepted' : 'declined', now, r.id).run();
        return json({ ok: true, accepted: !!b.accept });
      }
      return json({ error: 'Not found.' }, 404);
    }

    if (u.pathname === '/auth/captcha' && req.method === 'POST') { // the tick-box (v2) check before a first comment
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      if (!env.RECAPTCHA_V2_SECRET) return json({ ok: true });
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (await tooMany(env, 'cap:' + t.id, 10, 6e5)) return json({ error: 'Too many tries. Wait a few minutes.' }, 429);
      await note(env, 'cap:' + t.id);
      const bad = await verifyCaptchaV2(env, b.token, ip);
      if (bad) return json({ error: bad }, 400);
      await env.DB.prepare('INSERT OR IGNORE INTO humans (user_id, at) VALUES (?, ?)').bind(t.id, Date.now()).run();
      return json({ ok: true });
    }

    if (u.pathname === '/captcha/visit' && req.method === 'POST') { // the silent check when someone first opens the site
      if (!env.RECAPTCHA_SECRET) return json({ ok: true });
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (await tooMany(env, 'vis:' + ip, 30, 36e5)) return json({ error: 'Too many tries. Wait a while.' }, 429);
      await note(env, 'vis:' + ip);
      const bad = await verifyCaptcha(env, b.token, ip, 'visit');
      return bad ? json({ error: bad }, 400) : json({ ok: true });
    }

    if (u.pathname === '/auth/me' && req.method === 'GET') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Not signed in.' }, 401);
      const rk = await rankOf(env, t), bn = await activeBan(env, t.id);
      const pending = rk === 'owner' ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM ban_requests WHERE status = 'pending'").first()).n : 0;
      const reports = rk ? (await env.DB.prepare('SELECT COUNT(DISTINCT comment_id) AS n FROM reports').first()).n : 0;
      return json({ username: t.name, admin: !!rk, rank: rk, pending, reports, human: await isHuman(env, t.id), ban: bn ? { until: bn.until, reason: bn.reason || '' } : null });
    }

    if (u.pathname.startsWith('/friends')) {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to use friends.' }, 401);
      const P = u.pathname, M = req.method;
      const find = async name => env.DB.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').bind(String(name || '').trim().slice(0, 30)).first();
      const areFriends = async (x, y) => !!(await env.DB.prepare('SELECT 1 AS o FROM friends WHERE a_id = ? AND b_id = ?').bind(Math.min(x, y), Math.max(x, y)).first());
      const makeFriends = async (x, y) => {
        const r = await env.DB.prepare('INSERT OR IGNORE INTO friends (a_id, b_id, created) VALUES (?, ?, ?)').bind(Math.min(x, y), Math.max(x, y), Date.now()).run();
        if (r.meta.changes) { // a brand new friendship: email both people
          const names = await env.DB.prepare('SELECT id, username FROM users WHERE id IN (?, ?)').bind(x, y).all();
          const nm = id => (names.results.find(q => q.id === id) || {}).username || 'Someone';
          ctx.waitUntil(Promise.all([emailNewFriend(env, x, nm(y)), emailNewFriend(env, y, nm(x))]));
        }
        return r;
      };
      if (P === '/friends' && M === 'GET') {
        const f = await env.DB.prepare('SELECT u.username FROM friends x JOIN users u ON u.id = (CASE WHEN x.a_id = ?1 THEN x.b_id ELSE x.a_id END) WHERE x.a_id = ?1 OR x.b_id = ?1 ORDER BY u.username COLLATE NOCASE LIMIT 300').bind(t.id).all();
        const inc = await env.DB.prepare('SELECT u.username, r.created FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? ORDER BY r.created DESC LIMIT 100').bind(t.id).all();
        const out = await env.DB.prepare('SELECT u.username, r.created FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? ORDER BY r.created DESC LIMIT 100').bind(t.id).all();
        await env.DB.prepare('DELETE FROM invites WHERE created < ?').bind(Date.now() - INVITE_MS).run();
        const iv = await env.DB.prepare('SELECT u.username, i.game, i.code, i.created FROM invites i JOIN users u ON u.id = i.from_id WHERE i.to_id = ? ORDER BY i.created DESC LIMIT 20').bind(t.id).all();
        return json({ invites: iv.results.map(r => ({ user: r.username, game: r.game, code: r.code, at: r.created })), friends: f.results.map(r => r.username), incoming: inc.results.map(r => ({ user: r.username, at: r.created })), outgoing: out.results.map(r => ({ user: r.username, at: r.created })) });
      }
      if (P === '/friends/search' && M === 'GET') {
        const q = String(u.searchParams.get('q') || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20);
        if (q.length < 2) return json({ users: [] });
        if (await tooMany(env, 'fs:' + t.id, 60, 6e4)) return json({ error: 'Searching too fast. Wait a moment.' }, 429);
        await note(env, 'fs:' + t.id);
        const rows = await env.DB.prepare("SELECT id, username FROM users WHERE username LIKE ? ESCAPE '\\' AND id != ? ORDER BY (username = ? COLLATE NOCASE) DESC, username COLLATE NOCASE LIMIT 8").bind(q.replace(/[_%\\]/g, '\\$&') + '%', t.id, q).all();
        const users = [];
        for (const r of rows.results) {
          let rel = 'none';
          if (await areFriends(t.id, r.id)) rel = 'friend';
          else if (await env.DB.prepare('SELECT 1 AS o FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(t.id, r.id).first()) rel = 'sent';
          else if (await env.DB.prepare('SELECT 1 AS o FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(r.id, t.id).first()) rel = 'received';
          users.push({ user: r.username, rel });
        }
        return json({ users });
      }
      if (M === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const other = await find(b.username);
        if (!other) return json({ error: 'No player with that username.' }, 404);
        if (other.id === t.id) return json({ error: 'You cannot add yourself.' }, 400);
        if (P === '/friends/request') {
          { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
          if (await areFriends(t.id, other.id)) return json({ error: 'You are already friends.' }, 400);
          if (await env.DB.prepare('SELECT 1 AS o FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(t.id, other.id).first()) return json({ error: 'You already sent a request to ' + other.username + '.' }, 400);
          if (await env.DB.prepare('SELECT 1 AS o FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other.id, t.id).first()) { // they already asked you: that means yes
            await env.DB.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other.id, t.id).run();
            await makeFriends(t.id, other.id);
            return json({ ok: true, status: 'friends', user: other.username });
          }
          if (await tooMany(env, 'fr:' + t.id, 20, 36e5)) return json({ error: 'Too many friend requests. Try again later.' }, 429);
          if ((await env.DB.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?').bind(t.id).first()).n >= 50) return json({ error: 'You have too many pending requests. Cancel some first.' }, 400);
          if ((await env.DB.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ?').bind(other.id).first()).n >= 100) return json({ error: 'That player has too many pending requests.' }, 400);
          await env.DB.prepare('INSERT OR IGNORE INTO friend_requests (from_id, to_id, created) VALUES (?, ?, ?)').bind(t.id, other.id, Date.now()).run();
          await note(env, 'fr:' + t.id);
          return json({ ok: true, status: 'sent', user: other.username });
        }
        if (P === '/friends/respond') {
          const had = await env.DB.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(other.id, t.id).run();
          if (!had.meta.changes) return json({ error: 'That request is gone.' }, 404);
          if (b.accept) await makeFriends(t.id, other.id);
          return json({ ok: true, status: b.accept ? 'friends' : 'declined' });
        }
        if (P === '/friends/invite') {
          const game = String(b.game || ''), code = String(b.code || '').toUpperCase();
          if (!['hide-and-seek', 'void-adventure'].includes(game)) return json({ error: 'That game has no online rooms.' }, 400);
          if (!/^[A-Z2-9]{5}$/.test(code)) return json({ error: 'Bad room code.' }, 400);
          { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
          if (!(await areFriends(t.id, other.id))) return json({ error: 'You can only invite friends.' }, 400);
          if (await tooMany(env, 'inv:' + t.id, 30, 36e5)) return json({ error: 'Too many invites. Try again later.' }, 429);
          await env.DB.prepare('INSERT OR REPLACE INTO invites (from_id, to_id, game, code, created) VALUES (?, ?, ?, ?, ?)').bind(t.id, other.id, game, code, Date.now()).run();
          await note(env, 'inv:' + t.id);
          return json({ ok: true });
        }
        if (P === '/friends/invite/dismiss') { await env.DB.prepare('DELETE FROM invites WHERE from_id = ? AND to_id = ?').bind(other.id, t.id).run(); return json({ ok: true }); }
        if (P === '/friends/cancel') { await env.DB.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(t.id, other.id).run(); return json({ ok: true }); }
        if (P === '/friends/remove') { await env.DB.prepare('DELETE FROM friends WHERE a_id = ? AND b_id = ?').bind(Math.min(t.id, other.id), Math.max(t.id, other.id)).run(); return json({ ok: true }); }
      }
      return json({ error: 'Not found.' }, 404);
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

// One Durable Object per online room: relays each player's presence to the others over WebSockets.
export class Room {
  constructor() { this.peers = new Map(); }
  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (this.peers.size >= 4) return new Response('Room is full', { status: 409 });
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    server.accept();
    const id = crypto.randomUUID().slice(0, 8), peer = { ws: server, presence: null, count: 0, windowStart: Date.now() };
    this.peers.set(id, peer);
    server.send(JSON.stringify({ t: 'hi', id }));
    this.broadcast();
    server.addEventListener('message', ev => {
      if (typeof ev.data !== 'string' || ev.data.length > 12000) return;
      const now = Date.now();
      if (now - peer.windowStart > 1000) { peer.windowStart = now; peer.count = 0; }
      if (++peer.count > 60) return; // at most 60 messages a second per player
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m && m.t === 'p' && m.d && typeof m.d === 'object' && !Array.isArray(m.d)) {
        if (JSON.stringify(m.d).length > 1500) return; // presence stays small
        peer.presence = m.d; this.broadcast();
      } else if (m && m.t === 'm' && m.m && typeof m.m === 'object' && !Array.isArray(m.m)) {
        // private messages: { m: { <peerId>: data, ... } } is delivered only to the named players
        let n = 0;
        for (const to in m.m) {
          if (++n > 6) break;
          const target = this.peers.get(to);
          if (target && to !== id) { try { target.ws.send(JSON.stringify({ t: 'm', from: id, d: m.m[to] })); } catch (e) {} }
        }
      }
    });
    const drop = () => { if (this.peers.delete(id)) this.broadcast(); };
    server.addEventListener('close', drop);
    server.addEventListener('error', drop);
    return new Response(null, { status: 101, webSocket: client });
  }
  broadcast() {
    const msg = JSON.stringify({ t: 'peers', peers: [...this.peers].map(([id, p]) => ({ id, presence: p.presence })) });
    for (const p of this.peers.values()) { try { p.ws.send(msg); } catch (e) {} }
  }
}
