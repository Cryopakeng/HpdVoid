/* Void Ops Arena online: one Durable Object per room. tdm1-4, ffa1-4, gg1-4, sur1-4 (and legacy sv1-4) are public servers (10 players), "sq-CODE" are squads (4 players).
   It is a relay: it hands out ids and team numbers, tells everyone who is here, and forwards each player's snapshots and events.
   The Worker has already proven who the player is (hub login token) before the socket reaches this class. */
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);

export class OpsRoom {
  constructor(state, env) { this.env = env; this.peers = new Map(); this.seq = 0; this.groups = new Map(); this.flagAt = new Map(); }
  async fetch(req) {
    const u = new URL(req.url), name = u.searchParams.get('room') || '';
    const cap = name.startsWith('sq-') ? 4 : 10;
    if (req.headers.get('Upgrade') !== 'websocket') return new Response(JSON.stringify({ n: this.peers.size, cap }), { headers: { 'content-type': 'application/json' } });
    const uname = str(u.searchParams.get('u'), 14), uid = str(u.searchParams.get('i'), 20);
    for (const [pid, q] of this.peers) if (q.uid === uid) { try { q.ws.send(JSON.stringify({ t: 'kick', msg: 'Joined from another tab' })); q.ws.close(); } catch (e) {} this.drop(pid); }
    if (this.peers.size >= cap) return new Response('Room is full', { status: 409 });
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    server.accept();
    const id = 'p' + (++this.seq);
    const g = str(u.searchParams.get('g'), 8) || id;
    let grp = this.groups.get(g);
    if (!grp) {
      const mode = name.replace(/[0-9]+$/, '');
      let t = 0;
      if (mode === 'tdm') { const c = [0, 0]; for (const p of this.peers.values()) if (p.team < 2) c[p.team]++; t = c[1] < c[0] ? 1 : 0; }
      else if (mode === 'sur') t = 0;
      else { const used = new Set([...this.groups.values()].map(x => x.team)); while (used.has(t)) t++; }
      grp = { team: t, n: 0 }; this.groups.set(g, grp);
    }
    grp.n++;
    const peer = { ws: server, uid, name: uname, g, team: grp.team, order: this.seq, info: null, count: 0, win: Date.now(), watch: u.searchParams.get('w') === '1', trk: [], last: null, ev: [] };
    this.peers.set(id, peer);
    server.send(JSON.stringify({ t: 'hi', id, team: peer.team }));
    server.addEventListener('message', ev => {
      if (typeof ev.data !== 'string' || ev.data.length > 6000) return;
      const now = Date.now();
      if (now - peer.win > 1000) { peer.win = now; peer.count = 0; }
      if (++peer.count > 70) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'i' && m.d && typeof m.d === 'object' && JSON.stringify(m.d).length < 1500) { peer.info = m.d; this.list(); return; }
      if (m.t === 's' || m.t === 'e') {
        try { this.watcher(id, peer, m, now); } catch (e) {}
        const out = JSON.stringify({ t: m.t, from: id, d: m.d });
        if (m.to) { const q = this.peers.get(String(m.to)); if (q) try { q.ws.send(out); } catch (e) {} }
        else for (const [pid, q] of this.peers) if (pid !== id) try { q.ws.send(out); } catch (e) {}
      }
    });
    const bye = () => this.drop(id);
    server.addEventListener('close', bye); server.addEventListener('error', bye);
    this.list();
    return new Response(null, { status: 101, webSocket: client });
  }
  /* The invisible watcher. While anyone in the room is on the watch list, the room keeps the last 30 seconds of every player's position
     (4 samples a second). It never touches the game. If a watched player's snapshots show a teleport or an impossible height, it saves an alert
     with that 30 second replay for the admins. */
  anyWatched() { for (const p of this.peers.values()) if (p.watch) return true; return false; }
  watcher(id, peer, m, now) {
    if (!this.anyWatched()) return;
    const d = m.d;
    if (m.t === 'e') { if (peer.watch && d && typeof d.k === 'string') { peer.ev.push([now, d.k.slice(0, 6)]); if (peer.ev.length > 60) peer.ev.shift(); } return; }
    if (!d || typeof d.x !== 'number' || typeof d.y !== 'number') return;
    const z = typeof d.z === 'number' ? d.z : 0, dead = d.d ? 1 : 0;
    const l = peer.last;
    if (peer.watch && l && !dead && !l.dead && now - l.t < 1500) {
      const dist = Math.hypot(d.x - l.x, d.y - l.y), dt = Math.max(0.016, (now - l.t) / 1000);
      if (dist > 400 && dist / dt > 1800) this.flag(peer, 'teleport', 'Moved ' + Math.round(dist) + ' units in ' + Math.round(dt * 1000) + ' ms (' + Math.round(dist / dt) + ' units/s)', now);
      else if (z > 60) this.flag(peer, 'fly', 'Height ' + z.toFixed(1) + ' (the limit is about 45)', now);
    }
    peer.last = { x: d.x, y: d.y, t: now, dead };
    const lt = peer.trk.length ? peer.trk[peer.trk.length - 1][0] : 0;
    if (now - lt >= 250) { peer.trk.push([now, Math.round(d.x), Math.round(d.y), Math.round(z * 10) / 10, Math.round((d.a || 0) * 100) / 100, dead]); if (peer.trk.length > 130) peer.trk.shift(); }
  }
  flag(peer, kind, detail, now) {
    const key = peer.uid + kind;
    if (now - (this.flagAt.get(key) || 0) < 60000) return;
    this.flagAt.set(key, now);
    const rel = a => Math.round((a - now) / 100) / 10;
    const players = [];
    for (const [pid, q] of this.peers) players.push({ n: q.name, w: q.watch ? 1 : 0, tm: q.team, p: q.trk.filter(r => now - r[0] <= 30000).map(r => [rel(r[0]), r[1], r[2], r[3], r[4], r[5]]) });
    const replay = { room: '', at: 0, players, ev: peer.ev.filter(e => now - e[0] <= 30000).map(e => [rel(e[0]), e[1]]), who: peer.name };
    const env = this.env;
    if (!env || !env.DB) return;
    env.DB.prepare('INSERT INTO cheat_flags (user_id, username, game, src, kind, detail, replay, created, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)').bind(Number(peer.uid) || 0, peer.name, 'void-ops-arena', 'online', kind, detail.slice(0, 200), JSON.stringify(replay).slice(0, 60000), now).run().catch(() => {});
  }
  drop(id) {
    const p = this.peers.get(id); if (!p) return;
    this.peers.delete(id);
    const grp = this.groups.get(p.g); if (grp && --grp.n <= 0) this.groups.delete(p.g);
    this.list();
  }
  list() {
    let lead = null, lo = 1e18; for (const [id, p] of this.peers) if (p.order < lo) { lo = p.order; lead = id; }
    const msg = JSON.stringify({ t: 'peers', lead, peers: [...this.peers].map(([id, p]) => ({ id, name: p.name, team: p.team, g: p.g, info: p.info })) });
    for (const p of this.peers.values()) try { p.ws.send(msg); } catch (e) {}
  }
}
