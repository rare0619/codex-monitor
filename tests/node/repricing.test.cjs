'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const pricing = require('../../src/core/prices.cjs');
const bundled = require('../../src/core/api-prices.json');
const { newFile, parseLine } = require('../../src/core/usage.cjs');
const { openStore, readStore } = require('../../src/core/storage.cjs');
const { summarize } = require('../../src/core/metrics.cjs');
const { liveMeter } = require('../../src/core/active-turn.cjs');

const model = 'gpt-6.3-astra';
const thread = '12340000-1234-7000-8000-000000000123';
const morning = Date.parse(bundled.asOf + 'T08:00:00Z');
function sheet(input, syncedAt = morning) {
  const data = structuredClone(bundled);
  data.models[model].standard[0] = [input, 0.5, 10, 5, 10];
  return { ...data, asOf: new Date(syncedAt).toISOString().slice(0, 10), syncedAt, syncState: 'ok' };
}

function begin(t) {
  const previous = pricing.sheet;
  t.after(() => pricing.setSheet(previous));
  pricing.setSheet(sheet(2));
}

// A single completed turn. 800 normal input, 200 cached input and 50 output
// cost $0.0022 at the initial rate, and $0.0054 after the same-day correction.
function syntheticLog() {
  const log = newFile('rollout-' + thread + '.jsonl');
  const emit = (ms, type, payload) =>
    parseLine(log, JSON.stringify({ timestamp: new Date(morning + ms), type, payload }));
  emit(0, 'session_meta', { id: thread, cwd: 'demo' });
  emit(10, 'event_msg', { type: 'task_started', turn_id: 'one' });
  emit(900, 'token_usage_record', {
    model,
    turn_id: 'one',
    response_id: 'sample-request',
    usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 50, total_tokens: 1050 },
  });
  emit(1010, 'event_msg', { type: 'task_complete', turn_id: 'one', duration_ms: 1000 });
  return { ...log, diag: { files: 1 } };
}

test('revision tracks prices and the context threshold independently of sync timestamps', (t) => {
  begin(t);
  const before = pricing.revision;
  assert.ok(before);
  const tomorrow = sheet(2, morning + 86400000);
  pricing.setSheet(tomorrow);
  assert.equal(pricing.revision, before);
  assert.equal(pricing.sheet.asOf, tomorrow.asOf);
  assert.equal(pricing.sheet.syncedAt, tomorrow.syncedAt);
  const adjusted = sheet(2, tomorrow.syncedAt);
  adjusted.shortUpTo += 1000;
  pricing.setSheet(adjusted);
  assert.notEqual(pricing.revision, before);
  pricing.setSheet(sheet(2));
  assert.equal(pricing.revision, before);
  pricing.setSheet(sheet(6));
  assert.notEqual(pricing.revision, before);
});

function checkSummary(summary, units, usd) {
  assert.equal(summary.calls.length, 1);
  assert.equal(summary.calls[0][7], units);
  assert.equal(summary.data[0][11].units, units);
  assert.equal(summary.turns.length, 1);
  assert.equal(summary.turns[0].total, 1050);
  assert.equal(summary.turns[0].apiEstimateUSD, usd);
  assert.equal(summary.turns[0].priceRevision, pricing.revision);
}

function checkDatabase(dir, units, usd) {
  const db = new DatabaseSync(path.join(dir, 'monitor.sqlite'), { readOnly: true });
  try {
    const requests = db.prepare('SELECT costUnits FROM requests').all();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].costUnits, units);
    const meta = db.prepare("SELECT value FROM meta WHERE k='priceRevision'").get();
    assert.equal(meta?.value, pricing.revision);
    const turns = db.prepare('SELECT estimateUSD, snapshot FROM turns').all();
    assert.equal(turns.length, 1);
    assert.equal(turns[0].estimateUSD, usd);
    const saved = JSON.parse(turns[0].snapshot);
    assert.equal(saved.apiEstimateUSD, usd);
    assert.equal(saved.priceRevision, pricing.revision);
  } finally {
    db.close();
  }
}

test('same-day corrections reprice cached rows, SQLite and the turn ledger without new usage', (t) => {
  begin(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-repricing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = syntheticLog();
  const store = openStore(dir, dir);
  try {
    const cached = store.ingest(log);
    const initial = summarize(cached);
    checkSummary(initial, 22000000, 0.0022);
    store.ledger(initial.turns);
    checkDatabase(dir, 22000000, 0.0022);

    pricing.setSheet(sheet(6, morning + 3600000));
    assert.equal(pricing.sheet.asOf, initial.pricing.asOf);
    // Reuse the exact normalized objects whose quotes were cached by summarize().
    checkSummary(summarize(cached), 54000000, 0.0054);
    const revised = summarize(store.ingest(log));
    checkSummary(revised, 54000000, 0.0054);
    assert.equal(store.ledger(revised.turns)[0].apiEstimateUSD, 0.0054);
    checkDatabase(dir, 54000000, 0.0054);

    // An unused rate can change the price revision without altering this turn's cost.
    const other = sheet(6, morning + 7200000);
    other.models[model].standard[1][0] += 1;
    pricing.setSheet(other);
    const unchanged = summarize(store.ingest(log));
    assert.equal(store.ledger(unchanged.turns)[0].priceRevision, pricing.revision);
    checkDatabase(dir, 54000000, 0.0054);
  } finally {
    store.close();
  }
  checkSummary(summarize(readStore(dir, dir, Infinity)), 54000000, 0.0054);
});

for (const distro of [null, 'DemoLinux']) {
  test(
    (distro ? 'WSL' : 'Windows') + ' reprices the live footer on sample() without a log change',
    async (t) => {
      begin(t);
      const log = syntheticLog();
      summarize(log); // A shared source may already have a cached quote for each row.
      const out = [];
      const meter = liveMeter(
        '',
        (line) => out.push(JSON.parse(line)),
        () => ({ thread, distro }),
        async () => log,
      );
      try {
        await meter.sample(distro ? undefined : log);
        const before = out.at(-1);
        assert.equal(before.replies[0].usd, 0.0022);
        pricing.setSheet(sheet(6, morning + 3600000));
        await meter.sample();
        const after = out.at(-1);
        assert.equal(after.replies[0].usd, 0.0054);
        assert.equal(after.replies[0].total, 1050);
        assert.equal(after.turnRate, before.turnRate);
        assert.equal(after.turnAt, before.turnAt);
      } finally {
        meter.close();
      }
    },
  );
}
