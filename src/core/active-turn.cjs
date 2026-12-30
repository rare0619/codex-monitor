'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { turnList } = require('./turns.cjs');
const pricing = require('./prices.cjs');

const { validName, validThread, wslReader } = require('./wsl-session.cjs');
function resolveRoute(routes) {
  // Never infer which account/window the user meant by sorting by activity.
  if (routes.length !== 1 || typeof routes[0].route !== 'string') return null;
  const parts = /^\/local\/([^/?#]+)(?:\?([^#]*))?$/.exec(routes[0].route);
  if (!parts || !validThread(parts[1])) return null;
  const thread = parts[1].toLowerCase();
  const hosts = new URLSearchParams(parts[2]).getAll('hostId');
  if (hosts.length > 1) return null;
  if (!hosts.length || hosts[0] === 'local') return { thread, distro: null };
  if (!hosts[0].startsWith('remote-wsl:')) return null;
  const distro = hosts[0].slice('remote-wsl:'.length);
  return validName(distro) ? { thread, distro } : null;
}
function routeReader(home) {
  const file = path.join(home, '.codex-global-state.sqlite');
  let previous = null,
    value = null;
  return () => {
    let db;
    try {
      const info = fs.statSync(file),
        wal = fs.statSync(file + '-wal', { throwIfNoEntry: false });
      const stamp = [info.birthtimeMs, info.mtimeMs, info.size, wal?.mtimeMs, wal?.size].join('/');
      if (stamp === previous) return value;
      db = new DatabaseSync(file, { readOnly: true, timeout: 40 });
      // Only the local route is returned, never the sidebar, prompts or login details.
      const routes = db
        .prepare(
          `SELECT CASE json_type(value)
          WHEN 'text' THEN json_extract(value,'$') ELSE json_extract(value,'$.route') END AS route
          FROM settings WHERE key='desktop-last-route-v1'
          AND scope GLOB 'electron-owner-atoms:*' AND scope<>'electron-owner-atoms:signed-out' LIMIT 2`,
        )
        .all();
      value = resolveRoute(routes);
      previous = stamp;
      return value;
    } catch {
      previous = null;
      return null;
    } finally {
      if (db) db.close();
    }
  };
}

function meterRows(source, thread) {
  // A fork can replay even the parent's start and abort. Only the owner's
  // lifecycle controls timestamps, duration, status and the active turn.
  const own = (r) => r.thread === thread && (!r.ownerThread || r.ownerThread === thread) && r.turn;
  const marks = source.marks.filter(own);
  const roots = new Map(marks.map((m) => [m.turn, m]));
  const parents = new Map();
  for (const m of source.marks) {
    if (m.agent && m.parent) parents.set(m.thread, m.parent);
  }
  function belongsToRoot(r, root) {
    if (!r.parent) return r.session && r.session === root.session;
    let parent = r.parent;
    for (let i = 0; parent && i <= parents.size; i++) {
      if (parent === thread) return true;
      parent = parents.get(parent);
    }
    return false;
  }
  const rows = [],
    seen = new Set();
  function include(r) {
    if (r.id && seen.has(r.id)) return;
    if (r.id) seen.add(r.id);
    rows.push(r);
  }
  for (const r of source.rows) {
    if (r.agent && r.parent) parents.set(r.thread, r.parent);
    if (!own(r)) continue;
    roots.set(r.turn, r);
    include(r);
  }
  const ownCount = rows.length;
  if (roots.size) {
    for (const r of source.rows) {
      if (!r.agent || !r.thread || r.thread === thread || !r.turn) continue;
      // Each follow-up can have a new child turn. Require an explicit link
      // to this exact root. Shared session IDs and overlapping times alone
      // never establish ownership.
      const rootId = r.rootTurn || (r.parent === thread && r.parentTurn);
      if (!rootId || rootId === r.turn) continue;
      const root = roots.get(rootId);
      if (!root || !belongsToRoot(r, root)) continue;
      include({ ...r, turn: root.turn, session: root.session, key: root.key });
    }
  }
  const grouped = rows.length > ownCount;
  if (grouped) rows.sort((a, b) => a.t - b.t);
  return { marks, rows, grouped };
}

function currentTurn(source, thread, now = Date.now()) {
  if (!source || !thread) return null;
  const { marks, rows, grouped } = meterRows(source, thread);
  if (!marks.length && !rows.length) return null;
  const turns = turnList(marks, rows, new Map(), new Map(), (p) => p, [], now, grouped && thread).turns;
  let v = turns[0];
  if (!v) return null;
  // Only a terminal zero-usage interruption can show a clearly marked prior
  // measurement. During a new turn never fill in numbers from its predecessor.
  let prior = false;
  if (!v.requests && ['interrupted', 'failed'].includes(v.status)) {
    const measured = turns.find((t) => t.requests > 0 && t.tps != null && t.end != null);
    if (measured) {
      v = measured;
      prior = true;
    }
  }
  // Footers always describe their actual terminal turn, never the optional
  // previous measurement used by the composer after an empty interruption.
  const replies = turns
    .filter((t) => t.end != null && ['completed', 'failed', 'interrupted'].includes(t.status))
    .sort((a, b) => a.end - b.end)
    .map((t) => ({
      end: t.end,
      total: t.total,
      hit: t.cacheHitPercent,
      usd: t.apiEstimateUSD,
      missing: t.unpricedRequests,
      ...(t.agents && { agents: t.agents }),
    }));
  return {
    replies,
    ...(v.agents && { agents: v.agents }),
    turnRate: v.tps,
    turnCacheHitPercent: v.cacheHitPercent,
    turnState: v.status,
    prior,
    turnInput: v.input,
    turnOutput: v.output,
    turnAt: v.last,
  };
}

function liveMeter(home, send, read = routeReader(home), remote = wslReader()) {
  let batch,
    selected = null,
    priceRevision = pricing.revision,
    revision = 0,
    value = null,
    sent = '',
    last = 0;
  let inFlight = null,
    due = 0,
    closed = false,
    previousLog;
  const same = (a, b) => a?.thread === b?.thread && a?.distro === b?.distro;
  function post(v) {
    value = v ? { ...v, view: revision } : null;
    const line = JSON.stringify(value),
      now = Date.now();
    if (line !== sent || now - last > 1300) {
      send(line);
      sent = line;
      last = now;
    }
  }
  function sample(next) {
    if (closed) return;
    if (next) batch = next;
    const target = read(),
      changed = !same(target, selected) || priceRevision !== pricing.revision;
    if (changed) {
      priceRevision = pricing.revision;
      selected = target;
      revision++;
      due = 0;
      previousLog = null;
      inFlight = null;
      if (target?.distro) post(null);
    }
    if (!target) {
      post(null);
      return;
    }
    if (!target.distro) {
      post(next || changed ? currentTurn(batch, target.thread) : value);
      return;
    }
    if (inFlight || Date.now() < due) {
      if (Date.now() - due < 5000) post(value);
      return inFlight;
    }
    const request = revision;
    const valid = () => !closed && revision === request && same(read(), target);
    inFlight = Promise.resolve()
      .then(() => remote(target))
      .then((log) => {
        if (!valid()) return;
        const result = log && log === previousLog ? value : currentTurn(log, target.thread);
        previousLog = log;
        post(result);
      })
      .catch(() => {
        if (valid()) {
          previousLog = null;
          post(null);
        }
      })
      .finally(() => {
        if (revision === request) {
          inFlight = null;
          due = Date.now() + (value ? 2500 : 4000);
        }
      });
    return inFlight;
  }
  // Route changes are independent of log writes, including switching to an idle chat.
  const timer = setInterval(sample, 240);
  timer.unref();
  return {
    sample,
    close: () => {
      closed = true;
      clearInterval(timer);
    },
  };
}
module.exports = { resolveRoute, routeReader, currentTurn, liveMeter };
