// Don't Spill — your phone is a tray of drinks. Laptop is the big screen, phones are the trays.
// Run: node server.js   (add BOTS=4 to try it alone). No dependencies.
// Phones need HTTPS to read their tilt sensors, so a self-signed certificate is generated on first run.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');

const PORT = +process.env.PORT || 3002;
const BOTS = +process.env.BOTS || 0;
const MOUNTED = require.main !== module;

// Pause support: all game timing reads this clock, which stands still while paused.
let paused = false, pausedAt = 0, skew = 0;
const clock = () => (paused ? pausedAt : Date.now()) - skew;
function setPause(on) {
  if (on === paused) return;
  if (on) { pausedAt = Date.now(); paused = true; } else { skew += Date.now() - pausedAt; paused = false; }
}
let MATCHES = 1;                         // matches per session (host can change it)
const INTRO = 6000, REST = 6000, DARE = 60000,   // DARE is only a time limit when Auto is on
      MATCH_END = 9000, FINAL = 20000;
let MAX_ROUNDS = 10;                     // rounds per match (host can change it)
let auto = false, go = false;            // auto off: a round only ends when the host presses Next
const tolFor = round => Math.round(20 - 14 * Math.min(1, (round - 1) / Math.max(1, MAX_ROUNDS - 1)));   // wobble allowance: 20 degrees down to 6 by the last round
const FILL = 0.5;                        // meter per second when 10 degrees over the allowance
const SKIP = 0.35;                        // meter added when the host has not ticked your dare by the end of the round
const DECAY = 0.04, REST_RECOVER = 0.15; // meter recovered per steady second / per breather
const ADJ = ['Sleepy', 'Spicy', 'Salty', 'Sunny', 'Sneaky', 'Dizzy', 'Funky', 'Lazy', 'Cheeky', 'Wobbly', 'Zesty', 'Breezy'];
const NOUN = ['Kokum', 'Poi', 'Cashew', 'Coconut', 'Bebinca', 'Mango', 'Prawn', 'Chilli', 'Papaya', 'Jackfruit', 'Toddy', 'Feni'];
// Three tiers of dares, 18 each: enough for 10+ players to each get a different one for 15 rounds.
const DARES = [
  [
    "Hold your tray out at arm's length for five seconds",
    "Stand up, sit down, stand up again",
    "Swap seats with someone",
    "High-five three people",
    "Raise your tray above your head",
    "Wave at the big screen with your free hand",
    "Walk a slow circle around your chair",
    "Take a bow, nice and low",
    "Pass the tray from one hand to the other",
    "Tell someone nearby your name and where you are from",
    "Touch your nose, then your knees",
    "Fist-bump two people",
    "Take three big steps forward and three back",
    "Stretch your free arm up as high as you can",
    "Turn around once, slowly",
    "March on the spot for ten steps",
    "Give a thumbs up to someone across the room",
    "Sit on the floor, then stand back up"
  ],
  [
    "Stand on one leg for five seconds",
    "Walk to the big screen and back",
    "Spin around twice",
    "Balance the tray on one open palm",
    "Touch the floor with your free hand",
    "Shake hands with two strangers",
    "Walk heel-to-toe for six steps",
    "Do a slow-motion victory dance",
    "Crouch down and stand up three times",
    "Walk sideways like a crab for five steps",
    "High-five someone on the far side of the room",
    "Tie an imaginary shoelace",
    "Move the tray behind your back, then to the front",
    "Stand on tiptoes for five seconds",
    "Link arms with someone and turn a full circle",
    "Do five slow lunges",
    "Walk all the way around another player",
    "Sway like a palm tree for five seconds"
  ],
  [
    "Stand on one leg with your eyes closed for five seconds",
    "Duck under someone's arm",
    "Hop five times",
    "Balance the tray on the back of your hand",
    "Do three squats",
    "Walk backwards across the room",
    "Switch the tray to your other hand, twice",
    "Spin three times, then stand still",
    "Hop on one leg to the nearest wall",
    "Sit cross-legged on the floor and get back up",
    "Do five jumping jacks with your free arm",
    "Limbo under an imaginary bar",
    "Hold the tray on two fingertips for five seconds",
    "Dance with a partner for ten seconds",
    "Walk a full lap of the room",
    "Touch your toes without bending your knees",
    "Jog on the spot for ten seconds",
    "Do a full turn on one leg"
  ]
];
const HECKLES = 6;

