# Project-local Go wrapper.
# Injects isolated Go environment variables into the current PowerShell process
# (and its children) only; nothing is persisted to the system.

$ErrorActionPreference = 'Stop'

$RepoRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ToolsRoot = Join-Path $RepoRoot '.tools'
$GoExe     = Join-Path $ToolsRoot 'go\bin\go.exe'

# Go 1.27's cmd/go does not read the GOTELEMETRY environment variable:
# `go env GOTELEMETRY` is a non-settable value read from the mode file at
# %AppData%\go\telemetry\mode. Redirect AppData into .tools and persist an
# "off" mode there, so no telemetry data can ever be written outside the
# project.
$AppDataRoot  = Join-Path $ToolsRoot 'appdata'
$TelemetryDir = Join-Path $AppDataRoot 'go\telemetry'
$ModeFile     = Join-Path $TelemetryDir 'mode'
New-Item -ItemType Directory -Force -Path $TelemetryDir | Out-Null
$ModeFileContent = if (Test-Path -LiteralPath $ModeFile) { Get-Content -LiteralPath $ModeFile -Raw -ErrorAction SilentlyContinue } else { $null }
if (-not $ModeFileContent -or $ModeFileContent -notmatch '^\s*off\b') {
    Set-Content -LiteralPath $ModeFile -Value ('off ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')) -NoNewline -Encoding Ascii
}
$env:APPDATA = $AppDataRoot
$env:GOTELEMETRYDIR = $TelemetryDir
$env:TMP     = Join-Path $ToolsRoot 'tmp'
$env:TEMP    = $env:TMP

if (-not (Test-Path -LiteralPath $GoExe -PathType Leaf)) {
    & (Join-Path $PSScriptRoot 'bootstrap-go.ps1')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $GoExe -PathType Leaf)) {
        Write-Host "ERROR: bootstrap-go.ps1 failed; cannot run go." -ForegroundColor Red
        exit 1
    }
}

$env:GOROOT       = Join-Path $ToolsRoot 'go'
$env:GOPATH       = Join-Path $ToolsRoot 'gopath'
$env:GOMODCACHE   = Join-Path $ToolsRoot 'gopath\pkg\mod'
$env:GOCACHE      = Join-Path $ToolsRoot 'gocache'
$env:GOTMPDIR     = Join-Path $ToolsRoot 'tmp'
$env:GOENV        = Join-Path $ToolsRoot 'go.env'
$env:GOTOOLCHAIN  = 'local'
$env:GOTELEMETRY  = 'off'
$env:CGO_ENABLED  = '0'
$env:PATH         = "$ToolsRoot\go\bin;$ToolsRoot\gopath\bin;$env:PATH"

foreach ($dir in @($env:GOPATH, $env:GOCACHE, $env:GOTMPDIR, $env:TMP)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

# Opt-in evidence probe for the isolated process environment.
if ($env:VSUMMARY_GO_ENV_PROBE -eq '1') {
    Write-Host "APPDATA=$env:APPDATA"
    Write-Host "TMP=$env:TMP"
    Write-Host "TEMP=$env:TEMP"
    Write-Host "GOTELEMETRYDIR=$env:GOTELEMETRYDIR"
}

& $GoExe @args
exit $LASTEXITCODE
