'use strict';
const { DAY, WEEK } = require('./usage.cjs');
const { localKey } = require('./metrics.cjs');
const price = require('./prices.cjs');

const groups = ['day', 'project', 'session', 'model', 'source'];
const ranges = ['cycle', 'day', 'week', 'month', '7', '30', 'all'];
const columns = { project: 2, session: 3, model: 4, source: 13 };

function bounds(db, a) {
  const period = a.period ?? 'cycle',
    back = a.offset ?? 0;
  if (!ranges.includes(period) || !Number.isInteger(back) || back < 0 || back > 3650)
    throw Error('无效时间范围');
  if (a.date && !['day', 'week', 'month'].includes(period))
    throw Error('date 仅用于日、周、月，请用 offset 选择重置周期。');
  if (period === 'cycle') {
    const available = db.periods.filter((p) => p.start <= db.at);
    const expired = available.at(-1)?.end <= db.at;
    if (expired && !back)
      throw Error('上一周期已结束，等待新的重置时间。可查询 offset=1 或按自然日查看。');
    const p = available.at(-(1 + back - (expired ? 1 : 0)));
    if (!p) throw Error('该周期没有可识别的额度快照。请改按自然周或日期查询。');
    return { period, start: p.start, end: p.end, estimated: true };
  }
  if (period === 'all') return { period, start: db.data[0]?.[0] ?? 0, end: db.at + 1 };
  if (period === '7' || period === '30') {
    const x = new Date(db.at);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() + 1 - back * Number(period));
    const end = +x;
    x.setDate(x.getDate() - Number(period));
    return { period, start: +x, end };
  }
  const first = new Date(a.date ? a.date + 'T00:00:00' : db.at);
  if (!Number.isFinite(+first) || (a.date && localKey(first) !== a.date))
    throw Error('日期应为有效的 YYYY-MM-DD');
  first.setHours(0, 0, 0, 0);
  if (period === 'month') {
    first.setDate(1);
    first.setMonth(first.getMonth() - back);
  } else
    first.setDate(first.getDate() - (period === 'week' ? ((first.getDay() + 6) % 7) + 7 * back : back));
  const end = new Date(first);
  if (period === 'month') end.setMonth(first.getMonth() + 1);
  else end.setDate(first.getDate() + (period === 'week' ? 7 : 1));
  return { period, start: +first, end: +end };
}

