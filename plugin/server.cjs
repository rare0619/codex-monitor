'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn } = require('node:child_process');
const defaultRoot = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'CodexMonitor',
);
const configuredRoot = process.env.CODEX_MONITOR_ROOT?.trim();
const root = path.resolve(__dirname, 'bin', configuredRoot || defaultRoot);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const node24 = path.join(
  os.homedir(),
  '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe',
);
if (
  Number(process.versions.node.split('.')[0]) < 24 &&
  fs.existsSync(node24) &&
  process.execPath !== node24
) {
  const newer = spawn(node24, [__filename], { stdio: 'inherit', windowsHide: true });
  newer.on('error', () => process.exit(1));
  newer.on('exit', (code) => process.exit(code ?? 1));
} else if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('Codex Monitor requires Node.js 24 or newer.');
  process.exitCode = 1;
} else serve();

function serve() {
  const { scan } = require('./lib/usage.cjs'),
    { summarize } = require('./lib/metrics.cjs');
  // The desktop can keep a connection alive while upgrading its on-disk
  // package. Load the report dependencies and card before the cache rotates.
  const { groups, ranges, report, quota, history, bounds } = require('./lib/reports.cjs');
  const { readStore } = require('./lib/storage.cjs');
  const pricing = require('./lib/prices.cjs');
  const { watchPrices } = require('./lib/price-sync.cjs');
  const { combine, historyReader } = require('./lib/wsl-history.cjs');
  const { pack } = require('./lib/panel.cjs');
  require('./lib/turns.cjs');
  const card = fs.readFileSync(path.join(__dirname, 'card.html'), 'utf8');
  const { name, version } = require('./plugin.json');
  // Require the running server itself to be installed under the active profile.
  // A development launch may inherit PLUGIN_ROOT from a different connection.
  const installed = path.resolve(__dirname);
  const cache = path.resolve(installed, '../../..');
  const profile =
    path.basename(cache).toLowerCase() === 'cache' &&
    path.basename(path.dirname(cache)).toLowerCase() === 'plugins' &&
    path.basename(path.dirname(installed)) === name
      ? path.resolve(cache, '../..')
      : undefined;
  const defaultHome = path.join(os.homedir(), '.codex');
  const home = path.resolve(process.env.CODEX_HOME || profile || defaultHome);
  const localProfile = samePath(home, defaultHome);
  const separateRoot = configuredRoot && path.isAbsolute(configuredRoot) && !samePath(root, defaultRoot);
  const installedHere =
    profile &&
    samePath(profile, home) &&
    (!process.env.PLUGIN_ROOT || samePath(process.env.PLUGIN_ROOT, installed));
  // Custom Codex homes get their own data and mutex even without overrides.
  const dataRoot = localProfile || separateRoot ? root : path.join(home, 'codex-monitor');
  const folder = installedHere && dataRoot ? path.join(dataRoot, 'local') : null;
  let attached = false;
  function autoAttach() {
    // One passive start per stdio connection. A duplicate initialization must
    // not undo a hide or exit request made on this connection.
    if (!folder || attached) return;
    attached = true;
    windowAction('agent').catch(() => {});
  }
  const uri = 'ui://codex-monitor/usage-v2.html',
    mimeType = 'text/html;profile=mcp-app';
  const resource = {
    uri,
    name: 'Codex 用量仪表盘',
    mimeType,
    description: '按所选时间范围查看本机用量，点击切换分组',
  };
  const object = (properties, required = []) => ({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  });
  const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
  const common = {
    period: {
      type: 'string',
      enum: ranges,
      description: 'cycle 为当前周额度周期，week 为自然周，7 或 30 为最近若干日，all 为全部可读历史。',
    },
    source: {
      type: 'string',
      enum: ['Windows', 'WSL'],
      description: '默认两边合并去重。指定来源可单独查询。',
    },
    account: { type: 'string', description: '可选，使用仪表盘中的匿名账号显示名' },
    offset: { ...int(0, 3650), description: '向前回溯的周期数，1 表示上一期。' },
    date: { type: 'string', description: '自然日、周或月的定位日期 YYYY-MM-DD，按本地时区。' },
    project: { type: 'string', description: '报表中的完整项目显示名' },
    session: { type: 'string', description: '会话显示名或末尾短标识' },
    model: { type: 'string', description: '精确模型名' },
  };
  const safe = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const tools = [
    {
      name: 'quota_forecast',
      title: '周额度和重置预测',
      description:
        '查询 Codex 周剩余、重置时间、可持续的每日预算与线性耗尽预测。可选传入宿主提供的真实周窗口读数。',
      inputSchema: object({
        usedPercent: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: '来自 Codex 10080 分钟窗口的已用百分比，与 resetsAt 同传',
        },
        resetsAt: { type: 'integer', description: '同一周窗口的重置时间，Unix 秒' },
        dailyBudget: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: '试算每日消耗多少个百分点',
        },
      }),
      annotations: safe,
    },
    {
      name: 'token_report',
      title: 'Token 与 API 费用估算',
      description:
        '合并 Windows 和 WSL，按来源、模型、项目、会话、日期统计 Token，用 OpenAI 官方价估算美元费用、缓存和输出费用，未计价部分单列。',
      inputSchema: object({
        ...common,
        groupBy: { type: 'string', enum: groups },
        sortBy: { type: 'string', enum: ['cost', 'tokens'] },
        limit: int(1, 100),
        cursor: int(0, 1000000),
      }),
      annotations: safe,
    },
    {
      name: 'turn_history',
      title: '逐轮消耗、命中率与速率',
      description:
        '查看每轮是否完成、失败或中断，输入输出 Token、缓存命中率、首次输出等待、耗时及整轮平均输出 tok/s。按开始时间倒序，默认列最近 12 轮。',
      inputSchema: object({
        ...common,
        status: { type: 'string', enum: ['completed', 'failed', 'interrupted', 'running', 'unknown'] },
        turnId: { type: 'string' },
        limit: int(1, 100),
        cursor: int(0, 1000000),
      }),
      annotations: safe,
    },
    {
      name: 'show_dashboard',
      title: '在 Codex 内查看用量',
      description:
        '在聊天里显示最近 30 天概览、热力图、模型健康、费用分布、用量事件、脱敏错误和逐轮记录。支持筛选和搜索。',
      inputSchema: object({
        ...common,
        view: { type: 'string', enum: ['overview', 'errors', 'events', 'turns'] },
      }),
      annotations: safe,
      _meta: { ui: { resourceUri: uri }, 'openai/outputTemplate': uri },
    },
    {
      name: 'error_history',
      title: '检索错误记录',
      description:
        '按时间、账号、项目、会话、模型、关键词查脱敏错误，区分明确失败和重试。默认最近 30 天。',
      inputSchema: object({
        ...common,
        query: { type: 'string' },
        limit: int(1, 100),
        cursor: int(0, 1000000),
      }),
      annotations: safe,
    },
    {
      name: 'monitor_window',
      title: '管理本机采集和显示',
      description:
        '插件连接时自动启动后台采集。panel 只启动后台侧栏数据服务。show 打开浮窗，dashboard 仅用于明确要求的独立窗口，hide 隐藏浮窗，exit 退出监视器，下次连接时重新启动。只查数字时无需此工具。',
      inputSchema: object(
        {
          action: { type: 'string', enum: ['panel', 'show', 'dashboard', 'hide', 'exit'] },
        },
        ['action'],
      ),
      annotations: { ...safe, readOnlyHint: false },
    },
  ];
  let snapshot, loading, expires;
  const checkPrices = folder
    ? watchPrices(folder, (sheet) => {
        pricing.setSheet(sheet);
        snapshot = null;
      })
    : null;
  async function read() {
    checkPrices?.();
    if (snapshot && !snapshot.diag.syncing && Date.now() - snapshot.at < 15000) return snapshot;
    if (loading) return loading;
    loading = (async () => {
      let batch = folder ? readStore(folder, home) : null;
      if (!batch && folder) {
        // A stopped collector must not make already imported WSL history disappear.
        batch = readStore(folder, home, Infinity);
        if (batch) batch.diag.cached = true;
      }
      if (!batch) {
        batch = await scan(home);
        if (folder && localProfile) {
          batch = combine(batch, await historyReader()());
        }
      }
      snapshot = summarize(batch);
      if (batch.diag.cached) snapshot.diag.cachedAt = batch.asOf;
      clearTimeout(expires);
      expires = setTimeout(() => (snapshot = null), 60000);
      expires.unref();
      return snapshot;
    })();
    try {
      return await loading;
    } finally {
      loading = undefined;
    }
  }
  function windowAction(action) {
    return new Promise((resolve, reject) => {
      if (process.platform !== 'win32') return reject(Error('桌面浮窗需要 Windows。'));
      if (profile && !installedHere) return reject(Error('插件安装目录与当前 Codex 配置不匹配。'));
      fs.mkdirSync(dataRoot, { recursive: true });
      const app = path.join(__dirname, 'bin', 'CodexMonitor.exe');
      const child = spawn(app, ['--' + action], {
        cwd: dataRoot,
        env: { ...process.env, CODEX_HOME: home, CODEX_MONITOR_ROOT: dataRoot },
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      const finish = (msg) => resolve({ action, message: msg });
      const timer = setTimeout(() => {
        child.unref();
        finish(action === 'dashboard' ? '已启动 Windows 仪表盘。' : '已启动 Windows 额度浮窗。');
      }, 1200);
      child.once('error', () => {
        clearTimeout(timer);
        reject(Error('无法启动插件的 Windows 窗口组件。'));
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0)
          finish(
            {
              show: '已请求显示额度浮窗。',
              dashboard: '已请求打开桌面仪表盘。',
              hide: '已请求隐藏浮窗。',
              exit: '已请求退出监视器。',
            }[action],
          );
        else if (code === 3) finish('当前没有运行中的监视器。');
        else reject(Error('Windows 窗口组件启动失败。'));
      });
    });
  }
  const result = (value, meta) => ({
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    ...(meta ? { _meta: meta } : {}),
  });
  async function call(name, a) {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw Error('没有这个插件工具。');
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error('参数需要是对象。');
    for (const [k, v] of Object.entries(a)) {
      const def = Object.hasOwn(tool.inputSchema.properties, k) ? tool.inputSchema.properties[k] : null;
      if (
        !def ||
        (def.enum && !def.enum.includes(v)) ||
        (def.type === 'integer' && !Number.isSafeInteger(v)) ||
        (def.type !== 'integer' && typeof v !== def.type) ||
        v < def.minimum ||
        v > def.maximum
      )
        throw Error('存在无效参数，请按工具说明调用。');
    }
    if (name === 'monitor_window') {
      if (!a.action) throw Error('请选择窗口操作。');
      if (a.action === 'panel') {
        await windowAction('agent');
        return result({ action: 'panel', message: '已请求启动本机后台统计。' });
      }
      return result(await windowAction(a.action));
    }
    if (name === 'quota_forecast' && a.usedPercent !== undefined)
      return result(
        quota({ at: Date.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, a),
      );
    const db = await read();
    if (name === 'quota_forecast') return result(quota(db, a));
    if (!db.calls.length && (!db.diag.files || db.diag.failed === db.diag.files))
      throw Error('本机未找到可读取的 Codex 会话日志。');
    if (name === 'token_report') return result(report(db, a).summary);
    if (name === 'turn_history') return result(history(db, a));
    const initial = { period: '30', ...a };
    const { summary } = report(db, { ...initial, limit: 5 });
    const range = bounds(db, initial);
    const match = (t, acct, p, s, m, source) =>
      (!a.source || source === a.source) &&
      t >= range.start &&
      t < range.end &&
      (!a.account || a.account === acct) &&
      (!a.project || a.project === p) &&
      (!a.model || (Array.isArray(m) ? m.includes(a.model) : a.model === m)) &&
      (!a.session || a.session === s || s.endsWith(' · ' + a.session));
    const failures = db.failures.filter((v) =>
      match(v.t, v.account, v.project, v.session, v.model, v.source),
    );
    if (name === 'error_history') {
      const cursor = a.cursor || 0,
        limit = a.limit || 20;
      const rows = failures
        .filter(
          (v) =>
            !a.query ||
            [v.message, v.category, v.model, v.project, v.session]
              .join(' ')
              .toLowerCase()
              .includes(a.query.toLowerCase()),
        )
        .reverse();
      return result({
        count: rows.length,
        rows: rows.slice(cursor, cursor + limit).map((v) => ({ ...v, t: new Date(v.t).toISOString() })),
        nextCursor: rows.length > cursor + limit ? cursor + limit : null,
      });
    }
    const calls = db.calls.filter((v) => match(v[0], v[12], v[10], v[11], db.models[v[9]], v[20]));
    const turns = db.turns.filter((v) =>
      match(v.start, v.account, v.project, v.session, v.models, v.source),
    );
    const panel = pack(
      { ...db, calls, turns, failures },
      { ...initial, snapshotOnly: true, start: range.start, end: range.end },
    );
    return result(
      { summary, weekly: quota(db), errors: failures.length },
      { monitorPayload: panel.toString('base64') },
    );
  }
  async function dispatch({ method, params = {} }) {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(
            params.protocolVersion,
          )
            ? params.protocolVersion
            : '2025-11-25',
          serverInfo: { name: 'codex-monitor', title: 'Codex 用量监视器', version },
          capabilities: { tools: {}, resources: {} },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools };
      case 'resources/list':
        return { resources: [resource] };
      case 'resources/templates/list':
        return { resourceTemplates: [] };
      case 'resources/read':
        if (params.uri !== uri) throw { code: -32002, message: 'Unknown resource' };
        return {
          contents: [
            {
              uri,
              mimeType,
              text: card,
              _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } },
            },
          ],
        };
      case 'tools/call':
        try {
          return await call(params.name, params.arguments ?? {});
        } catch (e) {
          return {
            isError: true,
            content: [
              { type: 'text', text: e.code ? '本机读取失败，请检查 Codex 日志目录。' : e.message },
            ],
          };
        }
      default:
        throw { code: -32601, message: 'Unknown method' };
    }
  }
  const send = (r) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n');
  const channel = require('node:readline').createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  channel.on('line', async (line) => {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: 'Invalid JSON' } });
      return;
    }
    if (request?.method === 'notifications/initialized') {
      autoAttach();
      return;
    }
    if (!request || request.id === undefined) return;
    try {
      send({ id: request.id, result: await dispatch(request) });
    } catch (e) {
      send({
        id: request.id,
        error: Number.isInteger(e.code) ? e : { code: -32603, message: 'Local monitor error' },
      });
    }
  });
}
