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
    'plugin/assets' = @('icon.png')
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

Add-Type -AssemblyName System.Drawing
$iconSource = Join-Path $root 'plugin/assets/icon.png'
$icon = Join-Path $sdk 'monitor.ico'
# Keep the plugin artwork's framing. Premultiply the color channels before
# resampling so hidden RGB in transparent pixels cannot darken the outline.
$art = $canvas = $edges = $ico = $writer = $null
try {
    $art = [Drawing.Bitmap]::new($iconSource)
    $side = [Math]::Max($art.Width, $art.Height)
    $canvas = [Drawing.Bitmap]::new($side, $side, [Drawing.Imaging.PixelFormat]::Format32bppPArgb)
    $paint = [Drawing.Graphics]::FromImage($canvas)
    try {
        $paint.CompositingMode = 'SourceCopy'
        $paint.Clear([Drawing.Color]::Transparent)
        $x = [int][Math]::Floor(($side - $art.Width) / 2)
        $y = [int][Math]::Floor(($side - $art.Height) / 2)
        $paint.DrawImageUnscaled($art, $x, $y)
    } finally {
        $paint.Dispose()
    }

    # Mirror the outermost pixels for the bicubic filter and render each
    # size directly from the master, including the common 125% and 150% scales.
    $edges = [Drawing.Imaging.ImageAttributes]::new()
    $edges.SetWrapMode([Drawing.Drawing2D.WrapMode]::TileFlipXY)
    $sizes = @(16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
    $ico = [IO.MemoryStream]::new()
    $writer = [IO.BinaryWriter]::new($ico)
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    $frames = [Collections.Generic.List[byte[]]]::new()
    foreach ($size in $sizes) {
        $bitmap = $bytes = $null
        try {
            $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.CompositingMode = 'SourceCopy'
                $graphics.InterpolationMode = 'HighQualityBicubic'
                $graphics.PixelOffsetMode = 'Half'
                $rect = [Drawing.Rectangle]::new(0, 0, $size, $size)
                $graphics.DrawImage($canvas, $rect, 0, 0, $side, $side, [Drawing.GraphicsUnit]::Pixel, $edges)
            } finally {
                $graphics.Dispose()
            }
            $bytes = [IO.MemoryStream]::new()
            $bitmap.Save($bytes, [Drawing.Imaging.ImageFormat]::Png)
            $frame = $bytes.ToArray()
            $frames.Add($frame)
            # ICO directory entries encode a 256-pixel dimension as zero.
            $writer.Write([byte]($size % 256))
            $writer.Write([byte]($size % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$frame.Length)
            $writer.Write([uint32]$offset)
            $offset += $frame.Length
        } finally {
            if ($null -ne $bytes) { $bytes.Dispose() }
            if ($null -ne $bitmap) { $bitmap.Dispose() }
        }
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame) }
    $writer.Flush()
    [IO.File]::WriteAllBytes($icon, $ico.ToArray())
} finally {
    foreach ($resource in $writer, $ico, $edges, $canvas, $art) {
        if ($null -ne $resource) { $resource.Dispose() }
    }
}

$options += "/win32icon:$icon"
$sources = Get-ChildItem -LiteralPath $windows -Filter '*.cs' -File | Sort-Object Name
$options += $sources.FullName
& $compiler @options
if ($LASTEXITCODE -ne 0) { throw "C# compilation failed with exit code $LASTEXITCODE." }
Get-Item -LiteralPath $exe | Select-Object FullName, Length, LastWriteTime
