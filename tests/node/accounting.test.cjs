'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs');
const { quote, usd, summary, emptyCost, addQuote } = require('../../src/core/prices.cjs');
const { newFile, parseLine } = require('../../src/core/usage.cjs');
const { openStore, readStore } = require('../../src/core/storage.cjs');
const { summarize } = require('../../src/core/metrics.cjs');
const { cleanError } = require('../../src/core/errors.cjs');
const { servePanel } = require('../../src/core/panel.cjs');
const fees = (i, c, o) => [i, c, o, 0, i + o];
const astra = 'gpt-6.3-astra';
function scratch(t) {
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'accounting-'));
  t.after(() => {
    for (const name of fs.readdirSync(folder)) {
      if (!/^(monitor\.sqlite(-shm|-wal)?|turns\.json|panel\.json)$/.test(name))
        throw Error('Unexpected temporary artifact');
      fs.unlinkSync(path.join(folder, name));
    }
    fs.rmdirSync(folder);
  });
  return folder;
}
test('272K includes cached input, long changes all charges, Fast is priority', () => {
  const a = quote(astra, fees(272000, 270000, 100), 'default');
  assert.equal(a.long, false);
  assert.equal(usd(a.units), 0.128);
  const b = quote(astra, fees(272001, 270000, 100), 'default');
  assert.equal(b.long, true);
  assert.equal(usd(b.units), 0.254016);
  assert.equal(quote(astra, fees(272001, 270000, 100), 'priority').units, b.units * 2);
  assert.equal(
    quote(astra, fees(1000, 100, 3), 'fast').units,
    quote(astra, fees(1000, 100, 3), 'priority').units,
  );
});
test('uncached, read, write and output are mutually exclusive; reasoning is not added again', () => {
  const usage = fees(2000, 1000, 500);
  usage.write = 300;
  usage[3] = 400;
  const a = quote(astra, usage, 'standard');
  assert.deepEqual(a.fees.map(usd), [0.0056, 0.0004, 0.02, 0.003]);
  usage.retention = '12h';
  assert.equal(usd(quote(astra, usage, 'standard').units), 0.032);
  assert.equal(usd(quote('gpt-6-luna', fees(1, 1, 0), 'standard').units), 0.00000001);
  assert.equal(quote('gpt-5.5', usage, 'default').units, null);
});
test('unpriced requests remain unpriced and excluded from totals', () => {
  const x = emptyCost();
  for (const q of [quote('unknown', fees(100, 0, 1)), quote(astra, fees(100, 0, 1), 'unlisted')])
    addQuote(x, q, 101);
  assert.equal(summary(x).apiEstimateUSD, null);
  const u = fees(100, 100, 1);
  u.knownCache = false;
  assert.equal(quote(astra, u).units, null);
  addQuote(x, quote(astra, fees(100, 50, 1)), 101);
  assert.equal(summary(x).unpricedTokens, 202);
  assert.equal(summary(x).pricedRequests, 1);
  assert.equal(summary(x).apiEstimateUSD, 0.00046);
});
test('SQLite persists individual calls, isolates profiles, reprices before summing, de-duplicates terminal replay', (t) => {
  const dir = scratch(t),
    f = newFile('example'),
    now = Date.now();
  function emit(type, payload, time = now) {
    parseLine(f, JSON.stringify({ type, payload, timestamp: new Date(time) }));
  }
  emit('session_meta', {
    id: 'aaaaaaaa-1234-2345-1234-bbbbbbbbbbbb',
    cwd: 'D:\\private-root\\test',
    creator_account_id: 'raw-secret-account',
  });
  emit('event_msg', { type: 'task_started', turn_id: 'test-turn' }, now - 2000);
  emit('event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model: astra, service_tier: 'priority' },
  });
  emit('event_msg', {
    type: 'item_completed',
    turn_id: 'test-turn',
    item: { type: 'Reasoning' },
    started_at_ms: now - 800,
  });
  for (let i = 0; i < 2; i++)
    emit('token_usage_record', {
      turn_id: 'test-turn',
      response_id: 'r' + i,
      usage: {
        input_tokens: 150000,
        cached_input_tokens: 140000,
        output_tokens: 200,
        total_tokens: 150200,
      },
    });
  for (let i = 0; i < 2; i++)
    emit(
      'event_msg',
      {
        type: 'task_complete',
        turn_id: 'test-turn',
        duration_ms: 2000,
        error: { message: 'network timeout https://example.com/private request_id=token123' },
      },
      now + i,
    );
  const batch = { ...f, diag: { files: 1 } };
  const store = openStore(dir, 'profile');
  try {
    const db = summarize(store.ingest(batch));
    store.ledger(db.turns);
    store.ledger(db.turns);
    assert.equal(db.turns.length, 1);
    assert.equal(db.failures.length, 1);
    assert.equal(db.failures[0].state, 'failed');
    assert.equal(db.turns[0].apiEstimateUSD, 0.576);
    assert.equal(db.calls[0][19], 800);
    assert.equal(db.calls[0][8], 'fast');
    assert.equal(db.data[0][11].long, 0);
    assert.ok(!/raw-secret-account|private-root|example.com|token123/.test(JSON.stringify(db)));
    assert.equal(readStore(dir, 'other-profile'), null);
  } finally {
    store.close();
  }
  const again = openStore(dir, 'profile');
  try {
    assert.equal(again.ingest(batch).rows.length, 2);
    assert.equal(readStore(dir, 'profile').rows.length, 2);
  } finally {
    again.close();
  }
});
test('failure details are sanitized; retries are distinct from final failures', () => {
  const v = cleanError({
    message:
      'stream idle timeout sk-example-secret https://test.dev/path abc@example.com 127.0.0.1:5000 request id: 123',
  });
  assert.equal(v.category, '断流超时');
  assert.doesNotMatch(v.message, /example-secret|test.dev|127\.0\.0|example.com|123/);
  const m = { turn: 'a', session: 'a', duration: null, project: 'foo' };
  const d = summarize({
    rows: [],
    samples: [],
    marks: [
      { ...m, t: 1, state: 'retry', failure: v },
      { ...m, t: 2, state: 'completed' },
    ],
  });
  assert.equal(d.failures[0].state, 'retry');
  assert.equal(d.turns[0].status, 'completed');
});
test('panel is loopback only and rejects unauthorized or cross-origin reads', async (t) => {
  const folder = scratch(t),
    seen = [],
    panel = servePanel(
      path.join(__dirname, '../../src/dashboard'),
      folder,
      () => {},
      (v) => seen.push(v),
    );
  try {
    for (let i = 0; i < 30 && !panel.url(); i++) await new Promise((r) => setTimeout(r, 10));
    const addr = new URL(panel.url());
    assert.equal(addr.hostname, '127.0.0.1');
    panel.set({ at: 1, turns: [], calls: [], failures: [] });
    const url = addr.origin + '/snapshot',
      authorization = 'Bearer ' + addr.hash.slice(1);
    assert.equal((await fetch(url)).status, 403);
    assert.equal(
      (await fetch(url, { headers: { authorization, origin: 'https://example.org' } })).status,
      403,
    );
    assert.equal((await (await fetch(url, { headers: { authorization } })).json()).at, 1);
    const appearance = addr.origin + '/appearance';
    assert.equal((await fetch(appearance)).status, 403);
    assert.equal(
      (await fetch(appearance, { headers: { authorization, origin: 'https://example.org' } })).status,
      403,
    );
    panel.setTheme('light');
    const stream = await fetch(appearance, {
      headers: { authorization },
      signal: AbortSignal.timeout(3600),
    });
    const reader = stream.body.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    try {
      assert.equal(await read(), 'light\n');
      assert.deepEqual(seen, [true]);
      panel.setTheme('light');
      panel.setTheme('anything');
      panel.setTheme('dark');
      assert.equal(await read(), 'dark\n');
      panel.setTheme('system');
      assert.equal(await read(), 'system\n');
    } finally {
      await reader.cancel();
    }
    for (let i = 0; i < 30 && seen.length === 1; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(seen, [true, false]);
  } finally {
    panel.close();
  }
});