function quota(db, a = {}) {
  let q = db.quota;
  const live = a.usedPercent !== undefined || a.resetsAt !== undefined;
  if (live) {
    const u = a.usedPercent,
      reset = a.resetsAt * 1000;
    if (
      !Number.isFinite(u) ||
      u < 0 ||
      u > 100 ||
      !Number.isSafeInteger(a.resetsAt) ||
      reset <= db.at ||
      reset > db.at + WEEK + 120000
    )
      throw Error('请传入来自同一个 10080 分钟窗口的已用百分比和下一次重置时间（Unix 秒）。');
    const days = (reset - db.at) / DAY,
      elapsed = 7 - days;
    const rate = elapsed >= 0.25 && u > 0 ? u / elapsed : undefined;
    q = {
      left: 100 - u,
      asOf: db.at,
      used: u,
      reset,
      days,
      budget: (100 - u) / days,
      rate,
      spare: rate == null ? undefined : 100 - u - rate * days,
      emptyAt: rate ? db.at + (DAY * (100 - u)) / rate : undefined,
    };
    q.state =
      u === 100 ? 'empty' : !rate ? 'early' : q.spare < 0 ? 'risk' : q.spare < 5 ? 'tight' : 'ok';
  }
  const round = (v) => (Number.isFinite(v) ? +v.toFixed(2) : undefined);
  const stamp = (t) => (t ? new Date(t).toISOString() : undefined);
  const details = {
    source: live || q.source === 'account' ? 'Codex 账号读数' : '本机日志最近快照',
    timeZone: db.zone,
    asOf: stamp(q.asOf),
    status: q.state,
    remainingPercent: q.left,
    resetAt: stamp(q.reset),
    budgetPointsPer24h: round(q.budget),
    burnPointsPer24h: round(q.rate),
    estimatedEmptyAt: q.state === 'risk' ? stamp(q.emptyAt) : undefined,
    estimatedLeftAtReset: q.spare == null ? undefined : Math.max(0, round(q.spare)),
    assumption: '用本轮已过时间和已用百分比作线性外推，可能受集中使用影响。过期读数不预测。',
  };
  if (a.dailyBudget != null) {
    if (!Number.isFinite(a.dailyBudget) || a.dailyBudget < 0 || a.dailyBudget > 100)
      throw Error('每天使用的百分点须在 0 至 100 之间');
    if (q.days > 0 && q.state !== 'stale')
      details.scenario = {
        pointsPerDay: a.dailyBudget,
        leftAtReset: round(Math.max(0, q.left - a.dailyBudget * q.days)),
        wouldRunOut: a.dailyBudget * q.days > q.left,
      };
  }
  return details;
}
function report(db, a = {}) {
  const groupBy = a.groupBy ?? 'project',
    limit = a.limit ?? 20,
    cursor = a.cursor ?? 0;
  if (
    !groups.includes(groupBy) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(cursor) ||
    cursor < 0
  )
    throw Error('请检查分组和分页参数。');
  const range = bounds(db, a);
  const selected = db.data
    .filter((r) => (!a.source || r[13] === a.source) && (!a.account || r[12] === a.account))
    .filter((r) =>
      range.period === 'cycle' ? r[1] === range.start : r[0] >= range.start && r[0] < range.end,
    )
    .filter(
      (r) =>
        (!a.project || r[2] === a.project) &&
        (!a.session || r[3] === a.session || r[3].endsWith(' · ' + a.session)) &&
        (!a.model || db.models[r[4]] === a.model),
    );
  const value = (r, k) =>
    k === 'model' ? db.models[r[4]] : k === 'day' ? localKey(r[0]) : r[columns[k]];
  const empty = () => ({
    total: 0,
    input: 0,
    cachedInput: 0,
    output: 0,
    reasoningOutput: 0,
    records: 0,
    fees: price.emptyCost(),
  });
  function add(v, r) {
    v.total += r[9];
    v.input += r[5];
    v.cachedInput += r[6];
    v.output += r[7];
    v.reasoningOutput += r[8];
    v.records += r[10];
    price.addCosts(v.fees, r[11]);
  }
  function done(v) {
    const { fees, ...fields } = v;
    return {
      ...fields,
      ...price.summary(fees),
      apiBreakdownUSD: fees.priced
        ? {
            uncachedInput: price.usd(fees.input),
            cachedInput: price.usd(fees.read),
            cacheWrite: price.usd(fees.write),
            output: price.usd(fees.output),
          }
        : null,
    };
  }
  const totals = empty();
  for (const row of selected) add(totals, row);
  function grouped(k) {
    const map = new Map();
    for (const r of selected) {
      const name = value(r, k);
      if (!map.has(name)) map.set(name, { name, ...empty() });
      add(map.get(name), r);
    }
    return Array.from(map.values(), done).sort((x, y) =>
      k === 'day'
        ? x.name.localeCompare(y.name)
        : a.sortBy === 'cost'
          ? (y.apiEstimateUSD ?? -1) - (x.apiEstimateUSD ?? -1)
          : y.total - x.total,
    );
  }
  const rows = grouped(groupBy),
    more = cursor + limit;
  const summary = {
    period: range.period,
    from: new Date(range.start).toISOString(),
    untilExclusive: new Date(range.end).toISOString(),
    zone: db.zone,
    asOf: new Date(db.diag.cachedAt || db.at).toISOString(),
    groupBy,
    totals: done(totals),
    sources: grouped('source').map(({ name, total, records, apiEstimateUSD }) => ({
      name,
      total,
      records,
      apiEstimateUSD,
    })),
    groups: rows.length,
    rows: rows.slice(cursor, more),
    pricing: {
      source: db.pricing.source,
      asOf: db.pricing.asOf,
      syncedAt: db.pricing.syncedAt,
      syncState: db.pricing.syncState,
      currency: 'USD',
      basis: '官方 API 价重估，包含长上下文和 Fast 档。只累计可计价调用，属于费用估算。',
    },
    nextCursor: rows.length > more ? more : undefined,
    note: '默认合并 Windows 和 WSL 的已采集调用，按请求时间归属。输入含缓存，输出含推理。重置周期边界由日志快照推算。',
    wslSync: db.diag.cached
      ? 'cached'
      : db.diag.syncing
        ? 'syncing'
        : db.diag.wslUnavailable
          ? 'unavailable'
          : db.diag.wslFiles
            ? 'synced'
            : 'offline',
    incomplete: !!(
      db.diag.failed ||
      db.diag.malformed ||
      db.diag.syncing ||
      db.diag.wslUnavailable ||
      db.diag.cached
    ),
    unknownModelRecords: selected
      .filter((r) => value(r, 'model') === '未知模型')
      .reduce((s, r) => s + r[10], 0),
  };
  return { summary, grouped };
}
function history(db, a = {}) {
  const range = bounds(db, { period: 'all', ...a }),
    cursor = a.cursor ?? 0,
    limit = a.limit ?? 12;
  const list = db.turns.filter(
    (v) =>
      (range.period === 'all' ||
        (range.period === 'cycle'
          ? range.start === v.cycle
          : v.start >= range.start && v.start < range.end)) &&
      (!a.source || v.source === a.source) &&
      (!a.account || v.account === a.account) &&
      (!a.project || v.project === a.project) &&
      (!a.session || v.session === a.session || v.session.endsWith(' · ' + a.session)) &&
      (!a.model || v.models.includes(a.model)) &&
      (!a.status || v.status === a.status) &&
      (!a.turnId || v.id === a.turnId),
  );
  const statusCounts = {};
  for (const r of list) statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
  return {
    zone: db.zone,
    count: list.length,
    statusCounts,
    apiEstimateUSD: list.some((v) => v.apiEstimateUSD != null)
      ? +list.reduce((sum, v) => sum + (v.apiEstimateUSD || 0), 0).toFixed(10)
      : null,
    unpricedRequests: list.reduce((sum, v) => sum + (v.unpricedRequests || 0), 0),
    priceDate: db.pricing.asOf,
    totalKnownTokens: list.reduce((n, t) => n + (t.total || 0), 0),
    missingUsage: list.filter((t) => t.total == null).length,
    turns: list
      .slice(cursor, cursor + limit)
      .map(({ priceRevision, ...v }) => ({
        ...v,
        start: new Date(v.start).toISOString(),
        end: v.end ? new Date(v.end).toISOString() : null,
        last: new Date(v.last).toISOString(),
        success: v.status === 'completed' ? true : v.status === 'failed' ? false : null,
        cycle: v.cycle ? new Date(v.cycle).toISOString() : null,
      })),
    nextCursor: list.length > cursor + limit ? cursor + limit : undefined,
    note: '按开始时间筛选整轮。成功指正常结束，不保证任务通过验收。中断、未确认和进行中没有成功值。tps 是整轮输出 Token 除以耗时秒数，含工具等待，按用量事件更新。',
  };
}
module.exports = { groups, ranges, bounds, report, quota, history };
