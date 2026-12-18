// Shack Games — a six-round party tournament. Laptop is the big screen, phones are controllers.
// Run: node server.js   (add BOTS=4 to try it alone). No dependencies.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const PORT = +process.env.PORT || 3000;
const BOTS = +process.env.BOTS || 0;
const MOUNTED = require.main !== module;

// Pause support: all game timing reads this clock, which stands still while paused.
let paused = false, pausedAt = 0, skew = 0;
const clock = () => (paused ? pausedAt : Date.now()) - skew;
function setPause(on) {
  if (on === paused) return;
  if (on) { pausedAt = Date.now(); paused = true; } else { skew += Date.now() - pausedAt; paused = false; }
}
const INTRO = 8000, RESULTS = 10000, FINAL = 25000;
const ORDER = [['race', 1], ['clock', 1], ['dodge', 1], ['tug', 1], ['memory', 1], ['race', 2]];
const ADJ = ['Sleepy', 'Spicy', 'Salty', 'Sunny', 'Sneaky', 'Dizzy', 'Funky', 'Lazy', 'Cheeky', 'Wobbly', 'Zesty', 'Breezy'];
const NOUN = ['Kokum', 'Poi', 'Cashew', 'Coconut', 'Bebinca', 'Mango', 'Prawn', 'Chilli', 'Papaya', 'Jackfruit', 'Toddy', 'Feni'];

const players = new Map();
const clients = new Set();
let joined = 0;
let phase = 'lobby', phaseEnds = 0;   // lobby | intro | play | results | final
let roundIdx = -1, curId = null, cur = null, mult = 1, G = null, champ = null;

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const racers = () => [...players.values()].filter(p => p.inRound);

