// Prism Drift online: serves the game and passes messages between players in a room.
// No packages needed. Run with: node server.js   (Node 18 or newer)
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const VERSION = 14;              // must match the game page
const RACERS = 16, MAPS = 20;      // roster size and number of playable maps
const SEATS = 12;                   // most real players in one room (there are 12 places on the start grid)
const WATCHERS = 8;                 // people who can watch on top of that
const FILL = 8;                    // computer racers fill a race up to this many karts; more real players than that can still all race
const HOME = { 2: 12, 3: 13, 4: 7, 5: 8, 6: 9, 7: 9, 8: 9, 9: 9, 10: 10, 11: 10, 12: 10, 13: 10, 14: 11, 15: 11, 16: 11, 17: 11, 18: 14, 19: 15 }; // each map's own racer, always the first computer racer picked
const MAX_ROOMS = 400, MAX_CONNECTIONS = 1500, MAX_PER_ADDRESS = 40;
const TICK_MS = 66;              // how often kart positions are passed on (about 15 a second)
const SILENT_MS = 20000;         // call the line dead after this long without a word
const HOLD_MS = 180000;          // keep a dropped player's place this long, so they can slip back in
const HOLD_ALONE_MS = 900000;    // ...and longer when nobody else is there (sharing the room code from another app)
const COUNTDOWN_MS = 10400;      // time from pressing Start to "Go!": the look over the track, then the countdown
const ITEMS = ['Rocket', 'Bomb', 'Snake', 'Candy bar', 'Ion Rush', 'Bubble Guard', 'Star Scoop', 'Slipstream', 'Gravity Well', 'Seeker Rocket'];

// ---------- the page ----------
const html = fs.readFileSync(path.join(__dirname, 'index.html'));
const packed = zlib.gzipSync(html, { level: 9 });
const stamp = crypto.createHash('sha1').update(html).digest('hex'), etag = '"' + stamp + '"';
// the Home Screen icon and app details; the game still runs if any of these files is missing
const extras = new Map();
for (const [url, file, type] of [['/apple-touch-icon.png', 'icon-180.png', 'image/png'], ['/icon-192.png', 'icon-192.png', 'image/png'], ['/icon-512.png', 'icon-512.png', 'image/png'], ['/icon-180.png', 'icon-180.png', 'image/png'], ['/manifest.webmanifest', 'manifest.webmanifest', 'application/manifest+json'], ['/sw.js', 'sw.js', 'text/javascript; charset=utf-8']])
  try { extras.set(url, { body: fs.readFileSync(path.join(__dirname, file)), type }); } catch { console.log('Not found, skipping: ' + file); }
