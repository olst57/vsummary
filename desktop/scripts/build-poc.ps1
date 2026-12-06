# Builds the Stage 1 desktop POC with the project-local Go toolchain.
# All caches and outputs stay under <repo>\.tools and <repo>\desktop\dist.

$ErrorActionPreference = 'Stop'

function Get-Sha256([string]$Path) {
    try {
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash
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
            return $candidate
        }
    }
    throw "certutil produced no SHA256 line for '$Path'"
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Desktop  = Join-Path $RepoRoot 'desktop'
$Go       = Join-Path $Desktop 'scripts\go.ps1'
$Exe      = Join-Path $Desktop 'dist\vsummary-POC.exe'

Push-Location $Desktop
$failed = $false
try {
    Write-Host '== go test ./... =='
    & $Go test ./... -count=1
    if ($LASTEXITCODE -ne 0) { throw "go test failed with exit code $LASTEXITCODE" }

    Write-Host '== go vet ./... =='
    & $Go vet ./...
    if ($LASTEXITCODE -ne 0) { throw "go vet failed with exit code $LASTEXITCODE" }

    New-Item -ItemType Directory -Force -Path (Join-Path $Desktop 'dist') | Out-Null
    Write-Host '== go build =='
    & $Go build -trimpath -buildvcs=false `
        -ldflags '-s -w -H=windowsgui -X github.com/egoist/mygo.production=1' `
        -o 'dist/vsummary-POC.exe' ./cmd/vsummary-desktop
    if ($LASTEXITCODE -ne 0) { throw "go build failed with exit code $LASTEXITCODE" }

    $item = Get-Item -LiteralPath $Exe
    $hash = Get-Sha256 $Exe
    Write-Host ("Built:  {0}" -f $item.FullName)
    Write-Host ("Bytes:  {0}" -f $item.Length)
    Write-Host ("SHA256: {0}" -f $hash)
} catch {
    Write-Host ("ERROR: {0}" -f $_) -ForegroundColor Red
    $failed = $true
} finally {
    Pop-Location
}

if ($failed) { exit 1 }
exit 0
