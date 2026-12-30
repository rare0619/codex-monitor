'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newFile, parseLine } = require('../../src/core/usage.cjs');
const { currentTurn } = require('../../src/core/active-turn.cjs');
const { summarize } = require('../../src/core/metrics.cjs');
const prices = require('../../src/core/prices.cjs');

const main = '10000000-1111-2222-3333-4444deadbeef';
const child = '20000000-1111-2222-3333-4444deadbeef';
const other = '30000000-1111-2222-3333-4444deadbeef';
const emit = (f, t, type, payload) =>
  parseLine(f, JSON.stringify({ timestamp: new Date(t), type, payload }));
function log(id = main, parent = null, label = 'review', session = main) {
  const f = newFile('rollout-' + id + '.jsonl');
  const meta = { id, session_id: session };
  if (parent) {
    meta.thread_source = 'subagent';
    meta.source = {
      subagent: { thread_spawn: { parent_thread_id: parent, agent_path: '/root/' + label } },
    };
  }
  emit(f, 0, 'session_meta', meta);
  return f;
}
const start = (f, at, turn, root, parent) =>
  emit(f, at, 'event_msg', {
    type: 'task_started',
    turn_id: turn,
    turn_attribution: { root_turn_id: root, parent_turn_id: parent },
  });
const end = (f, at, turn, ms) =>
  emit(f, at, 'event_msg', { type: 'task_complete', turn_id: turn, duration_ms: ms });
function request(f, t, id, input, cached, output, extra = {}) {
  emit(f, t, 'token_usage_record', {
    response_id: id,
    model: 'gpt-6.3-astra',
    usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
    ...extra,
  });
}
const batch = (...files) => ({
  rows: files.flatMap((f) => f.rows).sort((a, b) => a.t - b.t),
  marks: files.flatMap((f) => f.marks).sort((a, b) => a.t - b.t),
  samples: [],
  diag: {},
});
test('root and repeated child work share one weighted receipt, without changing the ledger', () => {
  const a = log(),
    b = log(child, main);
  start(a, 1000, 'a', 'a');
  request(a, 1200, 'root', 100, 50, 10);
  // The child file also contains the parent header and a synthetic abort.
  emit(b, 1220, 'session_meta', { id: main, session_id: main });
  start(b, 1220, 'a', 'a');
  emit(b, 1230, 'event_msg', { type: 'turn_aborted', turn_id: 'a' });
  start(b, 1300, 'b', 'a');
  emit(b, 1301, 'turn_context', { turn_id: 'b' });
  request(b, 1400, 'child', 300, 250, 20);
  end(b, 1500, 'b', 200);
  start(b, 1600, 'c', 'a');
  request(b, 1900, 'followup', 600, 100, 30, {
    thread_id: child,
    root_turn_id: 'a',
    turn_id: 'c',
    service_tier: 'priority',
  });
  end(b, 2100, 'c', 500);
  end(a, 3000, 'a', 2000);
  const live = batch(a, b);
  const original = structuredClone(live);
  const result = currentTurn(live, main, 4000);
  assert.deepEqual(live, original);
  assert.equal(result.turnRate, 30);
  assert.equal(result.turnInput, 1000);
  assert.equal(result.turnOutput, 60);
  assert.equal(result.turnCacheHitPercent, 40);
  assert.equal(result.replies.length, 1);
  const [footer] = result.replies;
  assert.equal(footer.end, 3000);
  assert.equal(footer.total, 1060);
  assert.equal(footer.hit, 40);
  assert.deepEqual(result.agents, footer.agents);
  assert.deepEqual(
    result.agents.map((v) => [v.label, v.total, v.input, v.cached, v.output]),
    [
      ['主代理', 110, 100, 50, 10],
      ['review', 950, 900, 350, 50],
    ],
  );
  const fees = live.rows.map((r) => prices.quote(r.model, r.u, r.tier).units);
  assert.equal(footer.usd, prices.usd(fees.reduce((s, n) => s + n, 0)));
  assert.equal(footer.agents[1].usd, prices.usd(fees[1] + fees[2]));
  assert.deepEqual(currentTurn(batch(b, a, a, b), main, 4000), result);
  assert.equal(currentTurn(live, child, 4000).replies.at(-1).total, 630);
  assert.ok(!JSON.stringify(result).includes(child));
  const snapshot = summarize(live, 4000);
  assert.equal(snapshot.calls.length, 3);
  assert.equal(
    snapshot.data.reduce((s, r) => s + r[9], 0),
    1060,
  );
  assert.ok(snapshot.turns.every((t) => !t.agents));
});

