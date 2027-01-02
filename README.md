# <img src="plugin/assets/icon.png" width="42" height="42" alt=""> Codex Monitor

[English](docs/README.en.md) · [安装](#安装) · [数据与隐私](docs/privacy.md) · [参与开发](CONTRIBUTING.md)

**在 Windows 桌面上查看 Codex 的周额度和会话进度。** 水晶球显示本周剩余百分比。白龙头顶的每个气泡对应一个对话，任务完成时显示绿钩，点击即可回到那条对话。

<p align="center">
  <img src="docs/images/session-bubbles.gif" width="328" alt="两个执行中的会话显示在白龙上方，其中一个完成后转为绿钩。水晶球显示剩余百分比。">
</p>

这是一个独立的社区项目，界面和插件提示为简体中文。本文所有预览均使用演示数据。

## 日常使用

| 想做什么 | 操作 |
| --- | --- |
| 看剩余额度能否撑到重置 | 鼠标停在白龙上，查看重置时间、每日预算和按本周期均速估算的结果 |
| 跳回某个任务 | 点击头顶的会话气泡。执行中的气泡继续保留，已结束的提醒在发出跳转请求后清除 |
| 查看用量趋势 | 单击白龙、单击托盘图标或双击 Codex 输入栏旁的绿色 `tok/s`，在 Codex 右侧打开用量面板 |
| 看本轮消耗 | 在回复时间戳旁查看 Token、缓存命中率及 API 等价费用估算 |
| 查看各代理的消耗 | 鼠标停在回复下方的「合计」读数或输入栏读数上，查看主代理和各子代理的明细 |
| 调整浮窗 | 拖动白龙改变位置，右键设置大小、置顶、动效，或通过托盘隐藏和恢复 |

水晶球显示当前 Codex 账号的周剩余额度。监视器启动时和运行期间约每分钟通过本机 [Codex App Server](https://developers.openai.com/codex/app-server/) 查询一次。网页版使用同一账号的周额度后，即使本地没有新对话也会更新。鼠标移到白龙上、打开仪表盘或手动刷新时可提前查询，同一时间只发起一次，间隔至少 15 秒。

悬停可查看读数来源和采样时间。账号查询需要可用的 `codex.exe` 和有效登录。无法查询时保留最近有效的账号或日志读数。周剩余低于 **20%** 时变为橙色，低于 **10%** 时变为红色。超过 30 分钟未更新时标注为旧读数。没有有效读数或已过重置时间时球心留空。

![五个额度示例，依次为 20%、19.9%、10%、9.9% 和 0%](docs/images/quota-colors.png)

会话完成、失败和中断分别显示绿钩、红色感叹号和橙色暂停图标。每个主会话只显示一个气泡，新一轮会更新原气泡。未读完成提醒会在重启后恢复。首次启动通过最近 30 分钟的活动判断哪些任务仍在运行。

Codex 连接插件时自动启动监视器。初次使用会显示白龙，手动隐藏后再连接只恢复后台采集。右键托盘图标可重新显示白龙。退出监视器后，下次插件连接时会再次启动。需要长期停用时，请在 Codex 中禁用插件并退出监视器。

![两种主题下的回复用量，展示 Token、缓存命中率与 API 等价估算](docs/images/replies.png)

同一轮有多个代理参与时，输入栏和回复下方都显示**合计**。悬停可查看每个代理的总 Token、输入、输出、缓存命中率和估算费用。代理较多时明细会自动翻页。合计命中率按缓存读取量除以总输入计算，合计速率按全部输出除以主轮次耗时计算。

只有日志能明确关联到该轮的子代理请求才会并入。同一代理多次执行合并为一行，重复请求只计一次。旧日志缺少关联信息时不会按时间猜测归属。仪表盘保留原始请求和独立轮次，合计不会再次写入账本。

![输入栏与回复下方的多代理合计及悬停明细，分别展示宽屏和窄屏布局](docs/images/agent-usage.png)

## 安装

需要 Windows x64、Codex 桌面版、支持 `codex plugin` 的 Codex CLI、Node.js 24 或更新版本、PowerShell 7、.NET Framework 4.8 和 WebView2 Runtime。请确保 `node.exe`、`pwsh` 和 `codex` 在 PATH 中。先运行 `node -v` 和 `codex plugin --help` 检查环境。

在 PowerShell 中运行以下命令。

```powershell
git clone https://github.com/rare0619/codex-monitor.git
Set-Location codex-monitor
npm run build
npm run test:package
npm run install:plugin
```

无需安装 npm 依赖。首次构建从 NuGet 下载固定版本的 WebView2 SDK，并检查包的 SHA-256 和 DLL 签名。安装脚本把 `dist/` 注册为本地插件市场，请保留这个目录。移动工程后需重新注册。

安装后新开一个 Codex 对话，插件连接后即会自动启动。也可以直接在工程目录启动已编译的监视器。

```powershell
& .\build\CodexMonitor.exe --show
```

如果使用 GitHub Actions 产物，解压到固定目录，确认其中有 `.agents/plugins/marketplace.json` 和 `plugins/`。在该目录打开 PowerShell，执行以下命令即可跳过本地构建。

```powershell
codex plugin marketplace add .
codex plugin add codex-monitor@codex-monitor-local
```

## 在对话中使用

| 示例 | 对应工具 |
| --- | --- |
| 周额度够用到下次重置吗？ | `quota_forecast` |
| 按模型列出本月 Token 用量和估算金额 | `token_report` |
| 查看最近十轮的耗时和缓存命中率 | `turn_history` |
| 显示最近 30 天的用量仪表盘 | `show_dashboard` |
| 找出今天的超时记录 | `error_history` |
| 显示、隐藏或退出监视器 | `monitor_window` |

## 模型价格与费用估算

监视器从 [OpenAI 官网价目表](https://developers.openai.com/api/docs/pricing.md)获取文字 Token 的 Standard、Fast、Ultrafast、Batch 和 Flex 五档价格。按电脑本地日期，每天同步成功后当天不再请求。错过更新会在下次启动时补做。同步失败后，监视器会在一小时后重试，期间沿用通过校验的 `local/official-prices.json`。没有可用缓存时使用[内置价格快照](src/core/api-prices.json)。

仪表盘的「计价和统计口径」显示上次同步成功的本地时间或当前使用的快照。MCP 工具 `token_report` 返回 `pricing.syncState` 和 `pricing.syncedAt`（Unix 毫秒，`0` 表示使用内置快照）。价格变动后，保留了请求明细的历史记录会按新价重新估算。金额以美元显示，实际订阅扣费以官方账单为准。

## 数据范围与限制

- 本机采集器读取 Codex 会话日志。默认配置也会合并**正在运行的 WSL 发行版**中的记录，已同步的历史会保留。周额度按账号取值，Windows 和 WSL 的百分比不会相加。
- 周额度预测按当前周期的平均消耗速度外推。样本不足时暂停预测。
- 官网价目请求不携带登录凭据、日志或本机用量。服务方仍可看到 IP 地址等网络信息。
- 程序通过本机窗口和辅助功能信息定位输入栏及回复时间戳。客户端布局变化、空间不足或无法可靠匹配会话时，行内读数可能隐藏。若有多个 Codex 窗口且无法确认目标，请先选中目标窗口再单击白龙。
- 使用前请阅读[本机存储和隐私说明](docs/privacy.md)。分享截图前请遮盖会话标题和项目名称。

## 更新与卸载

先从托盘退出监视器。更新时执行 `git pull --ff-only`，然后重新运行构建与安装命令。卸载时执行以下命令。

```powershell
codex plugin remove codex-monitor@codex-monitor-local
codex plugin marketplace remove codex-monitor-local
```

卸载会保留默认目录 `%LOCALAPPDATA%\CodexMonitor\local` 下的历史和设置。需要清理时，请先退出监视器并核对目录，避免误删 Codex 的原始日志。

## 贡献与许可

[贡献指南](CONTRIBUTING.md)列出目录结构、开发命令和测试方法。[安全问题报告](SECURITY.md)说明如何提供脱敏样例。

代码采用 [MIT 许可证](LICENSE)。白龙原画和 WebView2 组件的使用范围见 [NOTICE.md](NOTICE.md)。
