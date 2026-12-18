// Shack Night — one app, one port, all the games. Each game is mounted under its own path.
// Run: node server.js   (BOTS=4 adds practice bots to every game)
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');

const HOSTED = !!process.env.PORT;                 // hosts set PORT and provide HTTPS themselves
const PORT = +process.env.PORT || 3000;
const TLS_PORT = 3443;                             // local runs only: phones need https to share tilt sensors
const GAMES = ['games', 'rush', 'spill'];          // folders under ./games, and the URL paths
const NEEDS_HTTPS = ['spill'];
const handlers = Object.fromEntries(GAMES.map(g => [g, require(`./games/${g}/server.js`)]));
const route = new RegExp(`^/(${GAMES.join('|')})(/[^?]*)?(\\?.*)?$`);

function lanIp() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    list.filter(n => n.family === 'IPv4' && !n.internal).map(n => ({ name, ip: n.address })));
  return (all.find(n => n.name === 'en0') || all[0] || { ip: 'localhost' }).ip;
}

// Local runs: a self-made certificate so the tilt game can be opened over https on the Wi-Fi.
function localTls() {
  if (HOSTED) return null;
  const key = path.join(__dirname, 'local-key.pem'), cert = path.join(__dirname, 'local-cert.pem');
  try {
    if (!fs.existsSync(key) || !fs.existsSync(cert)) {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '365',
        '-subj', '/CN=shack-night', '-addext', `subjectAltName=IP:${lanIp()},DNS:localhost`], { stdio: 'ignore' });
    }
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } catch { return null; }
}
const tls = localTls();

const seen = new Set();
function app(req, res) {
  const ip = String(req.socket.remoteAddress).replace('::ffff:', '');
  if (!seen.has(ip)) { seen.add(ip); console.log(new Date().toTimeString().slice(0, 8), 'first request from', ip, req.url); }
  const m = route.exec(req.url);
  if (m) {
    const [, game, rest, query = ''] = m;
    if (!rest) { res.writeHead(302, { Location: `/${game}/${query}` }); return res.end(); }   // pages use relative paths
    const fwd = req.headers['x-forwarded-proto'];
    const proto = fwd ? String(fwd).split(',')[0].trim() : req.socket.encrypted ? 'https' : 'http';
    let host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) host = host.replace(/^[^:]+/, lanIp());   // phones cannot reach "localhost"
    req.url = rest + query;
    req.publicBase = `${proto}://${host}/${game}`;      // the game puts this in its QR code
    if (tls && proto === 'http' && NEEDS_HTTPS.includes(game)) req.publicBase = `https://${lanIp()}:${TLS_PORT}/${game}`;
    return handlers[game](req, res);
  }
  if (req.url === '/' || req.url.startsWith('/?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  if (req.url === '/play') { res.writeHead(302, { Location: '/games/play' }); return res.end(); }   // old QR codes
  res.writeHead(404); res.end('Not found');
}

http.createServer(app).listen(PORT, () => console.log(`Shack Night on http://localhost:${PORT}`));
if (tls) https.createServer(tls, app).listen(TLS_PORT, () => console.log(`Secure address for tilt games: https://${lanIp()}:${TLS_PORT}`));
