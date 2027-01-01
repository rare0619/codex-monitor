'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { scan } = require('./usage.cjs');
const { summarize } = require('./metrics.cjs');
const { liveMeter } = require('./active-turn.cjs');
const { historyReader, combine } = require('./wsl-history.cjs');
const { openStore } = require('./storage.cjs');
const { servePanel, packStream } = require('./panel.cjs');
const pricing = require('./prices.cjs');
const { createPriceSync, watchPrices } = require('./price-sync.cjs');
const { watchQuota } = require('./quota-sync.cjs');

const root = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const desktop = process.argv.includes('--windows');
const base =
  process.env.CODEX_MONITOR_ROOT ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CodexMonitor');
const target = path.join(base, 'local');
const dashboard = desktop ? __dirname : path.join(__dirname, '../dashboard');
const watch = process.argv.includes('--watch');
const parent = Number(process.argv.find((s) => s.startsWith('--parent='))?.slice(9));
const dry = process.argv.includes('--check');
const store = dry ? null : openStore(target, root);
const useWsl =
  process.platform === 'win32' &&
  path.resolve(root).toLowerCase() === path.join(os.homedir(), '.codex').toLowerCase();
const notices =
  desktop && parent && watch && !dry
    ? require('./session-notices.cjs').sessionNotices(target, (line) =>
        process.stdout.write('notices ' + line + '\n'),
      )
    : null;
const collect = historyReader({ list: useWsl ? undefined : async () => [], notices });
let incoming,
  scanning = false,
  wslTimer;
let wslStatus = { files: 0, failed: 0, malformed: 0, packed: 0, unavailable: 0 },
  syncing = useWsl;
const delta = () => ({ rows: [], marks: [], samples: [], index: [], diag: wslStatus });
async function syncWsl() {
  if (scanning || !watch || !useWsl) return;
  if (incoming) {
    clearTimeout(wslTimer);
    wslTimer = setTimeout(syncWsl, 5000);
    return;
  }
  scanning = true;
  clearTimeout(wslTimer);
  try {
    const batch = await collect(store.fileIndex());
    const { read, ...status } = batch.diag;
    if (read || syncing || JSON.stringify(status) !== JSON.stringify(wslStatus)) {
      incoming = batch;
      wslStatus = status;
      syncing = false;
      await run();
    }
  } catch (e) {
    syncing = false;
    wslStatus = { ...wslStatus, unavailable: 1 };
    console.error('WSL history sync unavailable');
  } finally {
    scanning = false;
    wslTimer = setTimeout(syncWsl, 12000);
  }
}
let quotaPoll, pendingQuota;
function refresh() {
  quotaPoll?.check();
  run(true);
}
const panel =
  watch && !dry
    ? servePanel(dashboard, target, refresh, (visible) => {
        // Report only the presence of a live authenticated tab to the Windows parent.
        if (desktop && parent) process.stdout.write(visible ? 'visible\n' : 'hidden\n');
      })
    : null;
const meter =
  desktop && parent && watch && !dry
    ? liveMeter(root, (line) => process.stdout.write('meter ' + line + '\n'))
    : null;
process.on('exit', () => {
  quotaPoll?.close();
  meter?.close();
  if (store) store.close();
});
let pendingSheet,
  cache = new Map(),
  lastUpdate = 0,
  day = '',
  first = true,
  timer,
  busy = false,
  again = false;