// ------------------------------------------------------------------ games
// Each game: start(t0, R) · act(p, a, now) · tick(now, R) -> true when over · view(now) · pv(p, now) · val(p) higher is better · bot(p, now)
const GAMES = {
  race: {
    name: 'Crab Race', ctl: 'tap',
    how: 'Tap to scuttle to the shack. When the wave comes, FREEZE — move and you get washed back.',
    start(t0, R) {
      G = { sea: 'calm', seaStart: t0, seaEnds: t0 + rand(3000, 4500), first: 0, fin: 0, t0 };
      R.forEach(p => { p.g = { pos: 0, rank: 0, stun: 0, freezeAt: 0 }; });
    },
    act(p, a, now) {
      const g = p.g;
      if (a.k !== 'tap' || g.rank || now < g.stun) return;
      if (G.sea === 'wave' && now > G.seaStart + 220) { g.pos = Math.max(0, g.pos - 10); g.stun = G.seaEnds + 300; return; }
      let lead = 0;
      for (const q of racers()) lead = Math.max(lead, q.g.pos);
      g.pos += a.n * 1.0 * (1 + 0.6 * (lead - g.pos) / 100);     // trailing crabs get a small boost
      if (g.pos >= 100) { g.pos = 100; g.rank = ++G.fin; if (!G.first) G.first = now; }
    },
    tick(now, R) {
      if (now >= G.seaEnds) {
        G.seaStart = now;
        if (G.sea === 'calm') { G.sea = 'warn'; G.seaEnds = now + rand(750, 1250); }
        else if (G.sea === 'warn') { G.sea = 'wave'; G.seaEnds = now + rand(1300, 2000); }
        else { G.sea = 'calm'; G.seaEnds = now + rand(3000, 5500); }
      }
      return R.every(p => p.g.rank) || (G.first && now > G.first + 7000) || now > G.t0 + 45000;
    },
    view: () => ({ sea: G.sea }),
    pv: (p, now) => ({ pos: +p.g.pos.toFixed(2), rank: p.g.rank, stun: now < p.g.stun }),
    val: p => p.g.rank ? 1000 - p.g.rank : p.g.pos,
    bot(p, now) {
      const g = p.g;
      if (G.sea === 'calm') g.freezeAt = 0;
      else if (!g.freezeAt) g.freezeAt = Math.random() < 0.3 ? Infinity : G.seaStart + rand(300, 1100);
      if (G.sea === 'calm' || now < g.freezeAt) this.act(p, { k: 'tap', n: 1 }, now);
      return rand(180, 300);
    },
  },

  clock: {
    name: 'Sunset Stop', ctl: 'stop',
    how: 'The clock vanishes after 3 seconds. Keep counting in your head and tap at EXACTLY the target time. Two tries.',
    start(t0, R) { G = { att: 0, R }; R.forEach(p => { p.g = { sum: 0, t: null, diff: null }; }); this.attempt(t0); },
    attempt(t) {
      G.att++; G.target = 6 + Math.floor(Math.random() * 6); G.t0 = t + 3000; G.stage = 'run';
      G.R.forEach(p => { p.g.t = null; p.g.diff = null; p.g.botAt = 0; });
    },
    act(p, a, now) {
      const el = now - G.t0;
      if (a.k !== 'stop' || G.stage !== 'run' || el <= 0 || p.g.t !== null) return;
      p.g.t = el / 1000; p.g.diff = Math.abs(p.g.t - G.target);
    },
    tick(now, R) {
      if (G.stage === 'run') {
        if (now - G.t0 > 0 && (R.every(p => p.g.t !== null) || now - G.t0 > G.target * 1000 + 3000)) {
          R.forEach(p => { if (p.g.diff === null) p.g.diff = 3; p.g.sum += p.g.diff; });
          G.stage = 'reveal'; G.ends = now + 6500;
        }
      } else if (now > G.ends) {
        if (G.att >= 2) return true;
        this.attempt(now);
      }
      return false;
    },
    view(now) { const el = now - G.t0; return { stage: G.stage, target: G.target, att: G.att, el: G.stage === 'run' && el < 3000 ? el : null }; },
    pv(p) {
      const rev = G.stage === 'reveal';
      return { stopped: p.g.t !== null, t: rev && p.g.t !== null ? +p.g.t.toFixed(2) : null, diff: rev ? +p.g.diff.toFixed(2) : null };
    },
    val: p => -p.g.sum,
    bot(p, now) {
      if (G.stage === 'run' && p.g.t === null) {
        p.g.botAt = p.g.botAt || G.target * 1000 + rand(-1300, 1300);
        if (now - G.t0 >= p.g.botAt) this.act(p, { k: 'stop' }, now);
      }
      return 30;
    },
  },

  dodge: {
    name: 'Cow Dodge', ctl: 'lanes',
    how: 'You are on a scooter. Cows are coming down the road. Switch lanes to dodge them — last rider standing wins.',
    start(t0, R) { G = { rows: [], t0, next: t0 + 2000, id: 0 }; R.forEach(p => { p.g = { lane: 1, out: 0, seen: 0 }; }); },
    act(p, a) { if (a.k === 'lane' && !p.g.out && [0, 1, 2].includes(a.v)) p.g.lane = a.v; },
    tick(now, R) {
      const d = Math.min(1, Math.max(0, now - G.t0) / 45000);
      if (now >= G.next) {
        const free = Math.floor(Math.random() * 3);
        const b = Math.random() < 0.4 + 0.3 * d ? [0, 1, 2].filter(l => l !== free) : [Math.floor(Math.random() * 3)];
        G.rows.push({ id: ++G.id, born: now, travel: 2600 - 1500 * d, b, hit: false });
        G.next = now + 1500 - 850 * d;
      }
      for (const r of G.rows) {
        r.y = (now - r.born) / r.travel;
        if (r.y >= 1 && !r.hit) { r.hit = true; R.forEach(p => { if (!p.g.out && r.b.includes(p.g.lane)) p.g.out = now; }); }
      }
      G.rows = G.rows.filter(r => r.y < 1.3);
      return R.filter(p => !p.g.out).length <= (R.length > 1 ? 1 : 0) || now > G.t0 + 70000;
    },
    view: () => ({ rows: G.rows.map(r => ({ id: r.id, y: +(r.y || 0).toFixed(3), b: r.b })) }),
    pv: p => ({ lane: p.g.lane, out: !!p.g.out }),
    val: p => p.g.out ? p.g.out - G.t0 : 1e12,
    bot(p, now) {
      const r = G.rows.find(x => !x.hit && x.y > 0.4);
      if (r && p.g.seen !== r.id) {
        p.g.seen = r.id;
        const d = Math.min(1, (now - G.t0) / 45000);
        if (r.b.includes(p.g.lane) && Math.random() > 0.1 + 0.15 * d) p.g.lane = pick([0, 1, 2].filter(l => !r.b.includes(l)));
      }
      return rand(120, 260);
    },
  },

  tug: {
    name: 'Tug of War', ctl: 'tap', min: 2,
    how: 'Two teams, one rope. Tap as fast as you can to pull. First team to win two pulls takes the round.',
    start(t0, R) {
      [...R].sort((a, b) => b.total - a.total).forEach((p, i) => { p.g = { team: i % 2 }; });
      G = { x: 0, pull: 1, wins: [0, 0], stage: 'pull', t0, ends: t0 + 18000, winner: -1, last: -1,
        sizes: [R.filter(p => p.g.team === 0).length, R.filter(p => p.g.team === 1).length] };
    },
    act(p, a, now) {
      if (a.k !== 'tap' || G.stage !== 'pull' || now < G.t0) return;
      G.x = Math.max(-1, Math.min(1, G.x + (p.g.team ? 1 : -1) * 0.05 * a.n / G.sizes[p.g.team]));
    },
    tick(now) {
      if (G.stage === 'pull' && (Math.abs(G.x) >= 1 || now > G.ends)) {
        const w = G.x > 0 ? 1 : G.x < 0 ? 0 : Math.floor(Math.random() * 2);
        G.wins[w]++; G.last = w;
        if (G.wins[w] === 2) { G.winner = w; return true; }
        G.stage = 'break'; G.ends = now + 3500;
      } else if (G.stage === 'break' && now > G.ends) {
        G.x = 0; G.pull++; G.stage = 'pull'; G.t0 = now; G.ends = now + 18000;
      }
      return false;
    },
    view: () => ({ x: +G.x.toFixed(3), wins: G.wins, stage: G.stage, pull: G.pull, last: G.last }),
    pv: p => ({ team: p.g.team }),
    val: p => (p.g.team === G.winner ? 1 : 0),
    bot(p, now) { this.act(p, { k: 'tap', n: 1 }, now); return rand(110, 180); },
  },

  memory: {
    name: 'Shack Order', ctl: 'grid',
    how: 'Watch the order light up on the big screen, then tap it back on your phone. It gets longer every round. One mistake and you are out.',
    start(t0, R) { G = { r: 0, n0: R.length, R }; R.forEach(p => { p.g = { st: 'in', n: 0, score: 0 }; }); this.next(t0); },
    next(t) {
      G.r++; G.len = G.r + 2; G.seq = Array.from({ length: G.len }, () => Math.floor(Math.random() * 4));
      G.per = Math.max(480, 820 - 50 * G.r); G.stage = 'show'; G.showStart = t + 900; G.ends = G.showStart + G.len * G.per + 300;
      G.R.forEach(p => { if (p.g.st !== 'out') { p.g.st = 'in'; p.g.n = 0; } });
    },
    act(p, a) {
      const g = p.g;
      if (a.k !== 'btn' || G.stage !== 'input' || g.st !== 'in') return;
      if (a.v === G.seq[g.n]) { if (++g.n === G.len) g.st = 'safe'; }
      else { g.st = 'out'; g.score = G.r * 100 + g.n; }
    },
    tick(now, R) {
      if (now < G.ends && !(G.stage === 'input' && R.every(p => p.g.st !== 'in'))) return false;
      if (G.stage === 'show') { G.stage = 'input'; G.ends = now + 2500 + 1100 * G.len; }
      else if (G.stage === 'input') {
        R.forEach(p => { if (p.g.st === 'in') { p.g.st = 'out'; p.g.score = G.r * 100 + p.g.n; } });
        G.stage = 'mark'; G.ends = now + 3500;
      } else {
        if (R.filter(p => p.g.st === 'safe').length <= (G.n0 > 1 ? 1 : 0) || G.r >= 8) return true;
        this.next(now);
      }
      return false;
    },
    view(now) {
      let lit = -1;
      if (G.stage === 'show' && now >= G.showStart) {
        const i = Math.floor((now - G.showStart) / G.per);
        if (i < G.len && (now - G.showStart) % G.per < G.per * 0.75) lit = G.seq[i];
      }
      return { r: G.r, stage: G.stage, len: G.len, lit, seq: G.stage === 'mark' ? G.seq : null };
    },
    pv: p => ({ st: p.g.st, n: p.g.n }),
    val: p => (p.g.st === 'out' ? p.g.score : 1e6),
    bot(p, now) {
      if (G.stage === 'input' && p.g.st === 'in') {
        const ok = Math.random() < 0.93;
        this.act(p, { k: 'btn', v: ok ? G.seq[p.g.n] : (G.seq[p.g.n] + 1) % 4 }, now);
      }
      return rand(450, 800);
    },
  },
};

