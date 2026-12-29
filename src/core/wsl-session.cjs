'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { readLog } = require('./usage.cjs');

const validName = (s) =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(s) && !s.endsWith('.');
const validThread = (s) =>
  typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);

// Never use an untrusted route as a network path or a shell command. Resolve the
// distribution locally and only read Codex files under its default user's home.
async function run(args, encoding) {
  const wsl = path.join(process.env.SystemRoot, 'System32', 'wsl.exe');
  return (
    await execFile(wsl, args, { encoding, windowsHide: true, timeout: 3500, maxBuffer: 65536 })
  ).stdout.trim();
}
async function runningDistros() {
  if (process.platform !== 'win32') return [];
  try {
    const list = await run(['--list', '--running', '--quiet'], 'utf16le');
    return list
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => validName(s) && !/^((docker|rancher)-desktop|podman-machine)(-|$)/i.test(s));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
function runningRoot() {
  const homes = new Map();
  return async (distro) => {
    if (process.platform !== 'win32' || !validName(distro)) return null;
    const list = await runningDistros();
    if (!list.includes(distro)) {
      homes.delete(distro);
      return null;
    }
    if (!homes.has(distro)) {
      const home = await run(['--distribution', distro, '--exec', '/usr/bin/printenv', 'HOME'], 'utf8');
      if (!/^\/(?:root|home\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)$/.test(home)) return null;
      homes.set(distro, path.win32.join('\\\\wsl.localhost', distro, home, '.codex'));
    }
    return homes.get(distro);
  };
}
async function entries(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return [];
    throw e;
  }
}
async function findRollout(home, id) {
  if (!validThread(id)) return null;
  const suffix = id + '.jsonl';
  const checked = new Set();
  async function search(dir, depth = 0) {
    if (checked.has(dir)) return null;
    checked.add(dir);
    const files = await entries(dir);
    const matches = files.filter(
      (f) =>
        f.isFile() &&
        f.name.startsWith('rollout-') &&
        (f.name.endsWith('-' + suffix) || f.name.endsWith('-' + suffix + '.zst')),
    );
    if (matches.length)
      return path.join(dir, (matches.find((f) => f.name.endsWith('.jsonl')) || matches[0]).name);
    if (depth)
      for (const f of files) {
        if (!f.isDirectory() || !/^(?:\d{4}|\d{2})$/.test(f.name)) continue;
        const file = await search(path.join(dir, f.name), depth - 1);
        if (file) return file;
      }
    return null;
  }
  const base = path.join(home, 'sessions');
  // UUIDv7 timestamp is UTC. Rollout directories may use the neighboring local day.
  const ts = parseInt(id.replace('-', '').slice(0, 12), 16);
  if (id[14] === '7')
    for (const offset of [0, 1, -1]) {
      const date = new Date(ts + offset * 86400000).toISOString().slice(0, 10);
      const file = await search(path.join(base, ...date.split('-')));
      if (file) return file;
    }
  // Older IDs and archives: only enumerate names, never read unrelated logs.
  return (await search(path.join(home, 'archived_sessions'), 3)) || (await search(base, 3));
}
function wslReader(root = runningRoot()) {
  const cache = new Map();
  return async ({ distro, thread }) => {
    if (!validName(distro) || !validThread(thread)) return null;
    const key = distro + '/' + thread;
    const home = await root(distro);
    if (!home) {
      cache.delete(key);
      return null;
    }
    let item = cache.get(key);
    if (item?.home !== home) item = null;
    if (item?.missingUntil > Date.now()) return null;
    const file = item?.file || (await findRollout(home, thread));
    cache.delete(key);
    while (cache.size >= 4) cache.delete(cache.keys().next().value);
    if (!file) {
      cache.set(key, { home, missingUntil: Date.now() + 10000 });
      return null;
    }
    let log;
    try {
      log = await readLog(file, item?.log);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      throw e;
    }
    // readLog only keeps accounting metadata. Subsequent reads start at its offset.
    if (log.thread !== thread) return null;
    cache.set(key, { home, file, log });
    return log;
  };
}
module.exports = { validName, validThread, findRollout, wslReader, runningDistros, runningRoot };
