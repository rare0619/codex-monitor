'use strict';
const { HOUR, DAY, WEEK } = require('./usage.cjs');
const path = require('node:path');
const pricing = require('./prices.cjs');
const { createHash } = require('node:crypto');

// A cycle is an observed quota interval. A replacement schedule can cut it short.
// We group sparse observations with near-identical reset times, never fill missing weeks.
const RESET_JITTER = 2 * 60_000,
  RESET_CORRECTION = 15 * 60_000;
const REPLAY_GRACE = 2 * 60_000;
function cyclesOf(samples) {
  const out = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const prev = out.at(-1);
    // A delayed response can briefly move the reset several minutes forward.
    // Accept a correction in either direction if usage has not fallen.
    const drift = prev ? Math.abs(prev.reset - s.end) : Infinity;
    const sameWindow =
      prev &&
      s.t < prev.reset &&
      (drift <= RESET_JITTER || (drift <= RESET_CORRECTION && s.used >= prev.used));
    if (!sameWindow) {
      // Ignore isolated earlier schedules arriving out of order after a new cycle begins.
      if (prev && s.end < prev.reset && s.t < prev.reset) continue;
      const start = Math.min(s.t, Math.max(s.end - WEEK, prev ? prev.last + 1 : 0));
      if (prev) prev.end = Math.min(prev.reset, start);
      out.push({
        start,
        end: s.end,
        reset: s.end,
        first: s.t,
        last: s.t,
        used: s.used,
        min: s.used,
        n: 1,
      });
    } else {
      if (s.used < prev.used - 1) {
        // A stale response can briefly replay an older percentage. Only skip
        // it if a prompt recovery in this same week is already on record.
        const next = samples[i + 1];
        if (
          next &&
          next.t - s.t <= REPLAY_GRACE &&
          next.t < prev.reset &&
          Math.abs(next.end - prev.reset) <= RESET_JITTER &&
          next.used >= prev.used - 1
        )
          continue;
        prev.first = s.t;
        prev.min = s.used;
        prev.n = 1;
      } else if (s.t > prev.last) prev.n++;
      prev.last = s.t;
      prev.used = s.used;
      prev.end = prev.reset = s.end;
    }
  }
  return out;
}

function forecast(c, now = Date.now()) {
  if (!c) return { state: 'unknown', label: '暂无周额度' };
  if (now >= c.reset) return { state: 'stale', label: '等待重置后读数', reset: c.reset, asOf: c.last };
  const left = 100 - c.used,
    days = (c.reset - c.last) / DAY,
    elapsed = (c.last - c.start) / DAY;
  const q = { left, asOf: c.last, reset: c.reset, used: c.used, days, start: c.start };
  if (now - c.last > 30 * 60000 || now < c.last - 60000)
    return { ...q, state: 'stale', label: '等待新读数' };
  if (left <= 0) return { ...q, state: 'empty', label: '周额度已用完', budget: 0 };
  q.budget = left / days;
  if (c.n < 3 || elapsed < 0.25 || c.last - c.first < 2 * HOUR || c.used - c.min < 1)
    return { ...q, state: 'early', label: '样本不足' };
  // A conditional, calendar-time scenario, not a calibrated probability.
  q.rate = c.used / elapsed;
  q.spare = left - q.rate * days;
  q.emptyAt = c.last + (DAY * left) / q.rate;
  const state = q.spare < 0 ? 'risk' : q.spare < 5 ? 'tight' : 'ok';
  return {
    ...q,
    state,
    label: { risk: '按均速会提前用完', tight: '余量偏紧', ok: '按均速够用' }[state],
  };
}