// ------------------------------------------------------------------ tournament flow
function addPlayer(id, bot) {
  const p = {
    id, name: `${pick(ADJ)} ${pick(NOUN)}`, hue: Math.round((joined++ * 137.5) % 360),
    total: 0, wins: 0, gain: 0, grank: 0, inRound: false, g: null, wig: 0,
    conns: bot ? 1 : 0, lastSeen: clock(), tokens: 6, tokenAt: clock(), bot: !!bot, botNext: 0,
  };
  players.set(id, p);
  return p;
}

function startTournament(now) {
  if (phase !== 'lobby' && phase !== 'final') return;
  if (![...players.values()].some(p => p.conns > 0)) return;
  for (const p of players.values()) { p.total = 0; p.gain = 0; p.grank = 0; }
  roundIdx = -1; champ = null;
  beginRound(now);
}

function beginRound(now) {
  for (;;) {
    roundIdx++;
    if (roundIdx >= ORDER.length) return finish(now);
    [curId, mult] = ORDER[roundIdx]; cur = GAMES[curId];
    for (const p of players.values()) { p.inRound = p.conns > 0; p.gain = 0; p.grank = 0; p.g = null; }
    if (racers().length >= (cur.min || 1)) break;
  }
  cur.start(now + INTRO, racers());
  phase = 'intro'; phaseEnds = now + INTRO;
}

