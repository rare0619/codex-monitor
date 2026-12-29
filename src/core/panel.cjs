'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http');
const { randomBytes } = require('node:crypto');
const { gzipSync } = require('node:zlib');

function shell(dir = __dirname) {
  const src = (name) => fs.readFileSync(path.join(dir, 'dashboard.' + name), 'utf8');
  return src('html')
    .replace('<link rel="stylesheet" href="dashboard.css">', () => '<style>' + src('css') + '</style>')
    .replace('<script src="dashboard.js"></script>', () => '<script>' + src('js') + '</script>');
}
// Send only the normalized local display data. The app never receives prompts, paths, account IDs or credentials.
function pack(db, initial = {}) {
  const { at, zone, periods, quota, diag, models, turns, pricing, failures, calls } = db;
  const snapshot = {
    at,
    zone,
    periods,
    quota,
    diag,
    models,
    pricing,
    initial,
    failures,
    calls,
    turns: turns.map((v) => [
      v.id,
      v.session,
      v.project,
      v.models,
      v.start,
      v.end,
      v.durationMs,
      v.firstTokenMs,
      v.status,
      v.input,
      v.cachedInput,
      v.output,
      v.total,
      v.tps,
      v.account,
      v.apiEstimateUSD,
      v.unpricedRequests,
      v.reasoningOutput,
      v.source || 'Windows',
    ]),
  };
  return gzipSync(Buffer.from(JSON.stringify(snapshot)), { level: 1 });
}
function servePanel(dir, folder, refresh, onVisibility = () => {}) {
  const key = randomBytes(32).toString('hex');
  const html = shell(dir);
  let current = null,
    body = null,
    origin = '',
    address = '',
    appearance = 'system';
  const listeners = new Set();
  function setTheme(mode) {
    if (!['light', 'dark', 'system'].includes(mode) || appearance === mode) return;
    appearance = mode;
    for (const client of listeners) client.write(mode + '\n');
  }
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    );
    const end = (code, type, content) => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(content);
    };
    const stop = (code) => end(code, 'text/plain', 'Unavailable');
    if (
      !origin ||
      'http://' + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return stop(403);
    if (req.method === 'GET' && req.url === '/') return end(200, 'text/html; charset=utf-8', html);
    if (req.method === 'GET' && req.url === '/favicon.ico') return end(204, 'image/x-icon', '');
    if (req.headers.authorization !== 'Bearer ' + key) return stop(403);
    if (req.method === 'GET' && req.url === '/appearance') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.write(appearance + '\n');
      listeners.add(res);
      if (listeners.size === 1) onVisibility(true);
      res.once('close', () => {
        if (listeners.delete(res) && !listeners.size) onVisibility(false);
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/snapshot') {
      if (!current) return stop(503);
      if (req.headers['if-none-match'] === '"' + current.at + '"') {
        res.writeHead(304);
        return res.end();
      }
      body ??= pack(current);
      res.setHeader('ETag', '"' + current.at + '"');
      res.setHeader('Content-Encoding', 'gzip');
      return end(200, 'application/json; charset=utf-8', body);
    }
    if (req.method === 'POST' && req.url === '/refresh') {
      refresh();
      return end(202, 'text/plain', 'ok');
    }
    return stop(404);
  });
  server.on('error', () => {
    console.error('Local dashboard unavailable');
  });
  server.listen(0, '127.0.0.1', () => {
    origin = 'http://127.0.0.1:' + server.address().port;
    address = origin + '/#' + key;
    const dest = path.join(folder, 'panel.json');
    fs.writeFileSync(dest + '.tmp', JSON.stringify({ url: address, pid: process.pid }));
    fs.renameSync(dest + '.tmp', dest);
  });
  return {
    set(db) {
      current = db;
      body = null;
    },
    setTheme,
    close() {
      for (const c of listeners) c.end();
      server.close();
    },
    url: () => address,
  };
}
module.exports = { pack, shell, servePanel };
