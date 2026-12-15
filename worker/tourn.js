// Void Brawl Tournament: one tournament a day at 18:00 UTC, up to 12 players, random 1v1 knockout rounds.
// State lives in D1 and advances lazily: every request to /tourn/* first moves the tournament forward if it is due.
// Round logic: every round pairs the players still in at random (an odd one out gets a bye). When 2 are left they play the final;
// the loser of the previous round(s) decide 3rd place (the only loser, or a 3rd-place match between two of them).
export const T_HOUR = 18;            // start time, UTC
export const T_CAP = 10;             // seats
export const T_PRIZES = [1000, 150, 50];
const CHECKIN_MS = 15 * 60e3;        // check-in (pick your fighter) opens this long before the start
const LEAD_MS = 15e3;                // pause before each match starts
const FRESH_MS = 25e3;               // a player counts as "here" if they pinged within this long
const MAX_MATCH_MS = 8 * 60e3;
const SHOW_MS = 3 * 3600e3;          // results stay visible for this long
const H = 3600e3, DAY = 24 * H;
export const ROSTER = ['VOID', 'FLAME', 'DARK MORPH', 'MAX', 'DOUBLE BROS', 'THE THIRD', 'LIGHT', 'ICE', 'QUICKSAND', 'VIRUS', 'DOG', 'EGGY', 'EGGY BRO', 'EGGY SIS', 'EGGY MOM', 'EGGY DAD', 'EGGY BABY', 'EGGY FISH', 'EGGY DOG', 'EGGY CAT', 'EGGY GRANDMA', 'EGGY GRANDPA', 'GRANDPA STICK', 'DR. INFINITE', 'SHADOW NINJA', 'DARK DOOM', 'PROFESSOR MAGMA', 'CYBORG'];

const startOf = ts => { const d = new Date(ts); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), T_HOUR); };
const nextStart = now => { const s = startOf(now); return now < s ? s : s + DAY; };
const dayKey = s => new Date(s).toISOString().slice(0, 10);
const rnd = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
const shuffle = arr => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const newCode = () => { const c = 'abcdefghijklmnopqrstuvwxyz0123456789'; let s = ''; for (let i = 0; i < 12; i++) s += c[rnd(c.length)]; return s; };

async function addCoins(env, uid, n) {
  await env.DB.prepare('INSERT INTO vcoins (user_id, coins) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET coins = coins + excluded.coins').bind(uid, n).run();
}