function endRound(now) {
  const R = racers(), vals = R.map(p => cur.val(p));
  R.forEach((p, i) => {
    p.grank = 1 + vals.filter(v => v > vals[i]).length;
    p.gain = mult * (R.length === 1 ? 100 : Math.round(100 - 75 * (p.grank - 1) / (R.length - 1)));
    p.total += p.gain;
  });
  phase = 'results'; phaseEnds = now + RESULTS;
}

function finish(now) {
  const top = [...players.values()].sort((a, b) => b.total - a.total)[0];
  if (top) { top.wins++; champ = top.id; }
  for (const p of players.values()) p.inRound = false;
  G = null; phase = 'final'; phaseEnds = now + FINAL;
}

function tick() {
  const now = clock();
  if (paused) return broadcast(now);
  if (phase === 'intro' && now >= phaseEnds) phase = 'play';
  else if (phase === 'play') { if (cur.tick(now, racers())) endRound(now); }
  else if (phase === 'results' && now >= phaseEnds) beginRound(now);
  else if (phase === 'final' && now >= phaseEnds) phase = 'lobby';

  for (const p of players.values()) {
    if (!p.bot) continue;
    if (phase !== 'play' || !p.inRound) { if (Math.random() < 0.03) p.wig = now; continue; }
    if (now >= p.botNext) p.botNext = now + cur.bot(p, now);
  }
  if (phase === 'lobby') {
    for (const p of players.values()) if (!p.bot && p.conns <= 0 && now - p.lastSeen > 60000) players.delete(p.id);
  }
  broadcast(now);
}

