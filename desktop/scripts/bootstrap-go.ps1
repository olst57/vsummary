# Project-local, isolated Go toolchain bootstrap.
# Downloads the pinned Go portable zip into <repo>\.tools and never touches
# the system installation, global environment variables or the registry.

$ErrorActionPreference = 'Stop'

$GoVersionText  = 'go1.27.4'
$ZipName        = 'go1.27.4.windows-amd64.zip'
$ExpectedSha256 = '178ab98950ac69ab25069307dc6ade79f3816e414cce95b4da166a115cde1e7e'
$ExpectedSize   = 79077744
$DownloadUrl    = 'https://go.dev/dl/go1.27.4.windows-amd64.zip'

function Get-Sha256([string]$Path) {
    try {
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash
    }
    catch {
    }
    $lines = & certutil -hashfile $Path SHA256 2>$null
    if ($LASTEXITCODE -ne 0) {
        Fail "certutil -hashfile failed for '$Path' with exit code $LASTEXITCODE"
    }
    foreach ($line in $lines) {
        $candidate = ($line -replace '\s', '')
        if ($candidate -match '^[0-9a-fA-F]{64}$') {
            return $candidate
        }
    }
    Fail "certutil produced no SHA256 line for '$Path'"
}

$RepoRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ToolsRoot = Join-Path $RepoRoot '.tools'
$GoRoot    = Join-Path $ToolsRoot 'go'
$GoExe     = Join-Path $GoRoot 'bin\go.exe'
$TmpDir    = Join-Path $ToolsRoot 'tmp'
$ZipPath   = Join-Path $TmpDir $ZipName

# Go 1.27's cmd/go does not read the GOTELEMETRY environment variable:
# `go env GOTELEMETRY` is a non-settable value read from the mode file at
# %AppData%\go\telemetry\mode. Redirect AppData into .tools and persist an
# "off" mode there, so no telemetry data can ever be written outside the
# project even when the scripts run without our wrapper.
$AppDataRoot  = Join-Path $ToolsRoot 'appdata'
$TelemetryDir = Join-Path $AppDataRoot 'go\telemetry'
$ModeFile     = Join-Path $TelemetryDir 'mode'
New-Item -ItemType Directory -Force -Path $TelemetryDir | Out-Null
$ModeFileContent = if (Test-Path -LiteralPath $ModeFile) { Get-Content -LiteralPath $ModeFile -Raw -ErrorAction SilentlyContinue } else { $null }
if (-not $ModeFileContent -or $ModeFileContent -notmatch '^\s*off\b') {
    Set-Content -LiteralPath $ModeFile -Value ('off ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')) -NoNewline -Encoding Ascii
}
$env:APPDATA     = $AppDataRoot
$env:GOTELEMETRYDIR = $TelemetryDir
$env:GOTELEMETRY = 'off'

function Fail([string]$Message) {
    Write-Host "ERROR: $Message" -ForegroundColor Red
    exit 1
}

function Get-GoVersionOutput([string]$ExePath) {
    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        return $null
    }
    try {
        return ((& $ExePath version 2>&1) | Out-String).Trim()
    }
    catch {
        return $null
    }
}

function Remove-GoRootSafely {
    if (-not (Test-Path -LiteralPath $GoRoot)) {
        return
    }
    $resolvedTools = [System.IO.Path]::GetFullPath($ToolsRoot).TrimEnd('\')
    $resolvedGo    = [System.IO.Path]::GetFullPath($GoRoot).TrimEnd('\')
    if (-not $resolvedGo.StartsWith($resolvedTools + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
        Fail "Refusing to remove '$resolvedGo': it is outside the project .tools directory."
    }
    Write-Host "Removing existing toolchain at $resolvedGo"
    Remove-Item -LiteralPath $resolvedGo -Recurse -Force
}

Write-Host "Repo root:  $RepoRoot"
Write-Host "Tools root: $ToolsRoot"

# 1. Fast path: correct toolchain already present.
if (Test-Path -LiteralPath $GoExe -PathType Leaf) {
    $existing = Get-GoVersionOutput $GoExe
    if ($existing -and $existing.Contains($GoVersionText)) {
        Write-Host "Go $GoVersionText already installed at $GoRoot"
        exit 0
    }
    Write-Host "Existing Go toolchain does not match $GoVersionText (got: '$existing'); reinstalling."
    Remove-GoRootSafely
}

# 2. Make sure the download/cache directory exists.
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

# 3. Download the pinned archive if not cached.
if (-not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) {
    Write-Host "Downloading $DownloadUrl"
    Write-Host "         -> $ZipPath"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    try {
        Invoke-WebRequest -Uri $DownloadUrl -OutFile $ZipPath -UseBasicParsing
    }
    catch {
        if (Test-Path -LiteralPath $ZipPath) {
            Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
        }
        Fail "Download failed: $($_.Exception.Message)"
    }
}
else {
    Write-Host "Using cached archive $ZipPath"
}

# 4. Verify SHA256 (and the expected size as a secondary check).
$actualHash = Get-Sha256 $ZipPath
if ($actualHash.ToLowerInvariant() -ne $ExpectedSha256.ToLowerInvariant()) {
    Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
    Fail "SHA256 mismatch for '$ZipPath'. Expected: $ExpectedSha256  Actual: $actualHash  (archive deleted)"
}

$actualSize = (Get-Item -LiteralPath $ZipPath).Length
if ($actualSize -ne $ExpectedSize) {
    Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
    Fail "Size mismatch for '$ZipPath'. Expected: $ExpectedSize bytes  Actual: $actualSize bytes  (archive deleted)"
}
Write-Host "SHA256 verified: $actualHash ($actualSize bytes)"

# 5. Extract to .tools (the archive's top-level directory is 'go/').
Remove-GoRootSafely
Write-Host "Extracting to $ToolsRoot"
try {
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $ToolsRoot -Force
}
catch {
    Fail "Extraction failed: $($_.Exception.Message)"
}

# 6. Verify the extracted toolchain.
$installed = Get-GoVersionOutput $GoExe
if (-not $installed) {
    Fail "go.exe not found or not executable at $GoExe"
}
if (-not $installed.Contains($GoVersionText)) {
    Fail "Installed Go does not match $GoVersionText. Output: '$installed'"
}

Write-Host "Installed: $installed"
Write-Host "Go $GoVersionText is ready at $GoRoot"
exit 0