function replace(name, body) {
  const file = path.join(target, name),
    tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
}
async function update(force) {
  const local = await scan(root, cache, notices?.lifecycle);
  if (notices) {
    for (const [name, log] of local.cache)
      if (cache.get(name) !== log) notices.observe('local', root, name, log);
    await notices.flush('local', root);
  }
  // Install a new snapshot only between scans, before any quotes are computed.
  if (pendingSheet) {
    pricing.setSheet(pendingSheet);
    pendingSheet = null;
    force = true;
  }
  if (local.changed || first || force) meter?.sample(local);
  if (pendingQuota !== undefined) force = true;
  if (
    !force &&
    !first &&
    !incoming &&
    !local.changed &&
    day === new Date().toDateString() &&
    Date.now() - lastUpdate < 60000
  )
    return;
  // A large first WSL import runs asynchronously. Until it commits, the panel
  // keeps serving the last consistent snapshot, including any offline history.
  const remote = watch ? incoming || delta() : await collect();
  const result = combine(local, remote);
  if (pendingQuota !== undefined) result.liveQuota = pendingQuota;
  result.diag.syncing = watch && syncing;
  const batch = store ? store.ingest(result) : result;
  pendingQuota = undefined;
  if (incoming === remote) incoming = null;
  if (!watch && !batch.rows.length && (!result.diag.files || result.diag.files === result.diag.failed))
    throw Error('No readable Codex logs');
  const data = summarize(batch);
  if (!dry) {
    fs.mkdirSync(target, { recursive: true });
    data.turns = store.ledger(data.turns);
    // A compressed export supports offline file previews; SQLite is the source of history.
    let packed;
    if (first || force || !watch || Date.now() - lastExport > (dashboardOpen ? 6000 : 60000)) {
      packed = await packStream(data);
      replace('data.js', 'window.loadMonitor("' + packed.toString('base64') + '");\n');
      lastExport = Date.now();
    }
    panel?.set(data, packed);
    replace('status.json', JSON.stringify({ at: data.at, today: data.today, ...data.quota }));
  }
  first = false;
  lastUpdate = data.at;
  day = new Date().toDateString();
  cache = local.cache;
  if (!watch) {
    const sum = batch.rows.reduce((a, r) => a + r.u[4], 0);
    if (sum !== data.data.reduce((a, r) => a + r[9], 0)) throw Error('Totals do not reconcile');
    console.log(
      JSON.stringify(
        {
          diag: data.diag,
          periods: data.periods.length,
          total: sum,
          today: data.today,
          quota: data.quota,
        },
        null,
        2,
      ),
    );
  }
}
async function run(force = false) {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  clearTimeout(timer);
  if (parent) {
    try {
      process.kill(parent, 0);
    } catch {
      process.exit(0);
    }
  }
  try {
    await update(force);
    // Report progress even on an idle chat. A successful scan is independent
    // of quota availability, window visibility and the active thread.
    if (parent && desktop && watch) process.stdout.write('scan-ok\n');
  } catch (e) {
    console.error(e.message);
    if (!watch || first) {
      process.exitCode = 1;
      if (desktop && parent) process.exit(1);
      return;
    }
  } finally {
    busy = false;
  }
  if (again) {
    again = false;
    return run(true);
  }
  if (watch) timer = setTimeout(run, desktop ? 3000 : 15000);
}
let lastExport = 0,
  dashboardOpen = false;
if (desktop && watch) {
  const input = require('node:readline').createInterface({ input: process.stdin });
  input.on('line', (line) => {
    if (line === 'refresh') {
      refresh();
      syncWsl();
    } else if (line === 'quota') quotaPoll?.check();
    else if (line === 'open' || line === 'close') {
      dashboardOpen = line === 'open';
      if (dashboardOpen) quotaPoll?.check();
    } else if (line.startsWith('theme ')) panel?.setTheme(line.slice(6));
    else if (notices && line.startsWith('ack ')) {
      try {
        notices.ack(JSON.parse(line.slice(4)));
      } catch {
        /* Ignore a malformed acknowledgement. */
      }
    }
  });
  input.on('close', () => process.exit(process.exitCode || 0));
}
notices?.publish();
if (watch && !dry) {
  // Only the desktop collector polls the account. MCP connections share its
  // SQLite snapshot, so opening more chats cannot create extra requests.
  if (desktop && process.platform === 'win32') {
    quotaPoll = watchQuota(root, (value) => {
      pendingQuota = value;
      run(true);
    });
  }
  watchPrices(target, (sheet) => {
    pendingSheet = sheet;
    if (!first || busy) run(true);
  });
} else if (!dry) pricing.setSheet(createPriceSync(target).sheet);
run();
if (watch && useWsl) syncWsl();
