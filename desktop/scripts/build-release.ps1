# Builds the release desktop shell (VSummary.exe) with the project-local Go
# toolchain. All caches and outputs stay under <repo>\.tools and desktop\dist.

param(
    [string]$Version = "",
    [string]$OutputPath = "desktop/dist/VSummary.exe",
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$DesktopRoot = Join-Path $RepoRoot "desktop"
$Go = Join-Path $DesktopRoot "scripts\go.ps1"
$failed = $false

# Get-FileHash is missing in some constrained PowerShell hosts; certutil is
# always present on Windows. Mirrors build-poc.ps1's fallback.
function Get-Sha256([string]$Path) {
    try {
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    }
    catch {
    }
    $lines = & certutil -hashfile $Path SHA256 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "certutil -hashfile failed for '$Path' with exit code $LASTEXITCODE"
    }
    foreach ($line in $lines) {
        $candidate = ($line -replace '\s', '')
        if ($candidate -match '^[0-9a-fA-F]{64}$') {
            return $candidate.ToLowerInvariant()
        }
    }
    throw "certutil produced no SHA256 line for '$Path'"
}

try {
    if ([string]::IsNullOrWhiteSpace($Version)) {
        $versionFile = Join-Path $RepoRoot "VERSION"
        if (Test-Path -LiteralPath $versionFile -PathType Leaf) {
            $Version = (Get-Content -LiteralPath $versionFile -Raw -Encoding UTF8).Trim()
        }
        if ([string]::IsNullOrWhiteSpace($Version)) {
            $Version = "0.0.0-dev"
        }
    }
    $Version = $Version.Trim()

    $resolvedOutput = if ([System.IO.Path]::IsPathRooted($OutputPath)) {
        $OutputPath
    }
    else {
        Join-Path $RepoRoot $OutputPath
    }
    $resolvedOutput = [System.IO.Path]::GetFullPath($resolvedOutput)
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $resolvedOutput) | Out-Null

    $ldflags = "-s -w -H=windowsgui -X github.com/egoist/mygo.production=1 -X vsummary/desktop/internal/config.AppName=VSummary -X vsummary/desktop/internal/config.AppTitle=VSummary -X vsummary/desktop/internal/config.AppVersion=$Version"

    Push-Location $DesktopRoot
    try {
        if (-not $SkipTests) {
            Write-Host "== go vet ./... =="
            & $Go vet ./...
            if ($LASTEXITCODE -ne 0) {
                throw "go vet failed with exit code $LASTEXITCODE"
            }

            Write-Host "== go test ./... -count=1 =="
            & $Go test ./... -count=1
            if ($LASTEXITCODE -ne 0) {
                throw "go test failed with exit code $LASTEXITCODE"
            }
        }

        if (Test-Path -LiteralPath $resolvedOutput -PathType Leaf) {
            Remove-Item -LiteralPath $resolvedOutput -Force
        }

        Write-Host "== go build =="
        & $Go build -trimpath -buildvcs=false -ldflags $ldflags -o $resolvedOutput ./cmd/vsummary-desktop
        if ($LASTEXITCODE -ne 0) {
            throw "go build failed with exit code $LASTEXITCODE"
        }

        # Workspaces used by sandboxed tooling may carry an inherited Low Mandatory Level
        # label, which causes Windows to launch the executable at Low integrity and break
        # tray registration (UIPI Access is denied). Reset to Medium best-effort.
        $icaclsCmd = Get-Command icacls -ErrorAction SilentlyContinue
        if ($null -ne $icaclsCmd) {
            & $icaclsCmd.Source $resolvedOutput /setintegritylevel Medium *> $null
            if ($LASTEXITCODE -eq 0) {
                Write-Host "Integrity: Medium (set via icacls)"
            }
        }
    }
    finally {
        Pop-Location
    }

    $item = Get-Item -LiteralPath $resolvedOutput
    $hash = Get-Sha256 $resolvedOutput
    Write-Host ("Built:   {0}" -f $item.FullName)
    Write-Host ("Bytes:   {0}" -f $item.Length)
    Write-Host ("SHA256:  {0}" -f $hash)
    Write-Host ("Version: {0}" -f $Version)
}
catch {
    Write-Host ("ERROR: {0}" -f $_) -ForegroundColor Red
    $failed = $true
}

if ($failed) {
    exit 1
}
exit 0
