// Accounts + cloud saves for hpdvoid.com. Cloudflare Worker + D1, served at api.hpdvoid.com
// Secret: SESSION_SECRET. Var: GOOGLE_CLIENT_ID (public, set in wrangler.toml)
import { JJKWorld } from './jjk.js';
import { tournRoute } from './tourn.js';
import { OpsRoom } from './ops.js';
export { JJKWorld, OpsRoom };
const SITE = 'https://hpdvoid.com';
const OWNER = 'hpd_void'; // permanent admin; usernames are unique (case-insensitive), so only the real owner can hold this name
// Ranks: owner (only one) > trusted (can add admins) > admin (can use the panel).
// The owner starts as HPD_void and can be handed over (see /admin/transfer). The previous owner becomes the "retired owner":
// no tag, no panel, can never be banned or set by anyone, and can take ownership back with their password.
async function getOwn(env) {
  const r = await env.DB.prepare('SELECT owner_id, retired_id, prior_rank FROM ownership WHERE id = 1').first();
  if (r) return { ownerId: r.owner_id, retiredId: r.retired_id || null, prior: r.prior_rank || null };
  const o = await env.DB.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(OWNER).first();
  return { ownerId: o ? o.id : -1, retiredId: null, prior: null };
}
async function userName(env, id) { const r = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first(); return r ? r.username : ''; }
async function rankOf(env, t) {
  if (!t) return null;
  const own = await getOwn(env);
  if (t.id === own.ownerId) return 'owner';
  if (t.id === own.retiredId) return null; // retired owners have no powers and no tag
  const r = await env.DB.prepare('SELECT rank FROM admins WHERE user_id = ?').bind(t.id).first();
  return r ? (r.rank === 'trusted' ? 'trusted' : 'admin') : null;
}
async function checkPw(env, userId, pw) { // 'ok' | 'wrong' | 'nopw' | 'slow'
  const key = 'ownpw:' + userId;
  if (await tooMany(env, key, 5, 600000)) return 'slow';
  const row = await env.DB.prepare('SELECT salt, hash FROM users WHERE id = ?').bind(userId).first();
  if (!row || row.hash === '!') return 'nopw';
  if (await verifyPw(String(pw || '').slice(0, 200), row.salt, row.hash)) return 'ok';
  await note(env, key); return 'wrong';
}
const maskEmail = e => { const [a, b] = String(e).split('@'); return (a.slice(0, 1) + '***@' + b); };
const LEVEL = { owner: 3, trusted: 2, admin: 1 };
const lvl = r => LEVEL[r] || 0;
const PERM = 4102444800000; // "permanent" = year 2100
async function activeBan(env, userId) { // a ban also covers the person's linked extra accounts
  return await env.DB.prepare('SELECT until, reason FROM bans WHERE until > ? AND (user_id = ? OR user_id IN (SELECT user_id FROM acct_group WHERE grp = (SELECT grp FROM acct_group WHERE user_id = ?))) ORDER BY until DESC LIMIT 1').bind(Date.now(), userId, userId).first();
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

/* ---- Void Ops level creator: players send levels in for a tryout, the owner accepts or declines ---- */
let LV_READY = false;
async function ensureLevels(env) {
  if (LV_READY) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS levels (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL)").run();
  LV_READY = true;
}

/* ---- Void Ops custom camos: players request their image camo, the owner accepts or declines ---- */
let CC_READY = false;
async function ensureCamos(env) {
  if (CC_READY) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS camos (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL, img TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL)").run();
  CC_READY = true;
}

/* ---- bug reports, player reports and the watch system ---- */
let WATCH_READY = false;
async function ensureWatch(env) {
  if (WATCH_READY) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS bug_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, game TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS player_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, reporter TEXT NOT NULL, target_id INTEGER NOT NULL, target TEXT NOT NULL, game TEXT, body TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS disguise (target TEXT PRIMARY KEY, room TEXT NOT NULL, owner_id INTEGER NOT NULL, fake TEXT NOT NULL, created INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS watch (user_id INTEGER PRIMARY KEY, until INTEGER NOT NULL, created INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cheat_flags (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, username TEXT NOT NULL, game TEXT NOT NULL, src TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT, replay TEXT, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)')
  ]);
  WATCH_READY = true;
}
const isWatched = async (env, uid) => { await ensureWatch(env); return !!await env.DB.prepare('SELECT 1 AS x FROM watch WHERE user_id = ? AND until > ?').bind(uid, Date.now()).first(); };
const WATCH_DAYS = 7;
async function watchCounts(env) {
  await ensureWatch(env);
  const q = async s => (await env.DB.prepare(s).first()).n;
  return { cheats: await q('SELECT COUNT(*) AS n FROM cheat_flags WHERE seen = 0'), reports: await q('SELECT COUNT(*) AS n FROM player_reports WHERE seen = 0'), bugs: await q('SELECT COUNT(*) AS n FROM bug_reports WHERE seen = 0') };
}
async function inboxCounts(env, uid) {
  let row = await env.DB.prepare('SELECT comment_id FROM admin_seen WHERE user_id = ?').bind(uid).first();
  if (!row) { await env.DB.prepare('INSERT OR IGNORE INTO admin_seen (user_id, comment_id) VALUES (?, COALESCE((SELECT MAX(id) FROM comments), 0))').bind(uid).run(); row = await env.DB.prepare('SELECT comment_id FROM admin_seen WHERE user_id = ?').bind(uid).first(); }
  const m = (await env.DB.prepare('SELECT COUNT(*) AS n FROM contact_msgs WHERE seen = 0').first()).n;
  const c = (await env.DB.prepare('SELECT COUNT(*) AS n FROM comments WHERE id > ? AND user_id != ?').bind(row.comment_id, uid).first()).n;
  return { messages: m, comments: c, last: row.comment_id };
}
const BIG_PRIZE = 1000000; // big subscriber rewards prize, paid in V Coins
const PACKS = { supers: 500, ww1: 400, ww2: 400, cold: 400, gren: 400, ops: 400, perks: 400, navy: 500, af: 500, fists: 500, cores: 500, zero: 600, ammobox: 500, autoshoot: 900000 };   // pack id -> price in V Coins
const REWARD_GAMES = ['dodger-2d', 'hide-and-seek', 'void-front', 'void-front-1916', 'void-front-3', 'void-front-nuclear-war', 'battle-front-worldwide-warfare', 'void-city', 'shadow-warden', 'voidborn', 'gate-rush', 'void-soccer', 'jujutsu-rpg', 'void-ops-arena'];
const TRADE_RATE = 5;
const DAILY_STEP = 10, DAILY_MAX = 500;
const VC_BONUS = 100; // V Coins for subscribing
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
// Passwords are never stored: only a salted PBKDF2 hash. New hashes are also keyed with a secret "pepper" that lives only in
// the Worker (PW_PEPPER), so a copy of the database alone cannot be used to guess passwords. Pepper hashes start with "p1$".
let PEPPER = '';
async function legacyHash(pw, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, k, 256));
}
async function hashPw(pw, saltHex) {
  if (!PEPPER) return legacyHash(pw, saltHex);
  const hk = await crypto.subtle.importKey('raw', enc.encode(PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return 'p1$' + await legacyHash(hex(await crypto.subtle.sign('HMAC', hk, enc.encode(pw))), saltHex);
}
async function verifyPw(pw, saltHex, stored) {
  const cand = String(stored).startsWith('p1$') ? await hashPw(pw, saltHex) : await legacyHash(pw, saltHex);
  return same(cand, String(stored));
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
async function sendMail(env, to, subject, html, text, replyTo) {
  try {
    const r = await fetch(env.MAIL_URL || 'https://api.resend.com/emails', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY }, body: JSON.stringify({ from: env.MAIL_FROM || 'Void Games <noreply@hpdvoid.com>', to: [to], subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }) });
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
    const row = await env.DB.prepare('SELECT username, email, mail_off FROM users WHERE id = ?').bind(userId).first();
    if (!row || !row.email || row.mail_off) return;
    const n = escHtml(friendName);
    await sendMail(env, row.email, n + ' is now your friend on Void Games',
      '<div style="font-family:system-ui,sans-serif;max-width:460px;margin:auto"><h2>You have a new friend!</h2><p>Hi ' + escHtml(row.username) + ', <b>' + n + '</b> is now on your friends list on Void Games.</p><p>Open <a href="https://hpdvoid.com">hpdvoid.com</a> and press <b>Friends</b> to invite them to a game.</p><p style="color:#888;font-size:12px">You get this email because you have an account at hpdvoid.com.</p></div>',
      'Hi ' + row.username + ', ' + friendName + ' is now on your friends list on Void Games. Open https://hpdvoid.com and press Friends to invite them to a game.');
  } catch (e) {}
}

export default {
  async fetch(req, env, ctx) {
    PEPPER = env.PW_PEPPER || '';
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

    if (u.pathname === '/ops/redirect' && req.method === 'GET') {   // a player who was picked for a secret room is told where to go
      const t = await readToken(env, req);
      if (!t) return json({});
      await ensureWatch(env);
      const d = await env.DB.prepare('SELECT room, fake, created FROM disguise WHERE target = ?').bind(String(t.name).toLowerCase()).first();
      return json(d && Date.now() - d.created < 3 * 36e5 ? { room: d.room, fake: d.fake } : {});
    }

    if (u.pathname === '/ops/servers') {   // Void Ops Arena: how many players are on each public server
      const ids = [], mf = u.searchParams.get('p') === 'mf'; for (let i = 1; i <= (mf ? 20 : 8); i++) ids.push((mf ? 'mfp' : 'srv') + i);
      const out = await Promise.all(ids.map(async n => {
        try { const r = await env.OPS.get(env.OPS.idFromName(n)).fetch('https://ops/?room=' + n); return Object.assign({ id: n }, await r.json()); } catch (e) { return { id: n, n: 0, cap: 10 }; }
      }));
      return json({ servers: out });
    }
    if (u.pathname.startsWith('/ops/') && req.headers.get('Upgrade') === 'websocket') {
      const origin = req.headers.get('Origin');
      if (origin !== SITE && origin !== 'https://www.hpdvoid.com' && !(env.EXTRA_ORIGIN && origin === env.EXTRA_ORIGIN)) return new Response('Forbidden', { status: 403 });
      const room = decodeURIComponent(u.pathname.slice(5));
      if (!/^((tdm|ffa|gg|sur|sv)[1-4]|srv[1-8]|spr[1-7]|mfp([1-9]|1[0-9]|20)|mf-[A-Z2-9]{5}|sq-[A-Z2-9]{4,5}|sx-[A-Z2-9]{5})$/.test(room)) return new Response('Bad room', { status: 400 });
      const t = await readToken(env, { headers: { get: () => 'Bearer ' + (u.searchParams.get('t') || '') } });
      if (!t) return new Response('Sign in first', { status: 401 });
      let shownName = t.name;
      if (room.startsWith('sx-')) {   // secret room: only the chosen player and the owner who set it up can get in
        await ensureWatch(env);
        const d = await env.DB.prepare('SELECT target, owner_id, fake, created FROM disguise WHERE room = ?').bind(room).first();
        if (!d || Date.now() - d.created > 3 * 36e5) return new Response('Bad room', { status: 400 });
        if (t.id === d.owner_id) shownName = d.fake; else if (String(t.name).toLowerCase() !== d.target) return new Response('Bad room', { status: 400 });
      }
      { const bn = await activeBan(env, t.id); if (bn) return new Response('Banned', { status: 403 }); }
      if (await tooMany(env, 'ops:' + ip, 30, 60000)) return new Response('Slow down', { status: 429 });
      await note(env, 'ops:' + ip);
      const g = String(u.searchParams.get('g') || '').toUpperCase();
      const q = new URL('https://ops/'); q.searchParams.set('room', room); q.searchParams.set('u', shownName); q.searchParams.set('i', String(t.id)); if (/^[A-Z2-9]{4,5}$/.test(g)) q.searchParams.set('g', g);
      try { if (await isWatched(env, t.id)) q.searchParams.set('w', '1'); } catch (e) {}
      return env.OPS.get(env.OPS.idFromName(room)).fetch(new Request(q.toString(), req));
    }

    if (u.pathname.startsWith('/room/') && req.headers.get('Upgrade') === 'websocket') {
      const origin = req.headers.get('Origin');
      if (origin !== SITE && !(env.EXTRA_ORIGIN && origin === env.EXTRA_ORIGIN)) return new Response('Forbidden', { status: 403 });
      const name = decodeURIComponent(u.pathname.slice(6));
      if (!/^((void|hs)-[a-z0-9]{5}|(vb|sc)-[a-z0-9]{4,5}|vt-[a-z0-9]{12})$/.test(name)) return new Response('Bad room', { status: 400 });
      if (await tooMany(env, 'room:' + ip, 30, 60000)) return new Response('Slow down', { status: 429 });
      await note(env, 'room:' + ip);
      return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(req);
    }

    // ---- bug reports, player reports, the watch list ----
    if (u.pathname === '/levels' && req.method === 'GET') {   // accepted community levels
      await ensureLevels(env);
      const rs = await env.DB.prepare("SELECT id, username, name, data FROM levels WHERE status = 'accepted' ORDER BY id DESC LIMIT 40").all();
      const items = [];
      for (const x of rs.results) { let d = null; try { d = JSON.parse(x.data); } catch (e) {} if (d) items.push({ id: x.id, user: x.username, name: x.name, data: d }); }
      return json({ items });
    }
    if (u.pathname === '/levels' && req.method === 'POST') {  // a player sends a level in for a tryout
      const t = await readToken(env, req);
      if (!t) return json({ error: 'Sign in first.' }, 401);
      await ensureLevels(env);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const name = String(b.name || '').replace(/[\u0000-\u001f<>&"]/g, '').trim().slice(0, 24);
      const raw = String(b.data || '');
      if (!name) return json({ error: 'Give your level a name first.' }, 400);
      if (raw.length > 90000) return json({ error: 'That level is too big.' }, 400);
      let d; try { d = JSON.parse(raw); } catch (e) { return json({ error: 'Bad level data.' }, 400); }
      if (!d || !Array.isArray(d.el) || d.el.length > 400 || d.el.length < 1) return json({ error: 'Bad level data.' }, 400);
      { const bad = badComment(name); if (bad) return json({ error: 'Please pick a different level name.' }, 400); }
      if (await tooMany(env, 'lv:' + t.id, 6, 36e5)) return json({ error: 'You sent a few levels already. Try again later.' }, 429);
      const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM levels WHERE user_id = ? AND status = 'pending'").bind(t.id).first();
      if (open.n >= 3) return json({ error: 'You already have 3 levels waiting. Wait for the owner to review them.' }, 400);
      await note(env, 'lv:' + t.id);
      d.name = name;
      await env.DB.prepare('INSERT INTO levels (user_id, username, name, data, status, created) VALUES (?, ?, ?, ?, ?, ?)').bind(t.id, t.name, name, JSON.stringify(d), 'pending', Date.now()).run();
      await env.DB.prepare("DELETE FROM levels WHERE status = 'declined'").run();
      return json({ ok: true });
    }
    if (u.pathname === '/camos' && req.method === 'GET') {   // accepted community camos
      await ensureCamos(env);
      const rs = await env.DB.prepare("SELECT id, username, name, img FROM camos WHERE status = 'accepted' ORDER BY id ASC LIMIT 60").all();
      return json({ items: rs.results.map(x => ({ id: x.id, user: x.username, name: x.name, img: x.img })) });
    }
    if (u.pathname === '/camos/mine' && req.method === 'GET') {   // status of my own requests
      const t = await readToken(env, req);
      if (!t) return json({ error: 'Sign in first.' }, 401);
      await ensureCamos(env);
      const rs = await env.DB.prepare('SELECT id, name, status FROM camos WHERE user_id = ? ORDER BY id DESC LIMIT 10').bind(t.id).all();
      return json({ items: rs.results });
    }
    if (u.pathname === '/camos' && req.method === 'POST') {  // a player asks for their custom camo to be added to the game
      const t = await readToken(env, req);
      if (!t) return json({ error: 'Sign in first.' }, 401);
      await ensureCamos(env);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const name = String(b.name || '').replace(/[\u0000-\u001f<>&"]/g, '').trim().slice(0, 20);
      const img = String(b.img || '');
      if (!name) return json({ error: 'Give your camo a name first.' }, 400);
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(img) || img.length > 90000) return json({ error: 'Bad or too big image.' }, 400);
      { const bad = badComment(name); if (bad) return json({ error: 'Please pick a different camo name.' }, 400); }
      if (await tooMany(env, 'cc:' + t.id, 5, 864e5)) return json({ error: 'You sent a few camos already. Try again tomorrow.' }, 429);
      const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM camos WHERE user_id = ? AND status = 'pending'").bind(t.id).first();
      if (open.n >= 2) return json({ error: 'You already have 2 camos waiting. Wait for the owner to review them.' }, 400);
      await note(env, 'cc:' + t.id);
      await env.DB.prepare('INSERT INTO camos (user_id, username, name, img, status, created) VALUES (?, ?, ?, ?, ?, ?)').bind(t.id, t.name, name, img, 'pending', Date.now()).run();
      return json({ ok: true });
    }
    if (u.pathname === '/bug' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (b.website) return json({ ok: true });
      await ensureWatch(env);
      const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
      const game = clean(b.game, 60), body = clean(b.message, 2000);
      if (!game) return json({ error: 'Pick the game where the bug happened.' }, 400);
      if (body.length < 10) return json({ error: 'Please describe the bug a little more (at least 10 characters).' }, 400);
      { const bad = badComment(game + '\n' + body); if (bad) return json({ error: bad.replace('comments', 'reports') }, 400); }
      if (await tooMany(env, 'bug:' + ip, 5, 36e5)) return json({ error: 'You sent a few reports already. Please try again later.' }, 429);
      await note(env, 'bug:' + ip);
      const t = await readToken(env, req);
      await env.DB.prepare('INSERT INTO bug_reports (username, game, body, created, seen) VALUES (?, ?, ?, ?, 0)').bind(t ? t.name : null, game, body, Date.now()).run();
      await env.DB.prepare('DELETE FROM bug_reports WHERE id NOT IN (SELECT id FROM bug_reports ORDER BY id DESC LIMIT 500)').run();
      return json({ ok: true });
    }
    if (u.pathname === '/report-player' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to report a player.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      await ensureWatch(env);
      const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
      const name = clean(b.player, 20), game = clean(b.game, 60), body = clean(b.message, 1500);
      if (!name) return json({ error: "Type the player's name." }, 400);
      if (body.length < 10) return json({ error: 'Say what the player did (at least 10 characters).' }, 400);
      { const bad = badComment(body); if (bad) return json({ error: bad.replace('comments', 'reports') }, 400); }
      const row = await env.DB.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').bind(name).first();
      if (!row) return json({ error: 'No player has that name. Check the spelling.' }, 404);
      if (row.id === t.id) return json({ error: "You can't report yourself." }, 400);
      if (await tooMany(env, 'prp:' + t.id, 5, 864e5)) return json({ error: 'You reported a few players already today. Please try again tomorrow.' }, 429);
      if (await env.DB.prepare('SELECT 1 AS x FROM player_reports WHERE reporter_id = ? AND target_id = ? AND created > ?').bind(t.id, row.id, Date.now() - 864e5).first()) return json({ error: 'You already reported this player today.' }, 409);
      await note(env, 'prp:' + t.id);
      await env.DB.prepare('INSERT INTO player_reports (reporter_id, reporter, target_id, target, game, body, created, seen) VALUES (?, ?, ?, ?, ?, ?, ?, 0)').bind(t.id, t.name, row.id, row.username, game || null, body, Date.now()).run();
      // the invisible watcher starts following them (admins are never watched)
      if (!await env.DB.prepare('SELECT 1 AS x FROM admins WHERE user_id = ?').bind(row.id).first() && row.id !== (await getOwn(env)).ownerId) {
        const until = Date.now() + WATCH_DAYS * 864e5;
        await env.DB.prepare('INSERT INTO watch (user_id, until, created) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = MAX(until, excluded.until)').bind(row.id, until, Date.now()).run();
      }
      await env.DB.prepare('DELETE FROM player_reports WHERE id NOT IN (SELECT id FROM player_reports ORDER BY id DESC LIMIT 500)').run();
      return json({ ok: true });
    }
    if (u.pathname === '/watch/me' && req.method === 'GET') { // the game asks this so it can run its own offline watcher
      const t = await readToken(env, req); if (!t) return json({ watched: false });
      return json({ watched: await isWatched(env, t.id) });
    }
    if (u.pathname === '/watch/flag' && req.method === 'POST') { // offline watcher found something suspicious
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in.' }, 401);
      if (!await isWatched(env, t.id)) return json({ ok: true });
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (await tooMany(env, 'wf:' + t.id, 10, 36e5)) return json({ ok: true });
      await note(env, 'wf:' + t.id);
      const s = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);
      let rp = ''; try { rp = JSON.stringify(b.replay); } catch (e) {} if (!rp || rp.length > 20000) rp = '';
      await env.DB.prepare('INSERT INTO cheat_flags (user_id, username, game, src, kind, detail, replay, created, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)').bind(t.id, t.name, s(b.game, 40) || 'void-ops-arena', 'offline', s(b.kind, 30), s(b.detail, 200), rp || null, Date.now()).run();
      return json({ ok: true });
    }

    if (u.pathname === '/contact' && req.method === 'POST') { // contact form: saved for the admin panel
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (b.website) return json({ ok: true }); // honeypot: pretend it worked
      const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
      const name = clean(b.name, 80).replace(/[\r\n]+/g, ' '), email = clean(b.email, 120).toLowerCase(), message = clean(b.message, 3000);
      const topics = ['General question', 'Bug report', 'Account help', 'Report a player or comment', 'Suggestion', 'Privacy or data request', 'Business'];
      const topic = topics.includes(b.subject) ? b.subject : 'General question';
      if (!name) return json({ error: 'Please enter your name.' }, 400);
      if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address so we can reply.' }, 400);
      if (message.length < 10) return json({ error: 'Please write a little more (at least 10 characters).' }, 400);
      { const bad = badComment(name + '\n' + message + '\n' + topic); if (bad) return json({ error: bad.replace('comments', 'messages') }, 400); }
      if (await tooMany(env, 'ct:' + ip, 3, 36e5)) return json({ error: 'You sent a few messages already. Please try again later.' }, 429);
      if (await tooMany(env, 'cte:' + email, 3, 864e5)) return json({ error: 'You sent a few messages already today. Please try again tomorrow.' }, 429);
      { const bad = await verifyCaptcha(env, b.captcha, ip, 'contact'); if (bad) return json({ error: bad }, 400); }
      { const bad = await verifyCaptchaV2(env, b.captcha2, ip); if (bad) return json({ error: bad }, 400); }
      await note(env, 'ct:' + ip); await note(env, 'cte:' + email);
      await env.DB.prepare('INSERT INTO contact_msgs (name, email, topic, body, created, seen) VALUES (?, ?, ?, ?, ?, 0)').bind(name, email, topic, message, Date.now()).run();
      await env.DB.prepare('DELETE FROM contact_msgs WHERE id NOT IN (SELECT id FROM contact_msgs ORDER BY id DESC LIMIT 500)').run();
      return json({ ok: true });
    }

    // ---- subscriber rewards: enter by subscribing on YouTube (checked through the viewer's Google account), monthly draw, claim ----
    if (u.pathname.startsWith('/rewards/')) {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      const P = u.pathname, M = req.method;
      // finish any giveaway whose end time has passed: pick one random entered subscriber (not banned)
      const finishDue = async () => {
        const due = await env.DB.prepare("SELECT id FROM rewards_draws WHERE status = 'active' AND ends <= ?").bind(Date.now()).all();
        for (const d of due.results) await finishDraw(d.id);
      };
      const finishDraw = async id => {
        const w = await env.DB.prepare('SELECT e.user_id FROM rewards_entries e WHERE e.user_id NOT IN (SELECT user_id FROM bans WHERE until > ? OR until = 0) ORDER BY RANDOM() LIMIT 1').bind(Date.now()).first();
        await env.DB.prepare("UPDATE rewards_draws SET status = 'done', winner_id = ?, finished = ? WHERE id = ? AND status = 'active'").bind(w ? w.user_id : null, Date.now(), id).run();
      };
      if (P === '/rewards/status' && M === 'GET') {
        await finishDue();
        const entered = !!await env.DB.prepare('SELECT 1 FROM rewards_entries WHERE user_id = ?').bind(t.id).first();
        const act = await env.DB.prepare("SELECT id, ends FROM rewards_draws WHERE status = 'active' ORDER BY id DESC LIMIT 1").first();
        const win = await env.DB.prepare("SELECT id FROM rewards_draws WHERE winner_id = ? AND game IS NULL AND status = 'done' ORDER BY id DESC LIMIT 1").bind(t.id).first();
        const vc = await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first(), vg = !!await env.DB.prepare('SELECT 1 FROM vc_grants WHERE user_id = ?').bind(t.id).first();
        return json({ entered, active: act ? { ends: act.ends } : null, win: win ? { id: win.id } : null, games: REWARD_GAMES, coins: vc ? vc.coins : 0, coinGrant: vg });
      }
      if (P.startsWith('/rewards/admin/')) { // owner only: start, end early or cancel a giveaway
        if ((await rankOf(env, t)) !== 'owner') return json({ error: 'Only the owner can do this.' }, 403);
        await finishDue();
        if (P === '/rewards/admin/state' && M === 'GET') {
          const act = await env.DB.prepare("SELECT id, started, ends FROM rewards_draws WHERE status = 'active' ORDER BY id DESC LIMIT 1").first();
          const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM rewards_entries').first()).n;
          const past = await env.DB.prepare("SELECT d.id, d.ends, d.status, d.game, d.claimed, u.username AS winner FROM rewards_draws d LEFT JOIN users u ON u.id = d.winner_id WHERE d.status != 'active' ORDER BY d.id DESC LIMIT 10").all();
          return json({ active: act || null, entries: n, past: past.results });
        }
        if (P === '/rewards/admin/start' && M === 'POST') {
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const ends = Number(b.ends);
          if (!isFinite(ends) || ends < Date.now() + 60000) return json({ error: 'Pick an end time at least a minute from now.' }, 400);
          if (ends > Date.now() + 400 * 864e5) return json({ error: 'The end time is too far away (1 year at most).' }, 400);
          if (await env.DB.prepare("SELECT 1 FROM rewards_draws WHERE status = 'active'").first()) return json({ error: 'A giveaway is already running. End or cancel it first.' }, 409);
          await env.DB.prepare("INSERT INTO rewards_draws (started, ends, by_user, status) VALUES (?, ?, ?, 'active')").bind(Date.now(), Math.round(ends), t.id).run();
          return json({ ok: true });
        }
        if (P === '/rewards/admin/end' && M === 'POST') {
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const act = await env.DB.prepare("SELECT id FROM rewards_draws WHERE status = 'active' ORDER BY id DESC LIMIT 1").first();
          if (!act) return json({ error: 'No giveaway is running.' }, 404);
          if (b.cancel) await env.DB.prepare("UPDATE rewards_draws SET status = 'cancelled', finished = ? WHERE id = ?").bind(Date.now(), act.id).run();
          else await finishDraw(act.id);
          return json({ ok: true });
        }
        return json({ error: 'Not found.' }, 404);
      }
      if (P === '/rewards/enter' && M === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const kind = b.kind === 'coins' ? 'coins' : 'big';
        const tok = String(b.token || ''); if (tok.length < 20 || tok.length > 4000) return json({ error: 'Connect your Google account first.' }, 400);
        if (kind === 'coins') { if (await env.DB.prepare('SELECT 1 FROM vc_grants WHERE user_id = ?').bind(t.id).first()) return json({ ok: true, entered: true, coins: ((await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 }).coins }); }
        else if (await env.DB.prepare('SELECT 1 FROM rewards_entries WHERE user_id = ?').bind(t.id).first()) return json({ ok: true, entered: true });
        if (await tooMany(env, 'rw:' + t.id, 60, 36e5)) return json({ error: 'Too many checks. Try again later.' }, 429);
        await note(env, 'rw:' + t.id);
        const H = { authorization: 'Bearer ' + tok };
        try {
          const ti = await (await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(tok))).json();
          if (!ti || ti.aud !== env.GOOGLE_CLIENT_ID || !String(ti.scope || '').includes('youtube.readonly')) return json({ error: 'Google did not give the right permission. Try again.' }, 400);
          const ui = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: H })).json();
          if (!ui || !ui.sub) return json({ error: 'Could not read your Google account.' }, 400);
          if (!env.YT_CHANNEL_ID && !globalThis.__ytc) {
            const ch = await (await fetch('https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=%40HPD_void', { headers: H })).json();
            globalThis.__ytc = ch && ch.items && ch.items[0] && ch.items[0].id;
          }
          const cid = env.YT_CHANNEL_ID || globalThis.__ytc; if (!cid) return json({ error: 'Could not find the channel. Try again later.' }, 502);
          const sr = await fetch('https://www.googleapis.com/youtube/v3/subscriptions?part=id&mine=true&forChannelId=' + encodeURIComponent(cid), { headers: H });
          const sj = await sr.json();
          if (!sr.ok) return json({ error: (sj && sj.error && sj.error.message) || 'YouTube did not answer. Try again.' }, 502);
          if (!sj.items || !sj.items.length) return json({ ok: true, entered: false });
          if (kind === 'coins') {
            if (await env.DB.prepare('SELECT 1 FROM vc_grants WHERE sub = ?').bind(ui.sub).first()) return json({ error: 'That Google account already claimed V Coins with another Void Games account.' }, 409);
            await env.DB.prepare('INSERT INTO vc_grants (user_id, sub, created) VALUES (?, ?, ?)').bind(t.id, ui.sub, Date.now()).run();
            await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(t.id, VC_BONUS).run();
            return json({ ok: true, entered: true, coins: ((await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 }).coins });
          }
          if (await env.DB.prepare('SELECT 1 FROM rewards_entries WHERE sub = ?').bind(ui.sub).first()) return json({ error: 'That Google account already entered with another Void Games account.' }, 409);
          await env.DB.prepare('INSERT INTO rewards_entries (user_id, sub, created) VALUES (?, ?, ?)').bind(t.id, ui.sub, Date.now()).run();
          return json({ ok: true, entered: true });
        } catch (e) { return json({ error: 'Could not check your subscription. Try again.' }, 502); }
      }
      if (P === '/rewards/claim' && M === 'POST') {
        { let b = {}; try { b = await req.json(); } catch (e) {}
          { const bad = await verifyCaptcha(env, b.captcha, ip, 'reward'); if (bad) return json({ error: bad }, 400); }
          { const bad = await verifyCaptchaV2(env, b.captcha2, ip); if (bad) return json({ error: bad }, 400); } }
        const r = await env.DB.prepare("UPDATE rewards_draws SET game = 'vcoins', claimed = ? WHERE winner_id = ? AND game IS NULL AND status = 'done'").bind(Date.now(), t.id).run();
        if (!r.meta.changes) return json({ error: 'You have no reward to claim.' }, 404);
        await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(t.id, BIG_PRIZE).run();
        const bal = (await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 };
        return json({ ok: true, coins: bal.coins });
      }
      return json({ error: 'Not found.' }, 404);
    }

    if (u.pathname.startsWith('/tourn/')) {   // Void Brawl Tournament (see tourn.js)
      const t = await readToken(env, req);
      return tournRoute(env, req, u, ip, t, { json, rankOf, activeBan, verifyCaptcha, verifyCaptchaV2, tooMany, note });
    }

    if (u.pathname === '/vcoins/give' && req.method === 'POST') { // owner only: hand out V Coins
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      if ((await rankOf(env, t)) !== 'owner') return json({ error: 'Only the owner can do that.' }, 403);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const amt = Math.floor(Number(b.amount));
      if (!Number.isFinite(amt) || amt < 1 || amt > 1e9) return json({ error: 'Enter an amount from 1 to 1,000,000,000.' }, 400);
      const who = await env.DB.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').bind(String(b.username || '').trim().slice(0, 30)).first();
      if (!who) return json({ error: 'No player has that username.' }, 404);
      await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(who.id, amt).run();
      const bal = (await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(who.id).first()).coins;
      return json({ ok: true, username: who.username, coins: bal, mine: who.id === t.id });
    }
    // ---- daily V Coins streak: claim once per UTC day, the reward grows each day (10 x streak, up to 500), miss a day and it restarts at day 1 ----
    if (u.pathname.startsWith('/daily/')) {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      const day = Math.floor(Date.now() / 864e5), P = u.pathname, M = req.method;
      const reward = n => Math.min(DAILY_MAX, n * DAILY_STEP);
      const load = async () => {
        const r = await env.DB.prepare('SELECT streak, last_day FROM daily_claims WHERE user_id = ?').bind(t.id).first();
        const coins = ((await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 }).coins;
        const last = r ? r.last_day : -9, streak = r && last >= day - 1 ? r.streak : 0, canClaim = last !== day;
        return { streak, canClaim, next: streak + 1, reward: reward(streak + 1), coins, nextAt: (day + 1) * 864e5, lost: !!r && last < day - 1 && r.streak > 0, max: DAILY_MAX, step: DAILY_STEP };
      };
      if (P === '/daily/state' && M === 'GET') return json(await load());
      if (P === '/daily/claim' && M === 'POST') {
        { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
        const st = await load();
        if (!st.canClaim) return json({ error: 'You already claimed today. Come back tomorrow!' }, 409);
        const n = st.next, amt = reward(n);
        const r = await env.DB.prepare('INSERT INTO daily_claims (user_id, streak, last_day) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET streak = excluded.streak, last_day = excluded.last_day WHERE last_day != excluded.last_day').bind(t.id, n, day).run();
        if (!r.meta.changes) return json({ error: 'You already claimed today. Come back tomorrow!' }, 409);
        await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(t.id, amt).run();
        return json({ ok: true, got: amt, ...(await load()) });
      }
      return json({ error: 'Not found.' }, 404);
    }

    // ---- weekly challenges: one V Coin bonus per user per week ----
    if (u.pathname === '/challenges/weekly' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const wk = Math.floor((Date.now() / 864e5 + 3) / 7);
      if (Number(b.week) !== wk) return json({ error: 'That week is over.' }, 400);
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS challenge_claims (user_id INTEGER NOT NULL, ckey TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (user_id, ckey))').run();
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO challenge_claims (user_id, ckey, ts) VALUES (?, ?, ?)').bind(t.id, 'weekly:' + wk, Date.now()).run();
      if (!ins.meta.changes) return json({ error: 'You already collected this week\'s V Coins.' }, 409);
      await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(t.id, 50).run();
      const bal = (await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()).coins;
      return json({ ok: true, got: 50, coins: bal });
    }

    // ---- seasonal ranked ladder + clans ----
    if (u.pathname.startsWith('/ranked/') || u.pathname.startsWith('/clan/')) {
      const season = (() => { const d = new Date(); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; })();
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS ranked (user_id INTEGER NOT NULL, season INTEGER NOT NULL, rating INTEGER NOT NULL DEFAULT 1000, w INTEGER NOT NULL DEFAULT 0, l INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, season))').run();
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS clans (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, owner INTEGER NOT NULL, created INTEGER NOT NULL)').run();
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS clan_members (user_id INTEGER PRIMARY KEY, clan_id INTEGER NOT NULL, joined INTEGER NOT NULL)').run();
      const jobOff = { navy: 1000000, af: 2000000 }, qj = u.searchParams.get('job') || '', jseason = season + (jobOff[qj] || 0);
      const rowOf = async (id) => (await env.DB.prepare('SELECT rating, w, l FROM ranked WHERE user_id = ? AND season = ?').bind(id, jseason).first()) || { rating: 1000, w: 0, l: 0 };
      if (u.pathname === '/ranked/top' && req.method === 'GET') {
        const r = await env.DB.prepare('SELECT u.username AS name, r.rating, r.w, r.l FROM ranked r JOIN users u ON u.id = r.user_id WHERE r.season = ? ORDER BY r.rating DESC LIMIT 25').bind(jseason).all();
        return json({ ok: true, season, top: r.results || [] });
      }
      if (u.pathname === '/clan/top' && req.method === 'GET') {
        const r = await env.DB.prepare('SELECT c.name AS name, COUNT(m.user_id) AS members, COALESCE(SUM(rk.w), 0) AS wins, COALESCE(SUM(rk.rating - 1000), 0) AS pts FROM clans c JOIN clan_members m ON m.clan_id = c.id LEFT JOIN ranked rk ON rk.user_id = m.user_id AND rk.season = ? GROUP BY c.id ORDER BY pts DESC, wins DESC LIMIT 25').bind(season).all();
        return json({ ok: true, season, top: r.results || [] });
      }
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      if (jobOff[qj]) {
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS packs (user_id INTEGER NOT NULL, pack TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (user_id, pack))').run();
        if (!(await env.DB.prepare('SELECT 1 AS x FROM packs WHERE user_id = ? AND pack = ?').bind(t.id, qj).first())) return json({ error: 'Buy the ' + (qj === 'navy' ? 'Navy' : 'Air Force') + ' Pack to play that ladder.' }, 403);
      }
      const myClan = async () => await env.DB.prepare('SELECT c.id, c.name, c.owner FROM clan_members m JOIN clans c ON c.id = m.clan_id WHERE m.user_id = ?').bind(t.id).first();
      if (u.pathname === '/ranked/me' && req.method === 'GET') return json({ ok: true, season, ...(await rowOf(t.id)) });
      if (u.pathname === '/ranked/report' && req.method === 'POST') {
        { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        if (await tooMany(env, 'rk:' + t.id, 40, 36e5)) return json({ error: 'Too many ranked games this hour.' }, 429);
        await note(env, 'rk:' + t.id);
        const dif = Math.max(0, Math.min(3, Number(b.dif) | 0)), win = !!b.win;
        const cur = await rowOf(t.id);
        const delta = win ? 10 + 8 * dif : -14;
        const nr = Math.max(0, Math.min(4000, cur.rating + delta));
        await env.DB.prepare('INSERT INTO ranked (user_id, season, rating, w, l) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, season) DO UPDATE SET rating = ?, w = w + ?, l = l + ?').bind(t.id, jseason, nr, win ? 1 : 0, win ? 0 : 1, nr, win ? 1 : 0, win ? 0 : 1).run();
        return json({ ok: true, season, delta: nr - cur.rating, ...(await rowOf(t.id)) });
      }
      if (u.pathname === '/clan/me' && req.method === 'GET') {
        const c = await myClan();
        if (!c) return json({ ok: true, clan: null });
        const m = await env.DB.prepare('SELECT u.username AS name, COALESCE(rk.rating, 1000) AS rating FROM clan_members cm JOIN users u ON u.id = cm.user_id LEFT JOIN ranked rk ON rk.user_id = cm.user_id AND rk.season = ? WHERE cm.clan_id = ? ORDER BY rating DESC LIMIT 50').bind(season, c.id).all();
        return json({ ok: true, clan: { name: c.name, owner: c.owner === t.id, members: m.results || [] } });
      }
      if (req.method !== 'POST') return json({ error: 'Not found.' }, 404);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (await tooMany(env, 'cl:' + t.id, 30, 36e5)) return json({ error: 'Too many tries. Try again later.' }, 429);
      await note(env, 'cl:' + t.id);
      if (u.pathname === '/clan/create') {
        const name = String(b.name || '').trim();
        if (!/^[A-Za-z0-9 _-]{3,20}$/.test(name)) return json({ error: 'Clan names are 3-20 letters, numbers, spaces, - or _.' }, 400);
        if (await myClan()) return json({ error: 'Leave your current clan first.' }, 409);
        const ins = await env.DB.prepare('INSERT OR IGNORE INTO clans (name, owner, created) VALUES (?, ?, ?)').bind(name, t.id, Date.now()).run();
        if (!ins.meta.changes) return json({ error: 'That clan name is taken.' }, 409);
        const c = await env.DB.prepare('SELECT id FROM clans WHERE name = ?').bind(name).first();
        await env.DB.prepare('INSERT OR REPLACE INTO clan_members (user_id, clan_id, joined) VALUES (?, ?, ?)').bind(t.id, c.id, Date.now()).run();
        return json({ ok: true });
      }
      if (u.pathname === '/clan/join') {
        const c = await env.DB.prepare('SELECT id FROM clans WHERE name = ?').bind(String(b.name || '').trim()).first();
        if (!c) return json({ error: 'No clan with that name.' }, 404);
        if (await myClan()) return json({ error: 'Leave your current clan first.' }, 409);
        const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM clan_members WHERE clan_id = ?').bind(c.id).first()).n;
        if (n >= 30) return json({ error: 'That clan is full (30 members).' }, 400);
        await env.DB.prepare('INSERT OR REPLACE INTO clan_members (user_id, clan_id, joined) VALUES (?, ?, ?)').bind(t.id, c.id, Date.now()).run();
        return json({ ok: true });
      }
      if (u.pathname === '/clan/leave') {
        const c = await myClan();
        if (!c) return json({ ok: true });
        await env.DB.prepare('DELETE FROM clan_members WHERE user_id = ?').bind(t.id).run();
        const left = (await env.DB.prepare('SELECT user_id FROM clan_members WHERE clan_id = ? ORDER BY joined LIMIT 1').bind(c.id).first());
        if (!left) await env.DB.prepare('DELETE FROM clans WHERE id = ?').bind(c.id).run();
        else if (c.owner === t.id) await env.DB.prepare('UPDATE clans SET owner = ? WHERE id = ?').bind(left.user_id, c.id).run();
        return json({ ok: true });
      }
      return json({ error: 'Not found.' }, 404);
    }

    // ---- content packs: buy with V Coins, unlock game content ----
    if (u.pathname === '/packs/state' || u.pathname === '/packs/buy') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS packs (user_id INTEGER NOT NULL, pack TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (user_id, pack))').run();
      const state = async () => ({ ok: true, coins: ((await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 }).coins, owned: (await env.DB.prepare('SELECT pack FROM packs WHERE user_id = ?').bind(t.id).all()).results.map(r => r.pack), prices: Object.fromEntries(Object.entries(PACKS).filter(([k]) => k !== 'autoshoot')) });
      if (u.pathname === '/packs/state' && req.method === 'GET') return json(await state());
      if (u.pathname === '/packs/buy' && req.method === 'POST') {
        { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const id = String(b.pack || ''), price = PACKS[id];
        if (!price) return json({ error: 'Unknown pack.' }, 400);
        if (await tooMany(env, 'pk:' + t.id, 30, 36e5)) return json({ error: 'Too many tries. Try again later.' }, 429);
        await note(env, 'pk:' + t.id);
        if (await env.DB.prepare('SELECT 1 FROM packs WHERE user_id = ? AND pack = ?').bind(t.id, id).first()) return json({ error: 'You already own this pack.' }, 409);
        const r = await env.DB.prepare('UPDATE vcoins SET coins = coins - ? WHERE user_id = ? AND coins >= ?').bind(price, t.id, price).run();
        if (!r.meta.changes) return json({ error: 'You do not have enough V Coins.' }, 400);
        const ins = await env.DB.prepare('INSERT OR IGNORE INTO packs (user_id, pack, ts) VALUES (?, ?, ?)').bind(t.id, id, Date.now()).run();
        if (!ins.meta.changes) { await env.DB.prepare('UPDATE vcoins SET coins = coins + ? WHERE user_id = ?').bind(price, t.id).run(); return json({ error: 'You already own this pack.' }, 409); }
        return json({ ...(await state()), bought: id });
      }
      return json({ error: 'Not found.' }, 404);
    }

    // ---- Void Ops Arena callsigns: a name nobody else has (not another account's username, not another player's callsign) ----
    if (u.pathname === '/name/check' || u.pathname === '/name/set') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in with hpdvoid.com to choose a name.' }, 401);
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS callsigns (user_id INTEGER PRIMARY KEY, name TEXT NOT NULL, k TEXT NOT NULL UNIQUE)').run();
      const verdict = async raw => {
        const name = String(raw == null ? '' : raw).replace(/[^A-Za-z0-9_ ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 12);
        if (name.length < 3) return { error: 'Names need at least 3 letters or numbers.' };
        const bad = badComment(name); if (bad) return { error: 'That name is not allowed.' };
        const k = name.toLowerCase();
        const own = await env.DB.prepare('SELECT 1 AS x FROM users WHERE LOWER(username) = ? AND id != ?').bind(k, t.id).first();
        const cs = await env.DB.prepare('SELECT 1 AS x FROM callsigns WHERE k = ? AND user_id != ?').bind(k, t.id).first();
        if (own || cs) return { error: 'That name is already taken. Try another one.' };
        return { name: name.toUpperCase(), k };
      };
      if (u.pathname === '/name/check' && req.method === 'GET') {
        const v = await verdict(u.searchParams.get('n'));
        return v.error ? json({ ok: false, error: v.error }) : json({ ok: true, name: v.name });
      }
      if (u.pathname === '/name/set' && req.method === 'POST') {
        { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.' }, 403); }
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        if (await tooMany(env, 'nm:' + t.id, 15, 864e5)) return json({ error: 'You changed your name a lot today. Try again tomorrow.' }, 429);
        const v = await verdict(b.name); if (v.error) return json({ error: v.error }, 409);
        await note(env, 'nm:' + t.id);
        try { await env.DB.prepare('INSERT INTO callsigns (user_id, name, k) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, k = excluded.k').bind(t.id, v.name, v.k).run(); }
        catch (e) { return json({ error: 'That name is already taken. Try another one.' }, 409); }
        return json({ ok: true, name: v.name });
      }
      return json({ error: 'Not found.' }, 404);
    }

    // ---- trading: spend V Coins on game currency (10 V Coins = 50 currency) ----
    if (u.pathname === '/trade/exchange' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const g = String(b.game || ''), v = Number(b.vcoins);
      if (!REWARD_GAMES.includes(g)) return json({ error: 'That game has no currency to trade for.' }, 400);
      if (!Number.isInteger(v) || v < 10 || v % 10 || v > 100000) return json({ error: 'Trade a multiple of 10 V Coins.' }, 400);
      if (await tooMany(env, 'tr:' + t.id, 40, 36e5)) return json({ error: 'Too many trades. Try again later.' }, 429);
      const r = await env.DB.prepare('UPDATE vcoins SET coins = coins - ? WHERE user_id = ? AND coins >= ?').bind(v, t.id, v).run();
      if (!r.meta.changes) return json({ error: 'You do not have enough V Coins.' }, 400);
      await note(env, 'tr:' + t.id);
      const left = ((await env.DB.prepare('SELECT coins FROM vcoins WHERE user_id = ?').bind(t.id).first()) || { coins: 0 }).coins;
      return json({ ok: true, game: g, spent: v, got: v * TRADE_RATE, coins: left });
    }

    // ---- Jujutsu RPG: sign in with the hub account (name + a key only this server can make) ----
    if (u.pathname === '/auth/jjk' && req.method === 'GET') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in to hpdvoid.com first.' }, 401);
      { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
      const row = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(t.id).first();
      if (!row) return json({ error: 'Account not found.' }, 404);
      if (!/^[A-Za-z0-9_]{3,14}$/.test(row.username)) return json({ error: 'Your hub username must be 3-14 letters, numbers or _ to use it in Jujutsu RPG. Change it in Settings, or sign up in the game directly.' }, 400);
      const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode('jjk-login:' + t.id));
      const jtok = 'h' + b64u(sig);
      { if (row.username.toLowerCase() === OWNER) {   // the owner keeps their old in-game character: bind it to the hub login
          try { await env.JJK.get(env.JJK.idFromName('main')).fetch('https://jjk/rebind', { method: 'POST', body: JSON.stringify({ name: row.username, token: jtok }) }) } catch (e) {} } }
      return json({ ok: true, name: row.username, token: jtok });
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

    if (u.pathname === '/auth/forgot' && req.method === 'POST') { // emails a reset code (same answer whether or not the email exists)
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      if (!mailOn(env)) return json({ error: 'Password reset is not available right now.' }, 503);
      const email = String(b.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return json({ error: 'Enter the email address of your account.' }, 400);
      if (await tooMany(env, 'fgi:' + ip, 10, 36e5)) return json({ error: 'Too many requests from here. Try again later.' }, 429);
      if (await tooMany(env, 'fge:' + email, 3, 36e5)) return json({ error: 'A code was already sent a few times. Try again in an hour.' }, 429);
      { const bad = await verifyCaptcha(env, b.captcha, ip, 'forgot'); if (bad) return json({ error: bad }, 400); }
      await note(env, 'fgi:' + ip); await note(env, 'fge:' + email);
      const row = await env.DB.prepare('SELECT id, username FROM users WHERE email = ?').bind(email).first();
      if (row) {
        const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
        await env.DB.prepare('INSERT OR REPLACE INTO pw_reset (email, user_id, code_hash, expires, tries) VALUES (?, ?, ?, ?, 0)').bind(email, row.id, await codeHash(env, 'pw:' + email, code), Date.now() + 600000).run();
        await sendMail(env, email, 'Your Void Games password reset code: ' + code, '<div style="font-family:system-ui,sans-serif;max-width:440px;margin:auto"><h2>Reset your password</h2><p>Hi ' + escHtml(row.username) + ', your reset code is:</p><p style="font-size:34px;letter-spacing:8px;font-weight:800">' + code + '</p><p>It expires in 10 minutes. If you did not ask for this, ignore this email, your password has not changed.</p></div>', 'Your Void Games password reset code is ' + code + '. It expires in 10 minutes. If you did not ask for this, ignore this email.');
      }
      return json({ ok: true });
    }

    if (u.pathname === '/auth/reset' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const email = String(b.email || '').trim().toLowerCase(), code = String(b.code || '').replace(/\s/g, ''), pw = String(b.password || '');
      if (!/^\d{6}$/.test(code)) return json({ error: 'Enter the 6-digit code.' }, 400);
      if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
      const row = await env.DB.prepare('SELECT * FROM pw_reset WHERE email = ?').bind(email).first();
      if (!row || row.expires < Date.now()) return json({ error: 'That code expired. Request a new one.' }, 400);
      if (row.tries >= 5) { await env.DB.prepare('DELETE FROM pw_reset WHERE email = ?').bind(email).run(); return json({ error: 'Too many wrong tries. Request a new code.' }, 429); }
      if (!same(await codeHash(env, 'pw:' + email, code), row.code_hash)) { await env.DB.prepare('UPDATE pw_reset SET tries = tries + 1 WHERE email = ?').bind(email).run(); return json({ error: 'Wrong code. Check the email and try again.' }, 400); }
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      await env.DB.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').bind(salt, await hashPw(pw, salt), row.user_id).run();
      await env.DB.prepare('DELETE FROM pw_reset WHERE email = ?').bind(email).run();
      const u2 = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?').bind(row.user_id).first();
      await env.DB.prepare('DELETE FROM attempts WHERE k LIKE ?').bind('login:' + u2.username.toLowerCase() + ':%').run(); // lift any "too many tries" lock for this account
      return json({ token: await makeToken(env, u2), username: u2.username });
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
      const okPw = row ? await verifyPw(pw.slice(0, 200), row.salt, row.hash) : (await legacyHash(pw.slice(0, 200), '00'.repeat(16)), false);
      if (!row || !okPw) { await note(env, key); return json({ error: 'Wrong username or password.' }, 401); }
      if (PEPPER && !String(row.hash).startsWith('p1$')) { try { await env.DB.prepare('UPDATE users SET hash = ? WHERE id = ?').bind(await hashPw(pw.slice(0, 200), row.salt), row.id).run(); } catch (e) {} }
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
        link = { id, username: name, fresh: true };
      }
      return json({ token: await makeToken(env, link), username: link.username, fresh: !!link.fresh });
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
        const own = await getOwn(env);
        const rows = await env.DB.prepare('SELECT c.id, c.user_id, u.username, u.color, c.body, c.created, (SELECT rank FROM admins a WHERE a.user_id = c.user_id) AS rk FROM comments c JOIN users u ON u.id = c.user_id WHERE c.game = ? AND (SELECT COUNT(*) FROM reports r WHERE r.comment_id = c.id) < 3 ORDER BY c.id DESC LIMIT 50').bind(game).all();
        return json({ comments: rows.results.map(r => ({ id: r.id, user: r.username, color: r.color || null, text: r.body, at: r.created, rank: r.user_id === own.ownerId ? 'owner' : (r.user_id === own.retiredId ? null : (r.rk ? (r.rk === 'trusted' ? 'trusted' : 'admin') : null)), mine: !!t && t.id === r.user_id })) });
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

    // ---- ownership: transfer (owner) / accept (target) / regain (retired owner) ----
    if (u.pathname.startsWith('/admin/transfer') || u.pathname.startsWith('/ownership/') || u.pathname.startsWith('/retired/')) {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      const P = u.pathname, M = req.method, own = await getOwn(env), now = Date.now();
      let b = {}; if (M === 'POST') { try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); } }
      const pend = async () => { const r = await env.DB.prepare('SELECT * FROM own_transfer WHERE id = 1').first(); if (r && r.expires < now) { await env.DB.prepare('DELETE FROM own_transfer WHERE id = 1').run(); return null; } return r; };
      const WINDOW = 5 * 60000, bothOk = r => !!(r.from_cap && r.to_cap && Math.abs(r.from_cap - r.to_cap) <= WINDOW);
      const status = async r => r ? { pending: true, target: await userName(env, r.to_id), ownerCheck: !!r.from_cap, targetCheck: !!r.to_cap, ready: bothOk(r), passwordOk: !!r.pw_ok, codeSent: !!r.code_hash, emailMasked: r.email ? maskEmail(r.email) : '', expires: r.expires } : { pending: false };

      // --- the owner ---
      if (P.startsWith('/admin/transfer')) {
        if (t.id !== own.ownerId) return json({ error: 'Only the owner can transfer ownership.' }, 403);
        if (P === '/admin/transfer' && M === 'GET') return json(await status(await pend()));
        if (P === '/admin/transfer' && M === 'DELETE') { await env.DB.prepare('DELETE FROM own_transfer WHERE id = 1').run(); return json({ ok: true }); }
        if (P === '/admin/transfer/start' && M === 'POST') {
          if (own.retiredId) return json({ error: 'A retired owner exists. Ownership can only be transferred again after they regain it.' }, 409);
          const row = await env.DB.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').bind(String(b.username || '').trim().slice(0, 30)).first();
          if (!row) return json({ error: 'No account has that username.' }, 404);
          if (row.id === t.id) return json({ error: 'You already own it.' }, 400);
          if (await activeBan(env, row.id)) return json({ error: row.username + ' is banned.' }, 400);
          { const bad = await verifyCaptchaV2(env, b.captcha, ip); if (bad) return json({ error: bad }, 400); }
          await env.DB.prepare('INSERT OR REPLACE INTO own_transfer (id, from_id, to_id, from_cap, to_cap, pw_ok, email, code_hash, expires, tries, created) VALUES (1, ?, ?, ?, NULL, 0, NULL, NULL, ?, 0, ?)').bind(t.id, row.id, now, now + 15 * 60000, now).run();
          return json({ ok: true, ...(await status(await pend())) });
        }
        const r = await pend(); if (!r || r.from_id !== t.id) return json({ error: 'There is no transfer in progress. Start again.' }, 404);
        if (P === '/admin/transfer/captcha' && M === 'POST') { // refresh your robot check (both checks must be within 5 minutes of each other)
          { const bad = await verifyCaptchaV2(env, b.captcha, ip); if (bad) return json({ error: bad }, 400); }
          await env.DB.prepare('UPDATE own_transfer SET from_cap = ? WHERE id = 1').bind(now).run();
          return json({ ok: true, ...(await status(await pend())) });
        }
        if (!bothOk(r)) return json({ error: 'Both robot checks must be completed within 5 minutes of each other.' }, 400);
        if (P === '/admin/transfer/password' && M === 'POST') {
          const pw = await checkPw(env, t.id, b.password);
          if (pw === 'slow') return json({ error: 'Too many wrong passwords. Wait 10 minutes.' }, 429);
          if (pw === 'nopw') return json({ error: 'This account has no password (it signs in with Google). Set a password account first.' }, 400);
          if (pw !== 'ok') return json({ error: 'Wrong password.' }, 401);
          let email = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(t.id).first() || {}).email || '';
          if (!email) {
            email = String(b.email || '').trim().toLowerCase();
            if (!email) return json({ ok: true, needEmail: true });
            if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
            if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').bind(email, t.id).first()) return json({ error: 'That email belongs to another account.' }, 409);
          }
          if (!mailOn(env)) return json({ error: 'Email is not set up on the server.' }, 503);
          if (await tooMany(env, 'mail:' + email, 3, 36e5)) return json({ error: 'A code was sent a few times already. Try again in an hour.' }, 429);
          const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
          await env.DB.prepare('UPDATE own_transfer SET pw_ok = 1, email = ?, code_hash = ?, tries = 0, expires = ? WHERE id = 1').bind(email, await codeHash(env, 'own:' + email, code), now + 10 * 60000).run();
          await note(env, 'mail:' + email);
          if (!(await sendMail(env, email, 'Void Games ownership transfer code: ' + code, '<div style="font-family:system-ui,sans-serif;max-width:440px;margin:auto"><h2>Ownership transfer</h2><p>Your code to transfer Void Games ownership to <b>' + escHtml(await userName(env, r.to_id)) + '</b> is:</p><p style="font-size:34px;letter-spacing:8px;font-weight:800">' + code + '</p><p>It expires in 10 minutes. If this was not you, change your password now.</p></div>', 'Your Void Games ownership transfer code is ' + code + '. It expires in 10 minutes.'))) return json({ error: 'Could not send the email. Check the address and try again.' }, 502);
          return json({ ok: true, emailMasked: maskEmail(email) });
        }
        if (P === '/admin/transfer/confirm' && M === 'POST') {
          if (!r.pw_ok || !r.code_hash) return json({ error: 'Enter your password first.' }, 400);
          if (r.tries >= 5) { await env.DB.prepare('DELETE FROM own_transfer WHERE id = 1').run(); return json({ error: 'Too many wrong codes. Start again.' }, 429); }
          const code = String(b.code || '').replace(/\s/g, '');
          if (!/^\d{6}$/.test(code)) return json({ error: 'Enter the 6-digit code.' }, 400);
          if (!same(await codeHash(env, 'own:' + r.email, code), r.code_hash)) { await env.DB.prepare('UPDATE own_transfer SET tries = tries + 1 WHERE id = 1').run(); return json({ error: 'Wrong code. Check the email and try again.' }, 400); }
          const tr = await env.DB.prepare('SELECT rank FROM admins WHERE user_id = ?').bind(r.to_id).first();
          try { await env.DB.prepare('UPDATE users SET email = ? WHERE id = ? AND email IS NULL').bind(r.email, t.id).run(); } catch (e) {}
          await env.DB.batch([
            env.DB.prepare('INSERT OR REPLACE INTO ownership (id, owner_id, retired_id, prior_rank) VALUES (1, ?, ?, ?)').bind(r.to_id, t.id, tr ? tr.rank : null),
            env.DB.prepare('DELETE FROM admins WHERE user_id IN (?, ?)').bind(r.to_id, t.id),
            env.DB.prepare('DELETE FROM own_transfer WHERE id = 1'),
          ]);
          return json({ ok: true, newOwner: await userName(env, r.to_id) });
        }
        return json({ error: 'Not found.' }, 404);
      }

      // --- the person being offered ownership ---
      if (P === '/ownership/accept' && M === 'POST') {
        const r = await pend(); if (!r || r.to_id !== t.id) return json({ error: 'There is no ownership offer for you.' }, 404);
        { const bad = await verifyCaptchaV2(env, b.captcha, ip); if (bad) return json({ error: bad }, 400); }
        await env.DB.prepare('UPDATE own_transfer SET to_cap = ? WHERE id = 1').bind(now).run();
        return json({ ok: true });
      }
      if (P === '/ownership/decline' && M === 'POST') {
        const r = await pend(); if (r && r.to_id === t.id) await env.DB.prepare('DELETE FROM own_transfer WHERE id = 1').run();
        return json({ ok: true });
      }

      // --- the retired owner ---
      if (P.startsWith('/retired/')) {
        if (t.id !== own.retiredId) return json({ error: 'Only the retired owner can do this.' }, 403);
        if (P === '/retired/info' && M === 'GET') {
          const ownName = await userName(env, own.ownerId);
          const rows = await env.DB.prepare('SELECT u.username, a.rank FROM admins a JOIN users u ON u.id = a.user_id ORDER BY u.username').all();
          const admins = [{ username: ownName, rank: 'owner' }, ...rows.results.filter(r => r.username !== ownName).map(r => ({ username: r.username, rank: r.rank === 'trusted' ? 'trusted' : 'admin' }))];
          admins.sort((x, y) => lvl(y.rank) - lvl(x.rank) || x.username.localeCompare(y.username));
          return json({ owner: ownName, admins, becomes: own.prior || 'a regular player' });
        }
        if (P === '/retired/regain' && M === 'POST') {
          const pw = await checkPw(env, t.id, b.password);
          if (pw === 'slow') return json({ error: 'Too many wrong passwords. Wait 10 minutes.' }, 429);
          if (pw === 'nopw') return json({ error: 'This account has no password.' }, 400);
          if (pw !== 'ok') return json({ error: 'Wrong password.' }, 401);
          const stmts = [
            env.DB.prepare('INSERT OR REPLACE INTO ownership (id, owner_id, retired_id, prior_rank) VALUES (1, ?, NULL, NULL)').bind(t.id),
            env.DB.prepare('DELETE FROM admins WHERE user_id IN (?, ?)').bind(own.ownerId, t.id),
            env.DB.prepare('DELETE FROM own_transfer WHERE id = 1'),
          ];
          if (own.prior) stmts.push(env.DB.prepare('INSERT INTO admins (user_id, by_user, created, rank) VALUES (?, ?, ?, ?)').bind(own.ownerId, t.id, now, own.prior));
          await env.DB.batch(stmts);
          return json({ ok: true });
        }
      }
      return json({ error: 'Not found.' }, 404);
    }

    if (u.pathname.startsWith('/admin/')) {
      const t = await readToken(env, req);
      const me = await rankOf(env, t);
      if (!me) return json({ error: 'Admins only.' }, 403);
      if (u.pathname === '/admin/levels' && req.method === 'GET') {
        if (me !== 'owner') return json({ error: 'Only the owner can review levels.' }, 403);
        await ensureLevels(env);
        const rs = await env.DB.prepare("SELECT id, username, name, data FROM levels WHERE status = 'pending' ORDER BY id ASC LIMIT 30").all();
        const items = [];
        for (const x of rs.results) { let d = null; try { d = JSON.parse(x.data); } catch (e) {} if (d) items.push({ id: x.id, user: x.username, name: x.name, data: d }); }
        return json({ items });
      }
      if (u.pathname === '/admin/levels/review' && req.method === 'POST') {
        if (me !== 'owner') return json({ error: 'Only the owner can review levels.' }, 403);
        await ensureLevels(env);
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        await env.DB.prepare('UPDATE levels SET status = ? WHERE id = ? AND status = ?').bind(b.ok ? 'accepted' : 'declined', Number(b.id), 'pending').run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/camos' && req.method === 'GET') {
        if (me !== 'owner') return json({ error: 'Only the owner can review camos.' }, 403);
        await ensureCamos(env);
        const rs = await env.DB.prepare("SELECT id, username, name, img FROM camos WHERE status = 'pending' ORDER BY id ASC LIMIT 20").all();
        return json({ items: rs.results.map(x => ({ id: x.id, user: x.username, name: x.name, img: x.img })) });
      }
      if (u.pathname === '/admin/camos/review' && req.method === 'POST') {
        if (me !== 'owner') return json({ error: 'Only the owner can review camos.' }, 403);
        await ensureCamos(env);
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        await env.DB.prepare('UPDATE camos SET status = ? WHERE id = ? AND status = ?').bind(b.ok ? 'accepted' : 'declined', Number(b.id), 'pending').run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/disguise') { // owner only: move one player to a secret server and join it under a fake bot name
        if (me !== 'owner') return json({ error: 'Only the owner can use this.' }, 403);
        await ensureWatch(env);
        if (req.method === 'DELETE') { await env.DB.prepare('DELETE FROM disguise WHERE owner_id = ?').bind(t.id).run(); return json({ ok: true }); }
        if (req.method !== 'POST') return json({ error: 'Not found' }, 404);
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const name = String(b.username || '').trim();
        const row = await env.DB.prepare('SELECT id, username FROM users WHERE lower(username) = ?').bind(name.toLowerCase()).first();
        if (!row) return json({ error: 'No player has that username.' }, 404);
        if (row.id === t.id) return json({ error: 'That is you.' }, 400);
        const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', rb = crypto.getRandomValues(new Uint8Array(5));
        const room = 'sx-' + [...rb].map(x => A[x % A.length]).join('');
        const NM = ['RAVEN','VIPER','GHOST','NOVA','TALON','REAPER','COBRA','ECHO','FALCON','HAVOC','JINX','KODIAK','LYNX','MAVERICK','ORBIT','PHANTOM','QUASAR','ROGUE','SABER','TITAN','UMBRA','VEGA'];
        const fake = NM[crypto.getRandomValues(new Uint8Array(1))[0] % NM.length];
        await env.DB.prepare('DELETE FROM disguise WHERE owner_id = ?').bind(t.id).run();
        await env.DB.prepare('INSERT OR REPLACE INTO disguise (target, room, owner_id, fake, created) VALUES (?, ?, ?, ?, ?)').bind(row.username.toLowerCase(), room, t.id, fake, Date.now()).run();
        return json({ ok: true, room, fake, username: row.username });
      }
      if (u.pathname === '/admin/test-account' && req.method === 'POST') { // owner only: make a normal account with no email
        if (me !== 'owner') return json({ error: 'Only the owner can make test accounts.' }, 403);
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const name = String(b.username || '').trim(), pw = String(b.password || '');
        if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
        if (name.toLowerCase() === OWNER.toLowerCase()) return json({ error: 'That username is reserved.' }, 400);
        if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
        if (await env.DB.prepare('SELECT id FROM users WHERE lower(username) = ?').bind(name.toLowerCase()).first()) return json({ error: 'That username is taken.' }, 409);
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        try { await env.DB.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)').bind(name, salt, await hashPw(pw, salt), Date.now()).run(); }
        catch (e) { return json({ error: 'That username is taken.' }, 409); }
        return json({ ok: true, username: name });
      }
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
          const rows = await env.DB.prepare('SELECT u.username, u.id AS user_id, a.rank FROM admins a JOIN users u ON u.id = a.user_id ORDER BY u.username').all();
          const own = await getOwn(env), ownName = await userName(env, own.ownerId);
          const others = rows.results.filter(r => r.username !== ownName && r.user_id !== own.retiredId).map(r => ({ username: r.username, rank: r.rank === 'trusted' ? 'trusted' : 'admin' }));
          others.sort((x, y) => (x.rank === y.rank ? 0 : x.rank === 'trusted' ? -1 : 1));
          return json({ me, admins: [{ username: ownName || 'HPD_void', rank: 'owner' }, ...others] });
        }
        if (req.method === 'POST') {
          if (me === 'admin') return json({ error: 'Only trusted admins and the owner can add admins.' }, 403);
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const name = String(b.username || '').trim(), want = b.rank === 'trusted' ? 'trusted' : 'admin';
          if (want === 'trusted' && me !== 'owner') return json({ error: 'Only the owner can make trusted admins.' }, 403);
          const row = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?').bind(name).first();
          if (!row) return json({ error: 'No account has that username.' }, 404);
          { const own = await getOwn(env);
            if (row.id === own.ownerId) return json({ error: 'The owner already has the highest rank.' }, 400);
            if (row.id === own.retiredId) return json({ error: 'That person cannot be given a rank.' }, 400); }
          const cur = await env.DB.prepare('SELECT rank FROM admins WHERE user_id = ?').bind(row.id).first();
          if (cur && me !== 'owner') return json({ error: row.username + ' is already an admin. Only the owner can change ranks.' }, 403);
          await env.DB.prepare('INSERT INTO admins (user_id, by_user, created, rank) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rank = excluded.rank').bind(row.id, t.id, Date.now(), want).run();
          return json({ ok: true, username: row.username, rank: want });
        }
        if (req.method === 'DELETE') {
          if (me !== 'owner') return json({ error: 'Only the owner can remove admins.' }, 403);
          const name = String(u.searchParams.get('username') || '').trim();
          const row = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(name).first();
          { const own = await getOwn(env); if (row && (row.id === own.ownerId || row.id === own.retiredId)) return json({ error: 'The owner cannot be removed.' }, 400); }
          if (row) await env.DB.prepare('DELETE FROM admins WHERE user_id = ?').bind(row.id).run();
          return json({ ok: true });
        }
      }
      if (u.pathname.startsWith('/admin/watch')) { // bug reports, player reports and cheat alerts
        await ensureWatch(env);
        const P = u.pathname, M = req.method;
        const id = Number(u.searchParams.get('id'));
        if (P === '/admin/watch/summary') return json({ me, ...(await watchCounts(env)) });
        if (P === '/admin/watch/cheats' && M === 'GET') {
          const r = await env.DB.prepare('SELECT id, username, game, src, kind, detail, created, seen, replay IS NOT NULL AS has FROM cheat_flags ORDER BY id DESC LIMIT 100').all();
          return json({ me, items: r.results.map(x => ({ id: x.id, user: x.username, game: x.game, src: x.src, kind: x.kind, detail: x.detail, at: x.created, seen: !!x.seen, replay: !!x.has })) });
        }
        if (P === '/admin/watch/replay' && M === 'GET') {
          const r = await env.DB.prepare('SELECT username, game, kind, detail, created, replay FROM cheat_flags WHERE id = ?').bind(id).first();
          if (!r) return json({ error: 'Not found.' }, 404);
          let rp = null; try { rp = JSON.parse(r.replay || 'null'); } catch (e) {}
          return json({ user: r.username, game: r.game, kind: r.kind, detail: r.detail, at: r.created, replay: rp });
        }
        if (P === '/admin/watch/reports' && M === 'GET') {
          const r = await env.DB.prepare('SELECT id, reporter, target, game, body, created, seen FROM player_reports ORDER BY id DESC LIMIT 100').all();
          return json({ me, items: r.results.map(x => ({ id: x.id, reporter: x.reporter, target: x.target, game: x.game, text: x.body, at: x.created, seen: !!x.seen })) });
        }
        if (P === '/admin/watch/bugs' && M === 'GET') {
          const r = await env.DB.prepare('SELECT id, username, game, body, created, seen FROM bug_reports ORDER BY id DESC LIMIT 100').all();
          return json({ me, items: r.results.map(x => ({ id: x.id, user: x.username, game: x.game, text: x.body, at: x.created, seen: !!x.seen })) });
        }
        if (P === '/admin/watch/list' && M === 'GET') {
          const r = await env.DB.prepare('SELECT u.username, w.until FROM watch w JOIN users u ON u.id = w.user_id WHERE w.until > ? ORDER BY w.until DESC').bind(Date.now()).all();
          return json({ me, items: r.results.map(x => ({ user: x.username, until: x.until })) });
        }
        if (P === '/admin/watch/seen' && M === 'POST') {
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const tb = { cheats: 'cheat_flags', reports: 'player_reports', bugs: 'bug_reports' }[b.kind];
          if (!tb) return json({ error: 'Bad request.' }, 400);
          await env.DB.prepare('UPDATE ' + tb + ' SET seen = ? WHERE id = ?').bind(b.seen === false ? 0 : 1, Number(b.id)).run();
          return json({ ok: true });
        }
        if (P === '/admin/watch/item' && M === 'DELETE') {
          const tb = { cheats: 'cheat_flags', reports: 'player_reports', bugs: 'bug_reports' }[u.searchParams.get('kind')];
          if (!tb) return json({ error: 'Bad request.' }, 400);
          await env.DB.prepare('DELETE FROM ' + tb + ' WHERE id = ?').bind(id).run();
          return json({ ok: true });
        }
        if (P === '/admin/watch/start' && M === 'POST') {
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const row = await env.DB.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(String(b.username || '').trim()).first();
          if (!row) return json({ error: 'No account has that username.' }, 404);
          await env.DB.prepare('INSERT INTO watch (user_id, until, created) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET until = excluded.until').bind(row.id, Date.now() + WATCH_DAYS * 864e5, Date.now()).run();
          return json({ ok: true });
        }
        if (P === '/admin/watch/stop' && M === 'POST') {
          let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
          const row = await env.DB.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(String(b.username || '').trim()).first();
          if (row) await env.DB.prepare('DELETE FROM watch WHERE user_id = ?').bind(row.id).run();
          return json({ ok: true });
        }
      }
      if (u.pathname === '/admin/inbox' && req.method === 'GET') {
        const cn = await inboxCounts(env, t.id);
        const ms = await env.DB.prepare('SELECT id, name, email, topic, body, created FROM contact_msgs WHERE seen = 0 ORDER BY id DESC LIMIT 30').all();
        const cs = await env.DB.prepare('SELECT c.id, c.game, c.body, c.created, u.username FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id > ? AND c.user_id != ? ORDER BY c.id DESC LIMIT 30').bind(cn.last, t.id).all();
        return json({ me, messages: ms.results.map(r => ({ id: r.id, name: r.name, email: r.email, topic: r.topic, text: r.body, at: r.created })), comments: cs.results.map(r => ({ id: r.id, game: r.game, user: r.username, text: r.body, at: r.created })), messageCount: cn.messages, commentCount: cn.comments, watch: await watchCounts(env) });
      }
      if (u.pathname === '/admin/inbox/comments-seen' && req.method === 'POST') {
        await env.DB.prepare('INSERT INTO admin_seen (user_id, comment_id) VALUES (?, COALESCE((SELECT MAX(id) FROM comments), 0)) ON CONFLICT(user_id) DO UPDATE SET comment_id = excluded.comment_id').bind(t.id).run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/messages' && req.method === 'GET') {
        const rows = await env.DB.prepare('SELECT id, name, email, topic, body, created, seen FROM contact_msgs ORDER BY id DESC LIMIT 100').all();
        return json({ me, unread: rows.results.filter(r => !r.seen).length, messages: rows.results.map(r => ({ id: r.id, name: r.name, email: r.email, topic: r.topic, text: r.body, at: r.created, seen: !!r.seen })) });
      }
      if (u.pathname === '/admin/messages/seen' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        await env.DB.prepare('UPDATE contact_msgs SET seen = ? WHERE id = ?').bind(b.seen === false ? 0 : 1, Number(b.id)).run();
        return json({ ok: true });
      }
      if (u.pathname === '/admin/messages' && req.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM contact_msgs WHERE id = ?').bind(Number(u.searchParams.get('id'))).run();
        return json({ ok: true });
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
      if (u.pathname === '/admin/players' && req.method === 'GET') { // everyone, with rank and ban state (V Coins only for the owner)
        const q = String(u.searchParams.get('q') || '').trim().slice(0, 20).replace(/[%_\\]/g, c => '\\' + c);
        const rows = await env.DB.prepare("SELECT u.id, u.username, u.created, a.rank AS rk, b.until, v.coins FROM users u LEFT JOIN admins a ON a.user_id = u.id LEFT JOIN bans b ON b.user_id = u.id AND b.until > ?1 LEFT JOIN vcoins v ON v.user_id = u.id WHERE u.username LIKE ?2 ESCAPE '\\' ORDER BY u.username COLLATE NOCASE LIMIT 300").bind(Date.now(), '%' + q + '%').all();
        const own = await getOwn(env), total = (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n;
        return json({ me, total, players: rows.results.map(r => ({ username: r.username, joined: r.created, rank: r.id === own.ownerId ? 'owner' : r.id === own.retiredId ? 'retired' : (r.rk === 'trusted' ? 'trusted' : r.rk ? 'admin' : 'player'), banned: !!r.until, until: r.until || 0, permanent: !!r.until && r.until >= PERM, coins: me === 'owner' ? (r.coins || 0) : null })) });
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
        if (row.id === (await getOwn(env)).retiredId) return json({ error: "You can't ban someone of that rank." }, 403);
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
        if (b.accept && r.target_id === (await getOwn(env)).retiredId) return json({ error: "You can't ban someone of that rank." }, 403);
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

    if (u.pathname === '/auth/color' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const c = String(b.color || '');
      if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) return json({ error: 'Pick a valid colour.' }, 400);
      await env.DB.prepare('UPDATE users SET color = ? WHERE id = ?').bind(c ? c.toLowerCase() : null, t.id).run();
      return json({ ok: true, color: c ? c.toLowerCase() : null });
    }
    if (u.pathname === '/auth/username' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const name = String(b.username || '').trim(), pw = String(b.password || '').slice(0, 200);
      if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
      const key = 'un:' + t.id;
      if (await tooMany(env, key, 5, 36e5)) return json({ error: 'Too many tries. Wait an hour and try again.' }, 429);
      const row = await env.DB.prepare('SELECT id, username, salt, hash FROM users WHERE id = ?').bind(t.id).first();
      if (!row) return json({ error: 'Account not found.' }, 404);
      if (!(await verifyPw(pw, row.salt, row.hash))) { await note(env, key); return json({ error: 'Wrong password.' }, 401); }
      if (name.toLowerCase() === String(row.username).toLowerCase() && name === row.username) return json({ error: 'That is already your username.' }, 400);
      { // the owner is found by name until ownership is pinned to an id, so pin it before anyone changes names
        const own = await getOwn(env);
        if (name.toLowerCase() === OWNER.toLowerCase() && t.id !== own.ownerId) return json({ error: 'That username is reserved.' }, 400);
        if (t.id === own.ownerId) await env.DB.prepare('INSERT OR IGNORE INTO ownership (id, owner_id) VALUES (1, ?)').bind(t.id).run();
      }
      try { await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind(name, t.id).run(); }
      catch (e) { return json({ error: 'That username is taken.' }, 409); }
      return json({ token: await makeToken(env, { id: t.id, username: name }), username: name });
    }
    if (u.pathname === '/auth/password' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const oldPw = String(b.oldPassword || '').slice(0, 200), pw = String(b.password || '');
      if (pw.length < 8 || pw.length > 200) return json({ error: 'New password must be at least 8 characters.' }, 400);
      const key = 'pwc:' + t.id;
      if (await tooMany(env, key, 5, 6e5)) return json({ error: 'Too many tries. Wait 10 minutes and try again.' }, 429);
      const row = await env.DB.prepare('SELECT id, salt, hash FROM users WHERE id = ?').bind(t.id).first();
      if (!row) return json({ error: 'Account not found.' }, 404);
      if (!(await verifyPw(oldPw, row.salt, row.hash))) { await note(env, key); return json({ error: 'Your current password is wrong.' }, 401); }
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      await env.DB.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').bind(salt, await hashPw(pw, salt), t.id).run();
      return json({ ok: true });
    }

    if (u.pathname === '/account/email/start' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      if (!mailOn(env)) return json({ error: 'Email is not available right now.' }, 503);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const email = String(b.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
      const me = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(t.id).first();
      if (me && me.email) { // changing an existing email: confirm with the current password first
        if (me.email === email) return json({ error: 'That is already your email.' }, 400);
        const pc = await checkPw(env, t.id, b.password);
        if (pc === 'slow') return json({ error: 'Too many wrong passwords. Wait 10 minutes and try again.' }, 429);
        if (pc === 'wrong') return json({ error: 'Your current password is wrong.' }, 401);
      }
      if (await tooMany(env, 'emc:' + t.id, 5, 36e5)) return json({ error: 'Too many tries. Try again in an hour.' }, 429);
      if (await tooMany(env, 'mail:' + email, 3, 36e5)) return json({ error: 'A code was already sent to that email a few times. Try again in an hour.' }, 429);
      if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return json({ error: 'That email is already used by another account.' }, 409);
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
      await env.DB.prepare('INSERT OR REPLACE INTO email_change (user_id, email, code_hash, expires, tries) VALUES (?, ?, ?, ?, 0)').bind(t.id, email, await codeHash(env, email, code), Date.now() + 600000).run();
      await note(env, 'emc:' + t.id); await note(env, 'mail:' + email);
      if (!await sendCode(env, email, code)) return json({ error: 'Could not send the email. Check the address and try again.' }, 502);
      return json({ ok: true });
    }
    if (u.pathname === '/account/email/verify' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const code = String(b.code || '').replace(/\s/g, '');
      if (!/^\d{6}$/.test(code)) return json({ error: 'Enter the 6-digit code.' }, 400);
      const row = await env.DB.prepare('SELECT * FROM email_change WHERE user_id = ?').bind(t.id).first();
      if (!row || row.expires < Date.now()) return json({ error: 'That code expired. Request a new one.' }, 400);
      if (row.tries >= 5) { await env.DB.prepare('DELETE FROM email_change WHERE user_id = ?').bind(t.id).run(); return json({ error: 'Too many wrong tries. Request a new code.' }, 429); }
      if (!same(await codeHash(env, row.email, code), row.code_hash)) { await env.DB.prepare('UPDATE email_change SET tries = tries + 1 WHERE user_id = ?').bind(t.id).run(); return json({ error: 'Wrong code. Check the email and try again.' }, 400); }
      try { await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(row.email, t.id).run(); }
      catch (e) { return json({ error: 'That email was just taken by another account.' }, 409); }
      await env.DB.prepare('DELETE FROM email_change WHERE user_id = ?').bind(t.id).run();
      return json({ ok: true, email: maskEmail(row.email) });
    }
    if (u.pathname === '/account/google' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      const g = await verifyGoogle(env, b.credential);
      if (!g) return json({ error: 'Google sign-in failed. Try again.' }, 401);
      const mine = await env.DB.prepare('SELECT sub FROM google_links WHERE user_id = ?').bind(t.id).first();
      if (mine) { // changing the linked Google account: confirm with the current password first
        if (mine.sub === g.sub) return json({ error: 'That Google account is already linked.' }, 400);
        const pc = await checkPw(env, t.id, b.password);
        if (pc === 'slow') return json({ error: 'Too many wrong passwords. Wait 10 minutes and try again.' }, 429);
        if (pc === 'wrong') return json({ error: 'Your current password is wrong.' }, 401);
      }
      const other = await env.DB.prepare('SELECT user_id FROM google_links WHERE sub = ?').bind(g.sub).first();
      if (other) return json({ error: 'That Google account is already used by another account.' }, 409);
      if (mine) await env.DB.prepare('DELETE FROM google_links WHERE user_id = ?').bind(t.id).run();
      await env.DB.prepare('INSERT INTO google_links (sub, user_id) VALUES (?, ?)').bind(g.sub, t.id).run();
      if (g.email && g.email_verified) { try { await env.DB.prepare('UPDATE users SET email = ? WHERE id = ? AND email IS NULL').bind(String(g.email).toLowerCase(), t.id).run(); } catch (e) {} }
      return json({ ok: true });
    }

    if (u.pathname === '/account/mail' && req.method === 'POST') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
      await env.DB.prepare('UPDATE users SET mail_off = ? WHERE id = ?').bind(b.off ? 1 : 0, t.id).run();
      return json({ ok: true, off: !!b.off });
    }
    if (u.pathname.startsWith('/account/extra')) {
      const t = await readToken(env, req); if (!t) return json({ error: 'Sign in first.' }, 401);
      const P = u.pathname;
      const groupOf = async id => { const r = await env.DB.prepare('SELECT grp FROM acct_group WHERE user_id = ?').bind(id).first(); return r ? r.grp : null; };
      const list = async id => {
        const g = await groupOf(id);
        if (g === null) return [{ username: t.name, color: null, current: true }];
        const rows = await env.DB.prepare('SELECT u.id, u.username, u.color FROM acct_group a JOIN users u ON u.id = a.user_id WHERE a.grp = ? ORDER BY u.id').bind(g).all();
        return rows.results.map(r => ({ username: r.username, color: r.color || null, current: r.id === id, main: r.id === g }));
      };
      if (P === '/account/extra' && req.method === 'GET') return json({ accounts: await list(t.id) });
      if (P === '/account/extra/create' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        if (b.website) return json({ error: 'Bad request.' }, 400);
        const name = String(b.username || '').trim(), pw = String(b.password || '');
        if (!/^[A-Za-z0-9_-]{3,20}$/.test(name)) return json({ error: 'Username must be 3-20 letters, numbers, - or _.' }, 400);
        if (name.toLowerCase() === OWNER.toLowerCase()) return json({ error: 'That username is reserved.' }, 400);
        if (pw.length < 8 || pw.length > 200) return json({ error: 'Password must be at least 8 characters.' }, 400);
        if (await tooMany(env, 'xa:' + ip, 6, 36e5)) return json({ error: 'Too many new accounts from here. Try again later.' }, 429);
        { const bad = await verifyCaptcha(env, b.captcha, ip, 'signup'); if (bad) return json({ error: bad }, 400); }
        const cur = await list(t.id);
        if (cur.length >= 5) return json({ error: 'You can have up to 5 accounts.' }, 400);
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        let id;
        try { id = (await env.DB.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)').bind(name, salt, await hashPw(pw, salt), Date.now()).run()).meta.last_row_id; }
        catch (e) { return json({ error: 'That username is taken.' }, 409); }
        const g = (await groupOf(t.id)) ?? t.id;
        await env.DB.prepare('INSERT OR IGNORE INTO acct_group (user_id, grp) VALUES (?, ?)').bind(g, g).run();
        await env.DB.prepare('INSERT OR IGNORE INTO acct_group (user_id, grp) VALUES (?, ?)').bind(t.id, g).run();
        await env.DB.prepare('INSERT INTO acct_group (user_id, grp) VALUES (?, ?)').bind(id, g).run();
        await note(env, 'xa:' + ip);
        return json({ ok: true, accounts: await list(t.id) });
      }
      if (P === '/account/extra/switch' && req.method === 'POST') {
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        const g = await groupOf(t.id); if (g === null) return json({ error: 'No linked accounts.' }, 404);
        const tgt = await env.DB.prepare('SELECT u.id, u.username FROM users u JOIN acct_group a ON a.user_id = u.id WHERE a.grp = ? AND u.username = ? COLLATE NOCASE').bind(g, String(b.username || '').trim()).first();
        if (!tgt) return json({ error: 'That account is not linked to yours.' }, 404);
        return json({ token: await makeToken(env, tgt), username: tgt.username });
      }
      return json({ error: 'Not found.' }, 404);
    }
    if (u.pathname === '/auth/me' && req.method === 'GET') {
      const t = await readToken(env, req); if (!t) return json({ error: 'Not signed in.' }, 401);
      const rk = await rankOf(env, t), bn = await activeBan(env, t.id);
      const pending = rk === 'owner' ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM ban_requests WHERE status = 'pending'").first()).n : 0;
      const reports = rk ? (await env.DB.prepare('SELECT COUNT(DISTINCT comment_id) AS n FROM reports').first()).n : 0;
      const inbox = rk ? await inboxCounts(env, t.id) : null;
      const own = await getOwn(env);
      const off = await env.DB.prepare('SELECT from_id FROM own_transfer WHERE to_id = ? AND to_cap IS NULL AND expires > ?').bind(t.id, Date.now()).first();
      const colRow = await env.DB.prepare('SELECT color, email, hash, mail_off FROM users WHERE id = ?').bind(t.id).first();
      const gl = await env.DB.prepare('SELECT 1 AS o FROM google_links WHERE user_id = ?').bind(t.id).first();
      return json({ username: t.name, color: (colRow && colRow.color) || null, email: colRow && colRow.email ? maskEmail(colRow.email) : null, google: !!gl, mailOff: !!(colRow && colRow.mail_off), hasPw: !!(colRow && colRow.hash && colRow.hash !== '!'), mailOn: mailOn(env), admin: !!rk, rank: rk, retired: t.id === own.retiredId, offer: off ? await userName(env, off.from_id) : null, pending, reports, inbox: inbox ? inbox.messages + inbox.comments : 0, human: await isHuman(env, t.id), ban: bn ? { until: bn.until, reason: bn.reason || '' } : null });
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
      if (P === '/friends/open' && M === 'POST') { // both robot checks every time the friends list is opened
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        if (await tooMany(env, 'fro:' + t.id, 30, 6e5)) return json({ error: 'Too many tries. Wait a few minutes.' }, 429);
        await note(env, 'fro:' + t.id);
        { const bad = await verifyCaptcha(env, b.captcha, ip, 'friends'); if (bad) return json({ error: bad }, 400); }
        { const bad = await verifyCaptchaV2(env, b.captcha2, ip); if (bad) return json({ error: bad }, 400); }
        return json({ ok: true });
      }
      if (P === '/friends/invite/pref' && M === 'POST') {   // refuse squad invites from people who are not friends
        let b; try { b = await req.json(); } catch (e) { return json({ error: 'Bad request.' }, 400); }
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS invite_prefs (user_id INTEGER PRIMARY KEY, refuse INTEGER NOT NULL DEFAULT 0)').run();
        await env.DB.prepare('INSERT INTO invite_prefs (user_id, refuse) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET refuse = excluded.refuse').bind(t.id, b.refuse ? 1 : 0).run();
        return json({ ok: true, refuse: !!b.refuse });
      }
      if (P === '/friends' && M === 'GET') {
        const f = await env.DB.prepare('SELECT u.username FROM friends x JOIN users u ON u.id = (CASE WHEN x.a_id = ?1 THEN x.b_id ELSE x.a_id END) WHERE x.a_id = ?1 OR x.b_id = ?1 ORDER BY u.username COLLATE NOCASE LIMIT 300').bind(t.id).all();
        const inc = await env.DB.prepare('SELECT u.username, r.created FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? ORDER BY r.created DESC LIMIT 100').bind(t.id).all();
        const out = await env.DB.prepare('SELECT u.username, r.created FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? ORDER BY r.created DESC LIMIT 100').bind(t.id).all();
        await env.DB.prepare('DELETE FROM invites WHERE created < ?').bind(Date.now() - INVITE_MS).run();
        const iv = await env.DB.prepare('SELECT u.username, i.game, i.code, i.created FROM invites i JOIN users u ON u.id = i.from_id WHERE i.to_id = ? ORDER BY i.created DESC LIMIT 20').bind(t.id).all();
        await env.DB.prepare('CREATE TABLE IF NOT EXISTS invite_prefs (user_id INTEGER PRIMARY KEY, refuse INTEGER NOT NULL DEFAULT 0)').run();
        const pf = await env.DB.prepare('SELECT refuse FROM invite_prefs WHERE user_id = ?').bind(t.id).first();
        return json({ refuse: !!(pf && pf.refuse), invites: iv.results.map(r => ({ user: r.username, game: r.game, code: r.code, at: r.created })), friends: f.results.map(r => r.username), incoming: inc.results.map(r => ({ user: r.username, at: r.created })), outgoing: out.results.map(r => ({ user: r.username, at: r.created })) });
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
          if (!['hide-and-seek', 'void-adventure', 'void-brawl', 'void-brawl-universe', 'void-brawl-universe-hd', 'void-brawl-2', 'void-soccer', 'void-ops-arena', 'make-friends'].includes(game)) return json({ error: 'That game has no online rooms.' }, 400);
          if (!/^[A-Z2-9]{4,5}$/.test(code)) return json({ error: 'Bad room code.' }, 400);
          { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
          if (!(await areFriends(t.id, other.id))) {   // squads can invite anyone by username, unless they refuse strangers
            if (game !== 'void-ops-arena') return json({ error: 'You can only invite friends.' }, 400);
            await env.DB.prepare('CREATE TABLE IF NOT EXISTS invite_prefs (user_id INTEGER PRIMARY KEY, refuse INTEGER NOT NULL DEFAULT 0)').run();
            const pf = await env.DB.prepare('SELECT refuse FROM invite_prefs WHERE user_id = ?').bind(other.id).first();
            if (pf && pf.refuse) return json({ error: other.username + ' is not accepting invites from non-friends.' }, 403);
          }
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
