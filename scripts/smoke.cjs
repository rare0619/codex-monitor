'use strict';
// Exercise the actual stdio package against an isolated, synthetic Codex home.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { gunzipSync } = require('node:zlib');
const pkg = require('../package.json');
const plugin = path.resolve(__dirname, '../dist/plugins', pkg.name);

async function main() {
  const server = require(path.join(plugin, 'mcp.json')).mcpServers.codex_monitor;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-monitor-demo-'));
  const now = Date.now();
  const rows = [
    ['session_meta', { id: 'sample', cwd: 'demo' }],
    ['event_msg', { type: 'task_started', turn_id: 'one' }],
    [
      'token_usage_record',
      {
        turn_id: 'one',
        model: 'demo',
        response_id: 'demo',
        usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 50, total_tokens: 120 },
      },
    ],
    [
      'event_msg',
      {
        type: 'token_count',
        rate_limits: {
          primary: { window_minutes: 10080, used_percent: 25, resets_at: Math.floor(now / 1000) + 3600 },
        },
      },
    ],
    ['event_msg', { type: 'task_complete', turn_id: 'one', duration_ms: 1000 }],
  ];
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(
    path.join(home, 'sessions/rollout-demo.jsonl'),
    rows
      .map(
        ([type, payload], i) =>
          JSON.stringify({ timestamp: new Date(now - 5000 + i * 1000), type, payload }) + '\n',
      )
      .join(''),
  );
  const app = spawn(
    server.command,
    server.args.map((arg) => arg.replace('${PLUGIN_ROOT}', plugin)),
    {
      cwd: plugin,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        CODEX_HOME: home,
        CODEX_MONITOR_ROOT: path.join(home, 'data'),
        PLUGIN_ROOT: plugin,
      },
    },
  );
  const closed = once(app, 'close');
  const timer = setTimeout(() => app.kill(), 20000);
  const output = createInterface({ input: app.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  const send = (message) => app.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function rpc(method, params = {}) {
    const id = ++seq;
    send({ id, method, params });
    const line = await output.next();
    assert.ok(!line.done, 'The plugin closed before replying to ' + method);
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    assert.ok(!response.error && !response.result.isError, 'RPC failed: ' + method);
    return response.result;
  }
  const tool = (name) => rpc('tools/call', { name, arguments: { period: 'all' } });
  try {
    const hello = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'package-smoke', version: '1' },
    });
    assert.equal(hello.serverInfo.version, pkg.version);
    send({ method: 'notifications/initialized' });
    assert.equal((await rpc('tools/list')).tools.length, 6);
    const quota = await rpc('tools/call', { name: 'quota_forecast', arguments: {} });
    assert.equal(quota.structuredContent.remainingPercent, 75);
    const report = (await tool('token_report')).structuredContent;
    assert.equal(report.totals.total, 120);
    assert.equal(report.pricing.syncState, 'bundled');
    assert.equal(report.pricing.syncedAt, 0);
    assert.equal((await tool('turn_history')).structuredContent.turns[0].status, 'completed');
    assert.equal((await tool('error_history')).structuredContent.count, 0);
    const dashboard = await tool('show_dashboard');
    const snapshot = JSON.parse(gunzipSync(Buffer.from(dashboard._meta.monitorPayload, 'base64')));
    assert.equal(snapshot.calls.length, 1);
    assert.equal(snapshot.pricing.asOf, report.pricing.asOf);
    const [{ uri }] = (await rpc('resources/list')).resources;
    const card = (await rpc('resources/read', { uri })).contents[0];
    assert.ok(card.text.includes('quotaToggle'));
    assert.ok(card.text.includes('priceSync'));
    const avatar = fs.readFileSync(path.join(plugin, 'assets/icon.png')).toString('base64');
    assert.ok(card.text.includes('src="data:image/png;base64,' + avatar + '"'));
    assert.ok(card.text.includes('href="data:image/png;base64,' + avatar + '"'));
    console.log('PASS packaged MCP server, tools, synthetic usage and embedded dashboard');
  } finally {
    app.stdin.end();
    const [code] = await closed;
    clearTimeout(timer);
    fs.rmSync(home, { recursive: true, force: true });
    assert.equal(code, 0);
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
