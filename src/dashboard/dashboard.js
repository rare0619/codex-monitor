'use strict';
const $ = (id) => document.getElementById(id),
  put = (id, v) => ($(id).textContent = v);
const h = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
const n = (v) => (v == null ? '—' : v.toLocaleString('en-US')),
  pad = (v) => String(v).padStart(2, '0');
const money = (v) =>
  v == null
    ? '未计价'
    : v === 0
      ? '$0.00'
      : v < 0.0001
        ? '<$0.0001'
        : '$' +
          v.toLocaleString('en-US', {
            minimumFractionDigits: v < 0.01 ? 4 : 2,
            maximumFractionDigits: v < 0.01 ? 4 : 2,
          });
const short = (v) =>
  v == null
    ? '—'
    : v < 1000
      ? n(v)
      : v < 1e6
        ? +(v / 1e3).toFixed(2) + 'K'
        : v < 1e9
          ? +(v / 1e6).toFixed(2) + 'M'
          : +(v / 1e9).toFixed(2) + 'B';
const percent = (x, y) => (x == null || !y ? '—' : ((x * 100) / y).toFixed(1) + '%');
const md = (t) => {
  const d = new Date(t);
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate());
};
const date = (t) => new Date(t).getFullYear() + '/' + md(t),
  clock = (t) => {
    const d = new Date(t);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
const dt = (t) => md(t) + ' ' + clock(t),
  stamp = (t) => date(t) + ' ' + clock(t) + ':' + pad(new Date(t).getSeconds());
const move = (t, k) => {
  const d = new Date(t);
  d.setDate(d.getDate() + k);
  return +d;
};
const day = (t) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return +d;
};
const week = (t) => move(day(t), -((new Date(t).getDay() + 6) % 7));
const month = (t) => {
  const d = new Date(day(t));
  d.setDate(1);
  return +d;
};
const jump = (t, k) => {
  const d = new Date(t);
  d.setMonth(d.getMonth() + k);
  return +d;
};
const palette = Array.from({ length: 8 }, (_, i) => 'var(--c' + (i + 1) + ')');
const stateNames = {
  success: '成功',
  completed: '完成',
  failed: '错误',
  interrupted: '中断',
  running: '进行中',
  unknown: '未确认',
  retry: '重试错误',
};
const labels = { tokens: 'Token', requests: '请求', cost: '费用' };
const paths = {
  requests: 'm3 7 5 0 3-4m-3 4 3 4M21 17h-5l-3-4m3 4-3 4M4 17h4L16 7h5',
  tokens: 'm2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  cost: 'M5 3h14v18l-3-2-4 2-4-2-3 2ZM9 8h6m-6 4h6m-6 4h3',
  copy: 'M8 7h12v14H8zM4 16V3h12',
};
const icon = (k) => '<svg viewBox="0 0 24 24"><path d="' + paths[k] + '"/></svg>';
const dot = (c) => '<i class="dot" style="color:' + c + '"></i>',
  empty = (msg) => '<div class="empty">' + h(msg || '该范围暂无记录') + '</div>';
const fmtMs = (v) => (v == null ? '—' : v < 1000 ? Math.round(v) + ' ms' : (v / 1000).toFixed(1) + ' s');
const fmtRate = (v) => (v == null ? '—' : v.toFixed(1) + ' tok/s');
let db,
  tab = 'overview',
  range = [],
  events = [],
  turns = [],
  visible = [],
  selectedTurns = [],
  page = 0,
  heatMetric = 'tokens',
  projectMetric = 'tokens',
  breakdown = 'model',
  logRows = [],
  sort = 'requests';
