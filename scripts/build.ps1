#Requires -Version 7.0
<#
.SYNOPSIS
Build the x64 Windows widget, including its offline dashboard and collector.
.DESCRIPTION
Requires Windows, .NET Framework 4.8 and PowerShell 7. The first build
downloads the pinned WebView2 SDK. Subsequent builds reuse the verified package.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'This build requires 64-bit Windows.'
}

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'build'
$sdk = Join-Path $outDir 'sdk'
$windows = Join-Path $root 'src/windows'
$exe = Join-Path $outDir 'CodexMonitor.exe'
$framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The .NET Framework x64 C# compiler was not found. Install .NET Framework 4.8.'
}

# Keep this list explicit. Never embed local settings, tests or development data.
$resources = [ordered]@{
    'src/core' = @(
        'monitor.cjs', 'metrics.cjs', 'usage.cjs', 'active-turn.cjs',
        'session-notices.cjs', 'wsl-session.cjs', 'wsl-history.cjs',
        'turns.cjs', 'storage.cjs', 'prices.cjs', 'api-prices.json',
        'price-parser.cjs', 'price-sync.cjs', 'quota-sync.cjs',
        'errors.cjs', 'panel.cjs'
    )
    'src/dashboard' = @('dashboard.html', 'dashboard.css', 'dashboard.js')
    'assets' = @('luna-pearl.png')
}
$options = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/out:$exe", '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
    '/r:System.Core.dll', '/r:System.Web.Extensions.dll'
)
foreach ($dll in 'WindowsBase', 'UIAutomationClient', 'UIAutomationTypes') {
    $options += "/r:$framework\WPF\$dll.dll"
}
foreach ($group in $resources.GetEnumerator()) {
    foreach ($name in $group.Value) {
        $source = Join-Path $root $group.Key $name
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw "Missing resource: $source"
        }
        $options += "/resource:$source,$name"
    }
}

[void][IO.Directory]::CreateDirectory($sdk)
$version = '1.0.4402.50'
$archive = Join-Path $sdk "WebView2.$version.nupkg"
$sha256 = 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
if (-not (Test-Path -LiteralPath $archive -PathType Leaf) -or
    (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
    $download = "$archive.$PID.tmp"
    try {
        if ($env:WEBVIEW2_SDK_PACKAGE) {
            Copy-Item -LiteralPath $env:WEBVIEW2_SDK_PACKAGE -Destination $download
        } else {
            try {
                Invoke-WebRequest -Uri $url -OutFile $download -TimeoutSec 120
            } catch {
                Write-Warning 'NuGet request failed. Retrying with Windows curl.'
                & curl.exe --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 180 --retry 2 --retry-all-errors --output $download $url
                if ($LASTEXITCODE -ne 0) {
                    throw "Could not download WebView2 $version. Set WEBVIEW2_SDK_PACKAGE to an offline copy of the matching NuGet package."
                }
            }
        }
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $sha256) {
            throw "WebView2 $version failed SHA-256 verification."
        }
        [IO.File]::Move($download, $archive, $true)
    } finally {
        if (Test-Path -LiteralPath $download -PathType Leaf) {
            Remove-Item -LiteralPath $download -Force
        }
    }
}

$libraries = [ordered]@{
    'Microsoft.Web.WebView2.Core.dll'     = 'lib/net462/Microsoft.Web.WebView2.Core.dll'
    'Microsoft.Web.WebView2.WinForms.dll' = 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
    'WebView2Loader.dll'                  = 'runtimes/win-x64/native/WebView2Loader.dll'
    'WebView2-LICENSE.txt'                = 'LICENSE.txt'
}
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
    foreach ($item in $libraries.GetEnumerator()) {
        $file = Join-Path $sdk $item.Key
        $entry = $zip.GetEntry($item.Value)
        if ($null -eq $entry) { throw "Missing SDK entry: $($item.Value)" }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $file, $true)
        if ($item.Key.EndsWith('.dll') -and (Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'Valid') {
            throw "Signature verification failed for $($item.Key)."
        }
        if ($item.Key.StartsWith('Microsoft.Web.')) { $options += "/r:$file" }
        $options += "/resource:$file,$($item.Key)"
    }
} finally {
    $zip.Dispose()
}

# Build a multi-resolution tray icon locally. ICO stores its directory first,
# followed by PNG frames. A dimension of zero denotes the 256-pixel frame.
Add-Type -AssemblyName System.Drawing
$icon = Join-Path $sdk 'monitor.ico'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    $frames = [Collections.Generic.List[byte[]]]::new()
    foreach ($size in $sizes) {
        $bitmap = [Drawing.Bitmap]::new($size, $size)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $background = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(23, 42, 53))
        $ring = [Drawing.Pen]::new([Drawing.Color]::FromArgb(112, 230, 192), 7)
        $bytes = [IO.MemoryStream]::new()
        try {
            $graphics.SmoothingMode = 'AntiAlias'
            $graphics.ScaleTransform(($size / 64.0), ($size / 64.0))
            $ring.StartCap = 'Round'
            $ring.EndCap = 'Round'
            $graphics.FillEllipse($background, 0, 0, 64, 64)
            $graphics.DrawArc($ring, 9, 9, 46, 46, -90, 265)
            $graphics.FillRectangle([Drawing.Brushes]::White, 22, 28, 6, 10)
            $graphics.FillRectangle([Drawing.Brushes]::White, 35, 28, 6, 10)
            $bitmap.Save($bytes, [Drawing.Imaging.ImageFormat]::Png)
            $frame = $bytes.ToArray()
            $frames.Add($frame)
            $writer.Write([byte]($size % 256))
            $writer.Write([byte]($size % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$frame.Length)
            $writer.Write([uint32]$offset)
            $offset += $frame.Length
        } finally {
            foreach ($item in $bytes, $ring, $background, $graphics, $bitmap) { $item.Dispose() }
        }
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame) }
} finally {
    $writer.Dispose()
}

$options += "/win32icon:$icon"
$sources = Get-ChildItem -LiteralPath $windows -Filter '*.cs' -File | Sort-Object Name
$options += $sources.FullName
& $compiler @options
if ($LASTEXITCODE -ne 0) { throw "C# compilation failed with exit code $LASTEXITCODE." }
Get-Item -LiteralPath $exe | Select-Object FullName, Length, LastWriteTime
