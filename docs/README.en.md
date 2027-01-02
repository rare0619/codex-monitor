# <img src="../plugin/assets/icon.png" width="42" height="42" alt=""> Codex Monitor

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

Codex Monitor starts automatically when Codex connects to the plugin. Click the widget or tray icon, or double-click the green token rate near the composer, to open the same right-hand usage panel. Hover for the forecast and right-click for display settings.

The monitor restarts its collector after an unexpected exit or a prolonged stall. Reconnecting preserves your visibility preference. A manually hidden widget stays hidden until you show it again from the tray. Exiting stops the monitor until the next plugin connection. To stop it permanently, disable the plugin and exit the monitor.

## What the numbers mean

The reply footer and composer include subagent work linked to the same root turn. Hover over either combined reading to see each agent’s input, output, total tokens, cache hit rate and estimated cost. Large groups cycle through multiple pages. Combined speed uses the parent turn’s elapsed time. Cache hit rate uses the sum of cached reads divided by total input. Unlinked requests stay separate, and combined readings never add records to the usage ledger.

The widget checks the signed-in account's weekly quota through the local [Codex App Server](https://developers.openai.com/codex/app-server/) at startup and about once a minute, even when local conversations are idle. Hovering, opening the dashboard or refreshing can trigger an earlier check, at most once every 15 seconds. The tooltip shows the source and sample time. If the CLI or network is unavailable, the monitor uses the last valid account or log reading, marks it stale after 30 minutes and hides it at reset. This sync updates quota only. Web conversations do not create local token records.

The ball turns orange below 20% and red below 10%. Forecasts assume the current cycle's average spending rate continues.

### API price updates

The monitor checks [OpenAI's official pricing page](https://developers.openai.com/api/docs/pricing.md) for Standard, Fast, Ultrafast, Batch and Flex text token rates. It syncs once per local calendar day and catches up at the next launch if it was closed. After a failure it retries in one hour and continues using the last validated `local/official-prices.json` or the [bundled snapshot](../src/core/api-prices.json) if no valid cache exists.

The dashboard's **计价和统计口径** section shows the last successful sync in local time or identifies the bundled snapshot. The `token_report` MCP tool returns `pricing.syncState` and `pricing.syncedAt` (Unix milliseconds, with `0` for bundled prices). Price changes update USD estimates for historical requests whose details are still available. Check your account's invoice for actual subscription charges.

### Privacy

The pricing request goes to a fixed HTTPS address and sends no login credentials, session logs or usage data. The service can still see network metadata such as your IP address.

On the default profile, the collector reads local Windows sessions and sessions from supported running WSL distributions. The dashboard uses a loopback server. Reports explicitly requested through MCP are returned to the calling client. Do not share the local data folder, session titles or dashboard URLs.

## Uninstall

Exit the monitor from the tray, then run the following commands.

```powershell
codex plugin remove codex-monitor@codex-monitor-local
codex plugin marketplace remove codex-monitor-local
```

Local history remains under `%LOCALAPPDATA%\CodexMonitor\local`. See [LICENSE](../LICENSE) for the code and [NOTICE.md](../NOTICE.md) for artwork and third-party components.