function localKey(t) {
  const d = new Date(t);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((v) => String(v).padStart(2, '0'))
    .join('-');
}
function displayDate(t) {
  return localKey(t).slice(5).replace('-', '/');
}
function projectKey(raw) {
  if (!raw) return '';
  // A Windows drive mounted in WSL can be the very same project directory.
  raw = raw.replace(/^\/mnt\/([a-z])(?:\/|$)/i, (_, drive) => drive + ':/');
  if (/^[a-z]:[\\/]|^\\\\/i.test(raw))
    return path.win32
      .normalize(raw.replace(/^\\\\\?\\/, ''))
      .replace(/[\\]+$/, '')
      .toLowerCase();
  return path.posix.normalize(raw).replace(/\/+$/, '');
}
function quotaHistory(samples, live, clearedAt, now) {
  // Windows and WSL can be signed in to different accounts. An anonymous live
  // reading can show a budget but cannot establish which history belongs to it.
  if (live === null) samples = samples.filter((s) => s.account && s.t > clearedAt);
  const account = live ? live.account : samples.findLast((s) => s.account)?.account;
  const history = samples.filter((s) => (account ? s.account === account : !live && !s.account));
  if (!live) {
    const cycles = cyclesOf(history);
    return { cycles, quota: { ...forecast(cycles.at(-1), now), source: 'log' } };
  }

  // Keep earlier observations for forecasting. The live reset wins over an
  // older conflicting schedule, including a correction to an earlier time.
  const points = history
    .filter((s) => s.t < live.t && s.end <= live.end + RESET_CORRECTION)
    .map((s) => (s.end > live.end ? { ...s, end: live.end } : s));
  const prior = points.at(-1);
  if (!prior || prior.used !== live.used || prior.end !== live.end) points.push(live);
  let latest = live;
  for (const s of history) {
    if (s.t <= live.t) continue;
    if (s.t < latest.end && s.end < latest.end - RESET_CORRECTION) continue;
    // A log can arrive just after an account poll with a slightly older
    // counter. Accept increases immediately and sustained corrections later.
    if (
      s.t < latest.end &&
      Math.abs(s.end - latest.end) <= RESET_JITTER &&
      s.used < latest.used &&
      s.t - latest.t <= REPLAY_GRACE
    )
      continue;
    points.push(s);
    latest = s;
  }
  const cycles = cyclesOf(points);
  const current = cycles.at(-1);
  const fromAccount = current.last <= live.t;
  // Refresh the timestamp without inventing another observation for n.
  if (fromAccount) {
    current.last = live.t;
    current.used = live.used;
    current.end = current.reset = live.end;
  }
  return { cycles, quota: { ...forecast(current, now), source: fromAccount ? 'account' : 'log' } };
}

