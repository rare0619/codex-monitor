'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { newFile, parseLine } = require('../../src/core/usage.cjs');
const { currentTurn, resolveRoute, routeReader, liveMeter } = require('../../src/core/active-turn.cjs');
const a = '10000000-1111-2222-3333-4444deadbeef';
const b = '20000000-1111-2222-3333-4444deadbeef';
const route = (id) => '/local/' + id;
const local = (thread) => (thread ? { thread, distro: null } : null);
function sample(thread, start, rate) {
  const f = newFile('rollout-' + thread + '.jsonl');
  function push(t, type, payload) {
    parseLine(f, JSON.stringify({ timestamp: new Date(t), type, payload }));
  }
  push(start, 'session_meta', { id: thread, session_id: a });
  push(start, 'event_msg', { type: 'task_started', turn_id: 'same-turn' });
  push(start + 1000, 'token_usage_record', {
    usage: { input_tokens: rate * 4, cached_input_tokens: 3, output_tokens: rate },
    turn_id: 'same-turn',
  });
  return f;
}
function source() {
  const one = sample(a, 1000, 10),
    two = sample(b, 3000, 7);
  return { rows: [...one.rows, ...two.rows], marks: [...one.marks, ...two.marks] };
}
test('route gate excludes settings, drafts, unknown hosts and ambiguous owners', () => {
  assert.deepEqual(resolveRoute([{ route: route(a) }]), local(a));
  assert.deepEqual(resolveRoute([{ route: route(b) + '?hostId=local' }]), local(b));
  for (const other of [
    '/settings',
    '/settings/general',
    '/new',
    '/home',
    '/local/draft',
    '/local/' + a + '?hostId=remote-wsl',
    '/settings/local/' + a,
    '',
    null,
  ]) {
    assert.equal(resolveRoute([{ route: other }]), null);
  }
  assert.equal(resolveRoute([{ route: route(a) }, { route: route(b) }]), null);
  assert.equal(resolveRoute([]), null);
});
test('same session, turn and display suffix still cannot mix two threads', () => {
  const batch = source();
  assert.equal(currentTurn(batch, a, 5000).turnRate, 10);
  assert.equal(currentTurn(batch, a, 5000).turnCacheHitPercent, 7.5);
  assert.equal(currentTurn(batch, b, 5000).turnRate, 7);
  assert.equal(currentTurn(batch, b).turnInput, 28);
  assert.equal(currentTurn(batch, b).turnOutput, 7);
  assert.equal(currentTurn(batch, 'missing'), null);
  batch.marks.push({ t: 6100, session: a, thread: a, turn: 'next', state: 'started' });
  batch.rows.push({ ...batch.rows[0], t: 9100 }); // A late event for the old turn
  const current = currentTurn(batch, a, 10000);
  assert.equal(current.turnRate, null);
  assert.equal(current.turnState, 'running');
  assert.equal(current.turnInput, null);
});
test('switching without new log writes clears old data and invalidates stale hit regions', () => {
  let id = a;
  const pushed = [];
  const meter = liveMeter(
    '',
    (s) => pushed.push(JSON.parse(s)),
    () => local(id),
  );
  try {
    meter.sample(source());
    id = null;
    meter.sample();
    id = b;
    meter.sample();
    id = a;
    meter.sample();
    assert.deepEqual(
      pushed.map((v) => v?.turnRate ?? null),
      [10, null, 7, 10],
    );
    assert.notEqual(pushed[0].view, pushed[3].view);
    assert.ok(!JSON.stringify(pushed).includes(a));
  } finally {
    meter.close();
  }
});
test('desktop route read is read-only, ignores signed-out history and handles missing data', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'thread-test-'));
  const file = path.join(dir, '.codex-global-state.sqlite');
  const read = routeReader(dir);
  assert.equal(read(), null);
  const db = new DatabaseSync(file);
  try {
    db.exec(
      'CREATE TABLE settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key)) WITHOUT ROWID',
    );
    const write = db.prepare("INSERT OR REPLACE INTO settings VALUES(?,'desktop-last-route-v1',?)");
    write.run('electron-owner-atoms:signed-out', JSON.stringify({ route: route(b) }));
    write.run('electron-owner-atoms:current', JSON.stringify({ route: route(a) }));
    const before = fs.readFileSync(file);
    assert.deepEqual(read(), local(a));
    assert.deepEqual(fs.readFileSync(file), before);
    write.run('electron-owner-atoms:current', JSON.stringify({ route: '/settings' }));
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(file, future, future);
    assert.equal(read(), null);
    write.run('electron-owner-atoms:current', JSON.stringify(route(b)));
    const later = new Date(Date.now() + 4000);
    fs.utimesSync(file, later, later);
    assert.deepEqual(read(), local(b));
    write.run('electron-owner-atoms:current', JSON.stringify('/settings'));
    const end = new Date(Date.now() + 6000);
    fs.utimesSync(file, end, end);
    assert.equal(read(), null);
  } finally {
    db.close();
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});

