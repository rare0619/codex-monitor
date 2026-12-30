'use strict';
const path = require('node:path'),
  fs = require('node:fs');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { projectKey } = require('./metrics.cjs');
const { WEEK } = require('./usage.cjs');
const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
const profileKey = (home) => hash(path.resolve(home).toLowerCase());
function alias(account) {
  return account ? '账号 · ' + hash(account).slice(0, 6) : '账号未标识';
}
function safeProject(raw) {
  if (!raw) return '';
  return (
    hash(projectKey(raw)) +
    '/' +
    (raw
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || '未知项目')
  );
}
function safeSession(value) {
  return hash(value) + '-' + (/^[a-f0-9-]{12,}$/i.test(value) ? value.slice(-8) : hash(value).slice(-8));
}
const turnKey = (r) => (r.turn ? hash(r.session + '\0' + r.turn).slice(0, 16) : null);
const schema = String.raw`
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests(
  id TEXT PRIMARY KEY, t INTEGER, account TEXT, project TEXT, session TEXT, turn TEXT, model TEXT, tier TEXT,
  input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER, total INTEGER, cacheKnown INTEGER,
  writes INTEGER, retention TEXT, legacy INTEGER, costUnits INTEGER, priceDate TEXT);
CREATE INDEX IF NOT EXISTS reqTime ON requests(t);
CREATE INDEX IF NOT EXISTS reqTurn ON requests(turn);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, t INTEGER, account TEXT, project TEXT, session TEXT,
  turn TEXT, model TEXT, state TEXT, duration INTEGER, ttft INTEGER, category TEXT, message TEXT);
CREATE INDEX IF NOT EXISTS eventTime ON events(t);
CREATE TABLE IF NOT EXISTS quota(t INTEGER, account TEXT, used REAL, end INTEGER, PRIMARY KEY(t,account,end));
CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, started INTEGER, last INTEGER, status TEXT, total INTEGER,
  estimateUSD REAL, snapshot TEXT);
CREATE INDEX IF NOT EXISTS turnTime ON turns(started);
CREATE TABLE IF NOT EXISTS wsl_files(fileKey TEXT PRIMARY KEY, stamp TEXT NOT NULL, errors INTEGER NOT NULL) WITHOUT ROWID;
`;
function usage(r) {
  const u = [r.input, r.cached, r.output, r.reasoning, r.total];
  u.knownCache = !!r.cacheKnown;
  u.write = r.writes;
  u.retention = r.retention;
  return u;
}
// Scan only newly inserted records after the initial load. Query tools read
// inside a consistent SQLite snapshot and never keep the cursor on disk.
function load(db, previous) {
  const state = previous || {
    rows: [],
    marks: [],
    samples: [],
    cursors: { requests: 0, events: 0, quota: 0 },
    normalized: true,
  };
  const { rows, marks, samples, cursors } = state;
  function append(table, arr, convert) {
    const size = arr.length;
    const query = db.prepare('SELECT rowid AS seq,* FROM ' + table + ' WHERE rowid>? ORDER BY rowid');
    for (const row of query.iterate(cursors[table])) {
      cursors[table] = row.seq;
      arr.push(convert(row));
    }
    if (size !== arr.length)
      arr.sort(
        (a, b) => a.t - b.t || (table === 'requests' ? (a.id > b.id ? 1 : a.id < b.id ? -1 : 0) : 0),
      );
  }
  append('requests', rows, (r) => {
    return {
      id: r.id,
      session: r.session,
      turn: r.turn,
      t: r.t,
      project: r.project,
      account: r.account,
      model: r.model,
      tier: r.tier,
      outputMs: r.outputMs ?? null,
      source: r.source || 'Windows',
      u: usage(r),
      legacy: !!r.legacy,
    };
  });
  append('events', marks, (r) => ({
    ...r,
    source: r.source || 'Windows',
    failure: r.category ? { category: r.category, message: r.message } : null,
  }));
  append('quota', samples, (r) => ({ t: r.t, account: r.account, used: r.used, end: r.end }));
  const live = db.prepare("SELECT value FROM meta WHERE k='liveQuota'").get();
  if (live) {
    const snapshot = JSON.parse(live.value);
    state.liveQuota = snapshot.clearedAt == null ? snapshot : null;
    state.quotaClearedAt = snapshot.clearedAt;
  }
  state.diag = JSON.parse(db.prepare("SELECT value FROM meta WHERE k='quality'").get()?.value || '{}');
  return state;
}
function openStore(folder, home) {
  const pricing = require('./prices.cjs');
  fs.mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, 'monitor.sqlite'));
  db.exec(
    'PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;PRAGMA temp_store=MEMORY;',
  );
  db.exec(schema);
  if (
    !db
      .prepare('PRAGMA table_info(requests)')
      .all()
      .some((x) => x.name === 'outputMs')
  )
    db.exec('ALTER TABLE requests ADD COLUMN outputMs INTEGER');
  // Existing rows predate WSL history and came exclusively from Windows.
  for (const table of ['requests', 'events']) {
    if (
      !db
        .prepare('PRAGMA table_info(' + table + ')')
        .all()
        .some((c) => c.name === 'source')
    )
      db.exec('ALTER TABLE ' + table + " ADD COLUMN source TEXT NOT NULL DEFAULT 'Windows'");
  }
  db.exec('PRAGMA user_version=3');
  const set = db.prepare('INSERT OR REPLACE INTO meta(k,value) VALUES(?,?)');
  const get = (k) => db.prepare('SELECT value FROM meta WHERE k=?').get(k)?.value;
  if (get('profile') && get('profile') !== profileKey(home)) {
    db.close();
    throw Error('Different Codex profile');
  }
  set.run('profile', profileKey(home));
  const req = db.prepare(
    'INSERT INTO requests(id,t,account,project,session,turn,model,tier,input,cached,output,reasoning,total,cacheKnown,writes,retention,legacy,costUnits,priceDate,outputMs,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET outputMs=excluded.outputMs WHERE requests.outputMs IS NULL AND excluded.outputMs IS NOT NULL RETURNING rowid AS seq',
  );
  const mark = db.prepare(
    'INSERT OR IGNORE INTO events(id,t,account,project,session,turn,model,state,duration,ttft,category,message,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  const sample = db.prepare('INSERT OR IGNORE INTO quota VALUES(?,?,?,?)');
  const priorQuota = db.prepare(
    'SELECT used,end FROM quota WHERE account=? AND t<=? ORDER BY t DESC LIMIT 1',
  );
  // Polls update freshness independently of observation history. An unavailable
  // account service is not the same as an explicit sign-out or missing window.
  function saveLiveQuota(value) {
    if (value === undefined) return false;
    if (value === null) {
      set.run('liveQuota', JSON.stringify({ clearedAt: Date.now() }));
      return true;
    }
    const { t, used, end } = value;
    if (
      !Number.isSafeInteger(t) ||
      t <= 0 ||
      !Number.isSafeInteger(end) ||
      end <= t ||
      end - t > WEEK + 120000 ||
      !Number.isFinite(used) ||
      used < 0 ||
      used > 100
    )
      return false;
    const previous = JSON.parse(get('liveQuota') || '{}');
    if (t < (previous.t ?? previous.clearedAt ?? 0)) return false;
    const account =
      typeof value.account === 'string' && value.account.trim() ? alias(value.account) : null;
    // Unidentified readings are display-only: they cannot safely share a history.
    if (account) {
      const prior = previous.account === account ? previous : priorQuota.get(account, t);
      if (!prior || used !== prior.used || end !== prior.end) sample.run(t, account, used, end);
    }
    set.run('liveQuota', JSON.stringify({ t, account, used, end }));
    return true;
  }
  const check = db.prepare('INSERT OR REPLACE INTO wsl_files(fileKey,stamp,errors) VALUES(?,?,?)');
  function fileIndex() {
    return new Map(
      db
        .prepare('SELECT * FROM wsl_files')
        .all()
        .map((f) => [f.fileKey, f]),
    );
  }
  const upsert = db.prepare(
    'INSERT INTO turns VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET started=excluded.started,last=excluded.last,status=excluded.status,total=excluded.total,estimateUSD=excluded.estimateUSD,snapshot=excluded.snapshot WHERE excluded.snapshot<>turns.snapshot',
  );
  const save = (v) =>
    upsert.run(
      v.id,
      v.start,
      v.last,
      v.status,
      v.total ?? null,
      v.apiEstimateUSD ?? null,
      JSON.stringify(v),
    );
  function tx(f) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = f();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  if (!get('imported'))
    tx(() => {
      const former = path.join(folder, 'turns.json');
      if (fs.existsSync(former))
        for (const t of JSON.parse(fs.readFileSync(former, 'utf8')).turns || []) save(t);
      set.run('imported', '1');
    });
  const processed = new WeakSet();
  let lastBatch,
    previousTurns = new Map();
  function ingest(batch) {
    const { quote, sheet, revision } = pricing;
    let changed = false,
      reload = false;
    tx(() => {
      if (get('priceRevision') !== revision) {
        // Stream the old counters without rebuilding events, quota or the WSL index.
        const rows = db.prepare(
          'SELECT rowid,model,tier,input,cached,output,reasoning,total,cacheKnown,writes,retention FROM requests ORDER BY rowid',
        );
        const price = db.prepare('UPDATE requests SET costUnits=?,priceDate=? WHERE rowid=?');
        for (const r of rows.iterate())
          price.run(quote(r.model, usage(r), r.tier).units, sheet.asOf, r.rowid);
        set.run('priceRevision', revision);
        changed = true;
      }
      if (get('priceDate') !== sheet.asOf) set.run('priceDate', sheet.asOf);
      const pending = [];
      for (const r of batch.rows)
        if (!processed.has(r)) {
          const q = quote(r.model, r.u, r.tier);
          const result = req.get(
            hash(r.id),
            r.t,
            alias(r.account),
            safeProject(r.project),
            safeSession(r.session),
            turnKey(r),
            r.model || '',
            r.tier ?? null,
            ...r.u,
            Number(r.u.knownCache !== false),
            r.u.write ?? 0,
            r.u.retention ?? null,
            Number(r.legacy),
            q.units,
            sheet.asOf,
            r.outputMs ?? null,
            r.source === 'WSL' ? 'WSL' : 'Windows',
          );
          if (result) {
            changed = true;
            if (result.seq <= lastBatch?.cursors.requests) reload = true;
          }
          pending.push(r);
        }
      for (const m of batch.marks)
        if (!processed.has(m)) {
          const key = turnKey(m),
            err = m.failure;
          const result = mark.run(
            hash([key, m.t, m.state, err?.message].join('|')),
            m.t,
            alias(m.account),
            safeProject(m.project),
            safeSession(m.session),
            key,
            m.model || '',
            m.state,
            m.duration,
            m.ttft,
            err?.category ?? null,
            err?.message ?? null,
            m.source === 'WSL' ? 'WSL' : 'Windows',
          );
          changed ||= !!result.changes;
          pending.push(m);
        }
      for (const s of batch.samples)
        if (!processed.has(s)) {
          const result = sample.run(s.t, s.account ? alias(s.account) : '', s.used, s.end);
          changed ||= !!result.changes;
          pending.push(s);
        }
      if (saveLiveQuota(batch.liveQuota)) changed = true;
      for (const f of batch.index || []) check.run(f.key, f.stamp, f.errors);
      set.run('quality', JSON.stringify(batch.diag));
      set.run('lastScan', String(Date.now()));
      for (const r of pending) processed.add(r);
    });
    if (changed || !lastBatch) lastBatch = load(db, reload ? null : lastBatch);
    return { ...lastBatch, diag: batch.diag };
  }
  function ledger(turns) {
    if (!previousTurns.size)
      for (const r of db.prepare('SELECT snapshot FROM turns').all()) {
        const v = JSON.parse(r.snapshot);
        previousTurns.set(v.id, v);
      }
    const changed = [];
    for (const v of turns) {
      const old = previousTurns.get(v.id);
      if (
        !old ||
        v.last !== old.last ||
        v.status !== old.status ||
        v.requests !== old.requests ||
        v.apiEstimateUSD !== old.apiEstimateUSD ||
        old.priceRevision !== v.priceRevision ||
        old.session !== v.session ||
        old.project !== v.project ||
        old.cycle !== v.cycle ||
        old.account !== v.account ||
        old.source !== v.source
      )
        changed.push(v);
    }
    if (changed.length)
      tx(() => {
        for (const v of changed) save(v);
      });
    for (const v of changed) previousTurns.set(v.id, v);
    return [...previousTurns.values()].sort((a, b) => b.start - a.start);
  }
  return {
    ingest,
    ledger,
    fileIndex,
    close() {
      db.close();
    },
  };
}
function readStore(folder, home, maxAge = 75000) {
  const p = path.join(folder, 'monitor.sqlite');
  if (!fs.existsSync(p)) return null;
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000;PRAGMA temp_store=MEMORY;BEGIN;');
    const get = (k) => db.prepare('SELECT value FROM meta WHERE k=?').get(k)?.value;
    const asOf = Number(get('lastScan') || 0);
    if (get('profile') !== profileKey(home) || Date.now() - asOf > maxAge) return null;
    const result = load(db);
    result.asOf = asOf;
    return result;
  } finally {
    db.close();
  }
}
module.exports = { openStore, readStore, alias, turnKey };
