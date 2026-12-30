'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');
const { wslReader } = require('../../src/core/wsl-session.cjs');

const [main, child, nested, legacy, other, fork, sibling] = Array.from(
  { length: 7 },
  (_, i) => '10000000-0000-4000-8000-00000000000' + i,
);
const line = (t, type, payload) => JSON.stringify({ timestamp: new Date(t), type, payload }) + '\n';
const meta = (id, values = {}) => line(100, 'session_meta', { id, ...values });
const spawn = (parent) => ({ source: { subagent: { thread_spawn: { parent_thread_id: parent } } } });
const usage = (t, turn, id) =>
  line(t, 'token_usage_record', {
    response_id: id,
    turn_id: turn,
    root_turn_id: 'root-turn',
    usage: { input_tokens: 20, cached_input_tokens: 3, output_tokens: 5 },
  });
function events(t, turn, id) {
  return (
    line(t, 'event_msg', { type: 'task_started', turn_id: turn, root_turn_id: 'root-turn' }) +
    usage(t + 1, turn, id)
  );
}

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-wsl-agents-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let running = true;
  const read = wslReader(async (distro) => (running && distro === 'DemoLinux' ? home : null));
  function write(id, text, archived = false) {
    const folder = path.join(home, archived ? 'archived_sessions' : 'sessions/2026/01/02');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'rollout-demo-' + id + '.jsonl' + (archived ? '.zst' : ''));
    fs.writeFileSync(file, archived ? zstdCompressSync(Buffer.from(text)) : text);
    return file;
  }
  const sample = (thread = main) => read({ distro: 'DemoLinux', thread });
  // A slow share can deliver the parent first and finish discovery on the next poll.
  async function group(count, thread = main) {
    let result;
    for (let i = 0; i < 12; i++) {
      result = await sample(thread);
      if (result?.rows.length >= count) break;
    }
    assert.equal(result?.rows.length, count);
    return result;
  }
  return { write, sample, group, running: (value) => (running = value) };
}

test('WSL includes nested and archived agents, excludes user forks and unrelated parents', async (t) => {
  const { write, group, sample } = setup(t);
  write(main, meta(main) + events(1000, 'root-turn', 'parent'));
  write(child, meta(child, spawn(main)) + events(2000, 'child-turn', 'worker'));
  write(
    nested,
    meta(nested, { thread_source: 'subagent', parent_thread_id: child }) +
      events(3000, 'nested-turn', 'inner'),
    true,
  );
  write(
    legacy,
    meta(legacy, { thread_source: 'subagent', session_id: main }) + events(4000, 'old', 'legacy'),
  );
  write(fork, meta(fork, { thread_source: 'user', session_id: main }) + events(5000, 'fork', 'fork'));
  write(other, meta(other) + events(6000, 'other', 'unrelated'));
  write(
    sibling,
    meta(sibling, { ...spawn(other), session_id: main }) + events(7000, 'other-1', 'sibling'),
  );
  const log = await group(4);
  assert.deepEqual(
    log.rows.map((r) => r.thread),
    [main, child, nested, legacy],
  );
  assert.deepEqual(
    log.marks.map((m) => m.thread),
    [main, child, nested, legacy],
  );
  assert.equal(await sample(), log);
  assert.deepEqual(
    (await group(2, other)).rows.map((r) => r.thread),
    [other, sibling],
  );
  assert.deepEqual(
    (await group(2, child)).rows.map((r) => r.thread),
    [child, nested],
  );
  assert.equal(await sample(), log);
});

test('WSL notices new agents and child-only appends and keeps old snapshots intact', async (t) => {
  const { write, sample, group } = setup(t);
  write(main, meta(main) + events(1000, 'root-turn', 'parent'));
  const before = await sample();
  const file = write(child, meta(child, spawn(main)) + events(2000, 'child-turn', 'worker'));
  const withChild = await group(2);
  assert.notEqual(withChild, before);
  assert.equal(await sample(), withChild);
  fs.appendFileSync(file, usage(2500, 'child-turn', 'second'));
  const update = await sample();
  assert.notEqual(update, withChild);
  assert.equal(withChild.rows.length, 2);
  assert.deepEqual(
    update.rows.map((r) => r.id),
    ['r/parent', 'r/worker', 'r/second'],
  );
  assert.equal(await sample(), update);
  fs.appendFileSync(file, line(2800, 'event_msg', { type: 'task_complete', turn_id: 'child-turn' }));
  const finished = await sample();
  assert.notEqual(finished, update);
  assert.equal(finished.marks.at(-1).state, 'completed');
  assert.equal(finished.marks.at(-1).thread, child);
});

test('WSL follows compressed archives and invalidates the group when the distro stops', async (t) => {
  const { write, group, sample, running } = setup(t);
  const parent = meta(main) + events(1000, 'root-turn', 'parent');
  const delegate = meta(child, spawn(main)) + events(2000, 'child-turn', 'worker');
  const original = write(main, parent);
  const agent = write(child, delegate);
  await group(2);
  write(child, delegate + usage(2400, 'child-turn', 'late'), true);
  fs.unlinkSync(agent);
  const after = await group(3);
  assert.equal(after.rows.at(-1).id, 'r/late');
  write(main, parent, true);
  fs.unlinkSync(original);
  assert.deepEqual(
    (await group(3)).rows.map((r) => r.thread),
    [main, child, child],
  );
  running(false);
  assert.equal(await sample(), null);
  running(true);
  const resumed = await group(3);
  assert.equal(await sample(), resumed);
});
