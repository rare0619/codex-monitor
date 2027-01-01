'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http');
const { randomBytes } = require('node:crypto');
const { createGzip, gzipSync } = require('node:zlib');
const { pipeline } = require('node:stream/promises');

function shell(dir = __dirname) {
  const src = (name) => fs.readFileSync(path.join(dir, 'dashboard.' + name), 'utf8');
  // The installed WebView keeps the icon beside the HTML. Embed it for
  // chat cards and the local HTTP panel, which have no asset directory.
  const html = src('html');
  const icon = html.includes('../../plugin/assets/icon.png') ? '../../plugin/assets/icon.png' : 'icon.png';
  const data = fs.readFileSync(path.join(dir, icon)).toString('base64');
  return html
    .replaceAll('"' + icon + '"', '"data:image/png;base64,' + data + '"')
    .replace('<link rel="stylesheet" href="dashboard.css">', () => '<style>' + src('css') + '</style>')
    .replace('<script src="dashboard.js"></script>', () => '<script>' + src('js') + '</script>');
}
// Send only the normalized local display data. The app never receives prompts, paths, account IDs or credentials.
function snapshot(db, initial) {
  const { at, zone, periods, quota, diag, models, turns, pricing, failures, calls } = db;
  return { at, zone, periods, quota, diag, models, pricing, initial, failures, calls, turns };
}
function turnRow(v) {
  return [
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
  ];
}
function pack(db, initial = {}) {
  const payload = snapshot(db, initial);
  payload.turns = payload.turns.map(turnRow);
  return gzipSync(JSON.stringify(payload), { level: 1 });
}

// Each slice is a complete JSON array, so commas and surrogate pairs never
// need to be split by hand. Only the enclosing brackets are shared by slices.
function* jsonChunks(payload) {
  let prefix = '{';
  for (const [key, value] of Object.entries(payload)) {
    if (!Array.isArray(value)) {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) continue;
      yield Buffer.from(prefix + JSON.stringify(key) + ':' + encoded);
    } else {
      yield Buffer.from(prefix + JSON.stringify(key) + ':[');
      for (let i = 0; i < value.length; i += 256) {
        const group = value.slice(i, i + 256);
        const encoded = JSON.stringify(key === 'turns' ? group.map(turnRow) : group);
        yield Buffer.from((i ? ',' : '') + encoded.slice(1, -1));
      }
      yield Buffer.from(']');
    }
    prefix = ',';
  }
  yield Buffer.from('}');
}
async function packStream(db, initial = {}) {
  const output = [];
  // A single compressor applies backpressure to the generator. The only
  // full-size intermediate retained here is the compressed response.
  await pipeline(jsonChunks(snapshot(db, initial)), createGzip({ level: 1 }), async (source) => {
    for await (const chunk of source) output.push(chunk);
  });
  return Buffer.concat(output);
}
function servePanel(dir, folder, refresh, onVisibility = () => {}) {
  const key = randomBytes(32).toString('hex');
  const html = shell(dir);
  let current = null,
    origin = '',
    address = '',
    appearance = 'system';
  const listeners = new Set();
  function setTheme(mode) {
    if (!['light', 'dark', 'system'].includes(mode) || appearance === mode) return;
    appearance = mode;
    for (const client of listeners) client.write(mode + '\n');
  }
  const server = http.createServer(async (req, res) => {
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
      // Keep the version and payload together if set() runs during compression.
      const entry = current;
      if (!entry) return stop(503);
      const etag = '"' + entry.at + '"';
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        return res.end();
      }
      if (!entry.body) {
        try {
          entry.pending ??= packStream(entry.source);
          entry.body = await entry.pending;
          entry.source = null;
        } catch {
          return stop(503);
        } finally {
          entry.pending = null;
        }
      }
      res.setHeader('Content-Encoding', 'gzip');
      return end(200, 'application/json; charset=utf-8', entry.body);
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
    set(db, compressed = null) {
      current = db && {
        at: db.at,
        body: compressed,
        source: compressed ? null : snapshot(db, {}),
      };
    },
    setTheme,
    close() {
      for (const c of listeners) c.end();
      server.close();
    },
    url: () => address,
  };
}
module.exports = { pack, packStream, shell, servePanel };
