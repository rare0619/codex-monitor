# Codex Monitor

[简体中文](../README.md) · [Privacy](privacy.md) · [Contributing](../CONTRIBUTING.md)

Codex Monitor is an independent Windows desktop companion for Codex. A crystal ball displays the remaining weekly quota. A bubble above the character tracks each active conversation. Completed conversations keep a green check until you click to reopen them.

<p align="center"><img src="images/session-bubbles.gif" width="300" alt="Two conversation bubbles and the weekly quota widget using sample data"></p>

The interface and skill instructions are in Simplified Chinese.

## Build and install

Use Windows x64 with Codex Desktop, a Codex CLI with plugin support, PowerShell 7, Node.js 24+, .NET Framework 4.8 and the WebView2 Runtime. Ensure `node.exe`, `pwsh` and `codex` are on PATH.

```powershell
git clone https://github.com/rare0619/codex-monitor.git
Set-Location codex-monitor
npm run build
npm run test:package
npm run install:plugin
```

No npm dependencies are required. The build fetches a pinned Microsoft WebView2 SDK from NuGet. Keep the generated `dist/` directory in place because the CLI registers it as a local marketplace.

Open a new conversation and ask Codex to show the quota widget, or run `& .\build\CodexMonitor.exe --show`. Hover for the forecast, click to open the dashboard, or right-click for display settings. Double-click the green token rate near the composer to open the usage panel.

## What the numbers mean

The ball turns orange below 20% and red below 10%. Forecasts assume the current cycle's average spending rate continues. The price table provides estimates in USD, which may differ from actual billing. Readings can be missing or stale when the local logs have no fresh quota sample.

On the default profile, the collector reads local Windows sessions and sessions from supported running WSL distributions. The dashboard uses a loopback server. Reports explicitly requested through MCP are returned to the calling client. Do not share the local data folder, session titles or dashboard URLs.

## Uninstall

Exit the monitor from the tray, then run the following commands.

```powershell
codex plugin remove codex-monitor@codex-monitor-local
codex plugin marketplace remove codex-monitor-local
```

Local history remains under `%LOCALAPPDATA%\CodexMonitor\local`. See [LICENSE](../LICENSE) for the code and [NOTICE.md](../NOTICE.md) for artwork and third-party components.
