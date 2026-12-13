/* Jujutsu RPG online world: one Durable Object holds every connected player.
   Speaks the same websocket protocol the game's own Node server used (hello/welcome, zones, pos, pvp, duels, allies...). */
const NAME_RE = /^[A-Za-z0-9_]{3,14}$/;
const MAX_PLAYERS = 60;
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
const col = v => (/^#[0-9a-f]{3,8}$/i.test(String(v)) ? String(v) : '#ffffff');

export class JJKWorld {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.players = new Map(); // id -> {id,ws,name,key,zone,x,y,f,l,a,h,inv:Set,duel}
    this.nextId = 1;
  }
  async fetch(req) {
    // internal: the Worker calls this after proving the hub account owns the name; keeps the saved character, replaces its login key
    if (req.method === 'POST' && new URL(req.url).pathname === '/rebind') {
      let b; try { b = await req.json(); } catch (e) { return new Response('bad', { status: 400 }); }
      const key = str(b.name, 14).toLowerCase(), token = str(b.token, 80);
      if (!NAME_RE.test(key) || token.length < 8) return new Response('bad', { status: 400 });
      const old = this.all().find(p => p.key === key);
      if (old) { try { old.ws.send(JSON.stringify({ t: 'error', msg: 'Signed in from another tab or device' })); } catch (e) {} this.drop(old); try { old.ws.close(); } catch (e) {} }
      const a = await this.acct(key);
      if (a) { a.token = token; await this.state.storage.put('a:' + key, a); }
      return new Response('ok');
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Jujutsu RPG server. Connect with a websocket.', { status: 426 });
    const pair = new WebSocketPair(); const [client, server] = Object.values(pair);
    server.accept();
    let me = null;
    server.addEventListener('message', async ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m.t !== 'string') return;
      try {
        if (!me) { if (m.t === 'hello') me = await this.hello(server, m); return; }
        this.handle(me, m);
      } catch (e) {}
    });
    const bye = () => { if (me) { this.drop(me); me = null; } };
    server.addEventListener('close', bye); server.addEventListener('error', bye);
    return new Response(null, { status: 101, webSocket: client });
  }
  send(p, o) { try { p.ws.send(JSON.stringify(o)); } catch (e) {} }
  inZone(z, except) { return [...this.players.values()].filter(p => p.zone === z && p !== except); }
  all() { return [...this.players.values()]; }
  byId(id) { return this.players.get(String(id)); }
  async acct(key) { return (await this.state.storage.get('a:' + key)) || null; }
  async putAcct(p) { await this.state.storage.put('a:' + p.key, { name: p.name, token: p.token, save: p.save || null, allies: [...p.allies] }); }

  async hello(ws, m) {
    const fail = msg => { try { ws.send(JSON.stringify({ t: 'error', msg })); ws.close(); } catch (e) {} return null; };
    const name = str(m.name, 14), token = str(m.token, 80);
    if (!NAME_RE.test(name) || token.length < 8) return fail('Invalid username or password');
    const key = name.toLowerCase();
    if (['admin', 'system', 'world', 'instructor', 'shopkeeper', 'moderator', 'mod', 'gm', 'sorcerer'].includes(key)) return fail('That username is taken');
    const old = this.all().find(p => p.key === key);
    if (old) {   // same login again (stale tab / dropped connection): replace the old session instead of locking the player out
      if (old.token !== token) return fail('That sorcerer is already online');
      try { old.ws.send(JSON.stringify({ t: 'error', msg: 'Signed in from another tab or device' })); } catch (e) {}
      this.drop(old); try { old.ws.close(); } catch (e) {}
    }
    if (this.players.size >= MAX_PLAYERS) return fail('The server is full, try again soon');
    let a = await this.acct(key);
    if (a && a.token !== token) return fail('That username is taken (wrong password)');
    const id = 'p' + this.nextId++;
    const p = { id, ws, name: a ? a.name : name, key, token, save: a ? a.save : null, allies: new Set(a ? a.allies : []), zone: null, x: -999, y: -999, f: 0, l: 1, a: null, h: 1, inv: new Set(), duel: null, lastDmg: 0 };
    this.players.set(id, p);
    if (!a) await this.putAcct(p);
    this.send(p, { t: 'welcome', id, name: p.name, online: this.players.size, save: p.save, allies: [...p.allies] });
    this.sendAll({ t: 'online', n: this.players.size });
    return p;
  }
  sendAll(o, except) { for (const p of this.players.values()) if (p !== except) this.send(p, o); }
  sendZone(z, o, except) { for (const p of this.inZone(z, except)) this.send(p, o); }

  electHost(z) {
    const list = this.inZone(z); if (!list.length) return;
    const cur = list.find(p => p.isHost);
    let h = cur || list[0]; for (const p of list) p.isHost = p === h;
    for (const p of list) this.send(p, { t: 'host', zone: z, host: h.id });
  }
  leaveZone(p) {
    const z = p.zone; if (!z) return; p.zone = null; const was = p.isHost; p.isHost = false;
    this.sendZone(z, { t: 'leave', id: p.id });
    if (was || true) this.electHost(z);
  }
  drop(p) {
    this.leaveZone(p);
    if (p.duel) this.endDuel(p, 'forfeit');
    this.players.delete(p.id);
    this.sendAll({ t: 'online', n: this.players.size });
  }
  endDuel(p, why) {
    const o = p.duel && this.byId(p.duel); p.duel = null;
    if (o) { o.duel = null; this.send(o, { t: 'duel', on: false, why }); }
    this.send(p, { t: 'duel', on: false, why });
  }
  row(p, me) { return { id: p.id, name: p.name, lvl: p.l, zone: p.zone || 'hub', ally: me.allies.has(p.key), inv: me.inv.has(p.id), invIn: p.inv.has(me.id) }; }

  handle(p, m) {
    const z = p.zone;
    switch (m.t) {
      case 'zone': {
        const nz = str(m.zone, 40); if (!nz) return;
        if (nz.startsWith('afk_') && nz !== 'afk_' + p.id) return;
        this.leaveZone(p); p.zone = nz; p.x = p.y = -999;
        this.send(p, { t: 'roster', players: this.inZone(nz, p).filter(q => q.x > -900).map(q => ({ id: q.id, name: q.name, x: q.x, y: q.y, l: q.l })) });
        this.sendZone(nz, { t: 'join', p: { id: p.id, name: p.name } }, p);
        p.isHost = false; const cur = this.inZone(nz, p).find(q => q.isHost);
        if (!cur) p.isHost = true;
        this.electHost(nz); break;
      }
      case 'pos': {
        p.x = num(m.x); p.y = num(m.y); p.f = num(m.f); p.l = Math.max(1, num(m.l, 1) | 0); p.a = m.a == null ? null : str(m.a, 20); p.h = num(m.h, 1);
        if (z) this.sendZone(z, { t: 'pos', id: p.id, name: p.name, x: p.x, y: p.y, f: p.f, l: p.l, a: p.a, h: p.h }, p); break;
      }
      case 'bolt': if (z) this.sendZone(z, { t: 'bolt', id: p.id, x: num(m.x), y: num(m.y), a: num(m.a), look: m.look ? 1 : 0, w: m.w ? { n: str(m.w.n, 30), r: num(m.w.r) | 0 } : null }, p); break;
      case 'cast': if (z) this.sendZone(z, { t: 'cast', n: str(m.n, 30), col: col(m.col), x: num(m.x), y: num(m.y), ax: num(m.ax), ay: num(m.ay) }, p); break;
      case 'chat': { const msg = str(m.msg, 200).trim(); if (msg) this.sendAll({ t: 'chat', name: p.name, msg }); break; }
      case 'sys': { const msg = str(m.msg, 160); if (msg) this.sendAll({ t: 'sys', msg, col: col(m.col) }, p); break; }
      case 'save': if (m.data && typeof m.data === 'object') { const s = JSON.stringify(m.data); if (s.length < 200000) { p.save = m.data; p.save.ts = Date.now(); this.putAcct(p); } } break;
      case 'players': this.send(p, { t: 'players', list: this.all().filter(q => q !== p).map(q => this.row(q, p)) }); break;
      // zone host: enemy sync
      case 'snap': if (z && p.isHost && Array.isArray(m.e)) this.sendZone(z, { t: 'snap', z, e: m.e.slice(0, 200) }, p); break;
      case 'eproj': if (z && p.isHost) this.sendZone(z, { t: 'eproj', z, x: num(m.x), y: num(m.y), vx: num(m.vx), vy: num(m.vy), r: num(m.r), dmg: num(m.dmg), col: col(m.col) }, p); break;
      case 'tele': if (z && p.isHost) this.sendZone(z, { t: 'tele', z, x: num(m.x), y: num(m.y), r: num(m.r), delay: num(m.delay), dmg: num(m.dmg) }, p); break;
      case 'kill': if (z && p.isHost) this.sendZone(z, { ...m, t: 'kill', z }, p); break;
      case 'hit': { const h = z && this.inZone(z).find(q => q.isHost); if (h && h !== p) this.send(h, { t: 'hit', id: m.id, dmg: num(m.dmg), kb: num(m.kb), stun: num(m.stun), fx: num(m.fx), fy: num(m.fy), from: p.id }); break; }
      case 'dmg': { const t = this.byId(m.to); if (t && t.zone === z && p.isHost) this.send(t, { t: 'dmg', dmg: Math.min(Math.max(0, num(m.dmg)), 100000) }); break; }
      // allies
      case 'invite': { const t = this.byId(m.to); if (!t || t === p || p.allies.has(t.key)) return; p.inv.add(t.id); this.send(t, { t: 'invite', from: p.id, name: p.name, lvl: p.l }); break; }
      case 'inviteReply': {
        const t = this.byId(m.to); if (!t || !t.inv.has(p.id)) return; t.inv.delete(p.id);
        if (m.accept) { p.allies.add(t.key); t.allies.add(p.key); this.putAcct(p); this.putAcct(t); this.send(p, { t: 'ally', name: t.name, add: true }); this.send(t, { t: 'ally', name: p.name, add: true }); }
        else this.send(t, { t: 'info', msg: `${p.name} declined your invite`, col: '#ff9999' });
        break;
      }
      case 'unally': { const t = this.all().find(q => q.key === String(m.name || '').toLowerCase()); const k = String(m.name || '').toLowerCase(); p.allies.delete(k); this.putAcct(p); this.send(p, { t: 'ally', name: str(m.name, 14), add: false }); if (t) { t.allies.delete(p.key); this.putAcct(t); this.send(t, { t: 'ally', name: p.name, add: false }); } break; }
      // duels / pvp
      case 'duel': { const t = this.byId(m.to); if (!t || t === p || p.duel || t.duel) return; t.duelFrom = p.id; this.send(t, { t: 'duelReq', from: p.id, name: p.name, lvl: p.l }); break; }
      case 'duelReply': { const t = this.byId(m.to); if (!t || p.duelFrom !== t.id) return; p.duelFrom = null; if (m.accept && !p.duel && !t.duel) { p.duel = t.id; t.duel = p.id; this.send(p, { t: 'duel', on: true, id: t.id, name: t.name }); this.send(t, { t: 'duel', on: true, id: p.id, name: p.name }); } else this.send(t, { t: 'info', msg: `${p.name} declined your duel`, col: '#ff9999' }); break; }
      case 'duelEnd': if (p.duel) this.endDuel(p, 'forfeit'); break;
      case 'pvp': { const t = this.byId(m.to); if (!t || t.zone !== z || t.allies.has(p.key)) return; if (!z || z === 'hub') { if (p.duel !== t.id) return; } this.send(t, { t: 'pvp', from: p.id, name: p.name, lvl: p.l, dmg: Math.min(Math.max(0, num(m.dmg)), 1e6) }); break; }
      case 'pvpkill': { const t = this.byId(m.to); if (!t) return; const inDuel = p.duel === t.id; this.send(t, { t: 'pvpkill', name: p.name, lvl: Math.max(1, num(m.lvl, 1) | 0), pay: inDuel ? 0 : 1 }); if (inDuel) this.endDuel(p, 'kill'); break; }
    }
  }
}