const players = new Map();
const clients = new Set();
let joined = 0, heckleN = clock(), heckles = [];   // starts high so an open big screen still shows heckles after a restart
let phase = 'lobby', phaseEnds = 0;      // lobby | intro | rest | dare | matchEnd | final
let match = 0, champ = null, G = { round: 0, tol: 20, dare: '', next: '', used: new Set() };

const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const allDone = R => R.filter(p => !p.out).every(p => p.done);

// Every player gets a different dare each round, from the tier that matches how far the match has gone.
function assignNext(round) {
  const tier = Math.min(2, Math.floor(3 * (round - 1) / MAX_ROUNDS)), pool = G.pools[tier], n = pool.length;
  const step = Math.max(1, Math.floor(n / G.seats.length));
  G.seats.forEach((p, i) => { p.nextDare = pool[(i * step + round) % n]; });
}
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.4;
const inMatch = () => [...players.values()].filter(p => p.inR);

function addPlayer(id, bot) {
  const p = {
    id, name: `${pick(ADJ)} ${pick(NOUN)}`, hue: Math.round((joined++ * 137.5) % 360),
    total: 0, wins: 0, gain: 0, grank: 0, inR: false, meter: 0, out: 0, tilt: 0, roll: 0,
    lastTilt: clock(), lastPost: 0, lastHeckle: 0,
    conns: bot ? 1 : 0, lastSeen: clock(), bot: !!bot, botNext: 0, bn: 0, br: 0, skill: rand(0.7, 1.4),
  };
  players.set(id, p);
  return p;
}

function pickDare(round) {
  const tier = DARES[round <= 2 ? 0 : round <= 5 ? 1 : 2];
  let pool = tier.filter(d => !G.used.has(d));
  if (!pool.length) pool = tier;
  const d = pick(pool);
  G.used.add(d);
  return d;
}

// The one place the spill meter changes: server decides who is out.
function report(p, tilt, roll, now) {
  p.tilt = tilt; p.roll = roll;
  if (phase === 'dare' && p.inR && !p.out) {
    const dt = Math.min(0.3, Math.max(0, now - p.lastTilt) / 1000);
    const over = Math.min(30, tilt - G.tol);
    if (over > 0) p.meter += over / 10 * FILL * dt;
    else p.meter = Math.max(0, p.meter - DECAY * dt);
    if (p.meter >= 1) { p.meter = 1; p.out = now; }
  }
  p.lastTilt = now;
}

function startSession(now) {
  if (phase !== 'lobby' && phase !== 'final') return;
  if (![...players.values()].some(p => p.conns > 0)) return;
  for (const p of players.values()) { p.total = 0; p.gain = 0; p.grank = 0; }
  match = 0; champ = null;
  beginMatch(now);
}

function beginMatch(now) {
  match++;
  for (const p of players.values()) { p.inR = p.conns > 0; p.meter = 0; p.out = 0; p.gain = 0; p.grank = 0; p.dare = ''; p.nextDare = ''; p.done = false; }
  G = { round: 0, tol: tolFor(1), pools: DARES.map(shuffle), seats: inMatch() };
  assignNext(1); go = false;
  phase = 'intro'; phaseEnds = now + INTRO;
}

function beginDare(now) {
  G.round++; G.tol = tolFor(G.round); go = false;
  for (const p of G.seats) { p.dare = p.nextDare; p.done = false; p.botDoneAt = now + rand(5000, 12000); }
  if (G.round < MAX_ROUNDS) assignNext(G.round + 1);
  for (const p of players.values()) p.lastTilt = now;
  phase = 'dare'; phaseEnds = now + DARE;
}

function endMatch(now) {
  const R = inMatch();
  const vals = R.map(p => (p.out ? p.out : 1e15 - p.meter));        // survivors first, steadier tray breaks ties
  R.forEach((p, i) => {
    p.grank = 1 + vals.filter(v => v > vals[i]).length;
    p.gain = R.length === 1 ? 100 : Math.round(100 - 75 * (p.grank - 1) / (R.length - 1));
    p.total += p.gain;
  });
  go = false; phase = 'matchEnd'; phaseEnds = now + MATCH_END;
}

