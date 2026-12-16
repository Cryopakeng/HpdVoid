/* Void Ops Arena online: one Durable Object per room. tdm1-4, ffa1-4, gg1-4, sur1-4 (and legacy sv1-4) are public servers (10 players), "sq-CODE" are squads (4 players).
   It is a relay: it hands out ids and team numbers, tells everyone who is here, and forwards each player's snapshots and events.
   The Worker has already proven who the player is (hub login token) before the socket reaches this class. */
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);

export class OpsRoom {
  constructor() { this.peers = new Map(); this.seq = 0; this.groups = new Map(); }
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
    const peer = { ws: server, uid, name: uname, g, team: grp.team, order: this.seq, info: null, count: 0, win: Date.now() };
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
