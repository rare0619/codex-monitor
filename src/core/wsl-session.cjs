'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { createReadStream } = require('node:fs');
const { createZstdDecompress } = require('node:zlib');
const { readLog, newFile, parseLine } = require('./usage.cjs');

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
// Do not open a live WSL SQLite database over UNC. Only inspect the first
// session_meta line of candidates. Replayed headers can belong to a parent.
async function readOwner(name) {
  const input = createReadStream(name, { highWaterMark: 16384 });
  const stream = name.endsWith('.zst') ? createZstdDecompress() : input;
  if (stream !== input) {
    input.on('error', (err) => stream.destroy(err));
    input.pipe(stream);
  }
  const parts = [];
  let length = 0;
  try {
    for await (const chunk of stream) {
      const end = chunk.indexOf(10);
      const part = end < 0 ? chunk : chunk.subarray(0, end);
      length += part.length;
      if (length > 4 * 1024 * 1024) return null;
      parts.push(part);
      if (end >= 0) break;
    }
    const header = newFile(name);
    parseLine(header, Buffer.concat(parts).toString('utf8'));
    return header.owner;
  } finally {
    stream.destroy();
    input.destroy();
  }
}

function created(id) {
  return id[14] === '7' ? parseInt(id.replace('-', '').slice(0, 12), 16) : 0;
}

// Bound discovery work on slow UNC shares. The parent is always read first.
// Keep the queue between polls; completed scans revisit only active folders
// and today's rollout folders until the next archive sweep.
async function discoverAgents(item, thread) {
  const { home, pending, headers } = item;
  const now = Date.now();
  const since = created(thread);
  const oldest = since ? new Date(since - 86400000).toISOString().slice(0, 10) : '';
  if (!pending.length) {
    const base = path.join(home, 'sessions');
    const archive = path.join(home, 'archived_sessions');
    if (!item.nextSweep || now >= item.nextSweep) {
      pending.push({ dir: archive, date: '' }, { dir: base, date: '' });
      item.nextSweep = now + 60000;
    } else {
      const dirs = new Set([base, archive, path.dirname(item.file)]);
      for (const name of item.logs.keys()) dirs.add(path.dirname(name));
      for (const offset of [-1, 0, 1]) {
        const day = new Date(now + offset * 86400000).toISOString().slice(0, 10);
        dirs.add(path.join(base, ...day.split('-')));
      }
      for (const dir of dirs) pending.push({ dir });
    }
  }
  for (let steps = 0; pending.length && steps < 48 && Date.now() - now < 120; steps++) {
    const task = pending.pop();
    try {
      if (task.dir) {
        const children = await entries(task.dir);
        for (const f of children) {
          const name = path.join(task.dir, f.name);
          if (f.isDirectory() && task.date != null && task.date.length < 10) {
            const date = task.date ? task.date + '-' + f.name : f.name;
            if (/^\d{4}(?:-\d\d){0,2}$/.test(date) && date >= oldest.slice(0, date.length))
              pending.push({ dir: name, date });
          } else if (f.isFile() && !headers.has(name) && f.name.startsWith('rollout-')) {
            const id = f.name.match(/-([a-f0-9-]{36})\.jsonl(?:\.zst)?$/i)?.[1];
            if (!validThread(id) || id === thread) continue;
            const time = created(id);
            if (!time || time >= since) pending.push({ name, id });
          }
        }
      } else {
        const owner = await readOwner(task.name);
        // A new file may still be waiting for its first complete line.
        if (owner !== undefined)
          headers.set(task.name, owner?.agent && owner.thread === task.id ? owner : null);
      }
    } catch {
      // A candidate may be locked, incomplete or moving into the archive.
      // An unreadable sibling must not hide the active thread.
    }
  }
}

function family(item, thread) {
  const children = new Map();
  const session = item.log.owner?.session || item.log.session;
  for (const [name, owner] of item.headers) {
    if (!owner) continue;
    let parent = owner.parent;
    if (!parent && !item.log.owner?.agent && session && owner.session === session) parent = thread;
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push([name, owner.thread]);
  }
  const threads = new Set([thread]);
  const files = new Map();
  // Set iteration includes newly discovered descendants, with cycle protection.
  for (const parent of threads) {
    for (const [name, id] of children.get(parent) || []) {
      threads.add(id);
      files.set(name, id);
    }
  }
  return files;
}

async function groupLog(item, thread) {
  await discoverAgents(item, thread);
  const logs = new Map();
  for (const [name, id] of family(item, thread)) {
    try {
      const log = await readLog(name, item.logs.get(name));
      if (log.owner?.agent && log.owner.thread === id) logs.set(name, log);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') item.headers.delete(name);
    }
  }
  if (
    item.previous === item.log &&
    logs.size === item.logs.size &&
    [...logs].every(([name, log]) => item.logs.get(name) === log)
  )
    return item.result;
  item.previous = item.log;
  item.logs = logs;
  const sources = [item.log, ...logs.values()];
  const merge = (key) => sources.flatMap((source) => source[key]).sort((a, b) => a.t - b.t);
  item.result = logs.size ? { ...item.log, rows: merge('rows'), marks: merge('marks') } : item.log;
  return item.result;
}

function wslReader(root = runningRoot()) {
  const cache = new Map();
  return async ({ distro, thread }) => {
    if (!validName(distro) || !validThread(thread)) return null;
    const key = distro + '/' + thread;
    const home = await root(distro);
    if (!home) {
      for (const id of cache.keys()) if (id.startsWith(distro + '/')) cache.delete(id);
      return null;
    }
    let item = cache.get(key);
    if (item?.home !== home) item = null;
    if (item?.missingUntil > Date.now()) return null;
    let file = item?.file || (await findRollout(home, thread));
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
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      file = await findRollout(home, thread);
      if (!file) return null;
      log = await readLog(file);
    }
    // readLog only keeps accounting metadata. Subsequent reads start at its offset.
    if ((log.owner?.thread || log.thread) !== thread) return null;
    if (!item?.logs) item = { home, pending: [], headers: new Map(), logs: new Map() };
    item.file = file;
    item.log = log;
    const result = await groupLog(item, thread);
    cache.set(key, item);
    return result;
  };
}
module.exports = { validName, validThread, findRollout, wslReader, runningDistros, runningRoot };
