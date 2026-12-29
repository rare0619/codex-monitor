'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { scan } = require('../../src/core/usage.cjs');
const { historyReader } = require('../../src/core/wsl-history.cjs');
const { sessionNotices, shortTitle, readNames } = require('../../src/core/session-notices.cjs');
const thread = '01230000-1111-7222-8333-222222222222',
  other = '14560000-1111-7222-8333-222222222222';
const first = '24560000-1111-7222-8333-222222222222',
  second = '34560000-1111-7222-8333-222222222222';
const host = 'remote-wsl:Ubuntu-22.04',
  base = 1798537280000;
const line = (t, type, payload) => JSON.stringify({ timestamp: new Date(t), type, payload }) + '\n';
const meta = (id = thread, extra = {}) =>
  line(base - 86400000, 'session_meta', {
    id,
    session_id: other,
    originator: 'Codex Desktop',
    source: 'vscode',
    thread_source: 'user',
    ...extra,
  });
const event = (t, type, turn_id = first, extra = {}) =>
  line(t, 'event_msg', { type, turn_id, ...extra });
const start = (t, turn) => event(t, 'task_started', turn);
const end = (t, turn) => event(t, 'task_complete', turn);
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-notices-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const sub of ['sessions', 'archived_sessions']) fs.mkdirSync(path.join(home, sub));
  const file = (id = thread, sub = 'sessions') => path.join(home, sub, 'rollout-demo-' + id + '.jsonl');
  const output = [];
  let cache = new Map();
  function open(at = base) {
    cache = new Map();
    return sessionNotices(home, (s) => output.push(JSON.parse(s)), { clock: () => at });
  }
  async function step(n) {
    const local = await scan(home, cache, n.lifecycle);
    for (const [name, log] of local.cache) n.observe('local', home, name, log);
    cache = local.cache;
    await n.flush('local', home);
    return local;
  }
  return { home, file, open, step, output };
}
test('skip completed history, stale starts and archives, retain live long turns with recent activity', async (t) => {
  const { home, file, open, step } = setup(t),
    n = open();
  fs.writeFileSync(file(), meta() + start(base - 5000) + end(base - 1));
  fs.writeFileSync(file(other), meta(other) + start(base - 7200000, second));
  fs.writeFileSync(file(first, 'archived_sessions'), meta(first) + start(base + 5));
  await step(n);
  assert.deepEqual(n.snapshot(), []);
  fs.appendFileSync(
    file(other),
    line(base - 100, 'token_usage_record', {
      thread_id: other,
      turn_id: second,
      usage: { input_tokens: 2, output_tokens: 4 },
    }),
  );
  await step(n);
  assert.equal(n.snapshot().length, 1);
  assert.equal(n.snapshot()[0].thread, other);
  assert.equal(n.snapshot()[0].start, base - 7200000);
  assert.equal(n.snapshot()[0].state, 'running');
  assert.ok(fs.existsSync(path.join(home, 'session-notices.json')));
});
test('capture a short turn between polls, preserve unread terminal across restart and acknowledge only that exact host, thread and turn', async (t) => {
  const { home, file, open, step, output } = setup(t),
    n = open();
  fs.writeFileSync(
    path.join(home, 'session_index.jsonl'),
    JSON.stringify({ id: thread, thread_name: '仪表盘布局' }) + '\n',
  );
  fs.writeFileSync(file(), meta() + start(base + 10) + end(base + 11));
  const local = await step(n),
    v = n.snapshot()[0];
  assert.deepEqual(v, {
    host: 'local',
    thread,
    turn: first,
    title: '仪表盘布局',
    start: base + 10,
    state: 'completed',
  });
  assert.equal(output.length, 1);
  await step(n);
  assert.equal(output.length, 1);
  assert.ok(!JSON.stringify(local.marks).includes(v.title));
  assert.ok(!fs.readFileSync(path.join(home, 'session-notices.json'), 'utf8').includes(v.title));
  const again = open(base + 50);
  await step(again);
  assert.deepEqual(again.snapshot(), [v]);
  for (const wrong of [{ turn: second }, { thread: other }, { host }, null]) {
    assert.equal(again.ack(wrong && { ...v, ...wrong }), false);
  }
  assert.equal(again.ack(v), true);
  assert.deepEqual(output.at(-1), []);
  await step(again);
  assert.deepEqual(again.snapshot(), []);
  fs.writeFileSync(file(), meta() + start(base + 10)); // restored copy omits the terminal
  const reboot = open(base + 100);
  await step(reboot);
  assert.deepEqual(reboot.snapshot(), []);
  fs.appendFileSync(file(), start(base + 110, second));
  await step(reboot);
  assert.equal(reboot.snapshot()[0].turn, second);
});
test('one entry per host/thread, replacement, late abort, retries and server stop between start and terminal', async (t) => {
  const { file, open, step } = setup(t),
    n = open();
  fs.writeFileSync(file(), meta() + start(base - 50));
  await step(n);
  const original = n.snapshot()[0];
  assert.equal(n.ack(original), false);
  fs.appendFileSync(
    file(),
    end(base + 1) +
      start(base + 2, second) +
      event(base + 3, 'turn_aborted') +
      event(base + 4, 'stream_error', second),
  );
  await step(n);
  assert.equal(n.snapshot().length, 1);
  assert.equal(n.snapshot()[0].turn, second);
  assert.equal(n.snapshot()[0].state, 'running');
  assert.equal(n.ack(original), false);
  fs.appendFileSync(file(), event(base + 5, 'turn_failed', second));
  const reboot = open(base + 1000);
  await step(reboot);
  assert.equal(reboot.snapshot()[0].state, 'failed');
  assert.equal(reboot.ack(original), false);
  assert.equal(reboot.ack(reboot.snapshot()[0]), true);
});
test('a child rollout replaying the parent header, a CLI session and an inherited old turn never surface', async (t) => {
  const { file, open, step } = setup(t),
    n = open();
  fs.writeFileSync(file(), meta() + start(base - 100));
  fs.writeFileSync(
    file(other),
    meta(other, { thread_source: 'subagent', source: { subagent: { thread_spawn: {} } } }) +
      meta() +
      start(base) +
      event(base + 2, 'turn_aborted') +
      start(base + 3, second),
  );
  fs.writeFileSync(
    file(first),
    meta(first, { originator: 'codex_cli_rs', source: 'cli' }) + start(base + 1),
  );
  fs.writeFileSync(
    file(second),
    meta(second) +
      event(base, 'task_started', first, { started_at: base / 1000 - 100 }) +
      line(base + 1, 'turn_context', { turn_id: first }) +
      event(base + 2, 'task_complete', first, { completed_at: base / 1000 - 95 }),
  );
  await step(n);
  assert.deepEqual(
    n.snapshot().map((v) => [v.thread, v.state]),
    [[thread, 'running']],
  );
});
test('known WSL checkpoint rescans recent active metadata once, uses its own host and catches an abort on append', async (t) => {
  const { home, file, open, step } = setup(t),
    n = open();
  fs.writeFileSync(file(), meta() + start(base - 100));
  const config = { list: async () => ['Ubuntu-22.04'], root: async () => home };
  const recent = new Date(base);
  fs.utimesSync(file(), recent, recent);
  const committed = await historyReader(config)(),
    known = new Map(committed.index.map((x) => [x.key, x]));
  const read = historyReader({ ...config, notices: n });
  const prime = await read(known);
  assert.equal(prime.diag.read, 0);
  assert.equal(prime.marks.length, 0);
  assert.equal(n.snapshot()[0].host, host);
  await step(n);
  assert.equal(n.snapshot().length, 2);
  fs.appendFileSync(file(), event(base + 5, 'turn_aborted'));
  assert.equal((await read(known)).diag.read, 1);
  const remote = n.snapshot().find((v) => v.host === host);
  assert.equal(remote.state, 'interrupted');
  assert.equal(n.ack(remote), true);
  assert.equal(n.snapshot()[0].host, 'local');
  assert.equal(n.snapshot()[0].state, 'running');
});
test('read only the display name, never the prompt, and limit private identifiers and control characters in titles', async (t) => {
  const { home } = setup(t),
    db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,name TEXT,title TEXT)');
    db.prepare('INSERT INTO threads VALUES(?,?,?)').run(thread, '窗口\n通知', 'private prompt');
    db.prepare('INSERT INTO threads VALUES(?,?,?)').run(other, null, 'private prompt');
    const names = await readNames('local', home, new Set([thread, other]));
    assert.equal(names.get(thread), '窗口 通知');
    assert.ok(!names.has(other));
    assert.equal(shortTitle(thread + ' user@example.com https://example.com 新消息'), '新消息');
    assert.equal(Array.from(shortTitle('额度'.repeat(25))).length, 24);
  } finally {
    db.close();
  }
});
test('unnamed sessions use only a project leaf and identifier, with named titles taking priority after restart', async (t) => {
  const { home, file, open, step } = setup(t),
    n = open();
  fs.writeFileSync(file(), meta(thread, { cwd: 'D:\\private\\DemoApp\\' }) + start(base));
  fs.writeFileSync(file(other), meta(other, { cwd: '/home/private' }) + start(base + 1, second));
  await step(n);
  assert.deepEqual(
    n.snapshot().map((v) => v.title),
    ['DemoApp · ' + thread.slice(-6), '会话 · ' + other.slice(-6)],
  );
  assert.doesNotMatch(
    fs.readFileSync(path.join(home, 'session-notices.json'), 'utf8'),
    /DemoApp|private/,
  );
  fs.writeFileSync(
    path.join(home, 'session_index.jsonl'),
    JSON.stringify({ id: thread, thread_name: '已命名窗口' }) + '\n',
  );
  fs.writeFileSync(file(other), meta(other, { cwd: '/home/private/前端/' }) + start(base + 1, second));
  const reboot = open(base + 20);
  await step(reboot);
  assert.deepEqual(
    reboot.snapshot().map((v) => v.title),
    ['已命名窗口', '前端 · ' + other.slice(-6)],
  );
});
