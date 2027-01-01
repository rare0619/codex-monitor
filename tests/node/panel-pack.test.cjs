'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { buffer } = require('node:stream/consumers');
const { gzipSync, gunzipSync } = require('node:zlib');
const { pack, packStream, servePanel } = require('../../src/core/panel.cjs');

function data(at, count) {
  const models = ['演示🌙', 'demo'];
  return {
    at,
    zone: 'Asia/Shanghai',
    periods: [],
    models,
    quota: { label: '样本不足', left: 75 },
    diag: { files: 3 },
    calls: Array.from({ length: count }, (_, i) => [
      at + i,
      'turn-' + i,
      123,
      23,
      45,
      0,
      168,
      null,
      'standard',
      i % 2,
      '示例项目',
      '会话 · ' + i,
      '账号未标识',
      0,
      1,
      0,
      undefined,
      1,
      0,
      null,
      'Windows',
    ]),
    failures: Array.from({ length: count }, (_, i) => ({
      t: at + i,
      message: '中文消息，含换行\n引号 "、反斜线 \\ 与星星 ✨',
    })),
    turns: Array.from({ length: count }, (_, i) => ({
      id: 'turn-' + i,
      session: '会话 · ' + i,
      project: '示例项目',
      models,
      start: at + i,
      durationMs: 1000,
      total: 168,
      status: 'completed',
      source: i % 2 ? 'WSL' : undefined,
      ignored: 'private test field',
    })),
    get data() {
      throw Error('Hourly aggregates do not belong in the panel snapshot');
    },
  };
}

test('streaming produces exactly the synchronous panel JSON in one gzip member', async () => {
  for (const count of [0, 256, 4097]) {
    const db = data(4242, count);
    const initial = { view: 'turns', query: '气泡 "用量" 🐉', limit: 15 };
    const compressed = await packStream(db, initial);
    assert.ok(Buffer.isBuffer(compressed));
    const json = gunzipSync(compressed);
    assert.deepEqual(json, gunzipSync(pack(db, initial)));
    // ISIZE describes the final member. It must cover the entire response.
    assert.equal(compressed.readUInt32LE(compressed.length - 4), json.length);
    const payload = JSON.parse(json);
    assert.equal(payload.calls.length, count);
    assert.equal(payload.turns.length, count);
    assert.equal(payload.failures.length, count);
    assert.deepEqual(payload.initial, initial);
    assert.ok(!json.includes('private test field'));
    if (count) assert.equal(payload.turns[0].at(-1), 'Windows');
  }
});

async function request(address, etag) {
  const headers = { authorization: 'Bearer ' + address.hash.slice(1) };
  if (etag) headers['If-None-Match'] = etag;
  const req = http.get(address.origin + '/snapshot', { headers, agent: false });
  const [res] = await once(req, 'response');
  return { status: res.statusCode, headers: res.headers, body: await buffer(res) };
}

test('panel reuses supplied gzip bytes, respects ETags and lazily caches the next version', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-test-'));
  const panel = servePanel(path.join(__dirname, '../../src/dashboard'), dir, () => {});
  t.after(() => {
    panel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100 && !panel.url(); i++) await new Promise((r) => setTimeout(r, 10));
  const address = new URL(panel.url());
  assert.equal((await request(address)).status, 503);
  const supplied = gzipSync('{"at":123,"message":"已打包的读数"}', { level: 0 });
  panel.set({ at: 123 }, supplied);
  const first = await request(address);
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-encoding'], 'gzip');
  assert.equal(first.headers.etag, '"123"');
  assert.deepEqual(first.body, supplied);
  const unchanged = await request(address, first.headers.etag);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.etag, first.headers.etag);
  assert.equal(unchanged.body.length, 0);

  const db = data(124, 1025);
  panel.set(db);
  const [fresh, simultaneous] = await Promise.all([
    request(address, first.headers.etag),
    request(address),
  ]);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.etag, '"124"');
  assert.deepEqual(fresh.body, simultaneous.body);
  assert.deepEqual(gunzipSync(fresh.body), gunzipSync(pack(db)));
  db.calls.length = 0;
  assert.deepEqual((await request(address)).body, fresh.body);
});