const remote = (thread) => ({ distro: 'Ubuntu-22.04', thread });
test('WSL routes are explicit, local paths, SSH, duplicate hosts and invalid distro names are rejected', () => {
  for (const host of ['remote-wsl:Ubuntu-22.04', 'remote-wsl%3AUbuntu-22.04']) {
    assert.deepEqual(resolveRoute([{ route: route(a) + '?hostId=' + host }]), remote(a));
  }
  for (const host of [
    'remote-wsl%3A..',
    'remote-wsl%3A-x',
    'remote-wsl:Ubuntu%5Cadmin',
    'remote-wsl:Ubuntu/../x',
    'remote-ssh:remote',
    'local&hostId=local',
    'remote-wsl:Ubuntu&hostId=local',
  ]) {
    assert.equal(resolveRoute([{ route: route(a) + '?hostId=' + host }]), null);
  }
});
test('only terminal zero usage interruptions can show the last measured turn for this exact thread', () => {
  const src = source();
  src.marks.push({
    t: 2300,
    session: a,
    thread: a,
    turn: 'same-turn',
    state: 'completed',
    duration: 1000,
  });
  const next = { session: a, thread: a, turn: 'empty', t: 6200 };
  src.marks.push({ ...next, state: 'started' });
  assert.equal(currentTurn(src, a, 6900).turnRate, null);
  src.marks.push({ ...next, t: 7000, state: 'interrupted' });
  const previous = currentTurn(src, a, 7200);
  assert.equal(previous.prior, true);
  assert.equal(previous.turnRate, 10);
  assert.equal(previous.turnInput, 40);
  assert.equal(currentTurn(src, b, 7200).prior, false);
  src.rows.push({ ...src.rows[0], id: 'new-response', turn: 'empty', t: 6500 });
  assert.equal(currentTurn(src, a, 7200).prior, false);
});
test('late WSL result cannot replace a local conversation, another host or Settings', async () => {
  let target = remote(a),
    release;
  const out = [];
  const meter = liveMeter(
    '',
    (s) => out.push(JSON.parse(s)),
    () => target,
    () => new Promise((r) => (release = r)),
  );
  try {
    const pending = meter.sample(source());
    await Promise.resolve();
    target = local(a);
    meter.sample();
    assert.equal(out.at(-1).turnRate, 10);
    release(sample(a, 2000, 33));
    await pending;
    assert.equal(out.at(-1).turnRate, 10);
    target = remote(a);
    const w = meter.sample();
    await Promise.resolve();
    assert.equal(out.at(-1), null);
    release(sample(a, 2000, 33));
    await w;
    assert.equal(out.at(-1).turnRate, 33);
    assert.equal(JSON.stringify(out).includes('Ubuntu'), false);
    target = remote(b);
    const switched = meter.sample();
    await Promise.resolve();
    target = null;
    meter.sample();
    release(sample(b, 3000, 77));
    await switched;
    assert.equal(out.at(-1), null);
  } finally {
    meter.close();
  }
});
test('reply summaries contain only terminal turns and never replace interrupted usage with the previous reading', () => {
  const src = source();
  src.rows.push({ ...src.rows[0] });
  src.marks.push({ t: 2300, session: a, thread: a, turn: 'same-turn', state: 'completed' });
  src.marks.push({ t: 3000, session: a, thread: a, turn: 'cancelled', state: 'started' });
  src.marks.push({ t: 4500, session: a, thread: a, turn: 'cancelled', state: 'interrupted' });
  src.marks.push({ t: 5200, session: a, thread: a, turn: 'pending', state: 'started' });
  let v = currentTurn(src, a, 6000);
  assert.equal(v.turnState, 'running');
  assert.equal(v.replies.length, 2);
  assert.deepEqual(v.replies[0], { end: 2300, total: 50, hit: 7.5, usd: null, missing: 1 });
  assert.deepEqual(v.replies[1], { end: 4500, total: null, hit: null, usd: null, missing: 0 });
  assert.deepEqual(currentTurn(src, b, 6000).replies, []);
  assert.ok(!JSON.stringify(v.replies).includes(a));
});
test('footer total, weighted hit rate and per-call prices match the turn ledger', () => {
  const src = sample(a, 1000, 10);
  src.rows[0].model = 'gpt-6.3-astra';
  src.rows.push({ ...src.rows[0], t: 2200, id: 'new-used', u: [60, 50, 12, 0, 72] });
  src.marks.push({ t: 2550, session: a, thread: a, turn: 'same-turn', state: 'completed' });
  const receipt = currentTurn(src, a, 3000).replies[0];
  assert.equal(receipt.total, 122);
  assert.equal(receipt.hit, 53);
  const estimate =
    src.rows.reduce(
      (s, r) => s + require('../../src/core/prices.cjs').quote(r.model, r.u, r.tier).units,
      0,
    ) / 1e10;
  assert.equal(receipt.usd, estimate);
  assert.equal(receipt.missing, 0);
  src.rows.push({ ...src.rows[0], t: 2350, id: 'unpriced', model: 'other-model' });
  const partial = currentTurn(src, a, 3000).replies[0];
  assert.equal(partial.usd, estimate);
  assert.equal(partial.missing, 1);
});
test('use just one matching WSL log, follow appends, handle archives and stopped distributions', async () => {
  const { wslReader } = require('../../src/core/wsl-session.cjs');
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wsl-test-'));
  const dir = path.join(folder, 'sessions'),
    archive = path.join(folder, 'archived_sessions');
  fs.mkdirSync(dir);
  fs.mkdirSync(archive);
  const file = path.join(dir, 'rollout-day-' + a + '.jsonl'),
    packed = path.join(archive, 'rollout-day-' + a + '.jsonl.zst');
  let running = true;
  const read = wslReader(async (name) => (running && name === 'Ubuntu-22.04' ? folder : null));
  const event = (ms, type, payload) => JSON.stringify({ timestamp: new Date(ms), type, payload }) + '\n';
  const input =
    event(1000, 'session_meta', { id: a }) +
    event(1200, 'event_msg', { type: 'task_started', turn_id: 't' }) +
    event(2200, 'token_usage_record', {
      turn_id: 't',
      response_id: 'first',
      usage: { input_tokens: 22, output_tokens: 3 },
    });
  try {
    fs.writeFileSync(file, input);
    const log = await read(remote(a));
    assert.equal(currentTurn(log, a, 2300).turnRate, 3);
    assert.equal(await read(remote(a)), log);
    assert.equal(await read(remote(b)), null);
    fs.appendFileSync(
      file,
      event(3200, 'token_usage_record', {
        turn_id: 't',
        response_id: 'second',
        usage: { input_tokens: 15, output_tokens: 9 },
      }),
    );
    const next = await read(remote(a));
    assert.equal(currentTurn(next, a, 3500).turnRate, 6);
    assert.equal(currentTurn(next, a, 3500).turnInput, 37);
    running = false;
    assert.equal(await read(remote(a)), null);
    fs.writeFileSync(packed, require('node:zlib').zstdCompressSync(fs.readFileSync(file)));
    fs.unlinkSync(file);
    running = true;
    assert.equal(currentTurn(await read(remote(a)), a, 3500).turnOutput, 12);
  } finally {
    for (const f of [file, packed]) if (fs.existsSync(f)) fs.unlinkSync(f);
    for (const d of [dir, archive, folder]) fs.rmdirSync(d);
  }
});
