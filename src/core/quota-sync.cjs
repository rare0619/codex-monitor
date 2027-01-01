'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WEEK } = require('./usage.cjs');

const interval = 60_000;
const minGap = 15_000;

// Use the desktop client's CLI if available. Do not run a shell, relative
// commands, or an executable from a project that happens to be the cwd.
function findCli(env = process.env) {
  const dirs = (env.PATH || env.Path || '').split(';').map((dir) => dir.trim().replace(/^"|"$/g, ''));
  const paths = [
    env.CODEX_APP_RUNTIME_CLI_PATH,
    ...dirs.map((dir) => path.win32.join(dir, 'codex.exe')),
  ];
  return paths.find((file) => {
    if (
      !file ||
      !/^[A-Za-z]:[\\/]/.test(file) ||
      path.win32.basename(file).toLowerCase() !== 'codex.exe'
    )
      return false;
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

// undefined: transport/schema failure, keep the last sample.
// null: a valid account bucket explicitly has no weekly window.
function weeklyReading(result, t) {
  const byId = result?.rateLimitsByLimitId;
  const bucket = byId == null ? result?.rateLimits : byId.codex;
  if (!bucket || (bucket.limitId != null && bucket.limitId !== 'codex')) return;
  const windows = [bucket.primary, bucket.secondary];
  const w = windows.find((x) => x?.windowDurationMins === 10080);
  if (!w) {
    if (
      windows.every(
        (x) => x === null || (Number.isSafeInteger(x?.windowDurationMins) && x.windowDurationMins > 0),
      ) &&
      windows.some(Boolean)
    )
      return null;
    return;
  }
  const used = w.usedPercent,
    end = w.resetsAt * 1000;
  if (
    !Number.isFinite(used) ||
    used < 0 ||
    used > 100 ||
    !Number.isSafeInteger(w.resetsAt) ||
    end <= t ||
    end > t + WEEK + 120000
  )
    return;
  const account =
    typeof result.accountId === 'string' && result.accountId.trim() ? result.accountId : null;
  return { t, used, end, account };
}

// One short-lived local JSON-RPC connection per poll. The CLI owns sign-in,
// including account changes. Never read auth files or forward a raw response.
function readQuota(
  home,
  signal,
  { cli = findCli(), launch = spawn, now = Date.now, timeout = 18000 } = {},
) {
  if (!cli || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let child;
    try {
      child = launch(cli, ['app-server', '--listen', 'stdio://'], {
        cwd: home,
        env: { ...process.env, CODEX_HOME: home },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      resolve();
      return;
    }

    let pending = '',
      expected = 1,
      value,
      done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(value);
    }
    function stop() {
      if (done) return;
      expected = 0;
      child.kill();
      // Allow a stuck CLI to close its pipes, but never block future polls.
      clearTimeout(timer);
      timer = setTimeout(finish, 1000);
    }
    function send(message) {
      child.stdin.write(JSON.stringify(message) + '\n');
    }
    let timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    child.once('error', finish);
    child.once('close', finish);
    child.stdin.once('error', stop);
    child.stdout.once('error', stop);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (!expected || done) return;
      pending += chunk;
      if (pending.length > 1024 * 1024) return stop();
      let pos;
      while ((pos = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, pos);
        pending = pending.slice(pos + 1);
        if (!line.trim()) continue;
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          return stop();
        }
        if (reply?.id !== expected || reply.method) continue;
        if (reply.error || !reply.result) return stop();
        if (expected === 1) {
          expected = 2;
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else {
          expected = 0;
          value = weeklyReading(reply.result, now());
          child.stdin.end();
          clearTimeout(timer);
          timer = setTimeout(stop, 1500);
          return;
        }
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'codex_monitor', title: 'Codex Monitor', version: '2.12.1' },
        capabilities: {},
      },
    });
  });
}

function watchQuota(home, publish, { read = readQuota, now = Date.now, schedule = setTimeout } = {}) {
  const controller = new AbortController();
  let last = -Infinity,
    timer,
    pending;
  function check() {
    if (controller.signal.aborted || pending) return pending;
    const elapsed = now() - last;
    if (elapsed >= 0 && elapsed < minGap) return;
    clearTimeout(timer);
    last = now();
    pending = Promise.resolve()
      .then(() => read(home, controller.signal))
      .catch(() => undefined)
      .then((value) => {
        if (controller.signal.aborted) return;
        if (value !== undefined) publish(value);
        // Check just after the next reset even if the regular poll is later.
        const due = Math.min(last + interval, value?.end ? value.end + 1500 : Infinity);
        const delay = Math.max(1000, Math.min(interval, Math.max(last + minGap, due) - now()));
        timer = schedule(() => {
          // An early timer or a clock change must not disable periodic polling.
          last = -Infinity;
          return check();
        }, delay);
        timer.unref?.();
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }
  check();
  return {
    check,
    close() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

module.exports = { weeklyReading, findCli, readQuota, watchQuota };
