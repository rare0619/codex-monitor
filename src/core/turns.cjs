'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { HOUR } = require('./usage.cjs');
const pricing = require('./prices.cjs');

// Count input tokens, not requests. The cache-read count is a subset of input.
function cacheHitPercent(input, cached) {
  return Number.isSafeInteger(input) &&
    input > 0 &&
    Number.isSafeInteger(cached) &&
    cached >= 0 &&
    cached <= input
    ? (100 * cached) / input
    : null;
}
function addUsage(v, r) {
  pricing.addQuote(v.fees, pricing.quoteForRow(r), r.u[4]);
  if (r.u[0] > 0 && r.u.knownCache === false) v.cacheMissing = true;
  v.input += r.u[0];
  v.cachedInput += r.u[1];
  v.output += r.u[2];
  v.total += r.u[4];
}
function agentCounters(label) {
  return { label, input: 0, cachedInput: 0, output: 0, total: 0, fees: pricing.emptyCost() };
}
function breakdown(agents) {
  const names = new Set();
  return Array.from(agents.values(), (v) => {
    const cached = v.cacheMissing ? null : v.cachedInput;
    let label = v.label;
    for (let n = 2; names.has(label); n++) label = v.label + ' ' + n;
    names.add(label);
    const cost = pricing.summary(v.fees);
    return {
      label,
      input: v.input,
      output: v.output,
      cached,
      total: v.total,
      hit: cacheHitPercent(v.input, cached),
      usd: cost.apiEstimateUSD,
      missing: cost.unpricedRequests,
    };
  });
}
function turnList(marks, rows, sessions, projects, projectKey, cycles, now, mainThread) {
  const map = new Map(),
    latest = new Map();
  let missing = 0;
  function entry(r) {
    const key = r.session + '\0' + r.turn;
    if (!map.has(key)) {
      const id = r.key || createHash('sha256').update(key).digest('hex').slice(0, 16);
      map.set(key, {
        id,
        session:
          sessions.get(r.session) ||
          '会话 · ' + createHash('sha256').update(r.session).digest('hex').slice(0, 8),
        project: projects.get(projectKey(r.project)) || '未知项目',
        models: new Set(),
        start: r.t,
        last: r.t,
        end: null,
        durationMs: null,
        firstTokenMs: null,
        status: 'unknown',
        started: false,
        requests: 0,
        input: 0,
        cachedInput: 0,
        source: r.source || 'Windows',
        account: r.publicAccount || '账号未标识',
        fees: pricing.emptyCost(),
        output: 0,
        reasoningOutput: 0,
        total: 0,
        tps: null,
      });
    }
    const v = map.get(key);
    v.start = Math.min(v.start, r.t);
    v.last = Math.max(v.last, r.t);
    if (v.project === '未知项目') v.project = projects.get(projectKey(r.project)) || v.project;
    return v;
  }
  for (const m of marks) {
    const v = entry(m);
    if (m.state === 'retry') continue;
    if (m.state === 'started') {
      if (!v.started || v.start >= m.t) latest.set(m.session, v);
      v.started = true;
      if (v.end && m.t > v.end) {
        v.end = null;
        v.durationMs = null;
        v.status = 'unknown';
      }
      continue;
    }
    v.status = m.state;
    v.end = m.t;
    if (m.duration != null) v.durationMs = m.duration;
    if (m.ttft != null) v.firstTokenMs = m.ttft;
  }
  for (const r of rows) {
    if (!r.turn) {
      missing += r.u[4];
      continue;
    }
    const v = entry(r);
    addUsage(v, r);
    // Only the live meter requests a breakdown. These counters are display
    // values, never new usage events for the database or dashboard.
    if (mainThread) {
      v.agents ??= new Map([[mainThread, agentCounters('主代理')]]);
      if (!v.agents.has(r.thread)) v.agents.set(r.thread, agentCounters(r.label || '子代理'));
      addUsage(v.agents.get(r.thread), r);
    }
    if (r.publicAccount && r.publicAccount !== '账号未标识') v.account = r.publicAccount;
    if (!v.requests) v.source = r.source || 'Windows';
    v.models.add(r.model || '未知模型');
    v.requests++;
    v.reasoningOutput += r.u[3];
  }
  const recent = new Set(latest.values());
  const turns = [...map.values()].sort((a, b) => a.start - b.start);
  let pos = 0;
  for (const v of turns) {
    v.models = [...v.models];
    if (v.agents?.size > 1) v.agents = breakdown(v.agents);
    else if (v.agents) delete v.agents;
    if (!v.end && recent.has(v) && now - v.last < 0.5 * HOUR) v.status = 'running';
    v.success = v.status === 'completed' ? true : v.status === 'failed' ? false : null;
    if (v.end != null && v.durationMs != null && !v.started) v.start = v.end - v.durationMs;
    if (v.durationMs == null && v.started && v.last > v.start) v.durationMs = v.last - v.start;
    if (v.durationMs > 0 && v.requests && (v.end || v.started))
      v.tps = +((1000 * v.output) / v.durationMs).toFixed(2);
    if (v.requests === 0)
      for (const k of ['input', 'cachedInput', 'output', 'reasoningOutput', 'total']) v[k] = null;
    if (v.cacheMissing) v.cachedInput = null;
    v.cacheHitPercent = cacheHitPercent(v.input, v.cachedInput);
    Object.assign(v, pricing.summary(v.fees), {
      priceDate: pricing.sheet.asOf,
      priceRevision: pricing.revision,
    });
    delete v.fees;
    delete v.cacheMissing;
    while (pos < cycles.length && cycles[pos].end <= v.start) pos++;
    v.cycle = cycles[pos] && v.start >= cycles[pos].start ? cycles[pos].start : 0;
    delete v.started;
  }
  return { turns: turns.sort((a, b) => b.start - a.start), unassignedTokens: missing };
}
function latestTurn(turns) {
  return turns.reduce((best, v) => (!best || v.last > best.last ? v : best), null);
}

// Merge by stable per-turn key so archiving, re-reading and restarting do not append duplicates.
function saveLedger(folder, turns, now) {
  fs.mkdirSync(folder, { recursive: true });
  const dest = path.join(folder, 'turns.json'),
    tmp = dest + '.' + process.pid + '.tmp';
  let existing = [];
  try {
    existing = JSON.parse(fs.readFileSync(dest, 'utf8')).turns;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const out = new Map(existing.map((t) => [t.id, t]));
  for (const t of turns) {
    const previous = out.get(t.id);
    if (!previous || t.last >= previous.last) out.set(t.id, t);
  }
  for (const t of out.values())
    if (t.status === 'running' && now - t.last > 0.5 * HOUR) t.status = 'unknown';
  const sorted = [...out.values()].sort((a, b) => b.start - a.start);
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, asOf: now, turns: sorted }));
  fs.renameSync(tmp, dest);
  return sorted;
}
module.exports = { turnList, saveLedger, latestTurn, cacheHitPercent };
