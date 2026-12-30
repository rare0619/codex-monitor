'use strict';
// No database or network access. Only the selected counters leave this reader.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createInterface } = require('node:readline');
const { pipeline } = require('node:stream/promises');

const { cleanError } = require('./errors.cjs');
const HOUR = 3_600_000,
  DAY = 24 * HOUR,
  WEEK = DAY * 7;
const valid = (n) => Number.isSafeInteger(n) && n >= 0;
const nonempty = (s) => typeof s === 'string' && s.length > 0;

// Order: input, cached input, output, reasoning, total. Cached and reasoning are subsets.
function tokens(x) {
  if (!x || !valid(x.input_tokens) || !valid(x.output_tokens)) return null;
  const {
    input_tokens: i,
    output_tokens: o,
    total_tokens: t,
    cached_input_tokens: c,
    reasoning_output_tokens: r,
  } = x;
  const a = [i, valid(c) && c <= i ? c : 0, o, valid(r) ? r : 0, valid(t) ? t : i + o];
  a.knownCache = valid(c) && c <= i;
  a.write = x.cache_write_input_tokens ?? 0;
  a.retention = x.prompt_cache_retention;
  return a;
}
function weekly(raw) {
  const bucket = raw?.rateLimitsByLimitId?.codex ?? raw?.rateLimits ?? raw;
  if (!bucket || (bucket.limitId ?? bucket.limit_id ?? 'codex') !== 'codex') return null;
  for (const w of [bucket.primary, bucket.secondary]) {
    if (!w || (w.windowDurationMins ?? w.window_minutes) !== 10080) continue;
    const used = w.usedPercent ?? w.used_percent,
      reset = w.resetsAt ?? w.resets_at;
    if (Number.isFinite(used) && valid(reset) && reset > 0 && reset < 1e11)
      return { used: Math.max(0, Math.min(100, used)), end: reset * 1000 };
  }
  return null;
}

function newFile(name) {
  const thread =
    path.basename(name).match(/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl/i)?.[1] ?? name;
  return {
    thread,
    session: thread,
    account: '',
    project: '',
    model: '',
    offset: 0,
    rows: [],
    samples: [],
    marks: [],
    active: null,
    last: null,
    detailed: false,
    errors: 0,
    repeats: 0,
    shadows: 0,
  };
}

// Forks can replay the parent's header. Only the first header describes the
// owner of a rollout. Keep a short display name, never a prompt or a path.
function ownerOf(p, thread) {
  const spawn = p.source?.subagent?.thread_spawn;
  const agent = !!(p.thread_source === 'subagent' || p.source === 'subagent' || p.source?.subagent);
  const parent = p.parent_thread_id || spawn?.parent_thread_id;
  const pathName = p.agent_path || spawn?.agent_path;
  const leaf = typeof pathName === 'string' ? pathName.split('/').at(-1) : null;
  const name = [leaf, p.agent_nickname, spawn?.agent_nickname].find(
    (s) => nonempty(s) && /^[\p{L}\p{N}_. -]{1,64}$/u.test(s) && s.trim(),
  );
  return {
    thread,
    session: p.session_id || thread,
    parent: nonempty(parent) ? parent : null,
    agent,
    label: agent && name ? name.trim().slice(0, 32) : '',
  };
}

function attribution(file, p, turn) {
  const active = file.active === turn;
  const rootTurn = p.root_turn_id || p.turn_attribution?.root_turn_id || (active && file.activeRoot);
  const parentTurn =
    p.parent_turn_id || p.turn_attribution?.parent_turn_id || (active && file.activeParent);
  const owner = file.owner;
  const delegated = owner?.agent && ((rootTurn && rootTurn !== turn) || parentTurn);
  const thread = p.thread_id || (delegated ? owner.thread : file.thread);
  return {
    thread,
    ownerThread: owner?.thread,
    rootTurn: nonempty(rootTurn) ? rootTurn : null,
    parentTurn: nonempty(parentTurn) ? parentTurn : null,
    agent: !!owner?.agent && thread === owner.thread,
    label: owner?.label,
    parent: owner?.parent,
  };
}