const fn = {
  account: '全部账号',
  project: '全部项目',
  model: '全部模型',
  session: '全部会话',
  result: '全部结果',
};
const step = 15;
function options(id, items, select) {
  const input = $(id),
    want = select ?? input.value;
  input.replaceChildren(...items.map(([v, t]) => new Option(t, v)));
  if (items.some(([v]) => String(v) === String(want))) input.value = want;
}
function decode(raw) {
  if (!raw) return;
  if (typeof raw === 'object') {
    load(raw);
    return;
  }
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')))
    .json()
    .then(load);
}
function load(snapshot) {
  if (!snapshot?.calls) return;
  // Local snapshots may finish decompressing out of order. An account
  // sample or a price refresh can also arrive between usage samples.
  if (!iframe && db && snapshot.at < db.at) return;
  if (
    db &&
    db.at === snapshot.at &&
    JSON.stringify(db.quota) === JSON.stringify(snapshot.quota) &&
    db.pricing.syncState === snapshot.pricing.syncState &&
    db.pricing.syncedAt === snapshot.pricing.syncedAt &&
    db.pricing.asOf === snapshot.pricing.asOf
  )
    return;
  const initial = !db;
  db = snapshot;
  const q = db.initial || {};
  turns = db.turns.map((v) => ({
    id: v[0],
    session: v[1],
    project: v[2],
    models: v[3],
    model: v[3].join(' / ') || '未知模型',
    t: v[4],
    end: v[5],
    duration: v[6],
    ttft: v[7],
    state: v[8],
    input: v[9],
    cache: v[10],
    out: v[11],
    total: v[12],
    speed: v[13],
    account: v[14] || '账号未标识',
    amount: v[15],
    missing: v[16],
    reasoning: v[17],
    source: v[18] || 'Windows',
  }));
  const byTurn = new Map(turns.map((v) => [v.id, v]));
  events = db.calls.map((v) => ({
    t: v[0],
    id: v[1],
    input: v[2],
    cache: v[17] ? v[3] : null,
    out: v[4],
    reasoning: v[5],
    total: v[6],
    units: v[7],
    amount: v[7] == null ? null : v[7] / 1e10,
    tier: v[8],
    model: db.models[v[9]],
    project: v[10],
    session: v[11],
    account: v[12],
    long: v[13],
    assumed: v[14],
    write: v[15],
    omitted: v[16],
    outputMs: v[19],
    speed: v[19] ? (1000 * v[4]) / v[19] : null,
    source: v[20] || 'Windows',
    state: 'success',
    turn: byTurn.get(v[1]),
  }));
  for (const e of db.failures) events.push({ source: 'Windows', ...e, turn: byTurn.get(e.id) });
  events.sort((a, b) => b.t - a.t);
  $('view').hidden = false;
  $('loading').hidden = true;
  if (initial) {
    if (['day', 'week', 'month', 'cycle', 'all', '7', '30'].includes(q.period))
      $('period').value = q.period;
    tab = q.view || 'overview';
    if (q.source) $('source').value = q.source;
  }
  $('source').disabled = !!(q.snapshotOnly && q.source);
  for (const k of ['account', 'project', 'model', 'session']) {
    const keys = [
      ...new Set(
        events.map((x) => x[k]).concat(turns.flatMap((v) => (k === 'model' ? v.models : [v[k]]))),
      ),
    ]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    if (k === 'session') keys.reverse();
    options(k, [['', fn[k]], ...keys.map((v) => [v, v])], initial ? q[k] : undefined);
  }
  if (q.snapshotOnly) {
    range = [[q.start, q.end, '本次查询']];
    $('at').hidden = true;
    options('at', [[0, '本次查询']], 0);
    $('period').value = q.period;
  } else buildPeriods(initial ? q : null);
  const status = db.diag;
  const sync = status.syncing
    ? 'WSL 同步中'
    : status.wslUnavailable
      ? 'WSL 暂不可用，保留历史'
      : status.sources?.WSL && !status.wslFiles
        ? 'WSL 离线，保留历史'
        : status.wslFiles
          ? 'WSL 已同步'
          : '';
  put(
    'foot',
    [db.zone, status.cached ? '本机缓存' : sync, status.failed || status.malformed ? '有缺失记录' : '']
      .filter(Boolean)
      .join(' · '),
  );
  put('updated', '更新于 ' + dt(db.at));
  const syncLabel = priceStatus(db.pricing);
  if ($('priceSync').textContent !== syncLabel) put('priceSync', syncLabel);
  $('priceSync').classList.toggle('warn', db.pricing.syncState === 'failed');
  quota(initial);
  render();
}
function buildPeriods(initial) {
  const k = $('period').value,
    now = db.at,
    old = +$('at').value,
    first = events.at(-1)?.t || now;
  if (k === 'cycle' && !db.periods.length) {
    $('period').value = '30';
    return buildPeriods();
  }
  if (k === 'cycle')
    range = db.periods
      .slice()
      .reverse()
      .map((p) => [p.start, p.end, date(p.start) + ' ' + clock(p.start) + ' – ' + dt(p.end)]);
  else if (['7', '30', 'all'].includes(k))
    range = [[day(k === 'all' ? first : move(now, 1 - Number(k))), move(day(now), 1), '']];
  else {
    const floor = { day, week, month }[k],
      advance = k === 'month' ? jump : move,
      delta = k === 'week' ? 7 : 1;
    range = [];
    for (let a = floor(now); a >= floor(first); a = advance(a, -delta)) {
      const b = advance(a, delta);
      range.push([
        a,
        b,
        k === 'month' ? date(a).slice(0, 7) : k === 'day' ? date(a) : date(a) + ' – ' + md(b - 1),
      ]);
    }
  }
  $('at').hidden = range.length <= 1;
  let i = initial?.offset || 0;
  if (initial?.date)
    i = range.findIndex(
      ([a, b]) =>
        a <= +new Date(initial.date + 'T00:00:00') && +new Date(initial.date + 'T00:00:00') < b,
    );
  options(
    'at',
    range.map(([a, b, v], index) => [index, v]),
    initial ? Math.max(0, i) : Math.min(old, range.length - 1),
  );
}
function quotaPercent(left) {
  // Match Crystal.Percent without rounding across a color or exhaustion boundary.
  const rounded = Math.floor(left * 10 + 0.5 + 1e-10) / 10;
  if (rounded === 0 && left > 0) return '<0.1%';
  return ([10, 20, 100].includes(rounded) && left < rounded ? '<' : '') + rounded + '%';
}
let quotaTimer;
function quota(init = false) {
  const q = db.quota || {},
    now = Date.now();
  const sampled = Number.isFinite(q.asOf) && q.asOf > 0;
  const valid =
    q.state !== 'unknown' &&
    Number.isFinite(q.reset) &&
    q.reset <= 253402300799999 &&
    q.reset > now &&
    (!sampled || q.asOf < q.reset) &&
    Number.isFinite(q.left) &&
    q.left >= 0 &&
    q.left <= 100;
  const stale =
    valid && (!sampled || q.state === 'stale' || now - q.asOf > 1800000 || q.asOf > now + 60000);
  const fresh = valid && !stale;
  const low = fresh && q.left < 20;
  $('quotaToggle').dataset.level = low ? (q.left < 10 ? 'critical' : 'warning') : '';
  put(
    'quotaToggle',
    '周剩余 ' +
      (valid ? quotaPercent(q.left) : '—') +
      '  ' +
      (stale ? '· 旧读数' : fresh && q.state === 'risk' ? '· 偏快' : '') +
      '  ⌄',
  );
  const source = q.source === 'account' ? '账号' : '日志';
  const sample = valid && sampled ? source + '采样 · ' + stamp(q.asOf) : '';
  let estimate = '等待最新额度';
  if (fresh) {
    estimate = q.label || '等待更多样本';
    if (q.state === 'risk') {
      if (q.emptyAt > 0 && q.emptyAt <= q.reset) estimate = dt(q.emptyAt) + ' 用尽';
    } else if (Number.isFinite(q.spare)) estimate = '预计余 ' + q.spare.toFixed(1) + '%';
  }
  const budget = fresh && Number.isFinite(q.budget) ? q.budget.toFixed(1) + ' 个百分点' : '—';
  $('qgrid').innerHTML =
    (sample ? '<small style="grid-column:1/-1">' + h(sample) + '</small>' : '') +
    [
      ['重置时间', valid ? dt(q.reset) : '待确认'],
      ['日均可用', budget],
      ['按当前均速', estimate],
    ]
      .map(([k, v]) => '<div><small>' + k + '</small><b>' + h(v) + '</b></div>')
      .join('');
  const resetTrial = init || $('trialBox').hidden;
  $('trialBox').hidden = !fresh || !(q.days > 0) || !q.left;
  if (!$('trialBox').hidden) {
    if (resetTrial) $('trial').value = Math.floor((q.budget || 0) * 10) / 10;
    trial();
  }
  // A static card or an unchanged local file still ages and expires.
  clearTimeout(quotaTimer);
  if (valid) {
    let next = q.reset;
    if (fresh) next = Math.min(next, q.asOf + 1800001);
    else if (q.asOf > now + 60000) next = Math.min(next, q.asOf - 60000);
    quotaTimer = setTimeout(() => quota(), Math.min(next - now, 2147483647));
  }
}
function trial() {
  const amt = +$('trial').value,
    q = db.quota,
    remaining = q.left - amt * q.days;
  put('daily', amt.toFixed(1));
  put(
    'trialResult',
    remaining >= 0
      ? '重置时预计余 ' + remaining.toFixed(1) + '%'
      : '预计 ' + dt(q.asOf + (86400000 * q.left) / amt) + ' 用尽',
  );
}
function bounds() {
  return range[+$('at').value || 0];
}
function render() {
  const [a, b] = bounds();
  const selections = ['source', 'account', 'project', 'model', 'session']
    .map((k) => [k, $(k).value])
    .filter(([, v]) => v);
  const filter = (v) =>
    v.t >= a &&
    v.t < b &&
    selections.every(([k, x]) => (k === 'model' && v.models ? v.models.includes(x) : v[k] === x));
  put('dates', date(a) + ' – ' + date(b - 1));
  for (const x of $('tabs').children) x.setAttribute('aria-selected', x.dataset.tab === tab);
  const summary = tab === 'overview';
  $('overview').hidden = !summary;
  $('log').hidden = summary;
  $('queryBox').hidden = summary;
  $('result').hidden = summary;
  $('query').placeholder =
    tab === 'errors'
      ? '搜索错误信息、类型或会话'
      : tab === 'turns'
        ? '搜索轮次、模型或会话'
        : '搜索事件、账号或模型';
  const statuses =
    tab === 'turns'
      ? ['completed', 'failed', 'interrupted', 'running', 'unknown']
      : tab === 'errors'
        ? ['failed', 'retry']
        : ['success', 'failed', 'retry'];
  options('result', [['', '全部结果'], ...statuses.map((s) => [s, stateNames[s]])]);
  $('reset').hidden = !['source', 'account', 'model', 'session', 'project', 'result', 'query'].some(
    (k) => !$(k).disabled && $(k).value,
  );
  visible = events.filter(filter);
  selectedTurns = turns.filter(filter);
  const all = stats(visible);
  const bySource = { Windows: 0, WSL: 0 };
  for (const v of visible)
    if (v.total && Object.hasOwn(bySource, v.source)) bySource[v.source] += v.total;
  $('source').title = $('source').value
    ? '按运行环境筛选'
    : '当前范围 · Windows ' + n(bySource.Windows) + ' / WSL ' + n(bySource.WSL) + ' Token';
  put('scope', new Set(visible.map((v) => v.session)).size + ' 个会话 · ' + n(all.requests) + ' 次请求');
  if (summary) overview(all);
  else logs();
  prices(all);
}
function stats(list) {
  const s = {
    requests: 0,
    tokens: 0,
    input: 0,
    cache: 0,
    out: 0,
    success: 0,
    failed: 0,
    retry: 0,
    amount: 0,
    priced: 0,
    missing: 0,
    missingTokens: 0,
    assumed: 0,
    fast: 0,
    long: 0,
    uncounted: 0,
  };
  for (const v of list) {
    if (v.state === 'retry') {
      s.retry++;
      continue;
    }
    s.requests++;
    if (v.state === 'failed') {
      s.failed++;
      continue;
    }
    s.success++;
    s.tokens += v.total;
    s.input += v.input;
    s.cache += v.cache || 0;
    s.out += v.out;
    s.fast += Number(v.tier === 'fast');
    s.long += v.long;
    if (v.cache == null) s.uncounted++;
    if (v.units == null) {
      s.missing++;
      s.missingTokens += v.total;
    } else {
      s.amount += v.units;
      s.priced++;
      s.assumed += v.assumed;
    }
  }
  s.cost = s.amount / 1e10;
  s.hit = s.uncounted ? '—' : percent(s.cache, s.input);
  return s;
}
function groups(list, key) {
  const out = new Map();
  for (const row of list) {
    let k = typeof key === 'function' ? key(row) : row[key];
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(row);
  }
  return [...out]
    .map(([name, list]) => ({ name, list, ...stats(list) }))
    .sort((a, b) => b.tokens - a.tokens);
}
const amount = (s) => (s.priced ? money(s.cost) + (s.missing ? '*' : '') : s.success ? '未计价' : '—');
const txt = (s, k) => (k === 'cost' ? amount(s) : short(s[k]));
function toggle(id, key) {
  return (
    '<div class="toggle">' +
    Object.entries(labels)
      .map(
        ([k, label]) =>
          '<button data-toggle="' +
          id +
          '" data-k="' +
          k +
          '" aria-pressed="' +
          (k === key) +
          '">' +
          label +
          '</button>',
      )
      .join('') +
    '</div>'
  );
}
const heading = (title, extra = '') => '<div class="heading"><h2>' + title + '</h2>' + extra + '</div>';
function spark(series, id) {
  const peak = Math.max(...series, 1e-10),
    points = series
      .map((v, i) => [(i * 300) / Math.max(1, series.length - 1), 32 - (30 * v) / peak].join(','))
      .join(' ');
  return (
    '<svg class="spark" viewBox="0 0 300 35" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="g' +
    id +
    '" x2="0" y2="1"><stop stop-color="var(--line)" stop-opacity=".27"/><stop offset="1" stop-color="var(--line)" stop-opacity=".015"/></linearGradient></defs><polygon points="0,34 ' +
    points +
    ' 300,34" fill="url(#g' +
    id +
    ')"/><polyline fill="none" points="' +
    points +
    '" stroke="var(--line)" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>'
  );
}
function metric(title, value, body, k, trend) {
  return (
    '<div class="box metric"><div class="row"><small>' +
    title +
    '</small><div class="badge">' +
    icon(k) +
    '</div></div><b class="big">' +
    value +
    '</b><p>' +
    body +
    '</p>' +
    spark(
      trend.map((s) => s[k]),
      k,
    ) +
    '</div>'
  );
}
function bins(list, count) {
  const [a, b] = bounds(),
    step = (b - a) / count,
    parts = Array.from({ length: count }, () => []);
  for (const v of list) parts[Math.min(count - 1, Math.max(0, Math.floor((v.t - a) / step)))].push(v);
  return parts.map((rows, i) => ({ t: a + step * i, end: a + step * (i + 1), ...stats(rows) }));
}
function axis(count) {
  const [a, b] = bounds(),
    steps = count < 15 ? 3 : 5;
  return (
    '<div class="axis">' +
    Array.from(
      { length: steps },
      (_, i) =>
        '<span>' +
        (b - a <= 90000000 ? clock : md)(a + Math.floor(((b - a - 1) * i) / (steps - 1))) +
        '</span>',
    ).join('') +
    '</div>'
  );
}
function heatCells(data, k) {
  const high = Math.max(...data.map((s) => s[k]), 1e-8);
  return data
    .map((s) => {
      const color = !s[k]
        ? 'var(--cell)'
        : 'color-mix(in srgb, var(--heat-end) ' +
          Math.round(100 * Math.pow(s[k] / high, 0.45)) +
          '%, var(--heat-start))';
      const caption =
        dt(s.t) + ' – ' + dt(s.end) + ' · ' + (k === 'cost' ? amount(s) : n(s[k]) + ' ' + labels[k]);
      return (
        '<button class="cell" title="' +
        h(caption) +
        '" data-bin="' +
        s.t +
        '" data-end="' +
        s.end +
        '" aria-label="' +
        h(caption) +
        '" style="background:' +
        color +
        '"></button>'
      );
    })
    .join('');
}
const line = (list, k, count) => '<div class="stripe">' + heatCells(bins(list, count), k) + '</div>';
function shape(items, k) {
  let sum = 0;
  const total = items.reduce((v, x) => v + x[k], 0);
  const sectors = items
    .filter((x) => x[k] > 0)
    .map((x) => {
      const a = sum;
      sum += (x[k] / total) * 100;
      return x.color + ' ' + a + '% ' + sum + '%';
    });
  return (
    '<div class="donut" style="background:' +
    (sectors.length ? 'conic-gradient(' + sectors.join(',') + ')' : 'var(--cell)') +
    '"><div><b>' +
    (k === 'cost' ? (total ? money(total) : '—') : short(total)) +
    '</b><small>' +
    labels[k] +
    (k === 'cost' ? ' USD' : '') +
    '</small></div></div>'
  );
}
function choose(key, v, html) {
  return (
    '<button class="name" data-filter="' +
    key +
    '" data-value="' +
    h(v) +
    '" title="查看 ' +
    h(v) +
    ' 的事件">' +
    html +
    '</button>'
  );
}
function donut(items, k) {
  const sum = items.reduce((n, v) => n + v[k], 0);
  return (
    heading(labels[k] + ' 分布') +
    (!items.length
      ? empty()
      : '<div class="visual">' +
        shape(items, k) +
        '<div class="legend">' +
        items
          .map(
            (s) =>
              '<div class="item">' +
              choose('model', s.name, dot(s.color) + h(s.name)) +
              '<b>' +
              txt(s, k) +
              '</b><small>' +
              percent(s[k], sum) +
              '</small></div>',
          )
          .join('') +
        '</div></div>')
  );
}
function table(head, body) {
  return (
    '<div class="scroll"><table><thead><tr>' +
    head.map((k) => '<th>' + k + '</th>').join('') +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}
function overview(s) {
  const [a, b] = bounds(),
    days = Math.max(1, Math.round((b - a) / 86400000)),
    cnt = days === 1 ? 24 : Math.min(52, days);
  const trend = bins(visible, cnt),
    errText = s.retry ? n(s.retry) + ' 条重试错误' : '未观测到重试错误';
  $('kpis').innerHTML =
    metric(
      '请求次数',
      short(s.requests),
      '<span class="ok">● ' +
        n(s.success) +
        ' 成功</span>　<span class="bad">● ' +
        n(s.failed) +
        ' 错误</span><br>' +
        errText,
      'requests',
      trend,
    ) +
    metric(
      '累计 Token',
      short(s.tokens),
      short(s.input) +
        ' 输入 / ' +
        short(s.out) +
        ' 输出<br>缓存命中 <span class="ok">' +
        s.hit +
        '</span>（' +
        short(s.cache) +
        '）',
      'tokens',
      trend,
    ) +
    metric(
      'API 费用估算 · USD',
      amount(s),
      '单次均价 ' +
        (s.priced ? money(s.cost / s.priced) : '—') +
        '<br>' +
        (s.missing
          ? '<span class="warn">' + n(s.missing) + ' 条未计价</span>'
          : '已计价 ' + n(s.priced) + ' 次调用') +
        (db.pricing.syncState === 'failed'
          ? '<br><span class="warn">同步失败，' +
            (lastPriceSync(db.pricing) ? '沿用缓存价' : '使用内置价') +
            '</span>'
          : ''),
      'cost',
      trend,
    );
  const cols = Math.min(60, Math.max(8, days === 1 ? 12 : days * 2)),
    heat = bins(visible, cols * 7);
  $('heat').innerHTML =
    heading('用量热力图', toggle('heat', heatMetric)) +
    '<div class="heat" style="grid-template-columns:repeat(' +
    cols +
    ',minmax(0,1fr))">' +
    heatCells(heat, heatMetric) +
    '</div>' +
    axis(cols) +
    '<p class="note">从上到下、从左到右按时间排列，点击色块查看事件</p>';
  const models = groups(visible, 'model'),
    projects = groups(visible, 'project');
  for (const set of [models, projects]) set.forEach((v, i) => (v.color = palette[i % palette.length]));
  $('health').innerHTML =
    heading('模型健康时间线', '<small>' + percent(s.success, s.requests) + ' 成功</small>') +
    (models.length
      ? models
          .map(
            (m) =>
              '<div class="healthRow">' +
              choose('model', m.name, h(m.name)) +
              '<div class="stripe">' +
              bins(m.list, cnt)
                .map((v) => {
                  const fill = v.failed
                    ? v.success
                      ? 'var(--mixed)'
                      : 'var(--failed)'
                    : v.retry
                      ? 'var(--retry)'
                      : v.success
                        ? 'var(--healthy)'
                        : 'var(--cell)';
                  const label =
                    dt(v.t) + ' · 成功 ' + v.success + ' · 失败 ' + v.failed + ' · 重试 ' + v.retry;
                  return (
                    '<button class="cell" aria-label="' +
                    h(label) +
                    '" title="' +
                    h(label) +
                    '" data-bin="' +
                    v.t +
                    '" data-end="' +
                    v.end +
                    '" data-m="' +
                    h(m.name) +
                    '" style="background:' +
                    fill +
                    '"></button>'
                  );
                })
                .join('') +
              '</div><strong>' +
              percent(m.success, m.requests) +
              '</strong></div>',
          )
          .join('')
      : empty());
  $('tokenDonut').innerHTML = donut(models, 'tokens');
  $('costDonut').innerHTML = donut(models, 'cost');
  $('projects').innerHTML =
    heading('项目用量统计', toggle('project', projectMetric)) +
    (projects.length
      ? '<div class="visual">' +
        shape(projects, projectMetric) +
        '<div class="legend">' +
        projects
          .slice()
          .sort((a, b) => b[projectMetric] - a[projectMetric])
          .map(
            (p) =>
              '<div class="project"><div class="row">' +
              choose('project', p.name, dot(p.color) + h(p.name) + ' ↗') +
              '<small>' +
              percent(p[projectMetric], s[projectMetric]) +
              '</small><b>' +
              txt(p, projectMetric) +
              '</b><small>' +
              (projectMetric === 'requests' ? short(p.tokens) + ' Token' : short(p.requests) + ' 次') +
              '</small></div>' +
              line(p.list, projectMetric, cnt) +
              '</div>',
          )
          .join('') +
        axis(cnt) +
        '</div></div>'
      : empty());
  const keys = { model: '模型', session: '会话', project: '项目', date: '每日', source: '来源' };
  const data =
    breakdown === 'model'
      ? models
      : breakdown === 'project'
        ? projects
        : groups(visible, breakdown === 'date' ? (v) => date(v.t) : breakdown);
  data.sort((a, b) => (breakdown === 'date' ? b.name.localeCompare(a.name) : b[sort] - a[sort]));
  const toolbar =
    '<div class="toggle">' +
    Object.entries(keys)
      .map(
        ([k, v]) =>
          '<button data-group="' + k + '" aria-pressed="' + (k === breakdown) + '">' + v + '</button>',
      )
      .join('') +
    '</div>';
  const th = (k, label) =>
    '<button data-sort="' + k + '">' + label + (sort === k ? ' ↓' : '') + '</button>';
  $('modelTable').innerHTML =
    heading(keys[breakdown] + '数据', toolbar) +
    (data.length
      ? table(
          [
            keys[breakdown],
            th('requests', '请求'),
            th('tokens', 'Token'),
            '缓存命中',
            th('cost', 'API 估算'),
            '平均首字',
            '平均速度',
            '峰值速度',
          ],
          data
            .map((m) => {
              const linked = [
                ...new Set(
                  m.list
                    .map((r) => r.turn)
                    .filter(
                      (t) =>
                        t && t.state === 'completed' && (breakdown !== 'model' || t.models.length === 1),
                    ),
                ),
              ];
              const speed = m.list.filter((r) => r.speed != null).map((r) => r.speed),
                delay = linked.filter((t) => t.ttft != null).map((t) => t.ttft);
              const avg = (values) =>
                values.length ? values.reduce((v, n) => v + n, 0) / values.length : null;
              const cell = choose(breakdown, m.name, (m.color ? dot(m.color) : '') + h(m.name) + ' ↗');
              return (
                '<tr><td>' +
                cell +
                '</td><td>' +
                n(m.requests) +
                '</td><td title="' +
                n(m.tokens) +
                '">' +
                short(m.tokens) +
                '</td><td class="ok">' +
                m.hit +
                '</td><td>' +
                amount(m) +
                '</td><td>' +
                fmtMs(avg(delay)) +
                '</td><td>' +
                fmtRate(avg(speed)) +
                '</td><td>' +
                fmtRate(speed.length ? speed.reduce((peak, r) => (r > peak ? r : peak), 0) : null) +
                '</td></tr>'
              );
            })
            .join(''),
        ) +
        '<p class="note">首字等待取已完成单模型轮次。输出速度按各次可用的生成时段估算，未记录时间的调用不计入均值与峰值。</p>'
      : empty());
}
function status(st) {
  return (
    '<span class="' +
    (st === 'failed'
      ? 'bad'
      : st === 'retry' || st === 'interrupted'
        ? 'warn'
        : st === 'running'
          ? 'blue'
          : st === 'unknown'
            ? 'muted'
            : 'ok') +
    '">' +
    dot('currentColor') +
    stateNames[st] +
    '</span>'
  );
}
let subrange = null;
function logs() {
  const errors = tab === 'errors',
    isTurn = tab === 'turns',
    needle = $('query').value.trim().toLowerCase(),
    result = $('result').value;
  logRows = (isTurn ? selectedTurns : visible).filter(
    (v) =>
      (!errors || v.state === 'failed' || v.state === 'retry') &&
      (!result || v.state === result) &&
      (!subrange || (v.t >= subrange[0] && v.t < subrange[1])) &&
      (!needle ||
        [
          stamp(v.t),
          v.id,
          v.source,
          v.account,
          v.project,
          v.model,
          v.session,
          v.category,
          v.message,
          v.tier,
          stateNames[v.state],
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  );
  const count = Math.max(1, Math.ceil(logRows.length / step));
  page = Math.min(page, count - 1);
  let html = heading(
    n(logRows.length) + (isTurn ? ' 轮' : errors ? ' 条错误' : ' 条事件'),
    subrange
      ? '<button class="link" id="unzoom">× ' + dt(subrange[0]) + ' – ' + dt(subrange[1]) + '</button>'
      : '',
  );
  const head = errors
    ? ['时间 / 来源 / 账号', '模型', '<span class="left">错误</span>', '']
    : [
        '时间 / 来源 / 账号',
        '模型',
        '结果',
        '速度 / 耗时',
        '输入',
        '缓存读取',
        '命中率',
        '输出',
        'API 估算',
      ];
  const body = logRows
    .slice(step * page, step * (page + 1))
    .map((v, i) => {
      const t = isTurn ? v : v.turn,
        speed = v.speed,
        duration = isTurn ? v.duration : v.outputMs;
      const cost =
        v.amount != null
          ? money(v.amount) + (v.missing ? '*' : '')
          : v.state === 'success' || v.total
            ? '未计价'
            : '—';
      const hint = '项目 ' + v.project + ' · ' + v.session + (v.id ? ' · ' + v.id : '');
      const start =
        '<tr data-source="' +
        h(v.source) +
        '" title="' +
        h(hint) +
        '"><td>' +
        stamp(v.t) +
        '<small>' +
        h(v.source) +
        ' · ' +
        h(v.account) +
        '</small></td><td class="left"><div class="clip name">' +
        h(v.model) +
        '</div><small class="clip name">' +
        h(
          errors || isTurn
            ? v.project
            : v.tier
              ? (v.assumed ? 'Standard（推定）' : v.tier) + (v.long ? ' · 长上下文' : '')
              : v.project,
        ) +
        '</small></td>';
      if (errors)
        return (
          start +
          '<td class="errorText"><span class="tag">' +
          h(v.category) +
          '</span>' +
          h(v.message) +
          '</td><td><button class="icon" title="复制脱敏错误" aria-label="复制脱敏错误" data-copy="' +
          (i + step * page) +
          '">' +
          icon('copy') +
          '</button></td></tr>'
        );
      return (
        start +
        '<td>' +
        status(v.state) +
        '</td><td title="整轮首字等待 ' +
        fmtMs(t?.ttft) +
        '">' +
        fmtRate(speed) +
        '<small>' +
        fmtMs(duration) +
        '</small></td><td title="总输入 ' +
        n(v.input) +
        '，已扣除缓存读取">' +
        (v.input == null || v.cache == null ? '—' : short(v.input - v.cache)) +
        '</td><td>' +
        short(v.cache) +
        '</td><td class="ok">' +
        percent(v.cache, v.input) +
        '</td><td title="含推理 ' +
        n(v.reasoning) +
        '">' +
        short(v.out) +
        '</td><td title="' +
        h(v.omitted || v.amount?.toFixed(8) || '') +
        '">' +
        cost +
        '</td></tr>'
      );
    })
    .join('');
  html += body ? table(head, body) : empty(errors ? '当前筛选没有错误记录' : '没有匹配的记录');
  html +=
    '<div class="pages"><button data-page="-1" ' +
    (!page ? 'disabled' : '') +
    '>上一页</button>' +
    (page + 1) +
    ' / ' +
    count +
    '<button data-page="1" ' +
    (page + 1 >= count ? 'disabled' : '') +
    '>下一页</button></div>';
  $('log').innerHTML =
    html +
    '<div class="note" style="padding:0 14px 13px">' +
    (errors
      ? '仅展示日志中明确记录的错误。复制内容已做脱敏处理。'
      : (isTurn
          ? '按开始时间归属整轮。'
          : '速度和时长按首个输出片段到用量事件之间的时间估算，计时缺失时留空。') +
        ' 输入列为扣除缓存读取后的 Token，输出包含推理。') +
    '</div>';
}
function lastPriceSync({ syncedAt, syncState }) {
  // asOf is the price sheet date. Older snapshots have no sync timestamp.
  return syncState !== 'bundled' && Number.isFinite(syncedAt) && syncedAt > 0 && syncedAt <= 8.64e15
    ? date(syncedAt) + ' ' + clock(syncedAt)
    : '';
}
function priceStatus(rates) {
  const last = lastPriceSync(rates);
  const bundled = '内置价目快照' + (rates.asOf ? ' · ' + rates.asOf : '');
  const fallback = last ? '沿用 ' + last + ' 同步的报价' : '使用' + bundled;
  if (rates.syncState === 'failed') return '官网价目同步失败，' + fallback;
  if (rates.syncState === 'pending') return '正在同步官网价目，' + fallback;
  if (!last) return bundled;
  if (rates.syncState === 'ok') return '官网价目已同步 · ' + last;
  return '本机缓存 · 官网价目上次同步于 ' + last;
}
function modelPrices(rates, name) {
  // Match the billing lookup in prices.cjs, keeping the original model label in the table.
  const key = String(name ?? '').replace(/-\d{4}-\d\d-\d\d$/, '');
  return Object.hasOwn(rates.models, key) ? rates.models[key] : {};
}
function prices(s) {
  const rates = db.pricing;
  put('priceCount', n(s.priced) + ' 条已计价' + (s.missing ? ' · ' + n(s.missing) + ' 条未计价' : ''));
  $('explain').innerHTML =
    '<p>监视器运行时每天从 OpenAI 官网同步价目，同步时间按本机时区显示。本机用量按 ' +
    h(rates.asOf) +
    ' 的 API 标价重新估算（美元）。订阅实际扣费请查看官方账单。未计入工具、区域费、税费或其他优惠。每次请求按模型和档位计算，输入超过 ' +
    n(rates.shortUpTo) +
    ' Token 时整次切换长上下文价（适用模型）。</p>' +
    '<p>普通输入、缓存读取、缓存写入、输出分别计价。仅对日志中明确的写入量计写入价，未指定时按 30 分钟。输入含缓存，输出含推理，均不重复计算。当前筛选有 ' +
    n(s.fast) +
    ' 次 Fast、' +
    n(s.long) +
    ' 次长上下文、' +
    n(s.assumed) +
    ' 次档位缺失按 Standard 估算。' +
    (s.missing ? '带 * 的费用仅覆盖可计价的请求，未计价 ' + n(s.missingTokens) + ' Token。' : '') +
    '</p>' +
    '<p>有用量凭据的调用计入成功，最终错误单独计入失败；可识别的重试单独列示。不同账号使用匿名代号，缺少账号字段的历史归入“账号未标识”。</p><p>单价单位为美元 / 百万 Token。来源 ' +
    h(rates.source) +
    '</p>';
  const models = [...new Set(visible.map((x) => x.model))];
  const rows = models.flatMap((name) =>
    Object.entries(modelPrices(rates, name))
      .filter(
        ([tier]) => tier === 'standard' || visible.some((x) => x.tier === tier && x.model === name),
      )
      .flatMap(([tier, data]) =>
        data.map(
          (v, i) =>
            '<tr><td>' +
            h(name) +
            '</td><td>' +
            h(tier) +
            ' · ' +
            (i ? '长' : '短') +
            '</td>' +
            v.map((x) => '<td>' + (x == null ? '—' : n(x)) + '</td>').join('') +
            '</tr>',
        ),
      ),
  );
  $('rates').innerHTML = table(
    ['模型', '档位', '输入', '缓存读取', '输出', '写 30m', '写 12h'],
    rows.join(''),
  );
}
function say(msg) {
  put('toast', msg);
  $('toast').hidden = false;
  clearTimeout(say.t);
  say.t = setTimeout(() => ($('toast').hidden = true), 2100);
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    say('已复制脱敏错误');
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    t.style.cssText = 'position:fixed;left:-9999px';
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    say(ok ? '已复制脱敏错误' : '请选中错误内容手动复制');
  }
}
function switchTab(name) {
  tab = name;
  page = 0;
  subrange = null;
  $('result').value = '';
  $('query').value = '';
  render();
}
$('tabs').onclick = (e) => {
  if (e.target.dataset.tab) switchTab(e.target.dataset.tab);
};
$('overview').onclick = (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  const d = el.dataset;
  if (d.toggle) {
    if (d.toggle === 'heat') heatMetric = d.k;
    else projectMetric = d.k;
  }
  if (d.group) breakdown = d.group;
  if (d.sort) sort = d.sort;
  if (d.bin) {
    tab = 'events';
    page = 0;
    subrange = [+d.bin, +d.end];
    if (d.m) $('model').value = d.m;
  }
  if (d.filter) {
    if (d.filter === 'date') {
      $('period').value = 'day';
      buildPeriods({ date: d.value.replaceAll('/', '-') });
    } else $(d.filter).value = d.value;
    tab = 'events';
    page = 0;
    subrange = null;
  }
  render();
};
$('log').onclick = (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.id === 'unzoom') {
    subrange = null;
    page = 0;
    render();
    return;
  }
  if (button.dataset.page) {
    page += +button.dataset.page;
    logs();
  }
  if (button.dataset.copy != null) {
    const row = logRows[+button.dataset.copy];
    copy([stamp(row.t), row.model, row.category, row.message].join(' · '));
  }
};
$('query').oninput = () => {
  page = 0;
  logs();
  $('reset').hidden = false;
};
for (const id of ['source', 'account', 'model', 'session', 'project', 'result', 'period', 'at']) {
  $(id).onchange = () => {
    if (id === 'period' && iframe) {
      rpc({
        id: 2,
        method: 'tools/call',
        params: {
          name: 'show_dashboard',
          arguments: {
            period: $('period').value,
            view: tab,
            ...(db.initial?.source ? { source: db.initial.source } : {}),
          },
        },
      });
      return;
    }
    if (id === 'period') buildPeriods({});
    page = 0;
    subrange = null;
    render();
  };
}
$('reset').onclick = () => {
  for (const id of ['source', 'account', 'model', 'session', 'project', 'result', 'query'])
    if (!$(id).disabled) $(id).value = '';
  subrange = null;
  page = 0;
  render();
};
$('quotaToggle').onclick = () => {
  if (db) quota();
  $('quota').hidden = !$('quota').hidden;
  $('quotaToggle').setAttribute('aria-expanded', String(!$('quota').hidden));
};
$('trial').oninput = trial;
document.addEventListener('visibilitychange', () => {
  if (db && !document.hidden) quota();
});
const loopback = location.hostname === '127.0.0.1' && !!location.hash;
const iframe = window.parent !== window && !loopback && location.protocol !== 'file:';
// Change only CSS tokens. Keep the user's tab, filters and scroll position intact.
const scheme = matchMedia('(prefers-color-scheme: dark)');
let preference = 'system';
function applyTheme(mode) {
  if (mode === 'dark' || mode === 'light' || mode === 'system') preference = mode;
  document.documentElement.dataset.theme =
    preference === 'system' ? (scheme.matches ? 'dark' : 'light') : preference;
}
scheme.addEventListener('change', () => applyTheme());
applyTheme(window.openai?.theme);
const native = location.protocol === 'file:' && window.chrome?.webview;
if (native) {
  native.addEventListener('message', (event) => {
    if (event.data === 'snapshot') refresh();
    if (event.data?.theme) applyTheme(event.data.theme);
    if (event.data?.dock) $('dockClose').hidden = false;
  });
  const collapse = () => native.postMessage('collapse');
  $('dockClose').onclick = collapse;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !$('dockClose').hidden) {
      e.preventDefault();
      collapse();
    }
  });
  native.postMessage('ready');
}
// A single authenticated stream is open only while the side tab is visible.
let themeStream, themeRetry;
async function followTheme() {
  clearTimeout(themeRetry);
  themeStream?.abort();
  if (document.hidden) return;
  const controller = (themeStream = new AbortController());
  try {
    const res = await fetch('/appearance', {
      signal: controller.signal,
      cache: 'no-store',
      headers: { authorization: 'Bearer ' + location.hash.slice(1) },
    });
    if (!res.ok) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const modes = (pending + value).split('\n');
      pending = modes.pop();
      for (const mode of modes) applyTheme(mode);
    }
  } catch {
    /* An app restart or a hidden tab cancels the stream. */
  } finally {
    if (!controller.signal.aborted && !document.hidden) themeRetry = setTimeout(followTheme, 5000);
  }
}
if (loopback) {
  followTheme();
  document.addEventListener('visibilitychange', followTheme);
  window.addEventListener('pagehide', () => {
    clearTimeout(themeRetry);
    themeStream?.abort();
  });
}
const rpc = (o) => parent.postMessage({ jsonrpc: '2.0', ...o }, '*');
let etag,
  loading = false;
