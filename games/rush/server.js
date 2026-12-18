// Shack Rush — the whole room runs a beach shack together. Laptop is the big screen, phones hold the ingredients.
// Run: node server.js   (add BOTS=4 to try it alone). No dependencies.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const PORT = +process.env.PORT || 3001;
const BOTS = +process.env.BOTS || 0;
const MOUNTED = require.main !== module;

// Pause support: all game timing reads this clock, which stands still while paused.
let paused = false, pausedAt = 0, skew = 0;
const clock = () => (paused ? pausedAt : Date.now()) - skew;
function setPause(on) {
  if (on === paused) return;
  if (on) { pausedAt = Date.now(); paused = true; } else { skew += Date.now() - pausedAt; paused = false; }
}

// ---- numbers worth tuning ----
const LIVES = 3, HAND = 4, LOCK_MS = 2000, INTRO = 7000, OVER = 22000;
const slotsFor = day => Math.min(6, 1 + Math.ceil(day / 2));                 // orders on screen at once
const maxLenFor = day => Math.min(5, 2 + Math.ceil(day / 2));                // longest recipe
const patienceFor = (day, len) => Math.max(3500, 20000 - 1600 * (day - 1)) + 1600 * len;
const spawnGapFor = day => Math.max(1300, 6000 - 550 * (day - 1));
const swapGapFor = day => Math.max(14000, 28000 - 1500 * day);               // time between hand reshuffles
const ordersPerDay = day => 5 + day;

const ING = [['🍤', 'Prawn'], ['🐟', 'Fish'], ['🥥', 'Coconut'], ['🌶️', 'Chilli'], ['🍚', 'Rice'], ['🍋', 'Lime'],
  ['🧅', 'Onion'], ['🍅', 'Tomato'], ['🥚', 'Egg'], ['🍞', 'Poi'], ['🧄', 'Garlic'], ['🍍', 'Pineapple']];
const STYLE = ['Curry', 'Fry', 'Xacuti', 'Rechado', 'Thali', 'Cafreal', 'Balchao', 'Pulao', 'Masala', 'Special'];
const ADJ = ['Sleepy', 'Spicy', 'Salty', 'Sunny', 'Sneaky', 'Dizzy', 'Funky', 'Lazy', 'Cheeky', 'Wobbly', 'Zesty', 'Breezy'];
const NOUN = ['Kokum', 'Poi', 'Cashew', 'Coconut', 'Bebinca', 'Mango', 'Prawn', 'Chilli', 'Papaya', 'Jackfruit', 'Toddy', 'Feni'];

const players = new Map();
const clients = new Set();
let joined = 0, best = 0;
let phase = 'lobby', phaseEnds = 0;   // lobby | intro | play | over
let G = null, summary = null;

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const online = () => [...players.values()].filter(p => p.conns > 0);

function addPlayer(id, bot) {
  const p = {
    id, name: `${pick(ADJ)} ${pick(NOUN)}`, hue: Math.round((joined++ * 137.5) % 360),
    hand: null, lockUntil: 0, ok: 0, bad: 0, adds: 0, oops: 0, served: 0,
    conns: bot ? 1 : 0, lastSeen: clock(), tokens: 6, tokenAt: clock(), bot: !!bot, botNext: 0,
  };
  players.set(id, p);
  return p;
}

function event(kind, text) { G.ev = { n: G.ev.n + 1, kind, text }; }

function start(now) {
  if (phase !== 'lobby' && phase !== 'over') return;
  if (!online().length) return;
  for (const p of players.values()) { p.hand = null; p.lockUntil = 0; p.ok = 0; p.bad = 0; p.adds = 0; p.oops = 0; p.served = 0; }
  G = { day: 1, dayServed: 0, dayStart: 0, pool: shuffle(ING.map((_, i) => i)), active: [], orders: [], nextSpawn: 0, swapAt: 0,
    score: 0, lives: LIVES, served: 0, oid: 0, shuffleN: 0, ev: { n: 0, kind: '', text: '' }, t0: now + INTRO };
  summary = null;
  phase = 'intro'; phaseEnds = now + INTRO;
}

