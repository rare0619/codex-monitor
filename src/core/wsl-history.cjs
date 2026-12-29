'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { runningDistros, runningRoot } = require('./wsl-session.cjs');
const { discover, readLog } = require('./usage.cjs');
const fileKey = (home, name) =>
  createHash('sha256')
    .update(home + '\0' + path.relative(home, name))
    .digest('hex');

// Each checkpoint belongs to an entire committed file. If a sync is interrupted
// SQLite rolls both the new usage and the matching checkpoints back together.
function historyReader({ list = runningDistros, root = runningRoot(), onProgress, notices } = {}) {
  const hot = new Map(),
    primed = new Set();
  return async function collect(known = new Map()) {
    const rows = [],
      marks = [],
      samples = [],
      index = [];
    const diag = { files: 0, packed: 0, failed: 0, malformed: 0, unavailable: 0, read: 0 };
    const locations = new Set();
    let distros;
    try {
      distros = await list();
    } catch {
      distros = [];
      diag.unavailable++;
    }
    for (const distro of distros) {
      const names = [];
      let home;
      try {
        home = await root(distro);
        if (!home || locations.has(home)) continue;
        locations.add(home);
        for (const sub of ['sessions', 'archived_sessions']) await discover(path.join(home, sub), names);
      } catch {
        diag.unavailable++;
        continue;
      }
      names.sort();
      diag.files += names.length;
      const host = 'remote-wsl:' + distro;
      let done = 0;
      for (const name of names) {
        const key = fileKey(home, name);
        diag.packed += Number(name.endsWith('.zst'));
        try {
          const info = await fs.stat(name);
          const stamp = [info.size, info.mtimeMs, info.birthtimeMs, info.ino].join('/');
          const old = known.get(key);
          const unchanged = old?.stamp === stamp;
          // An unchanged SQLite checkpoint has no raw thread IDs. On restart
          // revisit recent active rollouts once, without reimporting usage.
          if (unchanged) {
            diag.malformed += old.errors;
            if (!notices || primed.has(key) || !notices.needsFile(host, home, name, info.mtimeMs))
              continue;
          }
          const f = await readLog(name, hot.get(key), info, notices?.lifecycle);
          if (notices) {
            notices.observe(host, home, name, f);
            primed.add(key);
          }
          // Parse all historical files once. Retain only a few recent append
          // cursors in RAM, without storing raw paths, messages or login details.
          if (!f.packed && Date.now() - info.mtimeMs < 86400000) {
            hot.delete(key);
            hot.set(key, f);
            while (hot.size > 8) hot.delete(hot.keys().next().value);
          }
          if (unchanged) continue;
          for (const r of f.rows) {
            r.source = 'WSL';
            rows.push(r);
          }
          for (const m of f.marks) {
            m.source = 'WSL';
            marks.push(m);
          }
          for (const s of f.samples) samples.push(s);
          diag.read++;
          diag.malformed += f.errors;
          index.push({ key, stamp, errors: f.errors });
        } catch {
          diag.failed++;
        } finally {
          if (onProgress) onProgress(++done, names.length);
        }
      }
      if (notices) await notices.flush(host, home);
    }
    return { rows, marks, samples, index, diag };
  };
}

// Keep the Windows input to the active-turn meter separate. Both environments
// share the request ID namespace, so restored copies count only once.
function combine(local, remote) {
  const diag = {
    ...local.diag,
    windowsFiles: local.diag.files,
    wslFiles: remote.diag.files,
    wslUnavailable: remote.diag.unavailable || 0,
  };
  for (const k of ['files', 'failed', 'malformed', 'packed'])
    diag[k] = (diag[k] || 0) + (remote.diag[k] || 0);
  const ids = new Set(local.rows.map((r) => r.id)),
    rows = local.rows.slice();
  for (const r of remote.rows) {
    if (ids.has(r.id)) {
      diag.copies = (diag.copies || 0) + 1;
      continue;
    }
    ids.add(r.id);
    rows.push(r);
  }
  const marks = [],
    events = new Set();
  for (const list of [local.marks, remote.marks])
    for (const m of list) {
      const key = JSON.stringify([m.session, m.turn, m.t, m.state, m.failure?.message]);
      if (!events.has(key)) {
        events.add(key);
        marks.push(m);
      }
    }
  const samples = [],
    seen = new Set();
  for (const list of [local.samples, remote.samples])
    for (const s of list) {
      const key = JSON.stringify([s.account, s.t, s.end]);
      if (!seen.has(key)) {
        seen.add(key);
        samples.push(s);
      }
    }
  const time = (a, b) => a.t - b.t;
  return {
    rows: rows.sort(time),
    marks: marks.sort(time),
    samples: samples.sort(time),
    diag,
    index: remote.index,
    changed: local.changed || !!remote.index?.length,
  };
}
module.exports = { historyReader, combine };