async function refresh(force = false) {
  if (loading) return;
  loading = true;
  try {
    if (loopback) {
      const headers = { authorization: 'Bearer ' + location.hash.slice(1) };
      if (force) {
        await fetch('/refresh', { method: 'POST', headers });
        await new Promise((r) => setTimeout(r, 800));
      }
      if (etag) headers['if-none-match'] = etag;
      const res = await fetch('/snapshot', { headers, cache: 'no-store' });
      if (res.status === 304) {
        if (db) quota();
        return;
      }
      if (!res.ok) throw Error('no snapshot');
      const d = await res.json();
      etag = res.headers.get('etag');
      load(d);
    } else if (iframe) {
      if (force)
        rpc({
          id: 2,
          method: 'tools/call',
          params: { name: 'show_dashboard', arguments: db?.initial || {} },
        });
    } else {
      const node = document.createElement('script');
      node.src = 'local/data.js?v=' + Date.now();
      node.onload = () => node.remove();
      node.onerror = () => {
        node.remove();
        if (!db) put('loading', '等待插件准备数据…');
      };
      document.head.append(node);
    }
  } catch {
    if (!db) put('loading', '等待插件本机采集进程…');
    else put('updated', '连接中断 · 上次更新 ' + dt(db.at));
  } finally {
    loading = false;
  }
}
$('refresh').onclick = () => (native ? native.postMessage('refresh') : refresh(true));
window.loadMonitor = decode;
if (iframe) {
  const accept = (x) => {
    if (x?.monitorPayload)
      decode(x.monitorPayload).catch(() =>
        put('loading', '当前客户端无法解压统计卡片，请使用 Codex 侧栏。'),
      );
  };
  window.addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.jsonrpc !== '2.0') return;
    const m = e.data;
    if (m.id === 1 && m.result) {
      applyTheme(m.result.hostContext?.theme);
      rpc({ method: 'ui/notifications/initialized', params: {} });
    }
    if (m.method === 'ui/notifications/host-context-changed') applyTheme(m.params?.theme);
    if (m.method === 'ui/notifications/tool-result') accept(m.params?._meta);
    if (m.id === 2) accept(m.result?._meta);
  });
  const receive = (e) => {
    const globals = e?.detail?.globals;
    applyTheme(globals?.theme ?? window.openai?.theme);
    if (!e || globals?.toolResponseMetadata)
      accept(globals?.toolResponseMetadata ?? window.openai?.toolResponseMetadata);
  };
  window.addEventListener('openai:set_globals', receive);
  receive();
  rpc({
    id: 1,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'codex-monitor', version: '2.12.0' },
      appCapabilities: {},
      protocolVersion: '2026-01-26',
    },
  });
  new ResizeObserver(() =>
    rpc({
      method: 'ui/notifications/size-changed',
      params: { height: Math.min(1200, document.body.scrollHeight) },
    }),
  ).observe(document.body);
} else {
  refresh();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  setInterval(
    () => {
      if (!document.hidden) refresh();
    },
    loopback ? 7000 : 30000,
  );
}
