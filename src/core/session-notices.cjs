'use strict';
// Private desktop-only stream. Neither titles nor routing IDs enter the
// accounting tables, panel snapshots, MCP reports or the exported dashboard.
const fs = require('node:fs'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { validThread, validName } = require('./wsl-session.cjs');
const RECENT = 30 * 60 * 1000;
const terminal = new Set(['completed', 'failed', 'interrupted']);
const validHost = (h) =>
  h === 'local' || (typeof h === 'string' && h.startsWith('remote-wsl:') && validName(h.slice(11)));
const key = (host, thread) => host + '/' + thread;
const receipt = (id) => createHash('sha256').update(id).digest('hex');
const archived = (home, file) => path.relative(home, file).split(path.sep)[0] === 'archived_sessions';
const validTime = (t) => Number.isSafeInteger(t) && t > 0;
// Older events have only the envelope timestamp. A replay can rewrite that
// timestamp; preserve milliseconds for normal writes spanning a second boundary.
function eventTime(seconds, t) {
  return validTime(seconds) && seconds < 1e11 && t - seconds * 1000 >= 2000 ? seconds * 1000 : t;
}

// Called by the incremental accounting parser for lifecycle metadata only.
// Never use session_id: agents can share it and even replay a parent's header.
function lifecycle(log, { t, turn, state, type, thread, started, ended }) {
  const owner = log.noticeOwner,
    prev = log.notice;
  if (!validThread(owner) || !validThread(turn) || (thread && thread !== owner)) return;
  if (type === 'task_started' || type === 'turn_started') {
    const start = eventTime(started, t);
    if (start + 1000 < log.noticeCreated || (prev && (prev.turn === turn || prev.start > start))) return;
    log.notice = { thread: owner, turn, start, state: 'running', last: start };
    return;
  }
  // A copied terminal, a late abort for an older turn and a context refresh
  // must never create a new bubble or replace a currently running turn.
  if (!prev || prev.turn !== turn) return;
  if (type === 'turn_context' || state === 'retry') return;
  const last = eventTime(ended, t);
  if (terminal.has(state) && last >= prev.start && last >= prev.last)
    log.notice = { ...prev, state, last };
}

function shortTitle(value) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, ' ')
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\/(?:home|Users)\/)\S+|\S+@\S+\.\S+|[a-z0-9_+=/-]{32,}/gi, ' ')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim();
  const chars = Array.from(text);
  return chars.length > 24 ? chars.slice(0, 23).join('') + '…' : text;
}
// The usage reader already knows the current project. Keep only its final
// component in memory and leave room for the thread suffix in a narrow bubble.
function projectLabel(cwd) {
  if (typeof cwd !== 'string') return '';
  const dir = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!dir || /^(?:[a-z]:|\/root|(?:\/home|\/Users|[a-z]:\/Users)\/[^/]+)$/i.test(dir)) return '';
  const leaf = dir.split('/').at(-1);
  if (leaf === '.' || leaf === '..' || leaf.includes(':')) return '';
  const chars = Array.from(shortTitle(leaf));
  return chars.length > 9 ? chars.slice(0, 8).join('') + '…' : chars.join('');
}
function localNames(home, ids, names) {
  let db;
  try {
    db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true, timeout: 40 });
    // 'title' may contain the unabridged first prompt. Only read display names.
    const query = db.prepare('SELECT name FROM threads WHERE id=?');
    for (const id of ids) {
      const name = shortTitle(query.get(id)?.name);
      if (name) names.set(id, name);
    }
  } catch {
    /* Older versions and an unavailable DB use the index or fallback. */
  } finally {
    db?.close();
  }
}
async function readNames(host, home, ids) {
  const names = new Map();
  // Never open a WSL SQLite database across a UNC share or start a distribution.
  try {
    const file = path.join(home, 'session_index.jsonl');
    const index = await fs.promises.readFile(file, 'utf8');
    for (const line of index.split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (ids.has(row.id)) names.set(row.id, shortTitle(row.thread_name));
      } catch {
        /* An append can leave the last index entry incomplete. */
      }
    }
  } catch {
    /* Optional index. */
  }
  if (host === 'local') localNames(home, ids, names);
  return names;
}

