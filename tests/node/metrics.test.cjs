'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, newFile, parseLine, weekly, HOUR, DAY, WEEK } = require('../../src/core/usage.cjs');
const { cyclesOf, forecast, summarize } = require('../../src/core/metrics.cjs');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const start = +new Date(2026, 0, 1, 8, 15);
const u = (n) => ({
  input_tokens: n,
  cached_input_tokens: 4,
  output_tokens: 2,
  reasoning_output_tokens: 1,
  total_tokens: n + 2,
});
const event = (t, type, payload) =>
  JSON.stringify({ timestamp: new Date(t).toISOString(), type, payload });
const rec = (id, t = start, n = 10, model = 'alpha') =>
  event(t, 'token_usage_record', { response_id: id, model, usage: u(n) });
const snap = (t, n, last = 5) =>
  event(t, 'event_msg', {
    type: 'token_count',
    info: { total_token_usage: u(n), last_token_usage: u(last) },
  });
const sample = (day, used, end = start + WEEK) => ({ t: start + day * DAY, used, end, account: 'a' });

test('weekly duration in either slot, extra buckets, absent and zero readings', () => {
  const w = { windowDurationMins: 10080, usedPercent: 28, resetsAt: (start + WEEK) / 1000 };
  const a = weekly({ rateLimitsByLimitId: { codex: { primary: w, secondary: null } } });
  const b = weekly({ rateLimits: { primary: { ...w, windowDurationMins: 300 }, secondary: w } });
  assert.deepEqual(a, { used: 28, end: start + WEEK });
  assert.deepEqual(a, b);
  assert.equal(weekly({ primary: { ...w, usedPercent: null } }), null);
  assert.equal(weekly({ limitId: 'other', primary: w }), null);
  assert.equal(weekly({ primary: { ...w, usedPercent: 0 } }).used, 0);
});
test('old snapshots use deltas, duplicates and mirror snapshots never add twice', () => {
  const f = newFile('old');
  [
    snap(start, 90),
    snap(start + 1, 90),
    snap(start + 2, 110),
    snap(start + 3, 9, 9),
    rec('r', start + 4),
    snap(start + 5, 100),
    snap(start + 6, 100),
  ].forEach((x) => parseLine(f, x));
  assert.deepEqual(
    f.rows.map((r) => r.u[4]),
    [7, 20, 11, 12],
  );
  assert.equal(f.repeats, 2);
  assert.equal(f.shadows, 1);
});
test('server clock jitter grouped, earlier reset truncates previous period', () => {
  const end = start + 9 * DAY;
  const s = [sample(0, 0), sample(1, 37, start + WEEK + 1000), sample(2.5, 4, end)];
  const periods = cyclesOf(s);
  assert.equal(periods.length, 2);
  assert.equal(periods[0].end, start + 2 * DAY);
  assert.equal(periods[1].start, periods[0].end);
});
test('a reset estimate 483s late must not strand fresh readings in the same week', () => {
  const end = start + WEEK,
    late = end + 483000;
  const samples = [
    sample(0, 0),
    sample(0.25, 15),
    sample(0.251, 15, late),
    sample(0.252, 15),
    sample(0.32, 22),
  ];
  const last = samples.at(-1);
  const result = summarize({ rows: [], diag: {}, samples }, last.t);
  assert.deepEqual(result.periods, [{ start, end, reset: end }]);
  assert.equal(result.quota.asOf, last.t);
  assert.equal(result.quota.left, 78);
  assert.equal(result.quota.state, 'risk');
  // The first observation can also be the one with the wrong reset time.
  const [week] = cyclesOf(samples.slice(2));
  assert.equal(week.last, last.t);
  assert.equal(week.reset, end);
  assert.equal(week.used, 22);
});
test('a new allowance stays separate and a replay from the prior week cannot replace it', () => {
  const end = start + WEEK,
    next = end + DAY;
  const periods = cyclesOf([
    sample(0, 0),
    sample(0.8, 90),
    sample(1, 1, next),
    sample(1.1, 90, end),
    sample(1.2, 3, next),
  ]);
  assert.equal(periods.length, 2);
  assert.equal(periods[0].end, start + DAY);
  assert.equal(periods[1].used, 3);
  assert.equal(periods[1].n, 2);
  assert.equal(periods[1].reset, next);
});
test('one delayed low sample does not erase the forecast, sustained corrections do', () => {
  const base = [sample(0, 0), sample(0.25, 15), sample(0.31, 21)];
  const low = sample(0.311, 14);
  const recovered = { ...low, t: low.t + 2000, used: 20 };
  const [week] = cyclesOf([...base, low, recovered, sample(0.32, 22)]);
  assert.equal(week.first, start);
  assert.equal(forecast(week, week.last).state, 'risk');
  for (const tail of [[], [{ ...recovered, used: 14 }], [{ ...recovered, t: low.t + HOUR }]]) {
    const [changed] = cyclesOf([...base, low, ...tail]);
    assert.equal(changed.first, low.t);
    assert.equal(changed.used, tail.at(-1)?.used ?? 14);
    assert.equal(forecast(changed, changed.last).state, 'early');
  }
});
test('a real drop in usage with a later reset starts a new window even within 15 minutes', () => {
  const [first, second] = cyclesOf([
    sample(0, 0),
    sample(0.25, 21),
    sample(0.26, 0, start + WEEK + 483000),
  ]);
  assert.equal(second.used, 0);
  assert.equal(first.end, second.start);
});
test('sort by event time, split within the hour, same session can change model and day', () => {
  const f = newFile('test');
  const times = [start - 1, start, start + 17 * HOUR];
  times.forEach((t, i) => parseLine(f, rec('r' + i, t, 10, i === 2 ? 'beta' : 'alpha')));
  const db = summarize({ rows: f.rows, diag: {}, samples: [sample(0, 0)] }, times[2]);
  assert.deepEqual(
    db.data.map((row) => row[1]),
    [0, start, start],
  );
  assert.deepEqual(db.models, ['alpha', 'beta']);
  assert.equal(db.today, 12);
  assert.equal(
    db.data.reduce((a, r) => a + r[9], 0),
    36,
  );
});
test('conditional forecast, short history, stale, depleted and a comfortable budget', () => {
  const c = cyclesOf([sample(0, 0), sample(0.25, 15), sample(0.5, 28)])[0];
  const q = forecast(c, c.last);
  assert.equal(q.state, 'risk');
  assert.equal(q.budget, 72 / 6.5);
  assert.equal(q.rate, 56);
  assert.equal(forecast({ ...c, n: 1 }, c.last).state, 'early');
  assert.equal(forecast(c, c.last + HOUR).state, 'stale');
  assert.equal(forecast({ ...c, used: 100 }, c.last).state, 'empty');
  assert.equal(forecast({ ...c, used: 3 }, c.last).state, 'ok');
  assert.equal(forecast(null).state, 'unknown');
});
test('turns retain terminal state, request sums and measured wall-clock output rates', () => {
  const f = newFile('turn-fixture');
  const put = (time, type, payload) => parseLine(f, event(time, 'event_msg', { type, ...payload }));
  put(start, 'task_started', { turn_id: 'one' });
  parseLine(f, rec('a', start + 1000));
  parseLine(f, rec('b', start + 1800));
  put(start + 1990, 'error', { turn_id: 'one' });
  put(start + 2000, 'task_complete', {
    turn_id: 'one',
    duration_ms: 2000,
    time_to_first_token_ms: 300,
    last_agent_message: 'NEVER_RECORD',
  });
  put(start + 3000, 'task_started', { turn_id: 'two' });
  put(start + 3500, 'turn_aborted', { turn_id: 'two' });
  put(start + 4000, 'task_started', { turn_id: 'three' });
  put(start + 4500, 'turn_failed', { turn_id: 'three' });
  put(start + 5000, 'task_started', { turn_id: 'four' });
  const data = summarize({ rows: f.rows, marks: f.marks, samples: [], diag: {} }, start + 5500);
  assert.deepEqual(
    data.turns.map((r) => r.status),
    ['running', 'failed', 'interrupted', 'completed'],
  );
  const v = data.turns.at(-1);
  assert.equal(v.tps, 2);
  assert.equal(v.total, 24);
  assert.equal(v.requests, 2);
  assert.equal(v.success, true);
  assert.equal(v.firstTokenMs, 300);
  assert.equal(data.turns[1].success, false);
  assert.equal(data.turns[2].total, null);
  assert.equal(JSON.stringify(data).includes('NEVER_RECORD'), false);
  const old = summarize({ rows: f.rows, marks: f.marks, samples: [], diag: {} }, start + 2 * HOUR);
  assert.equal(old.turns[0].status, 'unknown');
});
test('cache percentage weights input volumes, preserves genuine zero and never guesses a missing count', () => {
  const cases = [
    [
      [
        [100, 90],
        [900, 90],
      ],
      18,
    ],
    [[[20, 0]], 0],
    [[[20, 20]], 100],
    [[[0, 0]], null],
    [
      [
        [50, 25],
        [100, undefined],
      ],
      null,
    ],
    [[[100, 101]], null],
  ];
  for (const [pairs, expected] of cases) {
    const f = newFile('fixture');
    parseLine(f, event(start, 'event_msg', { type: 'task_started', turn_id: 'a' }));
    for (const [i, [input, cached]] of pairs.entries())
      parseLine(
        f,
        event(start + 1000 * (i + 1), 'token_usage_record', {
          turn_id: 'a',
          response_id: 'resp-' + i,
          usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: 50 },
        }),
      );
    const turn = summarize({ ...f, diag: {} }, start + 5000).turns[0];
    assert.equal(turn.cacheHitPercent, expected);
    assert.equal(
      turn.input,
      pairs.reduce((n, [i]) => n + i, 0),
    );
    assert.equal(turn.output, pairs.length * 50);
    assert.equal(turn.tps, 50);
  }
});
test('ledger is idempotent, keeps archived turns and handles incomplete records', (t) => {
  const { saveLedger } = require('../../src/core/turns.cjs');
  const root = require('node:os').tmpdir();
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'ledger-'));
  t.after(() => {
    fs.unlinkSync(path.join(dir, 'turns.json'));
    fs.rmdirSync(dir);
  });
  const a = { id: 'test', start, last: start, status: 'running' };
  saveLedger(dir, [a], start);
  saveLedger(dir, [{ ...a, last: start + 1200, status: 'completed', total: 72 }], start + 1200);
  const rows = saveLedger(dir, [], start + 3600);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].total, 72);
  assert.equal(rows[0].status, 'completed');
});
test('plain + Zstd + archived duplicates, UTF-8 split, append and truncation', async (t) => {
  const root = require('node:os').tmpdir();
  fs.mkdirSync(root, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, 'unit-'));
  const live = path.join(tmp, 'sessions'),
    arch = path.join(tmp, 'archived_sessions');
  fs.mkdirSync(live);
  fs.mkdirSync(arch);
  const plain = path.join(live, 'rollout-test.jsonl'),
    packed = path.join(arch, 'rollout-test.jsonl.zst');
  t.after(() => {
    for (const f of [plain, packed]) if (fs.existsSync(f)) fs.unlinkSync(f);
    for (const d of [live, arch, tmp]) fs.rmdirSync(d);
  });
  const part = Buffer.from(rec('b', start + 1, 7, '模型') + '\n');
  const cut = part.indexOf('模型') + 1;
  fs.writeFileSync(plain, Buffer.concat([Buffer.from(rec('a') + '\n'), part.subarray(0, cut)]));
  fs.writeFileSync(packed, zlib.zstdCompressSync(rec('a') + '\n'));
  const a = await scan(tmp);
  assert.equal(a.rows.length, 1);
  assert.equal(a.diag.copies, 1);
  assert.equal(a.diag.failed, 0);
  fs.appendFileSync(plain, part.subarray(cut));
  const b = await scan(tmp, a.cache);
  assert.equal(b.rows.length, 2);
  assert.equal(b.rows[1].model, '模型');
  fs.writeFileSync(plain, '');
  const c = await scan(tmp, b.cache);
  assert.equal(c.rows.length, 1);
  assert.equal(c.rows[0].model, 'alpha');
  assert.equal((await scan(tmp, c.cache)).changed, false);
});
