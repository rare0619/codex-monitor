#Requires -Version 7.0
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$market = Join-Path $root 'dist'
if (-not (Test-Path -LiteralPath (Join-Path $market 'plugins/codex-monitor/bin/CodexMonitor.exe'))) {
    throw 'Run npm run build first.'
}
$cli = (Get-Command codex -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $cli plugin marketplace add $market --json
if ($LASTEXITCODE -ne 0) { throw 'Could not register the local marketplace.' }
& $cli plugin add codex-monitor@codex-monitor-local --json
if ($LASTEXITCODE -ne 0) { throw 'The plugin could not be installed.' }
Write-Host 'Installed Codex Monitor. It starts automatically when Codex connects to the plugin.'