// Deal hands so every ingredient in play is held by someone, and (with 2+ players) nobody holds everything.
function deal(now) {
  const H = shuffle(online());
  const n = H.length;
  for (const p of players.values()) p.hand = null;
  if (!n) return;
  const size = n <= 1 ? HAND : Math.max(5, Math.min(ING.length, HAND * n, 4 + G.day));
  const needed = [...new Set(G.orders.flatMap(o => o.ings.filter((_, i) => !o.done[i])))];
  G.active = [...new Set([...needed, ...G.pool])].slice(0, Math.max(size, Math.min(needed.length, HAND * n)));
  const hands = H.map(() => []);
  G.active.slice(0, HAND * n).forEach((ing, i) => hands[i % n].push(ing));
  hands.forEach((h, i) => {
    const spare = shuffle(G.active.filter(x => !h.includes(x)));
    while (h.length < HAND && spare.length) h.push(spare.pop());
    H[i].hand = shuffle(h);
  });
  const held = new Set(hands.flat());
  G.orders = G.orders.filter(o => o.ings.every((x, i) => o.done[i] || held.has(x)));   // drop impossible orders, no penalty
  G.shuffleN++;
  G.swapAt = now + swapGapFor(G.day);
}

function spawn(now) {
  const held = [...new Set(online().flatMap(p => p.hand || []))];
  if (!held.length) return;
  const len = Math.min(held.length, 2 + Math.floor(Math.random() * (maxLenFor(G.day) - 1)));
  const ings = shuffle(held).slice(0, len);
  const patience = patienceFor(G.day, len);
  G.orders.push({ id: ++G.oid, name: `${ING[ings[0]][1]} ${pick(STYLE)}`, ings, done: ings.map(() => false), born: now, ends: now + patience, patience });
  G.nextSpawn = now + spawnGapFor(G.day);
}

function tapIng(p, ing, now) {
  if (phase !== 'play' || !p.hand || !p.hand.includes(ing) || now < p.lockUntil) return;
  const o = G.orders.filter(x => x.ings.some((v, i) => v === ing && !x.done[i])).sort((a, b) => a.ends - b.ends)[0];
  if (!o) { p.oops++; p.bad++; p.lockUntil = now + LOCK_MS; return; }
  o.done[o.ings.indexOf(ing)] = true; p.adds++; p.ok++;
  if (o.done.every(Boolean)) {
    const tip = 10 * o.ings.length + Math.round(20 * o.ings.length * Math.max(0, o.ends - now) / o.patience);
    G.score += tip; G.served++; G.dayServed++; p.served++;
    G.orders = G.orders.filter(x => x !== o);
    event('ok', `${o.name} served! +₹${tip}`);
    if (G.dayServed >= ordersPerDay(G.day)) {
      G.day++; G.dayServed = 0; G.dayStart = now;
      deal(now);
      event('day', `Day ${G.day} — it gets busier`);
    }
    if (!G.orders.length) G.nextSpawn = Math.min(G.nextSpawn, now + 800);
  }
}

function gameOver(now) {
  const P = [...players.values()].filter(p => p.adds || p.oops);
  const top = (f) => { const s = [...P].sort((a, b) => f(b) - f(a))[0]; return s && f(s) > 0 ? { name: s.name, hue: s.hue, n: f(s) } : null; };
  const record = G.score > best;
  best = Math.max(best, G.score);
  summary = { score: G.score, day: G.day, served: G.served, record, best,
    awards: [['👨‍🍳 Top chef', 'ingredients added', top(p => p.adds)], ['🛎️ Closer', 'orders finished', top(p => p.served)], ['🧈 Butterfingers', 'wrong taps', top(p => p.oops)]]
      .filter(a => a[2]).map(([title, what, w]) => ({ title, what, ...w })) };
  for (const p of players.values()) p.hand = null;
  phase = 'over'; phaseEnds = now + OVER;
}