test('nested workers with the same label stay distinct and incomplete cache or prices stay unknown', () => {
  const a = log(),
    b = log(child, main),
    c = log(other, child, 'review', other);
  start(a, 1000, 'root', 'root');
  start(b, 1010, 'direct', undefined, 'root');
  request(b, 1050, 'one', 20, 4, 3);
  start(c, 1120, 'nested', 'root');
  request(c, 1200, 'two', 30, undefined, 5, { model: 'no-price' });
  const result = currentTurn(batch(c, b, a), main, 1300);
  assert.equal(result.turnState, 'running');
  assert.equal(result.turnInput, 50);
  assert.equal(result.turnOutput, 8);
  assert.equal(result.turnCacheHitPercent, null);
  assert.deepEqual(
    result.agents.map((v) => v.label),
    ['主代理', 'review', 'review 2'],
  );
  assert.deepEqual(
    result.agents.map((v) => v.total),
    [0, 23, 35],
  );
  assert.equal(result.agents[2].usd, null);
  assert.equal(result.agents[2].hit, null);
  assert.equal(result.agents[2].cached, null);
  end(a, 1400, 'root', 400);
  const [receipt] = currentTurn(batch(a, b, c), main, 1500).replies;
  assert.equal(receipt.missing, 1);
  assert.equal(receipt.usd, result.agents[1].usd);
  assert.equal(receipt.total, 58);
});

test('late child usage updates the old reply only and cannot become the new live turn', () => {
  const a = log(),
    b = log(child, main);
  start(a, 1000, 'first', 'first');
  request(a, 1150, 'm', 3, 0, 1);
  end(a, 1500, 'first', 500);
  start(a, 1550, 'second', 'second');
  start(b, 1600, 'late', 'first');
  request(b, 1700, 'late', 10, 5, 1);
  end(b, 1750, 'late', 150);
  const active = currentTurn(batch(a, b), main, 1800);
  assert.equal(active.replies[0].total, 15);
  assert.equal(active.replies[0].end, 1500);
  assert.equal(active.turnInput, null);
  assert.equal(active.agents, undefined);
  start(b, 1810, 'new-child', 'second');
  request(b, 1850, 'latest', 22, 2, 3);
  const updated = currentTurn(batch(a, b), main, 1880);
  assert.equal(updated.turnInput, 22);
  assert.equal(updated.agents[1].total, 25);
  assert.equal(updated.replies[0].total, 15);
});

test('unlinked work, a replay with a reused response ID, and unrelated forks do not add usage', () => {
  const a = log(),
    b = log(child, main),
    f = log(other),
    c = log('different', 'unknown-parent');
  start(a, 1000, 'root', 'root');
  request(a, 1100, 'root-request', 10, 1, 1);
  start(b, 1200, 'unlinked');
  request(b, 1210, 'unrelated', 30, 2, 8);
  start(b, 1250, 'wrong', 'other-root');
  request(b, 1260, 'wrong-root', 10, 2, 8);
  start(b, 1300, 'duplicate', 'root');
  request(b, 1310, 'root-request', 10, 1, 1);
  start(f, 1400, 'fork', 'root');
  request(f, 1410, 'not-an-agent', 60, 0, 6);
  start(c, 1420, 'unrelated', 'root');
  request(c, 1430, 'not-this-parent', 99, 0, 9);
  assert.deepEqual(currentTurn(batch(b, c, a, f), main, 1500), currentTurn(a, main, 1500));
});