// ---- starting a tournament and its rounds ----
async function makeMatches(env, day, round, kind, pairs, now) {
  for (const [a, b] of pairs) {
    await env.DB.prepare('INSERT INTO tourn_matches (day, round, kind, a_id, b_id, status, start, code, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(day, round, kind, a, b, 'play', now + LEAD_MS, newCode(), now).run();
  }
}
async function startRound(env, day, round, now) {
  const alive = (await env.DB.prepare("SELECT user_id FROM tourn_players WHERE day = ? AND state = 'in'").bind(day).all()).results.map(r => r.user_id);
  const lost = (await env.DB.prepare("SELECT user_id FROM tourn_players WHERE day = ? AND state = 'out' AND lost_round = ?").bind(day, round - 1).all()).results.map(r => r.user_id);
  await env.DB.prepare('UPDATE tourn SET round = ? WHERE day = ?').bind(round, day).run();
  if (alive.length <= 1) {                                       // everyone else left: the last one standing wins
    if (alive[0]) await env.DB.prepare('UPDATE tourn_players SET place = 1 WHERE day = ? AND user_id = ?').bind(day, alive[0]).run();
    for (let i = 0; i < Math.min(2, lost.length); i++) await env.DB.prepare('UPDATE tourn_players SET place = ? WHERE day = ? AND user_id = ?').bind(2 + i, day, lost[i]).run();
    return finish(env, day, now);
  }
  if (alive.length === 2) {
    await makeMatches(env, day, round, 'f', [alive], now);
    if (lost.length === 1) await env.DB.prepare('UPDATE tourn_players SET place = 3 WHERE day = ? AND user_id = ?').bind(day, lost[0]).run();
    else if (lost.length >= 2) await makeMatches(env, day, round, 'tp', [shuffle(lost).slice(0, 2)], now);
    return;
  }
  const order = shuffle(alive), pairs = [];
  for (let i = 0; i + 1 < order.length; i += 2) pairs.push([order[i], order[i + 1]]);
  await makeMatches(env, day, round, 'r', pairs, now);
}
async function startTournament(env, day, now) {
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO tourn (day, status, round, started) VALUES (?, 'init', 0, ?)").bind(day, now).run();
  if (!ins.meta.changes) return;
  const ready = (await env.DB.prepare('SELECT user_id FROM tourn_players WHERE day = ? AND ready = 1').bind(day).all()).results;
  await env.DB.prepare("UPDATE tourn_players SET state = 'out', lost_round = -1 WHERE day = ? AND ready = 0").bind(day).run();
  if (ready.length < 2) {
    await env.DB.prepare("UPDATE tourn_players SET state = 'out' WHERE day = ?").bind(day).run();
    await env.DB.prepare("UPDATE tourn SET status = 'cancelled', ended = ? WHERE day = ?").bind(now, day).run();
    return;
  }
  await env.DB.prepare("UPDATE tourn_players SET state = 'in' WHERE day = ? AND ready = 1").bind(day).run();
  await startRound(env, day, 1, now);
  await env.DB.prepare("UPDATE tourn SET status = 'run' WHERE day = ?").bind(day).run();
}

// ---- match results ----
async function finishMatch(env, m, winner, now) {
  const r = await env.DB.prepare("UPDATE tourn_matches SET status = 'done', winner = ? WHERE id = ? AND status = 'play'").bind(winner, m.id).run();
  if (!r.meta.changes) return;
  const loser = winner === m.a_id ? m.b_id : m.a_id;
  if (m.kind === 'f') {
    await env.DB.prepare("UPDATE tourn_players SET place = 1 WHERE day = ? AND user_id = ?").bind(m.day, winner).run();
    await env.DB.prepare("UPDATE tourn_players SET place = 2, state = 'out', lost_round = ? WHERE day = ? AND user_id = ?").bind(m.round, m.day, loser).run();
  } else if (m.kind === 'tp') {
    await env.DB.prepare("UPDATE tourn_players SET place = 3 WHERE day = ? AND user_id = ?").bind(m.day, winner).run();
  } else {
    await env.DB.prepare("UPDATE tourn_players SET state = 'out', lost_round = ? WHERE day = ? AND user_id = ?").bind(m.round, m.day, loser).run();
  }
}
async function replay(env, m, now) {
  if (m.tries >= 1) { return finishMatch(env, m, rnd(2) ? m.a_id : m.b_id, now); }   // second failed attempt: coin flip
  await env.DB.prepare("UPDATE tourn_matches SET tries = tries + 1, ra = 0, rb = 0, ca = 0, cb = 0, first_rep = 0, code = ?, start = ? WHERE id = ? AND status = 'play'").bind(newCode(), now + LEAD_MS, m.id).run();
}
async function resolve(env, T, now) {
  const ms = (await env.DB.prepare("SELECT * FROM tourn_matches WHERE day = ? AND status = 'play'").bind(T.day).all()).results;
  if (!ms.length) return;
  const seenRows = (await env.DB.prepare('SELECT user_id, seen FROM tourn_players WHERE day = ?').bind(T.day).all()).results;
  const seen = {}; seenRows.forEach(r => { seen[r.user_id] = r.seen || 0; });
  const fresh = id => now - (seen[id] || 0) < FRESH_MS;
  for (const m of ms) {
    if (now < m.start + 20e3) continue;                         // grace while the players connect
    const over = now > m.start + MAX_MATCH_MS;
    const ra = m.ra, rb = m.rb, A = m.a_id, B = m.b_id;
    let w = null;
    if (ra > 0 && rb > 0) {                                      // both reported who won
      if (ra === rb) w = ra; else { await replay(env, m, now); continue; }
    } else if (ra !== 0 && rb !== 0) {                           // reports include a "lost connection" (-1)
      if (ra > 0) w = ra; else if (rb > 0) w = rb; else { await replay(env, m, now); continue; }
    } else if (ra !== 0 || rb !== 0) {                           // only one side reported
      const rep = ra !== 0 ? ra : rb, other = ra !== 0 ? B : A, mine = ra !== 0 ? A : B;
      if (rep === -1) {
        if (!fresh(other)) w = mine;                             // they left; the one who stayed wins
        else if (now - m.first_rep > 45e3 || over) { await replay(env, m, now); continue; }
      } else if (rep === other) w = other;                     // they admitted defeat
      else if (!fresh(other) || over || now - m.first_rep > 90e3) w = rep;   // the other player is gone, or never answered
    } else {                                                     // nobody reported yet
      const f1 = fresh(A), f2 = fresh(B);
      if (now > m.start + 60e3 && !m.ca && !m.cb) {
        if (f1 && f2) { await replay(env, m, now); continue; }
        w = f1 ? A : f2 ? B : (rnd(2) ? A : B);
      } else if (now > m.start + 60e3 && (!!m.ca !== !!m.cb)) w = m.ca ? A : B;   // only one of them ever got in
      else if (!f1 && f2) w = B;
      else if (f1 && !f2) w = A;
      else if (!f1 && !f2) w = rnd(2) ? A : B;
      else if (over) w = rnd(2) ? A : B;
    }
    if (w) await finishMatch(env, m, w, now);
  }
}
async function finish(env, day, now) {                             // pay out 1st / 2nd / 3rd once
  const r = await env.DB.prepare("UPDATE tourn SET status = 'done', ended = ? WHERE day = ? AND status = 'run'").bind(now, day).run();
  if (!r.meta.changes) return;
  const win = (await env.DB.prepare('SELECT user_id, place FROM tourn_players WHERE day = ? AND place BETWEEN 1 AND 3').bind(day).all()).results;
  for (const p of win) { await addCoins(env, p.user_id, T_PRIZES[p.place - 1]); await env.DB.prepare('UPDATE tourn_players SET paid = ? WHERE day = ? AND user_id = ?').bind(T_PRIZES[p.place - 1], day, p.user_id).run(); }
}
async function advance(env, T, now) {
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM tourn_matches WHERE day = ? AND status = 'play'").bind(T.day).first();
  if (left.n > 0) return;
  const last = await env.DB.prepare('SELECT COUNT(*) AS n FROM tourn_matches WHERE day = ? AND round = ? AND kind = ?').bind(T.day, T.round, 'f').first();
  if (last.n > 0) return finish(env, T.day, now);                  // the final is over
  const g = await env.DB.prepare("UPDATE tourn SET round = round + 1 WHERE day = ? AND round = ? AND status = 'run'").bind(T.day, T.round).run();
  if (!g.meta.changes) return;
  await startRound(env, T.day, T.round + 1, now);
}
async function tick(env, day, start, now) {
  let T = await env.DB.prepare('SELECT * FROM tourn WHERE day = ?').bind(day).first();
  if (!T && now >= start) { await startTournament(env, day, now); T = await env.DB.prepare('SELECT * FROM tourn WHERE day = ?').bind(day).first(); }
  if (T && T.status === 'run') {
    for (let i = 0; i < 4; i++) {                                // a round can finish and the next resolve at once (e.g. everyone gone)
      await resolve(env, T, now);
      T = await env.DB.prepare('SELECT * FROM tourn WHERE day = ?').bind(day).first();
      if (T.status !== 'run') break;
      await advance(env, T, now);
      T = await env.DB.prepare('SELECT * FROM tourn WHERE day = ?').bind(day).first();
      if (T.status !== 'run') break;
    }
  }
  return T;
}

// ---- save check: is this fighter mastered on the player's account? ----
async function hasMastery(env, uid, name) {
  const r = await env.DB.prepare('SELECT data FROM saves WHERE user_id = ?').bind(uid).first();
  if (!r) return false;
  try { const d = JSON.parse(r.data), m = JSON.parse(d.vb_mast2 || '{}'); return !!(m.done && m.done[name]); } catch (e) { return false; }
}

export async function tournRoute(env, req, u, ip, t, h) {
  const { json, rankOf, activeBan, verifyCaptcha, verifyCaptchaV2, tooMany, note } = h;
  const P = u.pathname, M = req.method, now = (env.TOURN_TEST === '1' && Number(req.headers.get('X-Test-Now'))) || Date.now();   // X-Test-Now only works when the local test variable is set
  const curStart = startOf(now), curDay = dayKey(curStart), nStart = nextStart(now), nDay = dayKey(nStart);
  const body = async () => { try { return await req.json(); } catch (e) { return {}; } };

  // keep today's tournament moving, and note who is here
  let T = null;
  if (now >= curStart && now < curStart + SHOW_MS) {
    if (t) await env.DB.prepare('UPDATE tourn_players SET seen = ? WHERE day = ? AND user_id = ?').bind(now, curDay, t.id).run();
    T = await tick(env, curDay, curStart, now);
  }

  if (P === '/tourn/status' && M === 'GET') {
    const out = { now, hour: T_HOUR, cap: T_CAP, prizes: T_PRIZES, roster: ROSTER.length };
    const names = (await env.DB.prepare('SELECT username FROM tourn_players WHERE day = ? ORDER BY signed').bind(nDay).all()).results.map(r => r.username);
    out.next = { day: nDay, start: nStart, checkinFrom: nStart - CHECKIN_MS, signed: names.length, players: names, full: names.length >= T_CAP, you: null };
    if (t) {
      const me = await env.DB.prepare('SELECT ready, char, mast FROM tourn_players WHERE day = ? AND user_id = ?').bind(nDay, t.id).first();
      if (me) out.next.you = { signed: true, ready: !!me.ready, char: me.char, mast: !!me.mast };
    }
    if (T) {
      const pl = (await env.DB.prepare('SELECT user_id, username, state, place, char, mast, ready FROM tourn_players WHERE day = ? ORDER BY signed').bind(curDay).all()).results;
      const nm = {}; pl.forEach(p => { nm[p.user_id] = p.username; });
      const ms = (await env.DB.prepare('SELECT * FROM tourn_matches WHERE day = ? ORDER BY id').bind(curDay).all()).results;
      const cur = { day: curDay, start: curStart, status: T.status, round: T.round, players: pl.map(p => ({ name: p.username, state: p.state, place: p.place || 0, char: p.char, mast: !!p.mast, ready: !!p.ready })),
        matches: ms.map(m => ({ id: m.id, round: m.round, kind: m.kind, a: nm[m.a_id], b: nm[m.b_id], winner: m.winner ? nm[m.winner] : null, status: m.status })), you: null };
      if (t) {
        const me = pl.find(p => p.user_id === t.id);
        if (me) {
          const you = { state: me.state, place: me.place || 0, match: null, paid: 0 };
          const pr = await env.DB.prepare('SELECT paid FROM tourn_players WHERE day = ? AND user_id = ?').bind(curDay, t.id).first(); you.paid = pr ? pr.paid : 0;
          const mm = ms.find(m => m.status === 'play' && (m.a_id === t.id || m.b_id === t.id));
          if (mm) {
            const oid = mm.a_id === t.id ? mm.b_id : mm.a_id, op = pl.find(p => p.user_id === oid);
            you.match = { id: mm.id, kind: mm.kind, round: mm.round, start: mm.start, tries: mm.tries, code: mm.code, role: mm.a_id === t.id ? 'host' : 'guest',
              opp: { name: op.username, char: op.char, mast: !!op.mast }, you: { char: me.char, mast: !!me.mast } };
          }
          cur.you = you;
        }
      }
      out.cur = cur;
    }
    return json(out);
  }

  if (!t) return json({ error: 'Sign in to hpdvoid.com first.' }, 401);
  { const bn = await activeBan(env, t.id); if (bn) return json({ error: 'You are banned.', banned: true }, 403); }
  const user = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(t.id).first();
  if (!user) return json({ error: 'Account not found.' }, 404);

  if (P === '/tourn/signup' && M === 'POST') {
    const b = await body();
    if (await tooMany(env, 'tsu:' + t.id, 20, 6e5)) return json({ error: 'Too many tries. Wait a few minutes.' }, 429);
    await note(env, 'tsu:' + t.id);
    { const bad = await verifyCaptcha(env, b.captcha, ip, 'tournament'); if (bad) return json({ error: bad }, 400); }
    { const bad = await verifyCaptchaV2(env, b.captcha2, ip); if (bad) return json({ error: bad }, 400); }
    if (await env.DB.prepare('SELECT 1 FROM tourn_players WHERE day = ? AND user_id = ?').bind(nDay, t.id).first()) return json({ ok: true, already: true, start: nStart });
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM tourn_players WHERE day = ?').bind(nDay).first()).n;
    if (n >= T_CAP) return json({ error: 'This tournament is full (' + T_CAP + '/' + T_CAP + '). Try tomorrow\'s.' }, 409);
    const r = await env.DB.prepare("INSERT OR IGNORE INTO tourn_players (day, user_id, username, signed, state) SELECT ?1, ?2, ?3, ?4, 'reg' WHERE (SELECT COUNT(*) FROM tourn_players WHERE day = ?1) < ?5").bind(nDay, t.id, user.username, now, T_CAP).run();
    if (!r.meta.changes) return json({ error: 'This tournament is full (' + T_CAP + '/' + T_CAP + '). Try tomorrow\'s.' }, 409);
    return json({ ok: true, start: nStart, day: nDay });
  }

  if (P === '/tourn/leave' && M === 'POST') {   // cancel your seat before the tournament starts
    await env.DB.prepare('DELETE FROM tourn_players WHERE day = ? AND user_id = ?').bind(nDay, t.id).run();
    return json({ ok: true });
  }

  if (P === '/tourn/checkin' && M === 'POST') {  // pick your fighter during the check-in window
    const b = await body();
    if (now < nStart - CHECKIN_MS || now >= nStart) return json({ error: 'Check-in is open from ' + (CHECKIN_MS / 60e3) + ' minutes before the start until the start.' }, 409);
    const me = await env.DB.prepare('SELECT 1 FROM tourn_players WHERE day = ? AND user_id = ?').bind(nDay, t.id).first();
    if (!me) return json({ error: 'You did not sign up for this tournament.' }, 403);
    const name = String(b.char || ''), idx = ROSTER.indexOf(name);
    if (idx < 0) return json({ error: 'Unknown fighter.' }, 400);
    const mast = b.mast ? 1 : 0;
    if (mast && (await rankOf(env, t)) !== 'owner' && !(await hasMastery(env, t.id, name))) return json({ error: 'You have not mastered ' + name + ' on your account yet. Open Void Brawl 2, finish its mastery, then come back.' }, 403);
    await env.DB.prepare('UPDATE tourn_players SET char = ?, mast = ?, ready = 1 WHERE day = ? AND user_id = ?').bind(name, mast, nDay, t.id).run();
    return json({ ok: true, char: name, mast: !!mast });
  }

  // match calls: the match must be one of yours and still running
  const mine = async id => {
    const m = await env.DB.prepare("SELECT * FROM tourn_matches WHERE id = ? AND status = 'play' AND (a_id = ? OR b_id = ?)").bind(Number(id) || 0, t.id, t.id).first();
    return m;
  };
  if (P === '/tourn/connected' && M === 'POST') {
    const b = await body(), m = await mine(b.match); if (!m) return json({ ok: true, over: true });
    await env.DB.prepare(m.a_id === t.id ? 'UPDATE tourn_matches SET ca = 1 WHERE id = ?' : 'UPDATE tourn_matches SET cb = 1 WHERE id = ?').bind(m.id).run();
    return json({ ok: true });
  }
  if (P === '/tourn/report' && M === 'POST') {   // result: 'me' (I won), 'opp' (I lost / I leave), 'dc' (the connection broke)
    const b = await body(), m = await mine(b.match); if (!m) return json({ ok: true, over: true });
    const meA = m.a_id === t.id, opp = meA ? m.b_id : m.a_id;
    const v = b.winner === 'me' ? t.id : b.winner === 'opp' ? opp : b.winner === 'dc' ? -1 : 0;
    if (!v) return json({ error: 'Bad report.' }, 400);
    await env.DB.prepare('UPDATE tourn_matches SET ' + (meA ? 'ra' : 'rb') + ' = ?, first_rep = CASE WHEN first_rep = 0 THEN ? ELSE first_rep END WHERE id = ? AND status = \'play\'').bind(v, now, m.id).run();
    await tick(env, curDay, curStart, now);
    return json({ ok: true });
  }
  if (P === '/tourn/withdraw' && M === 'POST') { // leave the running tournament: you are disqualified
    const me = await env.DB.prepare("SELECT state FROM tourn_players WHERE day = ? AND user_id = ?").bind(curDay, t.id).first();
    if (!me || me.state !== 'in') return json({ ok: true });
    const ms = (await env.DB.prepare("SELECT * FROM tourn_matches WHERE day = ? AND status = 'play' AND (a_id = ? OR b_id = ?)").bind(curDay, t.id, t.id).all()).results;
    for (const m of ms) { const meA = m.a_id === t.id; await env.DB.prepare('UPDATE tourn_matches SET ' + (meA ? 'ra' : 'rb') + ' = ?, first_rep = ? WHERE id = ?').bind(meA ? m.b_id : m.a_id, now, m.id).run(); }
    if (!ms.length) await env.DB.prepare("UPDATE tourn_players SET state = 'out', lost_round = (SELECT round FROM tourn WHERE day = ?1) WHERE day = ?1 AND user_id = ?2").bind(curDay, t.id).run();
    await tick(env, curDay, curStart, now);
    return json({ ok: true });
  }
  return json({ error: 'Not found.' }, 404);
}
