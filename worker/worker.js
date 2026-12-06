// Online voting for hpdvoid.com. Cloudflare Worker + D1, served at api.hpdvoid.com
const SITE = 'https://hpdvoid.com';
const cors = { 'Access-Control-Allow-Origin': SITE, 'Vary': 'Origin' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
async function who(req, env) {
  const raw = (req.headers.get('CF-Connecting-IP') || '') + '|' + (req.headers.get('User-Agent') || '') + '|' + (env.SALT || 'hpdvoid');
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'content-type' } });
    if (u.pathname === '/votes' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT game, COUNT(*) AS n FROM votes GROUP BY game').all();
      const me = await who(req, env);
      const mine = await env.DB.prepare('SELECT game FROM votes WHERE voter = ?').bind(me).all();
      const counts = {}; for (const r of results) counts[r.game] = r.n;
      return json({ counts, mine: mine.results.map(r => r.game) });
    }
    if (u.pathname === '/vote' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad request' }, 400); }
      if (b.website) return json({ ok: true });                       // honeypot: bots fill this in
      const game = String(b.game || '');
      if (!/^[a-z0-9-]{1,50}$/.test(game)) return json({ error: 'bad game' }, 400);
      const me = await who(req, env), now = Date.now();
      const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM votes WHERE voter = ? AND ts > ?').bind(me, now - 60000).first();
      if (recent.n >= 10) return json({ error: 'slow down' }, 429);
      await env.DB.prepare('INSERT OR IGNORE INTO votes (game, voter, ts) VALUES (?, ?, ?)').bind(game, me, now).run();
      const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM votes WHERE game = ?').bind(game).first();
      return json({ ok: true, count: c.n });
    }
    return new Response('Not found', { status: 404 });
  }
};