function parseLine(file, line, lifecycle) {
  // Avoid decoding chat, commands, images and tool output as JSON.
  const head = line.slice(0, 300);
  const kind = /"type"\s*:\s*"([^"]+)"/.exec(head)?.[1];
  if (!['session_meta', 'turn_context', 'token_usage_record', 'event_msg'].includes(kind)) return;
  if (
    kind === 'event_msg' &&
    !/"type"\s*:\s*"(token_count|token_usage_record|thread_settings_applied|task_started|task_complete|turn_started|turn_completed|turn_failed|turn_aborted|task_failed|stream_error|error|item_completed)"/.test(
      head,
    )
  )
    return;
  if (head.includes('"item_completed"') && !/"type"\s*:\s*"(Reasoning|AgentMessage)"/.test(head)) return;
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    file.errors++;
    return;
  }
  const p = e?.payload;
  if (!p || typeof p !== 'object') return;
  if (e.type === 'session_meta') {
    file.owner ??= ownerOf(p, nonempty(p.id) ? p.id : file.thread);
    // The first header is the rollout owner. Forks may then replay a parent's
    // header, turn IDs and terminal events. Keep this separate from accounting.
    if (lifecycle && !('noticeOwner' in file)) {
      const desktop = p.originator === 'Codex Desktop' || (!p.originator && p.source === 'vscode');
      const user =
        (!p.thread_source || p.thread_source === 'user') &&
        !p.source?.subagent &&
        p.source !== 'subagent' &&
        !p.agent_path &&
        !p.agent_role;
      file.noticeOwner = desktop && user && nonempty(p.id) ? p.id : null;
      file.noticeCreated = Date.parse(p.timestamp || e.timestamp);
    }
    file.active = null;
    file.activeRoot = file.activeParent = null;
    file.firstItem = null;
    if (nonempty(p.id)) file.thread = p.id;
    file.session = p.session_id || file.thread;
    file.account = p.creator_account_id || file.account;
    file.project = p.cwd || '';
    file.tier = null;
    file.retention = null;
    file.model = '';
    return;
  }
  const t = Date.parse(e.timestamp);
  if (!Number.isFinite(t)) {
    file.errors++;
    return;
  }
  const type = e.type === 'event_msg' ? p.type : e.type;
  if (type === 'item_completed') {
    if (
      ['Reasoning', 'AgentMessage'].includes(p.item?.type) &&
      valid(p.started_at_ms) &&
      p.started_at_ms > 0
    ) {
      const turn = p.turn_id || file.active;
      if (turn && (file.firstItem?.turn !== turn || p.started_at_ms < file.firstItem.start))
        file.firstItem = { turn, start: p.started_at_ms };
    }
    return;
  }
  if (type === 'turn_context') {
    file.model = p.model || file.model;
    if ('service_tier' in p) file.tier = p.service_tier;
    if ('prompt_cache_retention' in p) file.retention = p.prompt_cache_retention;
    file.project = p.cwd || file.project;
  }
  if (
    [
      'task_started',
      'turn_started',
      'turn_context',
      'task_complete',
      'turn_completed',
      'turn_failed',
      'task_failed',
      'turn_aborted',
      'stream_error',
      'error',
    ].includes(type)
  ) {
    const turn = p.turn_id || p.turn?.id || file.active;
    if (!turn) return;
    const terminal = p.turn?.status || p.status;
    const state =
      type === 'stream_error'
        ? 'retry'
        : ['task_started', 'turn_started', 'turn_context'].includes(type)
          ? 'started'
          : type === 'turn_aborted' || ['cancelled', 'interrupted', 'aborted'].includes(terminal)
            ? 'interrupted'
            : type === 'error' || type.endsWith('_failed') || terminal === 'failed' || p.error
              ? 'failed'
              : 'completed';
    if (lifecycle && file.noticeOwner)
      lifecycle(file, {
        t,
        turn,
        state,
        type,
        thread: p.thread_id,
        started: p.started_at,
        ended: p.completed_at,
      });
    const info = attribution(file, p, turn);
    if (state === 'started') {
      file.active = turn;
      file.activeRoot = info.rootTurn;
      file.activeParent = info.parentTurn;
    }
    // A later terminal event supersedes an error that the client retried.
    else if (file.active === turn && type !== 'error' && state !== 'retry') file.active = null;
    file.marks.push({
      t,
      turn,
      state,
      ...info,
      session: file.session,
      project: file.project,
      model: file.model,
      account: file.account,
      failure: ['failed', 'retry'].includes(state)
        ? cleanError(p.error ?? p.turn?.error ?? p.message)
        : null,
      duration: valid(p.duration_ms) ? p.duration_ms : null,
      ttft: valid(p.time_to_first_token_ms) ? p.time_to_first_token_ms : null,
    });
    return;
  }
  if (type === 'thread_settings_applied') {
    file.model = p.thread_settings?.model || file.model;
    file.tier = p.thread_settings?.service_tier ?? null;
    file.retention = p.thread_settings?.prompt_cache_retention ?? null;
    return;
  }
  let u, id;
  if (type === 'token_usage_record') {
    u = tokens(p.usage);
    if (!u) {
      file.errors++;
      return;
    }
    file.detailed = true;
    if (nonempty(p.response_id)) id = 'r/' + p.response_id;
  } else if (type === 'token_count') {
    const w = weekly(p.rate_limits);
    if (w && w.end > t && w.end - t <= WEEK + 120000)
      file.samples.push({ t, account: file.account, ...w });
    const total = tokens(p.info?.total_token_usage);
    const last = tokens(p.info?.last_token_usage);
    const prior = file.last;
    if (total) file.last = total;
    if (total && prior && total[4] === prior[4]) {
      file.repeats++;
      return;
    }
    // A detailed stream also emits cumulative snapshots with a different baseline.
    if (file.detailed) {
      file.shadows++;
      return;
    }
    if (prior && total && total[4] > prior[4] && total.every((v, i) => v >= prior[i])) {
      u = total.map((v, i) => v - prior[i]);
      u.write = total.write - prior.write;
      u.retention = total.retention;
      u.knownCache = prior.knownCache && total.knownCache && u[1] <= u[0];
      if (!u.knownCache) {
        u.knownCache = !!(last?.knownCache && last[0] === u[0] && last[4] === u[4]);
        u[1] = u.knownCache ? last[1] : 0;
      }
    } else u = last; // First or rewound observation may include inherited history.
    if (!u && total && total[4]) file.errors++;
    if (!u) return;
  } else return;
  const firstItem = file.firstItem;
  file.firstItem = null;
  if (!u[4]) return;
  u.retention ??= p.prompt_cache_retention ?? file.retention;
  const session = p.session_id || file.session;
  id ??= [session, t, p.turn_id || '', u.join(',')].join('/');
  file.rows.push({
    id,
    t,
    ...attribution(file, p, p.turn_id || file.active),
    turn: p.turn_id || file.active,
    account: file.account,
    project: file.project,
    session,
    model: p.model || file.model,
    u,
    outputMs:
      firstItem &&
      firstItem.turn === (p.turn_id || file.active) &&
      t - firstItem.start >= 100 &&
      t - firstItem.start < 3600000
        ? t - firstItem.start
        : null,
    tier: p.service_tier ?? file.tier,
    legacy: type === 'token_count',
  });
}

