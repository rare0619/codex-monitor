'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createPriceSync } = require('../../src/core/price-sync.cjs');
const bundled = require('../../src/core/api-prices.json');
const { page } = require('./fixtures/pricing.cjs');

function setup(t, start = new Date(2026, 11, 30, 23, 59, 0)) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-prices-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const state = {
    file: path.join(folder, 'official-prices.json'),
    time: +start,
    calls: [],
    respond: () => new Response(page()),
    open: () =>
      createPriceSync(folder, {
        now: () => state.time,
        request: async (...args) => {
          state.calls.push(args);
          return state.respond();
        },
      }),
  };
  return state;
}

test('one credential-free request per local day across restarts, midnight and sleep', async (t) => {
  const state = setup(t);
  const sync = state.open();
  const check = sync.check();
  assert.equal(sync.sheet.syncState, 'pending');
  assert.equal(sync.sheet.syncedAt, 0);
  await Promise.all([check, sync.check(), sync.check()]);
  assert.equal(sync.sheet.syncState, 'ok');
  assert.equal(sync.sheet.asOf, '2026-12-30');
  assert.equal(sync.sheet.syncedAt, state.time);
  assert.equal(sync.sheet.shortUpTo, 192000);
  assert.equal(sync.sheet.models['demo-2.1'].standard[0][0], 2);
  assert.equal(sync.sheet.source, bundled.source);
  assert.equal(state.calls.length, 1);
  const [url, options] = state.calls[0];
  assert.equal(url, 'https://developers.openai.com/api/docs/pricing.md');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.body, undefined);
  assert.equal(options.headers, undefined);
  assert.ok(options.signal instanceof AbortSignal);
  const next = state.open();
  await next.check();
  assert.deepEqual(next.sheet, sync.sheet);
  assert.equal(state.calls.length, 1);
  state.time += 60001;
  state.respond = () => new Response(page().replace('$2 ', '$3 '));
  await next.check();
  assert.equal(next.sheet.asOf, '2026-12-31');
  assert.equal(next.sheet.models['demo-2.1'].standard[0][0], 3);
  await sync.check();
  assert.deepEqual(sync.sheet, next.sheet);
  assert.equal(state.calls.length, 2);
  state.time += 3 * 86400000;
  await next.check();
  assert.equal(state.calls.length, 3);
  assert.equal(next.sheet.asOf, '2027-01-03');
});

test('competing collectors share the lock and recover from an interrupted writer', async (t) => {
  const state = setup(t);
  const writer = state.open(),
    peer = state.open();
  const lock = state.file + '.lock';
  fs.writeFileSync(lock, 'old process');
  const old = new Date(Date.now() - 3 * 60000);
  fs.utimesSync(lock, old, old);
  const pending = Promise.withResolvers();
  state.respond = () => pending.promise;
  const done = writer.check();
  await peer.check();
  assert.equal(state.calls.length, 1);
  assert.equal(peer.sheet.syncState, 'pending');
  pending.resolve(new Response(page()));
  await done;
  assert.ok(!fs.existsSync(lock));
  await peer.check();
  assert.deepEqual(peer.sheet, writer.sheet);
  assert.equal(state.calls.length, 1);
});

test('failure leaves verified prices intact, persists retry delay and recovers after one hour', async (t) => {
  const state = setup(t);
  const sync = state.open();
  await sync.check();
  const verified = fs.readFileSync(state.file, 'utf8');
  const old = sync.sheet;
  state.time += 60000;
  state.respond = () => new Response('<html>maintenance</html>');
  await sync.check();
  assert.equal(sync.sheet.syncState, 'failed');
  assert.equal(sync.sheet.syncedAt, old.syncedAt);
  assert.deepEqual(sync.sheet.models, old.models);
  assert.equal(fs.readFileSync(state.file, 'utf8'), verified);
  const peer = state.open();
  state.time += 3600000 - 1;
  await peer.check();
  assert.equal(peer.sheet.syncState, 'failed');
  assert.equal(state.calls.length, 2);
  state.time++;
  state.respond = () => new Response(page());
  await peer.check();
  assert.equal(peer.sheet.syncState, 'ok');
  assert.equal(peer.sheet.syncedAt, state.time);
  assert.equal(state.calls.length, 3);
  await sync.check();
  assert.deepEqual(sync.sheet, peer.sheet);
});

test('an incomplete cache and invalid responses never replace the bundled fallback', async (t) => {
  const state = setup(t);
  fs.writeFileSync(state.file, JSON.stringify({ syncedAt: state.time, models: {}, shortUpTo: 1 }));
  const sync = state.open();
  let attempts = 0;
  for (const respond of [
    () => {
      throw new Error('offline');
    },
    () => new Response(page(), { status: 503 }),
    () => new Response(page(), { headers: { 'content-length': '1048577' } }),
    () => new Response(page() + ' '.repeat(1048576)),
    () => new Response(page().replace('1M tokens', '1K tokens')),
  ]) {
    state.respond = respond;
    await sync.check();
    await sync.check();
    assert.equal(state.calls.length, ++attempts);
    assert.equal(sync.sheet.syncState, 'failed');
    assert.equal(sync.sheet.syncedAt, 0);
    assert.deepEqual(sync.sheet.models, bundled.models);
    state.time += attempts === 1 ? 60000 : 3600000;
  }
  state.respond = () => new Response(page());
  await sync.check();
  assert.equal(sync.sheet.syncState, 'ok');
  const corrupted = JSON.parse(fs.readFileSync(state.file, 'utf8'));
  corrupted.models['demo-mini'].standard[0][0] = 123;
  fs.writeFileSync(state.file, JSON.stringify(corrupted));
  const reopened = state.open();
  assert.equal(reopened.sheet.syncState, 'bundled');
  await reopened.check();
  assert.equal(reopened.sheet.models['demo-mini'].standard[0][0], 0.2);
});