function tick() {
  const now = clock();
  if (paused) return broadcast(now);
  if (phase === 'intro' && now >= phaseEnds) {
    phase = 'play'; G.dayStart = now; deal(now); G.nextSpawn = now + 1200;
  } else if (phase === 'play') {
    if (now >= G.swapAt) { deal(now); event('swap', 'Hands swapped!'); }
    for (const o of G.orders.filter(x => now >= x.ends)) {
      G.orders = G.orders.filter(x => x !== o);
      G.lives--; event('lost', `${o.name} — customer walked out`);
    }
    if (G.lives <= 0 || (!online().length && now > G.t0 + 5000)) gameOver(now);
    else if (G.orders.length < slotsFor(G.day) && now >= G.nextSpawn) spawn(now);
  } else if (phase === 'over' && now >= phaseEnds) phase = 'lobby';

  if (phase === 'play') {
    for (const p of players.values()) {
      if (!p.bot || !p.hand || now < p.botNext) continue;
      p.botNext = now + rand(1400, 3200);
      if (now < p.lockUntil) continue;
      const need = p.hand.filter(ing => G.orders.some(o => o.ings.some((v, i) => v === ing && !o.done[i])));
      if (need.length && Math.random() < 0.9) tapIng(p, pick(need), now);
      else if (Math.random() < 0.04) tapIng(p, pick(p.hand), now);
    }
  }
  if (phase === 'lobby') {
    for (const p of players.values()) if (!p.bot && p.conns <= 0 && now - p.lastSeen > 60000) players.delete(p.id);
  }
  broadcast(now);
}

function broadcast(now) {
  if (!clients.size) return;
  const play = phase === 'play';
  const msg = 'data: ' + JSON.stringify({
    paused,
    phase, left: phase === 'intro' || phase === 'over' ? Math.max(0, phaseEnds - now) : 0, best, summary,
    g: G && phase !== 'lobby' ? {
      day: G.day, score: G.score, lives: G.lives, served: G.served, dayServed: G.dayServed, dayGoal: ordersPerDay(G.day),
      swapIn: play ? Math.max(0, G.swapAt - now) : 0, shuffleN: G.shuffleN, ev: G.ev, dayFlash: play && now - G.dayStart < 2500,
      orders: play ? G.orders.map(o => ({ id: o.id, name: o.name, ings: o.ings, done: o.done, frac: +Math.max(0, (o.ends - now) / o.patience).toFixed(3) })) : [],
    } : null,
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, hue: p.hue, on: p.conns > 0, hand: play ? p.hand : null, lock: now < p.lockUntil,
      ok: p.ok, bad: p.bad, adds: p.adds, oops: p.oops, served: p.served,
    })),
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
    if (url.pathname === '/info') return json(res, { url: req.publicBase ? req.publicBase + '/play' : `http://${lanIp()}:${PORT}/play`, ing: ING.map(i => i[0]) });
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1000\n\n');
      clients.add(res);
      const p = players.get(cleanId(url.searchParams.get('id')));
      if (p) {
        p.conns++;
        if (phase === 'play' && !p.hand) G.swapAt = Math.min(G.swapAt, now + 4000);      // latecomer: swap hands soon
      }
      req.on('close', () => {
        clients.delete(res);
        if (!p) return;
        p.conns--; p.lastSeen = clock();
        if (phase === 'play' && p.conns <= 0 && p.hand) G.swapAt = Math.min(G.swapAt, clock() + 1500);   // their ingredients must go to someone
      });
      return;
    }
  } else if (req.method === 'POST') {
    const b = await body(req);
    if (url.pathname === '/pause') { if (phase !== 'lobby') setPause(!paused); return json(res, { ok: true }); }
    if (url.pathname === '/stop') { setPause(false); phase = 'lobby'; return json(res, { ok: true }); }
    if (paused && url.pathname !== '/join' && url.pathname !== '/name') return json(res, { ok: true, paused: true });
    if (url.pathname === '/start') { start(now); return json(res, { ok: true }); }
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
      p.tokens = Math.min(6, p.tokens + (now - p.tokenAt) * 8 / 1000); p.tokenAt = now;
      if (p.tokens >= 1) { p.tokens--; tapIng(p, b.v | 0, now); }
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