function tick() {
  const now = clock();
  if (paused) return broadcast(now);
  if (phase === 'intro' && now >= phaseEnds) { phase = 'rest'; phaseEnds = now + REST; }
  else if (phase === 'rest' && now >= phaseEnds) beginDare(now);
  else if (phase === 'dare') {
    const R = inMatch();
    for (const p of R) {                       // a silent phone (asleep, dropped) slowly spills
      if (!p.bot && !p.out && now - p.lastTilt > 1500) report(p, G.tol + 8, 0, now);
    }
    if (R.filter(p => !p.out).length <= (R.length > 1 ? 1 : 0)) endMatch(now);
    else if (go || (auto && (allDone(R) || now >= phaseEnds))) {      // Auto off: only the host's Next ends a round
      go = false;
      for (const p of R) if (!p.out && !p.done) { p.meter += SKIP; if (p.meter >= 1) { p.meter = 1; p.out = now; } }   // dare not done: penalty
      if (G.round >= MAX_ROUNDS || R.filter(p => !p.out).length <= (R.length > 1 ? 1 : 0)) endMatch(now);
      else {
        for (const p of R) if (!p.out && p.done) p.meter = Math.max(0, p.meter - REST_RECOVER);
        phase = 'rest'; phaseEnds = now + REST;
      }
    }
  } else if (phase === 'matchEnd' && now >= phaseEnds && (auto || go)) {
    go = false;
    if (match >= MATCHES) {
      const top = [...players.values()].sort((a, b) => b.total - a.total)[0];
      if (top) { top.wins++; champ = top.id; }
      for (const p of players.values()) p.inR = false;
      phase = 'final'; phaseEnds = now + FINAL;
    } else beginMatch(now);
  } else if (phase === 'final' && now >= phaseEnds) phase = 'lobby';

  for (const p of players.values()) {
    if (!p.bot || now < p.botNext) continue;
    p.botNext = now + 100;
    if (phase === 'dare' && p.inR && !p.out && !p.done && now >= p.botDoneAt) p.done = true;
    const level = phase === 'dare' ? G.round : 0.5;
    p.bn = p.bn * 0.85 + gauss() * (2.2 + 0.9 * level) * p.skill;
    p.br = p.br * 0.85 + gauss() * 4;
    report(p, Math.abs(p.bn), p.br, now);
    if ((p.out || !p.inR) && (phase === 'dare' || phase === 'rest') && Math.random() < 0.02) heckle(p, Math.floor(Math.random() * HECKLES), now);
  }
  if (phase === 'lobby') {
    for (const p of players.values()) if (!p.bot && p.conns <= 0 && now - p.lastSeen > 60000) players.delete(p.id);
  }
  heckles = heckles.filter(h => now - h.at < 3000);
  broadcast(now);
}

function heckle(p, e, now) {
  if (now - p.lastHeckle < 400 || !(e >= 0 && e < HECKLES)) return;
  if (phase === 'lobby') { /* anyone can try the buttons in the lobby */ }
  else if (p.inR && !p.out && (phase === 'dare' || phase === 'rest' || phase === 'intro')) return;   // trays in play cannot heckle
  p.lastHeckle = now;
  heckles.push({ n: ++heckleN, e, hue: p.hue, at: now });
}

function broadcast(now) {
  if (!clients.size) return;
  const msg = 'data: ' + JSON.stringify({
    paused,
    phase, left: phase === 'lobby' ? 0 : Math.max(0, phaseEnds - now), span: phase === 'dare' && auto ? DARE : 0,
    match, matches: MATCHES, rounds: MAX_ROUNDS, auto, waiting: !auto && !go && ((phase === 'dare' && allDone(inMatch())) || (phase === 'matchEnd' && now >= phaseEnds)), round: G.round, tol: phase === 'rest' || phase === 'intro' ? tolFor(G.round + 1) : G.tol,
    champ,
    heckles: heckles.map(h => ({ n: h.n, e: h.e, hue: h.hue })),
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, hue: p.hue, total: p.total, wins: p.wins, gain: p.gain, grank: p.grank,
      inR: p.inR, on: p.conns > 0, dare: (phase === 'dare' ? p.dare : p.nextDare) || '', done: !!p.done, meter: +p.meter.toFixed(3), out: !!p.out, tilt: Math.round(p.tilt), roll: Math.round(p.roll),
    })),
  }) + '\n\n';
  for (const res of clients) res.write(msg);
}

