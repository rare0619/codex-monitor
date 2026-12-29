'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const path = require('node:path'),
  fs = require('node:fs'),
  z = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { scan, WEEK } = require('../../src/core/usage.cjs');
const { historyReader, combine } = require('../../src/core/wsl-history.cjs');
const { openStore, readStore } = require('../../src/core/storage.cjs');
const { summarize } = require('../../src/core/metrics.cjs');
const { report, history } = require('../../src/core/reports.cjs');
const { pack } = require('../../src/core/panel.cjs');

const time = Date.now() - 30000;
const event = (at, type, payload) => JSON.stringify({ timestamp: new Date(at), type, payload }) + '\n';
function logs(id, project, rate, err = false) {
  const at = time + (id === 'desk' ? 0 : 500);
  return (
    event(at, 'session_meta', { id, cwd: project, creator_account_id: 'test-user' }) +
    event(at, 'event_msg', { type: 'task_started', turn_id: id + '-turn' }) +
    event(at + 500, 'token_usage_record', {
      turn_id: id + '-turn',
      response_id: id,
      model: 'gpt-6.3-astra',
      usage: {
        input_tokens: rate,
        cached_input_tokens: rate / 2,
        output_tokens: 10,
        total_tokens: rate + 10,
      },
    }) +
    event(at + 500, 'event_msg', {
      type: 'token_count',
      rate_limits: {
        limit_id: 'codex',
        primary: {
          window_minutes: 10080,
          used_percent: rate === 100 ? 37 : 39,
          resets_at: Math.floor((time + WEEK - 2000) / 1000),
        },
      },
    }) +
    event(at + 1400, 'event_msg', {
      type: err ? 'turn_failed' : 'task_complete',
      duration_ms: 1400,
      turn_id: id + '-turn',
      ...(err ? { error: 'request timeout' } : {}),
    })
  );
}
function setup(t) {
  const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'combined-'));
  const win = path.join(base, 'win'),
    ubuntu = path.join(base, 'ubuntu'),
    dir = path.join(base, 'store');
  const dirs = [
    win,
    ubuntu,
    dir,
    path.join(win, 'sessions'),
    path.join(ubuntu, 'sessions'),
    path.join(ubuntu, 'archived_sessions'),
  ];
  for (const d of dirs) fs.mkdirSync(d);
  const desk = path.join(win, 'sessions', 'rollout-desk.jsonl');
  const wsl = path.join(ubuntu, 'sessions', 'rollout-wsl.jsonl');
  const archive = path.join(ubuntu, 'archived_sessions', 'rollout-copy.jsonl.zst');
  const data = logs('desk', 'D:\\code\\Common', 100);
  fs.writeFileSync(desk, data);
  fs.writeFileSync(wsl, logs('linux', '/mnt/d/code/Common', 200, true));
  fs.writeFileSync(archive, z.zstdCompressSync(Buffer.from(data)));
  t.after(() => {
    for (const f of [
      desk,
      wsl,
      archive,
      ...['monitor.sqlite', 'monitor.sqlite-shm', 'monitor.sqlite-wal'].map((n) => path.join(dir, n)),
    ])
      if (fs.existsSync(f)) fs.unlinkSync(f);
    for (const d of [...dirs.reverse(), base]) fs.rmdirSync(d);
  });
  const remote = historyReader({ list: async () => ['Ubuntu'], root: async () => ubuntu });
  return { win, dir, remote, wsl };
}
test('Windows + WSL agree at request, cycle, project, cost, turn, error and chart level without double-counting copies', async (t) => {
  const { win, remote, dir } = setup(t);
  const local = await scan(win),
    other = await remote(),
    both = combine(local, other);
  assert.equal(both.rows.length, 2);
  assert.equal(both.diag.copies, 1);
  assert.equal(both.diag.packed, 1);
  assert.equal(both.samples.length, 2);
  const store = openStore(dir, win);
  try {
    const data = summarize(store.ingest(both));
    assert.deepEqual(data.diag.sources, { Windows: 110, WSL: 210 });
    assert.equal(data.quota.left, 61);
    assert.equal(data.failures.length, 1);
    assert.equal(data.failures[0].source, 'WSL');
    assert.equal(data.turns.length, 2);
    const all = report(data, { period: 'all', groupBy: 'source' }).summary;
    assert.equal(all.totals.total, 320);
    assert.deepEqual(
      all.rows.map((x) => [x.name, x.total]),
      [
        ['WSL', 210],
        ['Windows', 110],
      ],
    );
    assert.equal(report(data, { period: 'all', groupBy: 'project' }).summary.groups, 1);
    assert.equal(report(data, { period: 'cycle' }).summary.totals.total, 320);
    for (const p of ['day', 'week', 'month', '7', '30', 'all']) {
      const totals = ['Windows', 'WSL'].map(
        (source) => report(data, { period: p, source }).summary.totals,
      );
      const combined = report(data, { period: p }).summary.totals;
      assert.equal(totals[0].total + totals[1].total, combined.total);
      assert.ok(
        Math.abs(totals[0].apiEstimateUSD + totals[1].apiEstimateUSD - combined.apiEstimateUSD) < 1e-9,
      );
    }
    assert.equal(history(data, { source: 'WSL' }).totalKnownTokens, 210);
    const panel = JSON.parse(z.gunzipSync(pack(data)));
    assert.deepEqual(
      panel.calls.map((v) => v[20]),
      ['Windows', 'WSL'],
    );
    assert.deepEqual(
      panel.turns.map((v) => v[18]),
      ['WSL', 'Windows'],
    );
    assert.equal(store.fileIndex().size, 2);
  } finally {
    store.close();
  }
});
test('committed files survive a restart and a stopped WSL distribution, appends and repeat imports are idempotent', async (t) => {
  const { win, dir, wsl, remote } = setup(t);
  const local = await scan(win);
  let store = openStore(dir, win);
  try {
    store.ingest(combine(local, await remote()));
    store.close();
    store = openStore(dir, win);
    const unchanged = await remote(store.fileIndex());
    assert.equal(unchanged.diag.read, 0);
    assert.equal(store.ingest(combine(local, unchanged)).rows.length, 2);
    fs.appendFileSync(
      wsl,
      event(time + 2000, 'token_usage_record', {
        response_id: 'additional',
        turn_id: 'linux-turn',
        usage: { input_tokens: 30, output_tokens: 5 },
      }),
    );
    const changed = await remote(store.fileIndex());
    assert.equal(changed.diag.read, 1);
    const sum = (batch) => summarize(batch).calls.reduce((n, r) => n + r[6], 0);
    assert.equal(sum(store.ingest(combine(local, changed))), 355);
    assert.equal(sum(store.ingest(combine(local, await remote()))), 355);
    const offline = await historyReader({ list: async () => [] })(store.fileIndex());
    assert.equal(sum(store.ingest(combine(local, offline))), 355);
    assert.equal(sum(readStore(dir, win)), 355);
  } finally {
    store.close();
  }
});
test('old SQLite records keep their Windows classification, a failed commit cannot mark a WSL file as imported', async (t) => {
  const { win, dir, remote } = setup(t);
  const local = await scan(win);
  let store = openStore(dir, win);
  store.ingest(local);
  store.close();
  const old = new DatabaseSync(path.join(dir, 'monitor.sqlite'));
  old.exec(
    'ALTER TABLE requests DROP COLUMN source;ALTER TABLE events DROP COLUMN source;PRAGMA user_version=2',
  );
  old.close();
  store = openStore(dir, win);
  try {
    const incoming = combine(local, await remote());
    const faulty = { ...incoming, index: [...incoming.index, { key: 'x', stamp: null, errors: 0 }] };
    assert.throws(() => store.ingest(faulty));
    assert.equal(store.fileIndex().size, 0);
    assert.equal(readStore(dir, win).rows.length, 1);
    const db = summarize(store.ingest(incoming));
    assert.deepEqual(db.diag.sources, { Windows: 110, WSL: 210 });
  } finally {
    store.close();
  }
});
