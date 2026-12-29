'use strict';
// Assemble only distributable files. Never walk the working directory or the
// user's data directory, even when the package is built on a live installation.
const fs = require('node:fs');
const path = require('node:path');
const { shell } = require('../src/core/panel.cjs');
const root = path.resolve(__dirname, '..');
const manifest = require('../plugin/plugin.json');
const pkg = require('../package.json');
const market = require('../plugin/marketplace.json');
if (
  manifest.name !== pkg.name ||
  manifest.version !== pkg.version ||
  market.plugins[0].name !== manifest.name
)
  throw Error('Package metadata mismatch');
const dist = path.join(root, 'dist');
const target = path.join(dist, 'plugins', manifest.name);

const files = new Map();
function copy(source, dest) {
  files.set(dest, path.join(root, source));
}
copy('plugin/marketplace.json', path.join(dist, '.agents/plugins/marketplace.json'));
for (const name of [
  'server.cjs',
  'mcp.json',
  'plugin.json',
  'assets/icon.png',
  'skills/usage-monitor/SKILL.md',
]) {
  copy('plugin/' + name, path.join(target, name));
}
for (const name of [
  'metrics.cjs',
  'wsl-session.cjs',
  'wsl-history.cjs',
  'usage.cjs',
  'turns.cjs',
  'prices.cjs',
  'price-parser.cjs',
  'price-sync.cjs',
  'api-prices.json',
  'storage.cjs',
  'panel.cjs',
  'errors.cjs',
  'reports.cjs',
])
  copy('src/core/' + name, path.join(target, 'lib', name));
copy('build/CodexMonitor.exe', path.join(target, 'bin/CodexMonitor.exe'));
copy('build/sdk/WebView2-LICENSE.txt', path.join(target, 'bin/WebView2-LICENSE.txt'));
for (const name of ['LICENSE', 'NOTICE.md']) copy(name, path.join(target, name));
const card = path.join(target, 'card.html');
// A local marketplace can survive upgrades. Never ship stale binaries, local
// data or linked files, and never delete the user's unexpected files.
function checkDirectory(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Expected a real directory: ' + dir);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const item = path.join(dir, entry.name);
    if (entry.isDirectory()) checkDirectory(item);
    else if (!entry.isFile() || (!files.has(item) && item !== card))
      throw Error('Unexpected file in dist/. Move it elsewhere before packaging: ' + item);
  }
}
checkDirectory(dist);
for (const [dest, source] of files) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(source, dest);
}
fs.writeFileSync(card, shell(path.join(root, 'src/dashboard')));
console.log('Packaged %s@%s v%s in dist/', manifest.name, market.name, manifest.version);
