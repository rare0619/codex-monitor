'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the shipped dashboard as a static card, with no browser, network or account.
test('quota display follows account samples, ages without new snapshots and clears at reset', () => {
  const start = Date.UTC(2026, 0, 5, 10, 0, 0);
  let now = start,
    timer;
  const nodes = new Map();
  function element(id) {
    if (!nodes.has(id))
      nodes.set(id, {
        value: '',
        children: [],
        dataset: {},
        classList: { toggle() {} },
        replaceChildren() {},
      });
    return nodes.get(id);
  }
  const parent = { postMessage() {} };
  const window = { parent, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/dashboard/dashboard.js'), 'utf8'), {
    parent,
    window,
    document: { documentElement: element('root'), getElementById: element, addEventListener() {} },
    location: { protocol: 'https:' },
    matchMedia: () => ({ addEventListener() {} }),
    ResizeObserver: class {
      observe() {}
    },
    Option: class {},
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    setTimeout(fn, delay) {
      timer = { fn, delay };
      return timer;
    },
    clearTimeout() {
      timer = undefined;
    },
  });
  const reset = start + 3600000;
  const send = (quota) =>
    window.loadMonitor({
      at: start,
      initial: { snapshotOnly: true, start, end: reset, period: 'day', view: 'events' },
      diag: {},
      turns: [],
      calls: [],
      failures: [],
      pricing: { models: {} },
      quota: { asOf: start, left: 25, state: 'early', days: 1, budget: 25, reset, ...quota },
    });
  const badge = element('quotaToggle'),
    grid = element('qgrid');
  send({});
  assert.match(grid.innerHTML, /日志采样/);
  send({ source: 'account' });
  assert.match(grid.innerHTML, /账号采样/);
  for (const [left, label, level] of [
    [0, '0%', 'critical'],
    [0.01, '<0.1%', 'critical'],
    [9.999, '<10%', 'critical'],
    [10, '10%', 'warning'],
    [19.999, '<20%', 'warning'],
    [20, '20%', ''],
    [99.999, '<100%', ''],
    [100, '100%', ''],
  ]) {
    send({ source: 'account', left });
    assert.ok(badge.textContent.startsWith('周剩余 ' + label));
    assert.equal(badge.dataset.level, level);
  }
  assert.equal(element('trialBox').hidden, false);
  assert.equal(timer.delay, 1800001);
  now += timer.delay;
  timer.fn();
  assert.match(badge.textContent, /100%.*旧读数/);
  assert.equal(element('trialBox').hidden, true);
  assert.equal(now + timer.delay, reset);
  now = reset;
  timer.fn();
  assert.match(badge.textContent, /周剩余 —/);
  assert.doesNotMatch(grid.innerHTML, /采样|百分点/);
  assert.equal(timer, undefined);
});
