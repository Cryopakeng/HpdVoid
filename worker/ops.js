/* Void Ops Arena online: one Durable Object per room. srv1-8 are public servers (10 players) with no fixed game mode: the first player picks the mode and map, or everyone votes (old tdm/ffa/gg/sur rooms still work as fixed servers), "sq-CODE" are squads (4 players).
   It is a relay: it hands out ids and team numbers, tells everyone who is here, and forwards each player's snapshots and events.
   The Worker has already proven who the player is (hub login token) before the socket reaches this class. */
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);

export class OpsRoom {
  constructor(state, env) { this.env = env; this.peers = new Map(); this.seq = 0; this.groups = new Map(); this.flagAt = new Map(); this.cfg = null; this.room = ''; }
  async fetch(req) {
    const u = new URL(req.url), name = u.searchParams.get('room') || '';
    this.room = name;
    const cap = name.startsWith('sq-') ? 4 : name.startsWith('mfp') ? 30 : name.startsWith('mf-') ? 40 : 10;   // Make Friends: public rooms mfp1-20 (30 players each), private rooms mf-CODE (40)
    if (req.headers.get('Upgrade') !== 'websocket') return new Response(JSON.stringify({ n: this.peers.size, cap, mode: this.cfg ? this.cfg.mode : null, map: this.cfg ? this.cfg.map : null }), { headers: { 'content-type': 'application/json' } });
    const uname = str(u.searchParams.get('u'), 14), uid = str(u.searchParams.get('i'), 20);
    for (const [pid, q] of this.peers) if (q.uid === uid) { try { q.ws.send(JSON.stringify({ t: 'kick', msg: 'Joined from another tab' })); q.ws.close(); } catch (e) {} this.drop(pid); }
    if (this.peers.size >= cap) return new Response('Room is full', { status: 409 });
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    server.accept();
    const id = 'p' + (++this.seq);
    const g = str(u.searchParams.get('g'), 8) || id;
    let grp = this.groups.get(g);
    if (!grp) {
      const mode = (this.dyn() || name.startsWith('sx-')) ? (this.cfg ? this.cfg.mode : '') : name.replace(/[0-9]+$/, '');
      let t = 0;
      if (mode === 'tdm') { const c = [0, 0]; for (const p of this.peers.values()) if (p.team < 2) c[p.team]++; t = c[1] < c[0] ? 1 : 0; }
      else if (mode === 'sur' || mode === 'sv') t = 0;
      else if (mode === 'tbr') { const c = new Map(); for (const p of this.peers.values()) c.set(p.team, (c.get(p.team) || 0) + 1); while ((c.get(t) || 0) >= 2) t++; }
      else if (mode === '') t = 0;
      else { const used = new Set([...this.groups.values()].map(x => x.team)); while (used.has(t)) t++; }
      grp = { team: t, n: 0 }; this.groups.set(g, grp);
    }
    grp.n++;
    const peer = { ws: server, uid, name: uname, g, team: grp.team, order: this.seq, info: null, count: 0, win: Date.now(), watch: u.searchParams.get('w') === '1', trk: [], last: null, ev: [] };
    this.peers.set(id, peer);
    server.send(JSON.stringify({ t: 'hi', id, team: peer.team, cfg: this.cfg, now: Date.now() }));
    server.addEventListener('message', ev => {
      if (typeof ev.data !== 'string' || ev.data.length > 6000) return;
      const now = Date.now();
      if (now - peer.win > 1000) { peer.win = now; peer.count = 0; }
      if (++peer.count > 70) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'cfg' && this.dyn()) {   // the room leader picks (or the vote decides) the game mode and the map
        const d = m.d || {}, lead = this.lead();
        if (lead === id && ['tdm', 'ffa', 'gg', 'sv', 'br', 'tbr'].includes(d.mode) && Number.isInteger(d.map) && d.map >= 0 && d.map < 64) {
          const fresh = !this.cfg || this.cfg.mode !== d.mode || d.mode === 'tbr';
          this.cfg = { mode: d.mode, map: d.map };
          if (d.mode === 'br' || d.mode === 'tbr') { this.cfg.seed = 1 + Math.floor(Math.random() * 2000000000); this.cfg.t0 = Date.now() + 12000; }   // battle royale: everyone derives the helicopter, storm and chests from this seed and start time
          if (fresh) this.retea();
          const out = JSON.stringify({ t: 'cfg', cfg: this.cfg, now: Date.now() });
          this.list();
          for (const q of this.peers.values()) try { q.ws.send(out); } catch (e) {}
        }
        return;
      }
      if (m.t === 'i' && m.d && typeof m.d === 'object' && JSON.stringify(m.d).length < 1500) {
        peer.info = m.d;
        const x = m.d.sxm;   // secret room: the picked player brings the game mode and map they were playing
        if (name.startsWith('sx-') && !this.cfg && x && ['tdm', 'ffa', 'gg', 'sv', 'br', 'tbr'].includes(x.mode)) {
          this.cfg = { mode: x.mode, map: Number.isInteger(x.map) && x.map >= 0 && x.map < 64 ? x.map : 0 };
          if (x.mode === 'br' || x.mode === 'tbr') { this.cfg.seed = 1 + Math.floor(Math.random() * 2000000000); this.cfg.t0 = Date.now() + 12000; }
          this.retea();
          const out = JSON.stringify({ t: 'cfg', cfg: this.cfg, now: Date.now() });
          this.list();
          for (const q of this.peers.values()) try { q.ws.send(out); } catch (e) {}
          return;
        }
        this.list(); return;
      }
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
  dyn() { return /^srv[0-9]+$/.test(this.room); }
  lead() { let lead = null, lo = 1e18; for (const [id, p] of this.peers) if (p.order < lo) { lo = p.order; lead = id; } return lead; }
  /* A new game mode was chosen: deal everyone into teams again. */
  retea() {
    const mode = this.cfg && this.cfg.mode, c = [0, 0]; let i = 0;   // for tbr: c[0] = members in the open team, c[1] = its number
    for (const grp of this.groups.values()) {
      if (mode === 'tdm') { const t = c[1] < c[0] ? 1 : 0; grp.team = t; c[t] += grp.n; }
      else if (mode === 'sv') grp.team = 0;
      else if (mode === 'tbr') { if (c[0] > 0 && c[0] + grp.n > 2) { c[1]++; c[0] = 0; } grp.team = c[1]; c[0] += grp.n; if (c[0] >= 2) { c[1]++; c[0] = 0; } }
      else grp.team = i++;
    }
    for (const p of this.peers.values()) { const g = this.groups.get(p.g); if (g) p.team = g.team; }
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
    if (this.peers.size === 0) this.cfg = null;   // an empty server forgets its game mode and map
    this.list();
  }
  list() {
    let lead = null, lo = 1e18; for (const [id, p] of this.peers) if (p.order < lo) { lo = p.order; lead = id; }
    const msg = JSON.stringify({ t: 'peers', lead, peers: [...this.peers].map(([id, p]) => ({ id, name: p.name, team: p.team, g: p.g, info: p.info })) });
    for (const p of this.peers.values()) try { p.ws.send(msg); } catch (e) {}
  }
}