// music, voices and pictures: one file holding many, each sent on its own so the page itself stays small and opens fast
const media = new Map();
try {
  const all = fs.readFileSync(path.join(__dirname, 'media.bin')), n = all.readUInt32BE(0), base = 4 + n;
  for (const [name, type, hash, at, size] of JSON.parse(all.subarray(4, base).toString())) media.set(name, { type, hash, body: all.subarray(base + at, base + at + size) });
} catch { console.log('media.bin is missing: the game runs, but without recorded music, voices and map pictures'); }
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/version') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(stamp); } // which game page is newest, so saved copies know when to update
  const extra = (req.method === 'GET' || req.method === 'HEAD') && extras.get(url);
  if (extra) { res.writeHead(200, { 'Content-Type': extra.type, 'Content-Length': extra.body.length, 'Cache-Control': url === '/sw.js' ? 'no-cache' : 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(req.method === 'HEAD' ? undefined : extra.body); }
  const piece = /^\/m\/([0-9a-f]{12})\/([\w.-]+)$/.exec(url), file = piece && (req.method === 'GET' || req.method === 'HEAD') && media.get(piece[2]);
  // the hash in the address changes with the contents, so browsers may keep these for good. An older page still gets the newest file, but shouldn't keep it
  if (file) { res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Cache-Control': file.hash === piece[1] ? 'public, max-age=31536000, immutable' : 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(req.method === 'HEAD' ? undefined : file.body); }
  if ((req.method !== 'GET' && req.method !== 'HEAD') || (url !== '/' && url !== '/index.html')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  const head = { ETag: etag, 'X-Game': stamp, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'", Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
  head['Content-Type'] = 'text/html; charset=utf-8';
  const zip = /\bgzip\b/.test(req.headers['accept-encoding'] || ''), body = zip ? packed : html;
  if (zip) head['Content-Encoding'] = 'gzip';
  head['Content-Length'] = body.length; res.writeHead(200, head); res.end(req.method === 'HEAD' ? undefined : body);
});

// ---------- WebSocket: just the parts this game uses (small text messages) ----------
const MAX_MESSAGE = 4096;
function frame(op, data) {
  const n = data.length, head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : null;
  if (!head) throw new Error('message too large');
  return Buffer.concat([head, data]);
}
class Client {
  constructor(socket, address) {
    this.socket = socket; this.address = address; this.buf = Buffer.alloc(0); this.open = true; this.room = null;
    this.pid = crypto.randomBytes(6).toString('hex'); this.heard = Date.now(); this.allow = 120; this.refill = Date.now();
    socket.on('data', d => this.read(d)); socket.on('end', () => { socket.destroy(); this.gone(); }); socket.on('close', () => this.gone()); socket.on('error', () => this.gone());
  }
  read(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.open) {
      const b = this.buf; if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 15, masked = b[1] & 0x80; let n = b[1] & 127, at = 2;
      if (!fin || (b[0] & 0x70) || !masked || n === 127) return this.close(1002);
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); at = 4; }
      if (n > MAX_MESSAGE) return this.close(1009);
      if (b.length < at + 4 + n) return;
      const key = b.subarray(at, at + 4), body = Buffer.from(b.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) body[i] ^= key[i & 3];
      this.buf = b.subarray(at + 4 + n);
      if (op === 8) return this.close(1000);
      if (op === 9) { this.write(frame(10, body)); continue; }
      if (op === 10) continue;
      if (op !== 1) return this.close(1003);
      // at most about 60 messages a second each, with room for short bursts
      const now = Date.now(); this.allow = Math.min(120, this.allow + (now - this.refill) * .06); this.refill = now; this.heard = now;
      if (this.allow < 1) { this.over = (this.over || 0) + 1; if (this.over > 600) return this.close(1008); continue; }
      this.allow--;
      let m; try { m = JSON.parse(body.toString('utf8')); } catch { return this.close(1007); }
      if (m && typeof m === 'object' && !Array.isArray(m)) { try { handle(this, m); } catch (e) { console.error('message failed:', e.message); } }
    }
  }
  write(b) { if (this.open && !this.socket.destroyed) { if (this.socket.writableLength > 1 << 19) this.socket.destroy(); else this.socket.write(b); } }
  text(s) { this.write(frame(1, Buffer.from(s))); }
  send(o) { this.text(JSON.stringify(o)); }
  get slow() { return this.socket.writableLength > 32768; }
  close(code) { if (!this.open) return; const b = Buffer.alloc(2); b.writeUInt16BE(code); this.write(frame(8, b)); this.socket.end(); this.gone(); setTimeout(() => this.socket.destroy(), 1000).unref(); }
  gone() { if (!this.open) return; this.open = false; clients.delete(this); drop(this); }
}
const clients = new Set();
server.on('upgrade', (req, socket) => {
  const no = (code, why) => { socket.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
  socket.on('error', () => {});
  const key = req.headers['sec-websocket-key'], address = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  if (req.url.split('?')[0] !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') return no(400, 'Bad Request');
  // only pages served from this same site may connect
  let from = ''; try { from = new URL(req.headers.origin).host; } catch {}
  if (from !== (req.headers['x-forwarded-host'] || req.headers.host) && from !== req.headers.host) return no(403, 'Forbidden');
  let same = 0; for (const c of clients) if (c.address === address) same++;
  if (clients.size >= MAX_CONNECTIONS || same >= MAX_PER_ADDRESS) return no(503, 'Busy');
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true); socket.setTimeout(0); clients.add(new Client(socket, address));
});

// ---------- rooms ----------
const rooms = new Map(), LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';  // no vowels, so codes never spell words
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const cleanName = s => String(typeof s === 'string' ? s : '').normalize('NFKC').replace(/[^\p{L}\p{N} _.\-!]/gu, '').trim().slice(0, 12) || 'Racer';
function newCode() { for (let i = 0; i < 50; i++) { let c = ''; for (let k = 0; k < 4; k++) c += LETTERS[crypto.randomInt(LETTERS.length)]; if (!rooms.has(c)) return c; } return null; }
function newRoom(code) { const r = { code, players: new Map(), host: null, owner: null, phase: 'lobby', chosen: false, set: { map: 0, cls: 0, level: 1, classic: false, bots: true }, pids: null, karts: new Map(), fins: new Map(), shots: [] }; rooms.set(code, r); return r; }
const UNPICKED = -2;               // racer number of someone who will race but has not picked yet (-1 means they watch)
const freeRacer = r => { const used = new Set([...r.players.values()].map(p => p.racer)); for (let i = 0; i < RACERS; i++) if (!used.has(i)) return i; return -1; };
function tell(r) { // everyone gets the whole room each time it changes
  const players = [...r.players.values()].map(p => ({ pid: p.pid, name: p.name, racer: p.racer, away: !p.client, vote: r.phase === 'vote' ? p.vote ?? null : null, ready: r.phase === 'pick' && !!p.ready }));
  const m = { t: 'room', code: r.code, host: r.host, players, set: r.set, phase: r.phase, chosen: r.chosen, pids: r.phase === 'race' ? r.pids : null };
  for (const p of r.players.values()) if (p.client) p.client.send({ ...m, you: p.pid, key: p.key });
}
function all(r, m, except) { const s = JSON.stringify(m); for (const p of r.players.values()) if (p.client && p.client !== except) p.client.text(s); }
const connected = r => [...r.players.values()].filter(p => p.client);
const seated = r => [...r.players.values()].filter(p => p.racer !== -1); // racer -1 means this person watches instead of racing
function endRace(r) { r.phase = 'lobby'; r.chosen = false; r.pids = null; r.karts.clear(); for (const p of r.players.values()) { p.in = p.ready = false; p.vote = null; } if (r.owner && r.players.get(r.owner)?.client) { r.host = r.owner; r.owner = null; } }
// the host's device drives the computer racers, so during a race the host has to be someone who has the race on screen (p.in)
function steady(r) {
  if (r.phase !== 'race' || !connected(r).length) return; const racing = new Set(Object.values(r.pids)), able = connected(r).filter(p => p.in).sort((a, b) => racing.has(b.pid) - racing.has(a.pid));
  if (!able.length) return endRace(r);
  if (!able.some(p => p.pid === r.host)) { r.owner = r.owner || (r.players.has(r.host) ? r.host : null); r.host = able[0].pid; }
}
function enter(c, r, name, like, key) {
  if (like !== -1 && seated(r).length >= SEATS) { const gone = seated(r).filter(p => !p.client).sort((a, b) => a.away - b.away)[0]; if (gone) r.players.delete(gone.pid); }
  if (r.players.size >= SEATS + WATCHERS) return c.send({ t: 'err', m: 'That room is full.' });
  let racer = like === -1 || seated(r).length >= SEATS ? -1 : UNPICKED; // all racing seats taken: come in and watch
  if (racer === UNPICKED && int(like, 0, RACERS - 1) && ![...r.players.values()].some(p => p.racer === like)) racer = like;
  r.players.set(c.pid, { pid: c.pid, name: cleanName(name), racer, vote: null, ready: false, client: c, away: 0, key: key || crypto.randomBytes(9).toString('hex') }); c.room = r; if (!r.host || !r.players.get(r.host)?.client) r.host = c.pid; tell(r);
}
// the line dropped (phone locked, another app opened, a tunnel): keep their place for a while
function drop(c) {
  const r = c.room; if (!r) return; const p = r.players.get(c.pid); if (!p || p.client !== c) { c.room = null; return; }
  c.room = null; p.client = null; p.in = p.ready = false; p.away = Date.now(); if (r.host === c.pid) { const q = connected(r)[0]; if (q) { r.host = q.pid; r.owner = r.owner || c.pid; } }
  if (r.pids) for (const i in r.pids) if (r.pids[i] === c.pid) r.pids[i] = null;
  steady(r); tell(r); maybeStart(r);
}
function leave(c) {
  const r = c.room; if (!r) return; c.room = null; r.players.delete(c.pid);
  if (!r.players.size) return void rooms.delete(r.code);
  if (r.owner === c.pid) r.owner = null; if (r.host === c.pid) { const q = connected(r)[0]; r.host = q ? q.pid : r.players.keys().next().value; }
  // their kart carries on as a computer racer, driven by the host's device
  if (r.pids) for (const i in r.pids) if (r.pids[i] === c.pid) r.pids[i] = null;
  steady(r); tell(r); maybeStart(r);
}
// from the room: settings, then the map vote, then racers, then the race
const STEPS = { lobby: ['vote'], vote: ['lobby', 'pick'], pick: ['vote'] };
function moveTo(r, to) {
  if (!STEPS[r.phase]?.includes(to) || to === 'pick' && !r.chosen) return;
  if (r.phase === 'lobby') { r.chosen = false; for (const p of r.players.values()) p.vote = null; }
  for (const p of r.players.values()) p.ready = false;
  r.phase = to; tell(r);
}
const lineUp = r => connected(r).filter(p => p.racer !== -1);
// everyone who is racing has picked and pressed Ready up. A brief dropout gets a few seconds to come back
const READY_SHOW = 3700;
function maybeStart(r) { if (r.phase !== 'pick' || seated(r).some(p => !p.client && Date.now() - p.away < 10000)) return; const ps = lineUp(r); if (ps.length && ps.every(p => p.ready && p.racer >= 0) && (r.set.bots || ps.length > 1)) {
  // the last one to press Ready up still gets to see their racer's whole move
  const left = READY_SHOW - (Date.now() - Math.max(...ps.map(p => p.readyAt || 0))); if (left > 0) { clearTimeout(r.showT); r.showT = setTimeout(() => maybeStart(r), left + 20); return; } startRace(r); } }
function startRace(r) {
  for (const p of lineUp(r)) if (p.racer < 0) p.racer = freeRacer(r); // the host started without waiting for them
  const ps = lineUp(r).filter(p => p.racer >= 0), used = new Set([...r.players.values()].map(p => p.racer)), order = ps.map(p => p.racer);
  for (let i = order.length - 1; i > 0; i--) { const k = crypto.randomInt(i + 1); [order[i], order[k]] = [order[k], order[i]]; }
  // computer racers fill the front of the grid, friends start side by side behind them
  if (r.set.bots && order.length < FILL) {
    const home = HOME[r.set.map], pool = []; for (let i = 0; i < RACERS; i++) if (!used.has(i) && i !== home) pool.push(i);
    for (let i = pool.length - 1; i > 0; i--) { const k = crypto.randomInt(i + 1); [pool[i], pool[k]] = [pool[k], pool[i]]; }
    if (home !== undefined && !used.has(home)) pool.unshift(home);
    const bots = pool.slice(0, FILL - order.length); if (bots.length > 1) bots.push(...bots.splice(0, crypto.randomInt(bots.length)));
    order.unshift(...bots);
  }
  if (!order.length || !r.set.bots && order.length < 2) return; for (const p of connected(r)) p.in = true;
  r.pids = {}; for (const i of order) r.pids[i] = null; for (const p of ps) r.pids[p.racer] = p.pid;
  r.phase = 'race'; r.karts.clear(); r.fins.clear(); r.shots = []; tell(r); r.go = Date.now() + COUNTDOWN_MS; r.order = order; all(r, { t: 'start', go: r.go, order });
}
const owns = (c, r, i) => r.phase === 'race' && r.pids && i in r.pids && (r.pids[i] === c.pid || (r.pids[i] === null && r.host === c.pid));
const num = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6;

function handle(c, m) {
  const r = c.room, host = r && r.host === c.pid;
  switch (m.t) {
    case 'p': return c.send({ t: 'p', c: num(m.c) || typeof m.c === 'number' ? m.c : 0, s: Date.now() });
    case 'create': case 'join': {
      if (r) leave(c);
      if (m.v !== VERSION) return c.send({ t: 'err', old: 1, m: 'The game was updated. Please reload the page.' });
      if (m.t === 'create') {
        const code = rooms.size < MAX_ROOMS && newCode(); if (!code) return c.send({ t: 'err', m: 'The server is full right now. Try again soon.' });
        const room = newRoom(code); return enter(c, room, m.name);
      }
      const room = rooms.get(String(m.code || '').toUpperCase()); // slow down anyone trying codes at random
      if (!room) { c.miss = (c.miss || 0) + 1; if (c.miss > 15) return c.close(1008); return c.send({ t: 'err', m: 'No room with that code. Check it and try again.' }); }
      return enter(c, room, m.name);
    }
    // back after a dropped line: take the same seat again. If the server itself restarted, the room is set up again under the same code
    case 'resume': {
      if (r) leave(c);
      if (m.v !== VERSION) return c.send({ t: 'err', old: 1, m: 'The game was updated. Please reload the page.' });
      const code = String(m.code || '').toUpperCase(), key = typeof m.key === 'string' && /^[0-9a-f]{18}$/.test(m.key) ? m.key : null; if (code.length !== 4 || [...code].some(x => !LETTERS.includes(x)) || !key) return c.send({ t: 'err', gone: 1, m: 'That room has closed.' });
      let room = rooms.get(code);
      if (!room) {
        if (rooms.size >= MAX_ROOMS) return c.send({ t: 'err', gone: 1, m: 'The server is full right now. Try again soon.' });
        room = newRoom(code); room.reborn = true; const s = m.set || {}, t = room.set; if (int(s.map, 0, MAPS - 1)) t.map = s.map; if (int(s.cls, 0, 2)) t.cls = s.cls; if (int(s.level, 0, 2)) t.level = s.level; if (typeof s.classic === 'boolean') t.classic = s.classic; if (typeof s.bots === 'boolean') t.bots = s.bots;
      }
      const p = [...room.players.values()].find(p => p.key === key);
      if (p) {
        const old = p.client; if (old && old !== c) { old.room = null; old.close(1000); }
        c.pid = p.pid; c.room = room; p.client = c; p.away = 0; if (!room.players.get(room.host)?.client) room.host = p.pid;
        if (room.owner === p.pid && room.phase !== 'race') { room.host = p.pid; room.owner = null; } steady(room); return tell(room);
      }
      enter(c, room, m.name, m.racer, key); if (room.reborn && m.host === true && c.room === room && room.phase === 'lobby') { room.host = c.pid; room.reborn = false; tell(room); } return;
    }
    case 'leave': return leave(c);
    case 'racer': {
      if (!r || r.phase === 'race' || !int(m.i, 0, RACERS - 1)) return; const p = r.players.get(c.pid); if (p.ready) return;
      for (const q of r.players.values()) if (q !== p && q.racer === m.i) return tell(r);
      if (p.racer === -1 && seated(r).length >= SEATS) return tell(r); p.racer = m.i; return tell(r);
    }
    case 'sit': { // sit out and watch, or come back to race
      if (!r || typeof m.on !== 'boolean') return; const p = r.players.get(c.pid); if (r.pids && Object.values(r.pids).includes(c.pid)) return;
      p.ready = false; if (m.on) p.racer = -1; else if (p.racer === -1 && seated(r).length < SEATS) p.racer = UNPICKED; tell(r); return maybeStart(r);
    }
    case 'watch': { // join a race that is already running, as a spectator
      if (!r || r.phase !== 'race') return; const p = r.players.get(c.pid); if (p.in) return; p.in = true;
      return c.send({ t: 'start', go: r.go, order: r.order, late: true, fins: [...r.fins] });
    }
    case 'unwatch': { if (!r || r.phase !== 'race') return; const p = r.players.get(c.pid), i = Object.keys(r.pids).find(i => r.pids[i] === c.pid);
      if (i !== undefined) { if (!r.fins.has(+i)) return; r.pids[i] = null; } p.in = false; // racers may go once they have finished; their kart coasts on as a computer racer
      steady(r); return tell(r); }
    case 'set': {
      if (!host) return; const s = r.set;
      if (r.phase === 'vote' && int(m.map, 0, MAPS - 1)) { s.map = m.map; r.chosen = true; return tell(r); }
      if (r.phase !== 'lobby') return; if (int(m.cls, 0, 2)) s.cls = m.cls; if (int(m.level, 0, 2)) s.level = m.level;
      if (typeof m.classic === 'boolean') s.classic = m.classic; if (typeof m.bots === 'boolean') s.bots = m.bots; return tell(r);
    }
    case 'step': if (host && typeof m.to === 'string') moveTo(r, m.to); return;
    case 'vote': { // which map this player would like; the same map again takes it back
      if (!r || r.phase !== 'vote' || !int(m.i, 0, MAPS - 1)) return; const p = r.players.get(c.pid); p.vote = p.vote === m.i ? null : m.i; return tell(r);
    }
    case 'ready': {
      if (!r || r.phase !== 'pick' || typeof m.on !== 'boolean') return; const p = r.players.get(c.pid); if (p.racer < 0 || p.ready === m.on) return;
      p.ready = m.on; p.readyAt = Date.now(); tell(r); return maybeStart(r);
    }
    case 'start': if (host && r.phase === 'pick') startRace(r); return; // the host can go without waiting for someone who is away from their device
    case 'lobby': if (host && r.phase === 'race') { endRace(r); tell(r); } return;
    case 's': { // kart positions: [racer, distance, lane, speed, side speed, heading, height, steer, drift, flags]
      if (!r || !Array.isArray(m.k) || m.k.length > RACERS || !num(m.w)) return;
      const now = Date.now(), at = Math.max(now - 700, Math.min(now + 50, Date.now() - Math.max(0, Math.min(700, m.w))));
      for (const k of m.k) if (Array.isArray(k) && k.length === 10 && k.every(num) && owns(c, r, k[0])) r.karts.set(k[0], { from: c, at, s: k.join(), fresh: true });
      return;
    }
    case 'use': if (r && owns(c, r, m.i) && ITEMS.includes(m.k) && num(m.x) && (m.to === null || int(m.to, 0, RACERS - 1))) {
      if (m.k === 'Rocket' || m.k === 'Seeker Rocket') r.shots.push({ by: m.i, k: m.k, at: Date.now() });
      all(r, { t: 'use', i: m.i, k: m.k, x: m.x, to: m.to }, c);
    } return;
    case 'emo': if (r && owns(c, r, m.i) && int(m.e, 0, 16)) { // taunts, at most about one a second per kart
      const now = Date.now(), last = r.emos || (r.emos = {}); if (now - (last[m.i] || 0) < 1500) return; last[m.i] = now;
      all(r, { t: 'emo', i: m.i, e: m.e }, c);
    } return;
    case 'hit': { // only counts if that kart really fired that shot in the last few seconds, and only once
      if (!r || !owns(c, r, m.by) || !int(m.i, 0, RACERS - 1) || !(m.i in r.pids) || m.i === m.by) return;
      const now = Date.now(); r.shots = r.shots.filter(s => now - s.at < 12000); const n = r.shots.findIndex(s => s.by === m.by && s.k === m.k);
      if (n >= 0) { r.shots.splice(n, 1); all(r, { t: 'hit', by: m.by, i: m.i, k: m.k }, c); } return;
    }
    case 'fin': if (r && owns(c, r, m.i) && !r.fins.has(m.i) && num(m.time) && m.time > 5) { r.fins.set(m.i, m.time); all(r, { t: 'fin', i: m.i, time: m.time }, c); } return;
  }
}
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) if (r.phase === 'race' && r.players.size > 1) {
    const list = [...r.karts.values()].filter(k => k.fresh); if (!list.length) continue;
    for (const p of r.players.values()) { if (!p.client || !p.in || p.client.slow) continue; const k = list.filter(k => k.from !== p.client).map(k => '[' + (now - k.at) + ',' + k.s + ']'); if (k.length) p.client.text('{"t":"s","k":[' + k.join() + ']}'); }
    for (const k of list) k.fresh = false;
  }
}, TICK_MS);
setInterval(() => { const now = Date.now(); for (const c of clients) if (now - c.heard > SILENT_MS) c.close(1001);
  for (const r of [...rooms.values()]) { maybeStart(r); // places held too long are given up
    const limit = connected(r).length ? HOLD_MS : HOLD_ALONE_MS; let cut = false; for (const p of [...r.players.values()]) if (!p.client && now - p.away > limit) { r.players.delete(p.pid); if (r.owner === p.pid) r.owner = null; cut = true; }
    if (!r.players.size) rooms.delete(r.code); else if (cut) { if (!r.players.has(r.host)) r.host = (connected(r)[0] || [...r.players.values()][0]).pid; steady(r); tell(r); }
  }
}, 3000);

server.listen(PORT, () => console.log('Prism Drift is running on port ' + PORT));
process.on('SIGTERM', () => { for (const c of clients) c.close(1012); server.close(); setTimeout(() => process.exit(0), 1500).unref(); });
