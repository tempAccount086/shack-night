// Copies the latest game files from the three separate projects into ./games.
// Run after changing a game: node sync.js
const fs = require('fs'), path = require('path');
const SRC = { games: 'crab-race', rush: 'shack-rush', spill: 'dont-spill' };
for (const [name, project] of Object.entries(SRC)) {
  const from = path.join(__dirname, '..', project), to = path.join(__dirname, 'games', name);
  fs.mkdirSync(to, { recursive: true });
  for (const f of ['server.js', 'screen.html', 'play.html']) fs.copyFileSync(path.join(from, f), path.join(to, f));
  console.log(`${project} -> games/${name}`);
}