function broadcast(now) {
  if (!clients.size) return;
  const inGame = phase === 'intro' || phase === 'play' || phase === 'results';
  const msg = 'data: ' + JSON.stringify({
    paused,
    phase, left: phase === 'lobby' || phase === 'play' ? 0 : Math.max(0, phaseEnds - now),
    round: roundIdx + 1, rounds: ORDER.length, mult, champ,
    game: inGame ? { id: curId, name: cur.name, how: cur.how, ctl: cur.ctl } : null,
    g: phase === 'play' ? cur.view(now) : null,
    players: [...players.values()].map(p => Object.assign({
      id: p.id, name: p.name, hue: p.hue, total: p.total, wins: p.wins, gain: p.gain, grank: p.grank,
      inR: p.inRound, on: p.conns > 0, wig: p.wig,
    }, inGame && p.inRound && p.g ? cur.pv(p, now) : null)),
  }) + '\n\n';
  for (const res of clients) res.write(msg);
}

// ------------------------------------------------------------------ http
function lanIp() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    list.filter(n => n.family === 'IPv4' && !n.internal).map(n => ({ name, ip: n.address })));
  return (all.find(n => n.name === 'en0') || all[0] || { ip: 'localhost' }).ip;
}
function body(req) {
  return new Promise(resolve => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 2000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); } });
  });
}
const page = f => fs.readFileSync(path.join(__dirname, f));
const json = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const cleanId = v => (typeof v === 'string' && /^[a-z0-9]{6,24}$/.test(v)) ? v : null;

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const now = clock();
  if (req.method === 'GET') {
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('screen.html')); }
    if (url.pathname === '/play') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('play.html')); }
    if (url.pathname === '/info') return json(res, { url: req.publicBase ? req.publicBase + '/play' : `http://${lanIp()}:${PORT}/play` });
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1000\n\n');
      clients.add(res);
      const p = players.get(cleanId(url.searchParams.get('id')));
      if (p) p.conns++;
      req.on('close', () => { clients.delete(res); if (p) { p.conns--; p.lastSeen = clock(); } });
      return;
    }
  } else if (req.method === 'POST') {
    const b = await body(req);
    if (url.pathname === '/pause') { if (phase !== 'lobby') setPause(!paused); return json(res, { ok: true }); }
    if (url.pathname === '/next') {            // host: skip ahead
      if (phase === 'play') endRound(now);
      else if (phase === 'final') phase = 'lobby';
      else if (phase !== 'lobby') phaseEnds = now;
      return json(res, { ok: true });
    }
    if (url.pathname === '/stop') { setPause(false); phase = 'lobby'; return json(res, { ok: true }); }
    if (paused && url.pathname !== '/join' && url.pathname !== '/name') return json(res, { ok: true, paused: true });
    if (url.pathname === '/start') { startTournament(now); return json(res, { ok: true }); }
    const id = cleanId(b.id);
    if (!id) { res.writeHead(400); return res.end(); }
    if (url.pathname === '/join') {
      const p = players.get(id) || (players.size < 60 ? addPlayer(id) : null);
      if (!p) { res.writeHead(503); return res.end(); }
      return json(res, { name: p.name, hue: p.hue });
    }
    const p = players.get(id);
    if (!p) { res.writeHead(404); return res.end(); }
    if (url.pathname === '/name') {
      const name = String(b.name || '').replace(/[<>&"']/g, '').trim().slice(0, 14);
      if (name) p.name = name;
      return json(res, { name: p.name });
    }
    if (url.pathname === '/act') {
      p.wig = now;
      p.tokens = Math.min(6, p.tokens + (now - p.tokenAt) * 14 / 1000); p.tokenAt = now;   // about 14 inputs a second at most
      const n = Math.min(Math.floor(p.tokens), Math.max(1, Math.min(4, b.n | 0)));
      if (n > 0) {
        p.tokens -= n;
        if (phase === 'play' && p.inRound && p.g) cur.act(p, { k: String(b.k), n, v: b.v | 0 }, now);
      }
      return json(res, { ok: true });
    }
  }
  res.writeHead(404); res.end();
}
function ready() {
  for (let i = 0; i < BOTS; i++) addPlayer('bot' + String(i).padStart(4, '0'), true);
  setInterval(tick, 66);
}
if (MOUNTED) { ready(); module.exports = handle; }   // mounted by the shack-night hub under a path
else http.createServer(handle).listen(PORT, () => {
  ready();
  console.log(`Big screen:  http://localhost:${PORT}\nPhones join: http://${lanIp()}:${PORT}/play`);
});