// ------------------------------------------------------------------ http(s)
function lanIp() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    list.filter(n => n.family === 'IPv4' && !n.internal).map(n => ({ name, ip: n.address })));
  return (all.find(n => n.name === 'en0') || all[0] || { ip: 'localhost' }).ip;
}

function loadCert() {
  const key = path.join(__dirname, 'key.pem'), cert = path.join(__dirname, 'cert.pem');
  if (!fs.existsSync(key) || !fs.existsSync(cert)) {
    const base = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '365', '-subj', '/CN=dont-spill'];
    try {
      execFileSync('openssl', [...base, '-addext', `subjectAltName=IP:${lanIp()},DNS:localhost`], { stdio: 'ignore' });
    } catch {
      try { execFileSync('openssl', base, { stdio: 'ignore' }); } catch { return null; }
    }
  }
  try { return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }; } catch { return null; }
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
const tls = MOUNTED ? null : loadCert();   // the hub's host provides HTTPS

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const now = clock();
  if (req.method === 'GET') {
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('screen.html')); }
    if (url.pathname === '/play') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('play.html')); }
    if (url.pathname === '/info') return json(res, req.publicBase ? { url: req.publicBase + '/play', secure: req.publicBase.startsWith('https') }
      : { url: `${tls ? 'https' : 'http'}://${lanIp()}:${PORT}/play`, secure: !!tls });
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
    if (url.pathname === '/next') {            // host: move on now
      if (phase === 'final') phase = 'lobby';
      else if (phase === 'dare') go = true;
      else if (phase !== 'lobby') { phaseEnds = now; go = phase === 'matchEnd'; }
      return json(res, { ok: true });
    }
    if (url.pathname === '/mark') {            // host ticks (or unticks) a player's dare
      const t = players.get(cleanId(b.pid));
      if (t && phase === 'dare' && t.inR && !t.out) t.done = !t.done;
      return json(res, { ok: true });
    }
    if (url.pathname === '/endmatch') { if (phase === 'rest' || phase === 'dare') endMatch(now); return json(res, { ok: true }); }
    if (url.pathname === '/set') {
      const d = b.d > 0 ? 1 : -1;
      if (b.k === 'rounds') MAX_ROUNDS = Math.max(2, Math.min(15, MAX_ROUNDS + d));
      else if (b.k === 'matches') MATCHES = Math.max(1, Math.min(5, MATCHES + d));
      else if (b.k === 'auto') auto = !auto;
      return json(res, { ok: true });
    }
    if (url.pathname === '/stop') { setPause(false); phase = 'lobby'; return json(res, { ok: true }); }
    if (paused && url.pathname !== '/join' && url.pathname !== '/name') return json(res, { ok: true, paused: true });
    if (url.pathname === '/start') { startSession(now); return json(res, { ok: true }); }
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
    if (url.pathname === '/tilt') {
      if (now - p.lastPost >= 50) {
        p.lastPost = now;
        const t = Math.max(0, Math.min(90, +b.t || 0)), r = Math.max(-60, Math.min(60, +b.r || 0));
        report(p, t, r, now);
      }
      return json(res, { ok: true });
    }
    if (url.pathname === '/heckle') { heckle(p, b.e | 0, now); return json(res, { ok: true }); }
  }
  res.writeHead(404); res.end();
}

function ready() {
  for (let i = 0; i < BOTS; i++) addPlayer('bot' + String(i).padStart(4, '0'), true);
  setInterval(tick, 66);
}
if (MOUNTED) { ready(); module.exports = handle; }   // mounted by the shack-night hub under a path
else if (tls) {
  https.createServer(tls, handle).listen(PORT, () => {
    http.createServer(handle).listen(PORT + 1, () => {
      ready();
      console.log(`Big screen:  http://localhost:${PORT + 1}\nPhones join: https://${lanIp()}:${PORT}/play  (tap through the certificate warning once)`);
    });
  });
} else {
  http.createServer(handle).listen(PORT, () => {
    ready();
    console.log('WARNING: could not create a certificate with openssl, so this is plain HTTP.\n' +
      'Phones cannot read their tilt sensors without HTTPS and will use touch mode instead.');
    console.log(`Big screen:  http://localhost:${PORT}\nPhones join: http://${lanIp()}:${PORT}/play`);
  });
}
