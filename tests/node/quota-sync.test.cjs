'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { weeklyReading, readQuota, watchQuota, findCli } = require('../../src/core/quota-sync.cjs');
const { WEEK } = require('../../src/core/usage.cjs');

const t = Date.UTC(2026, 0, 1);
const primary = { windowDurationMins: 300, usedPercent: 77, resetsAt: t / 1000 + 1000 };
const secondary = { windowDurationMins: 10080, usedPercent: 23, resetsAt: (t + WEEK) / 1000 };
const sample = { used: 23, t, end: t + WEEK, account: 'test-account' };
const result = {
  accountId: sample.account,
  rateLimitsByLimitId: { codex: { primary, secondary } },
  rateLimits: { primary: { ...secondary, usedPercent: 88 } },
};
test('select the Codex weekly window only, including explicit zero and either window slot', () => {
  assert.deepEqual(weeklyReading(result, t), sample);
  assert.deepEqual(weeklyReading({ rateLimits: { primary: { ...secondary, usedPercent: 0 } } }, t), {
    ...sample,
    account: null,
    used: 0,
  });
  assert.equal(weeklyReading({ rateLimits: { primary, secondary: null } }, t), null);
  for (const broken of [
    {},
    { rateLimits: { primary: null, secondary: null } },
    { rateLimitsByLimitId: { other: { secondary } }, rateLimits: { primary: secondary } },
    { rateLimits: { secondary, limitId: 'other' } },
    ...[
      { usedPercent: null },
      { usedPercent: -2 },
      { usedPercent: 120 },
      { resetsAt: 0 },
      { resetsAt: t / 1000 },
      { resetsAt: t + 1000 },
      { resetsAt: secondary.resetsAt + 86400 },
    ].map((fields) => ({ rateLimits: { secondary: { ...secondary, ...fields } } })),
  ])
    assert.equal(weeklyReading(broken, t), undefined);
  assert.equal(findCli({ CODEX_APP_RUNTIME_CLI_PATH: 'codex.exe', PATH: '.;relative;' }), undefined);
});

// Simulate only the CLI's stdio streams. No real login, subprocess or network.
function machine(reply) {
  const child = new EventEmitter(),
    messages = [];
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  const close = () => queueMicrotask(() => child.emit('close', 0));
  child.kill = () => {
    child.stopped = true;
    close();
  };
  child.stdin.on('finish', close);
  const emit = (obj) => child.stdout.write(JSON.stringify(obj) + '\n');
  child.stdin.on('data', (chunk) => {
    const msg = JSON.parse(chunk.toString());
    messages.push(msg);
    queueMicrotask(() => {
      if (msg.id === 1) emit({ id: 1, result: { userAgent: 'test' } });
      if (msg.id === 2) reply(child, emit);
    });
  });
  return {
    child,
    messages,
    run(signal, timeout = 1000) {
      return readQuota('test-home', signal, {
        now: () => t,
        timeout,
        cli: 'cli',
        launch: (cmd, args, options) => {
          assert.equal(cmd, 'cli');
          assert.deepEqual(args, ['app-server', '--listen', 'stdio://']);
          assert.equal(options.windowsHide, true);
          assert.equal(options.env.CODEX_HOME, 'test-home');
          assert.equal(options.shell, undefined);
          return child;
        },
      });
    },
  };
}
test('stdio handshake requests only account limits and tolerates unrelated and split messages', async () => {
  const stub = machine((p, emit) => {
    emit({ method: 'notifications/test' });
    emit({ id: 99, result: {} });
    p.stdout.write('{"id":');
    p.stdout.write('2,"result":' + JSON.stringify(result) + '}\r\n');
  });
  assert.deepEqual(await stub.run(), sample);
  assert.deepEqual(
    stub.messages.map((r) => r.method),
    ['initialize', 'initialized', 'account/rateLimits/read'],
  );
  assert.equal(stub.child.stdin.writableEnded, true);
});
test('timeout, CLI errors, oversized messages and cancellation close the poll without a false reading', async () => {
  for (const reply of [
    () => {},
    (p, emit) => emit({ id: 2, error: { message: 'unavailable' } }),
    (p) => p.stdout.write('invalid\n'),
    (p) => p.stdout.write('x'.repeat(1024 * 1024 + 1)),
  ]) {
    const stub = machine(reply);
    assert.equal(await stub.run(undefined, 25), undefined);
    assert.equal(stub.child.stopped, true);
  }
  const abort = new AbortController(),
    stub = machine(() => {});
  const pending = stub.run(abort.signal);
  abort.abort();
  assert.equal(await pending, undefined);
  assert.equal(stub.child.stopped, true);
});

test('polls during idle time, coalesces hover and refresh, retries failures and discards late replies', async () => {
  let time = t,
    reads = 0,
    scheduled;
  const events = [];
  const slow = Promise.withResolvers();
  const poller = watchQuota('home', (v) => events.push(v), {
    now: () => time,
    schedule(fn, delay) {
      scheduled = { fn, delay };
      return { unref() {} };
    },
    read: async () => {
      reads++;
      if (reads === 1) return slow.promise;
      if (reads === 2) throw Error('offline');
      return { ...sample, t: time, used: 50, end: time + 20000 };
    },
  });
  const startup = poller.check();
  assert.equal(poller.check(), startup);
  slow.resolve(sample);
  await startup;
  assert.deepEqual(events, [sample]);
  assert.equal(scheduled.delay, 60000);
  time += 11000;
  await poller.check();
  assert.equal(reads, 1);
  time += 6000;
  await poller.check();
  assert.equal(reads, 2);
  assert.deepEqual(events, [sample]);
  time += scheduled.delay;
  await scheduled.fn();
  assert.equal(events[1].used, 50);
  assert.equal(scheduled.delay, 21500);
  time += scheduled.delay;
  const pending = scheduled.fn();
  poller.close();
  await pending;
  assert.equal(events.length, 2);
});
