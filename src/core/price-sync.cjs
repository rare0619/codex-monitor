'use strict';
const fs = require('node:fs');
const path = require('node:path');
const bundled = require('./api-prices.json');
const { parsePricing } = require('./price-parser.cjs');
const { rateRevision } = require('./prices.cjs');

const url = 'https://developers.openai.com/api/docs/pricing.md';
const maxBytes = 1024 * 1024;
const hour = 60 * 60 * 1000;
function day(time) {
  const date = new Date(time);
  const pad = (n) => String(n).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

// The URL and request are independent of the user's account, logs and model names.
async function fetchRates(request) {
  const response = await request(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
  });
  if (
    response.status !== 200 ||
    !response.body ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    throw new Error('Pricing page unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Pricing response too large');
    chunks.push(chunk);
  }
  return parsePricing(Buffer.concat(chunks).toString('utf8'));
}

function replace(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

function readCache(file) {
  try {
    if (fs.statSync(file).size > maxBytes) return;
    const { syncedAt, models, shortUpTo, revision } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      !Number.isSafeInteger(syncedAt) ||
      syncedAt <= 0 ||
      syncedAt > 8.64e15 ||
      !Number.isSafeInteger(shortUpTo) ||
      shortUpTo <= 0 ||
      !Object.keys(models).length ||
      rateRevision({ models, shortUpTo }) !== revision
    )
      return;
    return { ...bundled, asOf: day(syncedAt), syncedAt, models, shortUpTo };
  } catch {
    // Missing, interrupted or corrupt caches are replaced only by a valid response.
  }
}

// All installed MCP servers and the collector share this file. Recheck the cache
// inside the lock so simultaneous startup cannot trigger duplicate downloads.
function createPriceSync(folder, { now = Date.now, request = fetch } = {}) {
  const file = path.join(folder, 'official-prices.json');
  const retry = file + '.retry';
  const lock = file + '.lock';
  let sheet = { ...bundled, syncedAt: 0, syncState: 'bundled' };
  let failedAt = 0,
    inFlight;
  function load() {
    const cached = readCache(file);
    if (cached && cached.syncedAt > sheet.syncedAt) sheet = { ...cached, syncState: 'cached' };
    try {
      const at = Number(fs.readFileSync(retry, 'utf8'));
      if (Number.isSafeInteger(at)) failedAt = Math.max(at, failedAt);
    } catch {}
  }
  function due() {
    const time = now();
    if (sheet.syncedAt && day(sheet.syncedAt) === day(time)) return 'ok';
    if (failedAt > sheet.syncedAt && day(failedAt) === day(time) && time - failedAt < hour)
      return 'failed';
    return 'pending';
  }
  function status(syncState) {
    if (sheet.syncState !== syncState) sheet = { ...sheet, syncState };
  }
  async function refresh() {
    let owned = false;
    try {
      fs.mkdirSync(folder, { recursive: true });
      // Recover after an interrupted collector. A normal fetch times out in 15s.
      const stat = fs.statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > 120000) {
        try {
          fs.unlinkSync(lock);
        } catch {}
      }
      try {
        fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
        owned = true;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      load();
      status(due());
      if (!owned || sheet.syncState !== 'pending') return;
      const rates = await fetchRates(request);
      const syncedAt = now();
      const data = { syncedAt, ...rates, revision: rateRevision(rates) };
      replace(file, JSON.stringify(data));
      sheet = { ...bundled, ...rates, syncedAt, asOf: day(syncedAt), syncState: 'ok' };
      failedAt = 0;
      try {
        fs.unlinkSync(retry);
      } catch {}
    } catch {
      failedAt = now();
      status('failed');
      // Never overwrite good prices with an error page or a failed sync attempt.
      try {
        replace(retry, String(failedAt));
      } catch {}
    } finally {
      if (owned) {
        try {
          fs.unlinkSync(lock);
        } catch {}
      }
    }
  }
  load();
  function check() {
    if (inFlight) return inFlight;
    status(due());
    if (sheet.syncState !== 'pending') return Promise.resolve();
    inFlight = refresh().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }
  return {
    check,
    get sheet() {
      return sheet;
    },
  };
}

// Polling the local date handles sleep, time zone changes and clock adjustments.
// Check once immediately, then on a lightweight timer independent of log writes.
function watchPrices(folder, changed) {
  const sync = createPriceSync(folder);
  let previous;
  function publish() {
    if (previous === sync.sheet) return;
    previous = sync.sheet;
    changed(previous);
  }
  function check() {
    const done = sync.check();
    publish();
    done.then(publish);
  }
  check();
  setInterval(check, 30000).unref();
  return check;
}

module.exports = { createPriceSync, watchPrices };
