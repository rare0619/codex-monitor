#requires -Version 7.0
<#
.SYNOPSIS
    Compile and run the Windows desktop harnesses using the SDK from build.ps1.
.PARAMETER SimulatePointer
    Use rendered alpha and messages to test windows in CI. Skip physical
    hit testing, foreground switching, UI Automation and the WebView2 runtime.
#>
[CmdletBinding()]
param([switch]$SimulatePointer)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'The Windows harnesses require Windows x64.'
}

$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'build\tests'
$sdk = Join-Path $root 'build\sdk'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$webLibraries = @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll')
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The .NET Framework x64 C# compiler is missing.'
}
foreach ($library in ($webLibraries + 'WebView2Loader.dll')) {
    if (-not (Test-Path -LiteralPath (Join-Path $sdk $library) -PathType Leaf)) {
        throw "Missing build/sdk/$library. Run pwsh -File scripts/build.ps1 first."
    }
}

function Invoke-WindowsHarness {
    param(
        [string]$Name,
        [string[]]$Production,
        [string[]]$ExtraTests = @(),
        [string[]]$TestArguments = @(),
        [switch]$WebView
    )
    $exe = Join-Path $output "$Name.exe"
    $options = @(
        '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/codepage:65001', "/out:$exe",
        '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll',
        "/r:$framework\WPF\WindowsBase.dll", "/r:$framework\WPF\UIAutomationClient.dll",
        "/r:$framework\WPF\UIAutomationTypes.dll"
    )
    if ($WebView) {
        foreach ($library in $webLibraries) { $options += "/r:$output\$library" }
    }
    $sources = @("tests\windows\$Name.cs")
    foreach ($test in $ExtraTests) { $sources += "tests\windows\$test.cs" }
    foreach ($unit in $Production) { $sources += "src\windows\$unit.cs" }
    Write-Host "[$(Get-Date -Format o)] Starting $Name"
    & $compiler @options @sources
    if ($LASTEXITCODE -ne 0) { throw "Compiling $Name failed with exit code $LASTEXITCODE." }
    & $exe @TestArguments
    if ($LASTEXITCODE -ne 0) { throw "$Name failed with exit code $LASTEXITCODE." }
    Write-Host "[$(Get-Date -Format o)] Passed $Name"
}

$sandbox = @{
    TEMP = Join-Path $output 'temp'
    TMP = Join-Path $output 'temp'
    CODEX_HOME = Join-Path $output 'codex-home'
    WEBVIEW2_USER_DATA_FOLDER = Join-Path $output 'sidepanel\WebView2'
}
$original = @{}
Push-Location -LiteralPath $root
try {
    foreach ($key in $sandbox.Keys) {
        $original[$key] = [Environment]::GetEnvironmentVariable($key)
        [void][IO.Directory]::CreateDirectory($sandbox[$key])
        [Environment]::SetEnvironmentVariable($key, $sandbox[$key])
    }
    foreach ($library in $webLibraries) {
        Copy-Item -LiteralPath (Join-Path $sdk $library) -Destination $output -Force
    }
    $pointer = @()
    if ($SimulatePointer) { $pointer += '--simulate-pointer' }

    # Each executable supplies its own fake readings. Never link Program.cs,
    # which would start the real collector and attach to the desktop monitor.
    $crystal = @('Crystal', 'DragonLegs', 'DragonTail', 'QuotaBubble', 'SessionBubbles')
    $meter = @('ComposerLayout', 'InlineMeter')
    $panel = $meter + @('Dashboard', 'DesktopAppearance', 'HostWindow', 'MeterLayer',
                        'RateTarget', 'ReplyFooters', 'SidePanel', 'SpeedBar')
    Invoke-WindowsHarness -Name CrystalPreview -Production ($crystal + 'InlineMeter')
    Invoke-WindowsHarness -Name MeterPreview -Production $meter
    Invoke-WindowsHarness -Name PetWindowTest -Production ($crystal + $panel + 'Widget') -WebView -ExtraTests SessionTest -TestArguments $pointer
    Invoke-WindowsHarness -Name SidePanelTest -Production $panel -WebView -ExtraTests BackgroundTest,ReplyTest -TestArguments $pointer
    Write-Host "Synthetic previews and test binaries are in $output"
} finally {
    foreach ($key in $original.Keys) {
        if ($null -eq $original[$key]) {
            Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue
        } else {
            [Environment]::SetEnvironmentVariable($key, $original[$key])
        }
    }
    Pop-Location
}
