# Tunewell environment check (Step 0). Read-only: installs nothing.
# Run from the project folder:
#   powershell -ExecutionPolicy Bypass -File scripts\check-env.ps1

function Get-Ver($cmd, $args_) {
    $exe = Get-Command $cmd -ErrorAction SilentlyContinue
    if (-not $exe) { return $null }
    try { return (& $cmd @args_ 2>&1 | Select-Object -First 1).ToString().Trim() } catch { return $null }
}
function Show($v) { if ($v) { $v } else { "NOT FOUND" } }

$os      = (Get-CimInstance Win32_OperatingSystem)
$node    = Get-Ver node @("--version")
$npm     = Get-Ver npm @("--version")
$pnpm    = Get-Ver pnpm @("--version")
$python  = Get-Ver python @("--version")
if (-not $python -or $python -match "Microsoft Store") { $python = Get-Ver py @("--version") }
$rustc   = Get-Ver rustc @("--version")
$cargo   = Get-Ver cargo @("--version")
$rustup  = Get-Ver rustup @("show", "active-toolchain")
$ffmpeg  = Get-Ver ffmpeg @("-version")
$sqlite  = Get-Ver sqlite3 @("--version")

# WebView2 runtime (required by Tauri; preinstalled on Windows 11).
$wv2Keys = @(
  "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
  "HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
)
$webview2 = $null
foreach ($k in $wv2Keys) { $p = Get-ItemProperty $k -ErrorAction SilentlyContinue; if ($p.pv) { $webview2 = $p.pv } }

# MSVC C++ build tools (required to compile Rust on Windows).
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$msvc = $null
if (Test-Path $vswhere) {
  $msvc = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property displayName
}

Write-Host ""
Write-Host "Environment"
Write-Host "-----------"
Write-Host ("OS:       {0} {1} (build {2})" -f $os.Caption, $os.OSArchitecture, $os.BuildNumber)
Write-Host ("Node:     {0}   npm: {1}   pnpm: {2}" -f (Show $node), (Show $npm), (Show $pnpm))
Write-Host ("Python:   {0}" -f (Show $python))
Write-Host ("Rust:     {0}   cargo: {1}   toolchain: {2}" -f (Show $rustc), (Show $cargo), (Show $rustup))
Write-Host ("Tauri:    WebView2 {0}   MSVC build tools: {1}" -f (Show $webview2), (Show $msvc))
Write-Host ("FFmpeg:   {0}" -f (Show $ffmpeg))
Write-Host ("SQLite:   {0}  (CLI only; the app bundles its own SQLite)" -f (Show $sqlite))
Write-Host ""
Write-Host "Required setup"
Write-Host "--------------"
$todo = @()
if (-not $node)     { $todo += "Install Node.js LTS (22.x): winget install OpenJS.NodeJS.LTS" }
elseif ([int]($node.TrimStart('v').Split('.')[0]) -lt 20) { $todo += "Upgrade Node.js to 20+ (22 LTS recommended)" }
if (-not $msvc)     { $todo += "Install VS 2022 Build Tools with 'Desktop development with C++': winget install Microsoft.VisualStudio.2022.BuildTools --override `"--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --passive`"" }
if (-not $rustc)    { $todo += "Install Rust (MSVC toolchain): winget install Rustlang.Rustup, then: rustup default stable-msvc" }
elseif ($rustup -and $rustup -notmatch "msvc") { $todo += "Switch Rust to the MSVC toolchain: rustup default stable-msvc" }
if (-not $webview2) { $todo += "Install WebView2 Runtime: winget install Microsoft.EdgeWebView2Runtime" }
if ($todo.Count -eq 0) { Write-Host "Nothing required for Step 1. (Python and FFmpeg are not needed until Steps 3/5.)" }
else { $todo | ForEach-Object { Write-Host "- $_" } }
if (-not $python) { Write-Host "- Later (Step 3): Python 3.11+ for the YouTube source layer" }
if (-not $ffmpeg) { Write-Host "- Later (Step 5): FFmpeg, if the chosen playback approach needs it" }
Write-Host ""