function sessionNotices(folder, send, { clock = Date.now, titles = readNames } = {}) {
  const boot = clock(),
    file = path.join(folder, 'session-notices.json');
  const pending = new Map(),
    dismissed = new Map(),
    labels = new Map(),
    projects = new Map(),
    due = new Map();
  let dirty = false,
    sent = '';
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version === 1)
      for (const [hash, start] of Object.entries(saved.dismissed || {}))
        if (/^[\da-f]{64}$/.test(hash) && validTime(start)) dismissed.set(hash, start);
    if (saved.version === 1 && Array.isArray(saved.pending))
      for (const item of saved.pending) {
        if (!item) continue;
        const { host, thread, turn, state, start, last } = item;
        if (
          validHost(host) &&
          validThread(thread) &&
          validThread(turn) &&
          validTime(start) &&
          validTime(last) &&
          last >= start &&
          (state === 'running' || terminal.has(state))
        )
          pending.set(key(host, thread), { host, thread, turn, state, start, last });
      }
  } catch {
    /* First launch or an incomplete file: never backfill finished turns. */
  }

  function snapshot() {
    return Array.from(pending.values(), ({ host, thread, turn, start, state }) => ({
      host,
      thread,
      turn,
      start,
      state,
      title:
        labels.get(key(host, thread)) ||
        (projects.get(key(host, thread)) || '会话') + ' · ' + thread.slice(-6),
    })).sort((a, b) => a.start - b.start || a.thread.localeCompare(b.thread));
  }
  function publish() {
    if (dirty) {
      try {
        const tmp = file + '.' + process.pid + '.tmp';
        fs.writeFileSync(
          tmp,
          JSON.stringify({
            version: 1,
            pending: [...pending.values()],
            dismissed: Object.fromEntries(dismissed),
          }),
          { mode: 0o600 },
        );
        fs.renameSync(tmp, file);
        dirty = false;
      } catch {
        /* A temporary sharing violation must not stop metering. Retry next flush. */
      }
    }
    const line = JSON.stringify(snapshot());
    if (sent !== line) {
      send(line);
      sent = line;
    }
  }
  function needsFile(host, home, name, mtime) {
    if (!archived(home, name) && mtime >= boot - RECENT) return true;
    const id = path.basename(name).match(/-([\da-f-]{36})\.jsonl(?:\.zst)?$/i)?.[1];
    return pending.has(key(host, id));
  }
  function observe(host, home, name, log) {
    const item = log.notice;
    if (!item || !validHost(host) || item.start > clock() + 60000) return;
    const id = key(host, item.thread),
      old = pending.get(id),
      same = old?.turn === item.turn;
    // One watermark per route also covers older, partially restored copies
    // that have a start but no terminal record. Never persist a dismissed title.
    if (item.start <= (dismissed.get(receipt(id)) || 0) || (old && old.start > item.start)) return;
    if (same) {
      if (old.last > item.last || (terminal.has(old.state) && item.state === 'running')) return;
    } else {
      if (archived(home, name)) return;
      if (item.state === 'running') {
        // Accept an already active long turn on first launch, but do not
        // resurrect orphaned starts just because their file was moved/touched.
        const usage = log.rows.findLast((r) => r.turn === item.turn && r.thread === item.thread);
        if (Math.max(item.last, usage?.t || 0) < boot - RECENT) return;
      } else if (item.last < boot) return; // includes old files discovered late
    }
    const project = projectLabel(log.project);
    if (project) projects.set(id, project);
    if (same && old.state === item.state && old.last === item.last) return;
    pending.set(id, { host, ...item });
    dirty = true;
    if (!same) due.delete(host);
  }
  async function flush(host, home) {
    const ids = new Set();
    for (const v of pending.values()) if (v.host === host) ids.add(v.thread);
    if (ids.size && (due.get(host) || 0) <= clock()) {
      due.set(host, clock() + 30000);
      try {
        const names = await titles(host, home, ids);
        for (const [thread, name] of names)
          if (name && pending.has(key(host, thread))) labels.set(key(host, thread), name);
      } catch {
        /* A display name is optional. */
      }
    }
    publish();
  }
  function ack(message) {
    if (
      !message ||
      !validHost(message.host) ||
      !validThread(message.thread) ||
      !validThread(message.turn)
    )
      return false;
    const id = key(message.host, message.thread),
      item = pending.get(id);
    if (!item || item.turn !== message.turn || !terminal.has(item.state)) return false;
    dismissed.set(receipt(id), item.start);
    pending.delete(id);
    labels.delete(id);
    projects.delete(id);
    dirty = true;
    publish();
    return true;
  }
  return { lifecycle, needsFile, observe, flush, ack, snapshot, publish };
}
module.exports = { sessionNotices, lifecycle, shortTitle, readNames };