async function discover(folder, list) {
  let entries;
  try {
    entries = await fs.promises.readdir(folder, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  for (const ent of entries) {
    const name = path.join(folder, ent.name);
    if (ent.isDirectory()) await discover(name, list);
    if (ent.isFile() && /^rollout-.*\.jsonl(\.zst)?$/i.test(ent.name)) list.push(name);
  }
}

async function readLog(name, old, info, lifecycle) {
  const st = info || (await fs.promises.stat(name));
  const packed = name.endsWith('.zst');
  const same = old && old.ino === st.ino && old.birth === st.birthtimeMs;
  if (same && old.size === st.size && old.modified === st.mtimeMs) return old;
  const append = same && !packed && old.size < st.size;
  const file = append
    ? { ...old, rows: old.rows.slice(), samples: old.samples.slice(), marks: old.marks.slice() }
    : newFile(name);
  Object.assign(file, {
    ino: st.ino,
    birth: st.birthtimeMs,
    size: st.size,
    modified: st.mtimeMs,
    packed,
  });
  if (!st.size) return file;
  const stream = fs.createReadStream(name, {
    start: file.offset,
    end: st.size - 1,
    highWaterMark: 256 * 1024,
  });
  if (packed) {
    if (!zlib.createZstdDecompress) {
      stream.destroy();
      throw Error('Node.js 24 required for Zstandard');
    }
    await pipeline(stream, zlib.createZstdDecompress(), async function (source) {
      for await (const line of createInterface({ input: source, crlfDelay: Infinity }))
        parseLine(file, line, lifecycle);
    });
  } else {
    // Commit only complete lines. A partial UTF-8 sequence is read from the same offset next time.
    let pending = Buffer.alloc(0);
    for await (const chunk of stream) {
      const block = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0,
        pos;
      while ((pos = block.indexOf(10, start)) !== -1) {
        const prefix = block.toString('utf8', start, Math.min(pos, start + 300));
        if (
          /"(session_meta|turn_context|thread_settings_applied|token_count|token_usage_record|task_started|task_complete|turn_started|turn_completed|turn_failed|turn_aborted|task_failed|stream_error|error|item_completed)"/.test(
            prefix,
          )
        )
          parseLine(file, block.toString('utf8', start, pos), lifecycle);
        start = pos + 1;
      }
      file.offset += start;
      pending = block.subarray(start);
    }
  }
  return file;
}

async function scan(root, cache = new Map(), lifecycle) {
  const names = [];
  for (const sub of ['sessions', 'archived_sessions']) await discover(path.join(root, sub), names);
  const next = new Map();
  const diag = {
    files: names.length,
    packed: 0,
    failed: 0,
    malformed: 0,
    legacy: 0,
    repeats: 0,
    mirrors: 0,
    copies: 0,
  };
  const unique = new Map(),
    samples = [],
    marks = [];
  let changed = cache.size !== names.length;
  for (const name of names.sort()) {
    const old = cache.get(name);
    let f;
    try {
      f = await readLog(name, old, undefined, lifecycle);
    } catch {
      diag.failed++;
      f = old;
      changed = true;
    }
    if (!f) continue;
    if (old !== f) changed = true;
    next.set(name, f);
    diag.packed += Number(f.packed);
    diag.malformed += f.errors;
    diag.repeats += f.repeats;
    diag.mirrors += f.shadows;
    for (const r of f.rows) {
      if (unique.has(r.id)) {
        diag.copies++;
        // A fork can replay the same request before the original file is read.
        const first = unique.get(r.id);
        if (first.ownerThread !== first.thread && r.ownerThread === r.thread) unique.set(r.id, r);
        continue;
      }
      unique.set(r.id, r);
      if (r.legacy) diag.legacy++;
    }
    for (const s of f.samples) samples.push(s);
    for (const m of f.marks) marks.push(m);
  }
  const rows = [...unique.values()].sort((a, b) => a.t - b.t);
  samples.sort((a, b) => a.t - b.t);
  marks.sort((a, b) => a.t - b.t);
  return { rows, samples, marks, diag, cache: next, changed };
}

module.exports = { scan, discover, readLog, parseLine, newFile, weekly, HOUR, DAY, WEEK };