function summarize(
  { rows, samples, marks = [], diag, normalized = false, liveQuota, quotaClearedAt },
  now = Date.now(),
) {
  const single = new Set(samples.map((s) => s.account).filter(Boolean)).size <= 1;
  // A calendar filter cuts local events by time. It never assigns remote spend to those events.
  const { cycles, quota } = quotaHistory(samples, liveQuota, quotaClearedAt, now);
  const sessionNames = new Map(),
    projects = new Map(),
    names = new Map(),
    models = new Map();
  const table = new Map();
  const calls = [],
    failures = [];
  const ids = new Map();
  function identify(r) {
    r.publicAccount = normalized
      ? r.account
      : r.account
        ? '账号 · ' + createHash('sha256').update(r.account).digest('hex').slice(0, 6)
        : '账号未标识';
    const name = r.session + '\0' + r.turn;
    if (r.turn && !ids.has(name))
      ids.set(name, normalized ? r.turn : createHash('sha256').update(name).digest('hex').slice(0, 16));
    r.key = ids.get(name) || null;
  }
  marks.forEach(identify);
  // Restored rollouts may repeat a terminal snapshot under a later log timestamp.
  const seen = new Set();
  marks = marks.filter((m) => {
    if (!m.key || m.state === 'retry') return true;
    const k = JSON.stringify([m.key, m.state, m.duration, m.failure?.message]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  let cycleIndex = 0;
  for (const r of rows) {
    identify(r);
    const q = pricing.quoteForRow(r);
    while (cycleIndex < cycles.length && r.t >= cycles[cycleIndex].end) cycleIndex++;
    const period = cycles[cycleIndex];
    const c = period && r.t >= period.start ? period.start : 0;
    const key = projectKey(r.project);
    if (!projects.has(key)) {
      const name =
        (r.project || '')
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .pop() || '未知项目';
      const tag = name.toLowerCase(),
        n = (names.get(tag) || 0) + 1;
      names.set(tag, n);
      projects.set(key, n === 1 ? name : name + ' · ' + n);
    }
    if (!sessionNames.has(r.session)) {
      const label = /^[a-f0-9-]{12,}$/i.test(r.session)
        ? r.session.slice(-8)
        : String(sessionNames.size + 1).padStart(4, '0');
      sessionNames.set(r.session, displayDate(r.t) + ' · ' + label);
    }
    const model = r.model || '未知模型';
    if (!models.has(model)) models.set(model, models.size);
    const m = models.get(model),
      p = projects.get(key),
      s = sessionNames.get(r.session);
    const hour = new Date(r.t);
    hour.setMinutes(0, 0, 0);
    const source = r.source || 'Windows';
    const k = JSON.stringify([+hour, c, p, s, m, r.publicAccount, source]);
    // Export only per-hour sums, split at the exact quota boundary before rounding.
    let row = table.get(k);
    if (!row) {
      row = [+hour, c, p, s, m, 0, 0, 0, 0, 0, 0, pricing.emptyCost(), r.publicAccount, source];
      table.set(k, row);
    }
    for (let i = 0; i < 5; i++) row[5 + i] += r.u[i];
    row[10]++;
    pricing.addQuote(row[11], q, r.u[4]);
    // Request time and model are retained independently of the enclosing turn.
    calls.push([
      r.t,
      r.key,
      ...r.u,
      q.units,
      q.tier,
      m,
      p,
      s,
      r.publicAccount,
      +q.long,
      +q.assumed,
      r.u.write || 0,
      q.reason,
      +!!r.u.knownCache,
      c,
      r.outputMs ?? null,
      source,
    ]);
  }
  const daily = {},
    sources = { Windows: 0, WSL: 0 };
  for (const r of rows) {
    sources[r.source === 'WSL' ? 'WSL' : 'Windows'] += r.u[4];
    const key = localKey(r.t);
    daily[key] = (daily[key] ?? 0) + r.u[4];
  }
  const { turns, unassignedTokens } = require('./turns.cjs').turnList(
    marks,
    rows,
    sessionNames,
    projects,
    projectKey,
    cycles,
    now,
  );
  const byId = new Map(turns.map((t) => [t.id, t]));
  for (const m of marks)
    if (m.failure) {
      const turn = byId.get(m.key);
      const retry =
        m.state === 'retry' || turn?.status === 'completed' || (turn?.end != null && m.t < turn.end);
      const cycle = cycles.find((p) => p.start <= m.t && m.t < p.end);
      failures.push({
        id: m.key,
        t: m.t,
        source: m.source || 'Windows',
        account: m.publicAccount,
        session: turn?.session || '未知会话',
        project: turn?.project || '未知项目',
        model: m.model || turn?.models.at(-1) || '未知模型',
        state: retry ? 'retry' : 'failed',
        cycle: cycle?.start || 0,
        ...m.failure,
      });
    }
  return {
    at: now,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    quota,
    today: daily[localKey(now)] ?? 0,
    diag: {
      ...diag,
      sources,
      multi: !single,
      events: rows.length,
      unassigned: rows.filter((r) => !r.model).length,
      unassignedTokens,
    },
    turns,
    calls,
    failures,
    pricing: pricing.sheet,
    periods: cycles.map(({ start, end, reset }) => ({ start, end, reset })),
    data: [...table.values()],
    models: [...models.keys()],
  };
}
module.exports = { forecast, cyclesOf, localKey, summarize, projectKey };
