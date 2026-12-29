# 参与开发

欢迎提交可复现的问题和小范围的改进。界面变更请附上合成数据预览，统计变更请同时添加覆盖边界条件的测试。

## 目录

| 路径 | 职责 |
| --- | --- |
| `src/core/` | 日志、用量和费用计算、WSL、SQLite、会话通知、MCP 报表逻辑 |
| `src/dashboard/` | 浏览器、WebView2 和 MCP 共用的 HTML、CSS 与 JavaScript |
| `src/windows/` | Windows Forms 程序、托盘、分层窗口与角色动画 |
| `plugin/` | 市场和插件清单、MCP 标准输入输出服务、技能与图标 |
| `assets/` | 当前版本的透明角色原画 |
| `scripts/` | 构建、打包、安装和集成验证 |
| `tests/node/`、`tests/windows/` | 合成数据测试与窗口测试 |
| `build/`、`dist/` | 本机构建产物及可安装市场，均不提交 |

## 验证改动

Windows x64，使用 PowerShell 7 和 Node.js 24 或更新版本。在仓库根目录依次运行以下命令。

```powershell
npm test
npm run build
npm run test:package
npm run test:windows
```

- `npm test` 使用 Node.js 内置测试框架，测试文件串行执行。
- `npm run build` 检查并缓存 WebView2 SDK，编译 x64 程序，再从明确列出的文件创建 `dist/`。请把未纳入清单的文件移到输出目录之外。
- 若构建机不能访问 NuGet，可将环境变量 `WEBVIEW2_SDK_PACKAGE` 设为 `Microsoft.Web.WebView2.1.0.4402.50.nupkg` 的本地完整路径。离线包和网络下载都需要通过相同的哈希及签名检查。
- `npm run test:package` 创建临时的 Codex 目录并启动打包后的 MCP 服务，验证初始化、工具、额度、明细和界面资源。
- `npm run test:windows` 在模拟指针模式下编译并运行 Windows 测试。预览写入 `build/tests/`。如要覆盖真实命中和窗口焦点，可在解锁的交互桌面上运行 `pwsh -NoProfile -File scripts/test-windows.ps1`。测试期间请避免切换窗口。

在测试账户或独立配置里验证安装时，请同时设置 `CODEX_HOME` 和 `CODEX_MONITOR_ROOT`，再运行 `npm run install:plugin`。不要提交上述目录。发布时同步修改 `package.json`、`plugin/plugin.json`、`src/windows/Program.cs` 和 `src/dashboard/dashboard.js` 中的版本号。

## 提交前

1. 只提交源码、必要的角色素材和合成预览。
2. 运行 `git diff --cached --check` 并核对 `git diff --cached --stat`。
3. 说明复现方法、改动范围、实际运行的检查，以及尚未验证的行为。
4. 遵守 [MIT 许可证](LICENSE)和[素材及第三方声明](NOTICE.md)。
