'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DAY, HOUR } = require('../../src/core/usage.cjs');
const { openStore, readStore, alias } = require('../../src/core/storage.cjs');
const { summarize } = require('../../src/core/metrics.cjs');
const { quota } = require('../../src/core/reports.cjs');

const A = 'synthetic-account-alpha',
  B = 'synthetic-account-bravo';
const now = Date.now() - 10000,
  end = now + 4 * DAY;
const sample = (used, t = now, account = A, reset = end) => ({ t, used, account, end: reset });

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-quota-'));
  const store = openStore(folder, folder);
  t.after(() => {
    store.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return {
    folder,
    write: (liveQuota, samples = []) =>
      store.ingest({ rows: [], marks: [], samples, diag: {}, liveQuota }),
    read: () => readStore(folder, folder),
  };
}

test('an unchanged poll advances freshness without spending or manufacturing forecast history', (t) => {
  const { write, read, folder } = setup(t);
  write(sample(10, now - 3 * HOUR));
  write(sample(18, now - 2 * HOUR));
  const batch = write(sample(18));
  assert.equal(batch.samples.length, 2);
  const q = summarize(batch, now).quota;
  assert.equal(q.state, 'early');
  assert.equal(q.asOf, now);
  assert.equal(q.budget, 82 / 4);
  assert.equal(q.source, 'account');
  const unchanged = write(undefined);
  assert.deepEqual(unchanged.liveQuota, batch.liveQuota);
  assert.deepEqual(read().liveQuota, { ...sample(18), account: alias(A) });
  assert.equal(summarize(read(), now).quota.asOf, now);
  const db = new DatabaseSync(path.join(folder, 'monitor.sqlite'), { readOnly: true });
  try {
    for (const table of ['requests', 'turns', 'events'])
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    const stored = db.prepare("SELECT value FROM meta WHERE k='liveQuota'").get().value;
    assert.ok(!stored.includes(A));
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM quota').all()).includes(A));
  } finally {
    db.close();
  }
});

test('only matching history contributes to the active account forecast and MCP response', (t) => {
  const { write, read } = setup(t);
  const logs = [
    sample(4, now - 3 * HOUR),
    sample(10, now - HOUR),
    sample(95, now - 100, B),
    sample(98, now + 1, B),
    sample(88, now + 2, ''),
  ];
  const summary = summarize(write(sample(12), logs), now + 10);
  assert.equal(summary.quota.left, 88);
  assert.equal(summary.quota.state, 'ok');
  assert.equal(summary.quota.rate, 4);
  assert.equal(quota(summary).source, 'Codex 账号读数');
  assert.equal(quota(summarize(read(), now + 10)).remainingPercent, 88);
  assert.ok(!JSON.stringify(summary).includes(A));
  const switched = summarize(write(sample(2, now + 1000, B)), now + 1000);
  assert.equal(switched.quota.left, 98);
  assert.equal(switched.quota.state, 'early');
  assert.equal(switched.quota.source, 'account');
  const anonymous = summarize(write(sample(13, now + 2000, null)), now + 2000);
  assert.equal(anonymous.quota.left, 87);
  assert.equal(anonymous.quota.state, 'early');
  assert.equal(anonymous.quota.rate, undefined);
  const count = read().samples.length;
  assert.equal(write(sample(12, now + 3000)).samples.length, count);
});

test('older logs and brief downward replays cannot mask fresh readings or real corrections', (t) => {
  const { write, read } = setup(t);
  write(sample(31));
  const replay = write(undefined, [sample(20, now - 500), sample(23, now + 1000)]);
  assert.equal(summarize(replay, now + 1000).quota.left, 69);
  const newer = summarize(write(undefined, [sample(34, now + 2000)]), now + 2000);
  assert.equal(newer.quota.left, 66);
  assert.equal(newer.quota.source, 'log');
  assert.equal(quota(newer).source, '本机日志最近快照');
  const later = now + 5 * 60000;
  write(undefined, [sample(12, later)]);
  assert.equal(summarize(read(), later).quota.left, 88);
  const correction = summarize(write(sample(9, later + 1)), later + 1);
  assert.equal(correction.quota.source, 'account');
  assert.equal(correction.quota.left, 91);
  assert.equal(correction.quota.state, 'early');
});

test('offline reads keep the last valid timestamp but never show an expired percentage', (t) => {
  const { write, read } = setup(t);
  write(sample(42));
  write(sample(100, now - 100));
  write(sample(-1, now + 1));
  const stale = summarize(read(), now + HOUR);
  assert.equal(stale.quota.state, 'stale');
  assert.equal(stale.quota.asOf, now);
  assert.equal(stale.quota.left, 58);
  const expired = summarize(read(), end);
  assert.equal(expired.quota.left, undefined);
  assert.equal(quota(expired).remainingPercent, undefined);
  const next = summarize(write(undefined, [sample(0, end + 1000, A, end + 7 * DAY)]), end + 1000);
  assert.equal(next.quota.left, 100);
  assert.equal(next.quota.source, 'log');
  assert.equal(next.periods.length, 2);
});

test('explicit sign-out suppresses old account data until a new identified log arrives', (t) => {
  const { write, read } = setup(t);
  write(sample(8), [sample(30, now - 3000, B)]);
  const cleared = write(null);
  assert.equal(cleared.liveQuota, null);
  assert.equal(summarize(read()).quota.state, 'unknown');
  const next = Date.now() + 1000;
  const old = write(undefined, [sample(50, now + 1), sample(12, next, '')]);
  assert.equal(summarize(old, next).quota.left, undefined);
  write(undefined, [sample(14, next + 1, B)]);
  const restored = summarize(read(), next + 1).quota;
  assert.equal(restored.source, 'log');
  assert.equal(restored.left, 86);
  assert.equal(restored.state, 'early');
});
