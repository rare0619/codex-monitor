'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const source = fs.readFileSync(path.join(__dirname, '../../plugin/server.cjs'), 'utf8');
const win = path.win32;
const user = 'C:\\Users\\Demo';
const home = win.join(user, '.codex');
const appData = win.join(user, 'AppData', 'Local');
const defaultRoot = win.join(appData, 'CodexMonitor');
const cache = (profile, market = 'codex-monitor-local') =>
  win.join(profile, 'plugins', 'cache', market, 'codex-monitor', '1.0.0');

// Run the actual stdio handler against in-memory Windows paths, streams and
// process handles. No desktop, CLI, network, user preference or database access.
function connection(dir, env = {}) {
  const channel = new EventEmitter();
  const launches = [],
    files = [],
    priceDirs = [],
    responses = [];
  const modules = {
    'node:path': win,
    'node:os': { homedir: () => user },
    'node:readline': { createInterface: () => channel },
    'node:fs': {
      readFileSync(file) {
        files.push(file);
        return '';
      },
      mkdirSync() {},
      writeFileSync(file) {
        files.push(file);
      },
    },
    'node:child_process': {
      spawn(file, args, options) {
        launches.push({ file, flag: args[0], options });
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('exit', 0));
        return child;
      },
    },
    './plugin.json': { name: 'codex-monitor', version: '1.0.0' },
    './lib/price-sync.cjs': { watchPrices: (folder) => priceDirs.push(folder) },
  };
  vm.runInNewContext(source, {
    __dirname: dir,
    require(id) {
      if (Object.hasOwn(modules, id)) return modules[id];
      if (id.startsWith('./lib/')) return {};
      throw Error('Unexpected dependency: ' + id);
    },
    process: {
      platform: 'win32',
      versions: { node: '24.0.0' },
      env: { LOCALAPPDATA: appData, ...env },
      stdin: {},
      stdout: { write: (line) => responses.push(JSON.parse(line)) },
    },
    setTimeout() {},
    clearTimeout() {},
  });
  const handle = channel.listeners('line')[0];
  async function rpc(method, params) {
    const notification = method === 'notifications/initialized';
    const id = notification ? undefined : responses.length + 1;
    await handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    if (notification) return;
    assert.equal(responses.at(-1).id, id);
    return responses.at(-1).result;
  }
  return {
    launches,
    files,
    priceDirs,
    rpc,
    init: () => rpc('notifications/initialized'),
    act: (action) => rpc('tools/call', { name: 'monitor_window', arguments: { action } }),
  };
}

test('an installed connection starts passively once and respects hide and exit until reconnect', async () => {
  const dir = cache(home);
  const session = connection(dir);
  await session.rpc('initialize', {});
  assert.equal(session.launches.length, 0);
  await session.init();
  await session.init();
  assert.equal(session.launches.length, 1);
  const start = session.launches[0];
  assert.equal(start.file, win.join(dir, 'bin', 'CodexMonitor.exe'));
  assert.equal(start.flag, '--agent');
  assert.equal(start.options.env.CODEX_HOME, home);
  assert.equal(start.options.env.CODEX_MONITOR_ROOT, defaultRoot);
  assert.equal(start.options.detached, true);
  assert.equal(start.options.stdio, 'ignore');
  const tool = (await session.rpc('tools/list')).tools.find((v) => v.name === 'monitor_window');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['action']);
  for (const action of ['hide', 'exit']) {
    assert.equal((await session.act(action)).structuredContent.action, action);
    await session.init();
  }
  assert.deepEqual(
    session.launches.map((v) => v.flag),
    ['--agent', '--hide', '--exit'],
  );
  assert.deepEqual(session.files, [win.join(dir, 'card.html')]);
  const next = connection(dir);
  await next.init();
  assert.deepEqual(
    next.launches.map((v) => v.flag),
    ['--agent'],
  );
});

test('both marketplace layouts honor a private or isolated profile root', async () => {
  for (const [profile, market] of [
    [home, 'monitor-local'],
    ['D:\\Demo Home', 'codex-monitor-local'],
  ]) {
    const dir = cache(profile, market);
    const session = connection(dir, {
      PLUGIN_ROOT: dir.replaceAll('\\', '/'),
      CODEX_HOME: profile,
      CODEX_MONITOR_ROOT: 'D:/Example Data',
    });
    await session.init();
    assert.deepEqual(session.priceDirs, ['D:\\Example Data\\local']);
    assert.equal(session.launches.length, 1);
    const { options } = session.launches[0];
    assert.equal(options.env.CODEX_HOME, profile);
    assert.equal(options.env.CODEX_MONITOR_ROOT, 'D:\\Example Data');
    assert.equal(options.cwd, 'D:\\Example Data');
  }
});

test('custom homes automatically isolate data without a separate switch', async () => {
  const custom = 'D:\\Demo Home';
  for (const configured of [undefined, defaultRoot.toUpperCase(), './local']) {
    const session = connection(cache(custom), { CODEX_MONITOR_ROOT: configured });
    await session.init();
    const root = win.join(custom, 'codex-monitor');
    assert.equal(session.launches.length, 1);
    assert.equal(session.launches[0].options.cwd, root);
    assert.equal(session.launches[0].options.env.CODEX_MONITOR_ROOT, root);
    assert.deepEqual(session.priceDirs, [win.join(root, 'local')]);
  }
});

test('uninstalled and mismatched profiles do not autostart or touch shared data', async () => {
  const custom = 'D:\\Demo Home';
  for (const [dir, env] of [
    ['D:\\dev\\dist\\plugins\\codex-monitor', { PLUGIN_ROOT: cache(home) }],
    [cache(home), { PLUGIN_ROOT: cache(custom) }],
    [cache(home), { CODEX_HOME: custom, CODEX_MONITOR_ROOT: 'D:\\Example Data' }],
  ]) {
    const session = connection(dir, env);
    await session.init();
    assert.equal(session.launches.length, 0);
    assert.deepEqual(session.priceDirs, []);
    assert.deepEqual(session.files, [win.join(dir, 'card.html')]);
  }
});
