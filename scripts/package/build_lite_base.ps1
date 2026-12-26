<#
.SYNOPSIS
Builds the modular Cloud-Lite Windows desktop package for VSummary.

.DESCRIPTION
Follows the project packaging rules:
- Keeps all retained modules (including runtime/mysql) 100% intact with zero internal trimming.
- Strips ONLY top-level optional local inference packages via exact absolute /XD paths
  (nvidia, onnxruntime, fastembed, faster_whisper, ctranslate2, av, av.libs and their .dist-info).
- Cleans ONLY non-runtime build junk (__pycache__, *.pdb, *.pyc, include/, *.lib outside mysql).
- Ensures deno>=2,<3 and yt-dlp-ejs (YouTube EJS solver) in the staged runtime unless skipped.
- Resets VSummary.exe to Medium integrity level and runs smoke_test_pack.py as a release gate.
- Outputs .zip (and .7z when 7z.exe is available) plus SHA256SUMS.txt.
#>

param(
    [string]$Version = "",
    [string]$BaseRuntime = "D:\AIProgram\vsummary-full-gpu-v0.6.6\runtime",
    [string]$OutputDir = "temp/packs",
    [string]$AddonsManifestPath = "",
    [switch]$AllowFallbackAddonsManifest,
    [switch]$SkipFrontendBuild,
    [switch]$SkipDesktopBuild,
    [switch]$SkipEnsureEjs,
    [switch]$SkipSmokeTest,
    [switch]$SkipArchive
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

function Resolve-RepoPath([string]$Value) {
    if ([System.IO.Path]::IsPathRooted($Value)) {
        return [System.IO.Path]::GetFullPath($Value)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $Value))
}

function Get-Sha256([string]$Path) {
    try {
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    }
    catch {
    }
    $lines = & certutil -hashfile $Path SHA256 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "certutil -hashfile failed for '$Path' (exit $LASTEXITCODE)"
    }
    foreach ($line in $lines) {
        $candidate = ($line -replace '\s', '')
        if ($candidate -match '^[0-9a-fA-F]{64}$') {
            return $candidate.ToLowerInvariant()
        }
    }
    throw "certutil returned no SHA256 for '$Path'"
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    $versionFile = Join-Path $RepoRoot "VERSION"
    if (Test-Path -LiteralPath $versionFile -PathType Leaf) {
        $Version = (Get-Content -LiteralPath $versionFile -Raw -Encoding UTF8).Trim()
    }
    if ([string]::IsNullOrWhiteSpace($Version)) {
        $Version = "v0.7.0-lite.1"
    }
}
$Version = $Version.Trim()

$ResolvedBaseRuntime = Resolve-RepoPath $BaseRuntime
if (-not (Test-Path -LiteralPath (Join-Path $ResolvedBaseRuntime "python.exe") -PathType Leaf)) {
    throw "BaseRuntime does not contain python.exe: $ResolvedBaseRuntime"
}
if (-not (Test-Path -LiteralPath (Join-Path $ResolvedBaseRuntime "mysql\bin\mysqld.exe") -PathType Leaf)) {
    throw "BaseRuntime does not contain intact runtime\mysql\bin\mysqld.exe: $ResolvedBaseRuntime"
}

$ResolvedManifest = ""
if ([string]::IsNullOrWhiteSpace($AddonsManifestPath)) {
    if (-not $AllowFallbackAddonsManifest) {
        throw "AddonsManifestPath is required for Cloud-Lite release builds so updater/runtime-addons-manifest.json is bundled. Pass -AddonsManifestPath <path> or explicitly opt in with -AllowFallbackAddonsManifest."
    }
    Write-Warning "AllowFallbackAddonsManifest is set; updater/runtime-addons-manifest.json will NOT be bundled."
}
else {
    $ResolvedManifest = Resolve-RepoPath $AddonsManifestPath
    if (-not (Test-Path -LiteralPath $ResolvedManifest -PathType Leaf)) {
        throw "AddonsManifestPath not found: $ResolvedManifest"
    }
}

$ResolvedOutputDir = Resolve-RepoPath $OutputDir
New-Item -ItemType Directory -Force -Path $ResolvedOutputDir | Out-Null
$PackName = "vsummary-lite-cloud-$Version"
$PackRoot = Join-Path $ResolvedOutputDir $PackName

$WorkTemp = Join-Path $RepoRoot "temp"
New-Item -ItemType Directory -Force -Path $WorkTemp | Out-Null

# 1. Frontend production build
if (-not $SkipFrontendBuild) {
    Write-Host "== Building frontend dist =="
    $prevTemp = $env:TEMP
    $prevTmp = $env:TMP
    try {
        $env:TEMP = $WorkTemp
        $env:TMP = $WorkTemp
        & npm --prefix (Join-Path $RepoRoot "src\frontend") run build
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend build failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        $env:TEMP = $prevTemp
        $env:TMP = $prevTmp
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot "src\frontend\dist\index.html") -PathType Leaf)) {
    throw "Missing built frontend dist: src\frontend\dist\index.html"
}

# 2. Desktop shell release build (VSummary.exe)
if (-not $SkipDesktopBuild) {
    Write-Host "== Building desktop shell VSummary.exe ($Version) =="
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot "desktop\scripts\build-release.ps1") -Version $Version -SkipTests
    if ($LASTEXITCODE -ne 0) {
        throw "Desktop release build failed with exit code $LASTEXITCODE"
    }
}
$BuiltExe = Join-Path $RepoRoot "desktop\dist\VSummary.exe"
if (-not (Test-Path -LiteralPath $BuiltExe -PathType Leaf)) {
    throw "Missing built desktop executable: $BuiltExe"
}

# 3. Clean destination directory
if (Test-Path -LiteralPath $PackRoot) {
    Remove-Item -LiteralPath $PackRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $PackRoot | Out-Null

# 4. Exact top-level exclusion list for optional local inference stacks (NEVER wildcards!)
$BaseSitePackages = Join-Path $ResolvedBaseRuntime "Lib\site-packages"
$ExcludePrefixes = @("nvidia", "onnxruntime", "fastembed", "faster_whisper", "ctranslate2", "av")
$ExactExcludeDirs = New-Object System.Collections.Generic.List[string]
foreach ($inc in @("include", "Library\include")) {
    $p = Join-Path $ResolvedBaseRuntime $inc
    if (Test-Path -LiteralPath $p -PathType Container) {
        $ExactExcludeDirs.Add($p)
    }
}
foreach ($dir in Get-ChildItem -LiteralPath $BaseSitePackages -Directory) {
    $name = $dir.Name
    $matched = $false
    foreach ($prefix in $ExcludePrefixes) {
        if ($prefix -eq "av") {
            if ($name -eq "av" -or $name -eq "av.libs" -or $name -like "av-*.dist-info") {
                $matched = $true
                break
            }
            continue
        }
        if ($name -eq $prefix -or $name -eq "$prefix.libs" -or $name -like "${prefix}-*.dist-info" -or $name -like "${prefix}_*.dist-info" -or $name -like "${prefix}_*") {
            $matched = $true
            break
        }
    }
    if ($matched) {
        $ExactExcludeDirs.Add($dir.FullName)
    }
}

Write-Host "== Copying Cloud-Lite runtime (excluding $($ExactExcludeDirs.Count) exact top-level dirs; keeping MySQL intact) =="
$DestRuntime = Join-Path $PackRoot "runtime"
$RoboArgs = @(
    $ResolvedBaseRuntime, $DestRuntime,
    "/E", "/MT:16", "/R:2", "/W:1",
    "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
    "/XF", "*.pdb", "*.pyc",
    "/XD", "__pycache__"
)
foreach ($xd in $ExactExcludeDirs) {
    $RoboArgs += $xd
}
& robocopy @RoboArgs | Out-Null
if ($LASTEXITCODE -ge 8) {
    throw "robocopy runtime failed with exit code $LASTEXITCODE"
}

# Remove static .lib files outside runtime\mysql only
Get-ChildItem -LiteralPath $DestRuntime -Recurse -File -Filter "*.lib" |
    Where-Object { $_.FullName -notlike "$DestRuntime\mysql\*" } |
    Remove-Item -Force -ErrorAction SilentlyContinue

# 5. Ensure deno>=2,<3 and yt-dlp-ejs in the staged runtime
$StagedPython = Join-Path $DestRuntime "python.exe"
$HasDenoEjs = $false
if (-not $SkipEnsureEjs) {
    $checkCode = "import importlib.util, shutil, sys; ok = (importlib.util.find_spec('yt_dlp_ejs') is not None) and (shutil.which('deno') is not None); sys.exit(0 if ok else 1)"
    $prevPath = $env:PATH
    try {
        $env:PATH = "$DestRuntime;$DestRuntime\Library\bin;$DestRuntime\Scripts;$prevPath"
        & $StagedPython -c $checkCode
        if ($LASTEXITCODE -eq 0) {
            $HasDenoEjs = $true
            Write-Host "[OK] deno and yt-dlp-ejs already present in runtime"
        }
        else {
            Write-Host "== Installing missing deno>=2,<3 and yt-dlp-ejs into staged runtime =="
            & $StagedPython -m pip install --no-cache-dir --no-warn-script-location "deno>=2,<3" "yt-dlp-ejs>=0.3,<2"
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to install deno / yt-dlp-ejs into staged runtime (exit $LASTEXITCODE)"
            }
            # Clean any __pycache__ created by pip install
            Get-ChildItem -LiteralPath $DestRuntime -Recurse -Directory -Filter "__pycache__" |
                Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
            & $StagedPython -c $checkCode
            if ($LASTEXITCODE -ne 0) {
                throw "deno or yt-dlp-ejs still missing after pip install"
            }
            $HasDenoEjs = $true
            Write-Host "[OK] Installed deno and yt-dlp-ejs into staged runtime"
        }
    }
    finally {
        $env:PATH = $prevPath
    }
}

# 6. Copy backend source, frontend dist, assets, extensions, updater, config, root scripts
Write-Host "== Copying application code, frontend dist, config and updater =="
& robocopy (Join-Path $RepoRoot "src\backend") (Join-Path $PackRoot "src\backend") /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XF *.pyc /XD __pycache__ | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy src\backend failed ($LASTEXITCODE)" }

& robocopy (Join-Path $RepoRoot "src\frontend\dist") (Join-Path $PackRoot "src\frontend\dist") /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy src\frontend\dist failed ($LASTEXITCODE)" }

foreach ($dirName in @("assets", "extensions")) {
    $srcDir = Join-Path $RepoRoot $dirName
    if (Test-Path -LiteralPath $srcDir -PathType Container) {
        & robocopy $srcDir (Join-Path $PackRoot $dirName) /E /MT:8 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XD __pycache__ | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "robocopy $dirName failed ($LASTEXITCODE)" }
    }
}

$DestUpdater = Join-Path $PackRoot "updater"
New-Item -ItemType Directory -Force -Path $DestUpdater | Out-Null
foreach ($uf in @("__init__.py", "apply_and_restart.py", "update.py")) {
    Copy-Item -LiteralPath (Join-Path $RepoRoot "updater\$uf") -Destination (Join-Path $DestUpdater $uf) -Force
}

if (-not [string]::IsNullOrWhiteSpace($ResolvedManifest)) {
    $DestManifest = Join-Path $DestUpdater "runtime-addons-manifest.json"
    Copy-Item -LiteralPath $ResolvedManifest -Destination $DestManifest -Force
    $ValidateManifestCode = @'
import json, re, sys
from pathlib import Path

pack_root = Path(sys.argv[1])
manifest_path = Path(sys.argv[2])
sys.path.insert(0, str(pack_root / 'src'))
from backend.local.runtime_addons_loader import current_python_abi

data = json.loads(manifest_path.read_text(encoding='utf-8'))
if not isinstance(data, dict):
    raise SystemExit('runtime-addons-manifest.json root must be a JSON object')
if data.get('schema_version') != 1:
    raise SystemExit(f"Unsupported manifest schema_version: {data.get('schema_version')!r}")
expected_abi = current_python_abi()
if data.get('python_abi') != expected_abi:
    raise SystemExit(f"Manifest python_abi={data.get('python_abi')!r} does not match staged runtime ABI {expected_abi!r}")
addons = data.get('addons')
if not isinstance(addons, list) or not addons:
    raise SystemExit('Manifest addons must be a non-empty list')
sha_re = re.compile(r'^[0-9a-f]{64}$')
seen = set()
for item in addons:
    if not isinstance(item, dict):
        raise SystemExit('Each manifest addon entry must be an object')
    aid = str(item.get('id') or '').strip()
    if not aid or aid in seen:
        raise SystemExit(f'Invalid or duplicate addon id: {aid!r}')
    seen.add(aid)
    url = str(item.get('url') or '').strip()
    if not (url.startswith('https://') or url.startswith('http://') or url.startswith('file://')):
        raise SystemExit(f'Addon {aid!r} has invalid download url: {url!r}')
    sha = str(item.get('sha256') or '').strip().lower()
    if not sha_re.match(sha):
        raise SystemExit(f'Addon {aid!r} has invalid sha256: {sha!r}')
    size = item.get('size_bytes')
    if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
        raise SystemExit(f'Addon {aid!r} has invalid size_bytes: {size!r}')
    conflicts = item.get('conflicts', [])
    if not isinstance(conflicts, list) or not all(isinstance(c, str) for c in conflicts):
        raise SystemExit(f'Addon {aid!r} has invalid conflicts: {conflicts!r}')
required_ids = {'rag-cpu', 'rag-gpu-cu12', 'asr-cpu', 'asr-gpu-cu12'}
missing_ids = sorted(required_ids - seen)
if missing_ids:
    raise SystemExit(f'Manifest missing required addon entries: {missing_ids}')
print(f'[OK] Validated bundled runtime-addons-manifest.json ({len(seen)} addons, abi={expected_abi})')
'@
    $ValidateManifestCode | & $StagedPython - $PackRoot $DestManifest
    if ($LASTEXITCODE -ne 0) {
        throw "Bundled runtime-addons-manifest.json validation failed ($LASTEXITCODE)"
    }
    Write-Host "[OK] Bundled runtime-addons-manifest.json from $ResolvedManifest"
}

$DestConfig = Join-Path $PackRoot "config"
New-Item -ItemType Directory -Force -Path $DestConfig | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "settings.lite.toml") -Destination (Join-Path $DestConfig "settings.toml") -Force

New-Item -ItemType Directory -Force -Path (Join-Path $PackRoot "data"), (Join-Path $PackRoot "logs") | Out-Null

foreach ($rf in @(".env.example", "LICENSE", "README.md", "update.bat")) {
    Copy-Item -LiteralPath (Join-Path $RepoRoot $rf) -Destination (Join-Path $PackRoot $rf) -Force
}

Copy-Item -LiteralPath (Join-Path $PSScriptRoot "start.bat.tpl") -Destination (Join-Path $PackRoot "start.bat") -Force
[System.IO.File]::WriteAllText((Join-Path $PackRoot "VERSION"), "$Version`n", (New-Object System.Text.UTF8Encoding($false)))

$DestExe = Join-Path $PackRoot "VSummary.exe"
Copy-Item -LiteralPath $BuiltExe -Destination $DestExe -Force
$icaclsCmd = Get-Command icacls -ErrorAction SilentlyContinue
if ($null -ne $icaclsCmd) {
    & $icaclsCmd.Source $DestExe /setintegritylevel Medium *> $null
}

# Generate updater/app-files.json
$AppFiles = Get-ChildItem -LiteralPath $PackRoot -Recurse -File |
    Where-Object {
        $rel = $_.FullName.Substring($PackRoot.Length + 1).Replace('\', '/')
        -not ($rel.StartsWith("runtime/") -or $rel.StartsWith(".vsummary/") -or $rel.StartsWith("data/") -or $rel.StartsWith("logs/") -or $rel -eq ".env" -or $rel -eq "updater/app-files.json")
    } |
    ForEach-Object { $_.FullName.Substring($PackRoot.Length + 1).Replace('\', '/') } |
    Sort-Object
$AppFilesJson = @{ version = $Version; files = @($AppFiles) } | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText((Join-Path $DestUpdater "app-files.json"), $AppFilesJson, (New-Object System.Text.UTF8Encoding($false)))

$TotalBytes = (Get-ChildItem -LiteralPath $PackRoot -Recurse -File | Measure-Object Length -Sum).Sum
$MysqlBytes = (Get-ChildItem -LiteralPath (Join-Path $DestRuntime "mysql") -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("Assembled:  {0}" -f $PackRoot)
Write-Host ("Unpacked:   {0:N1} MB (MySQL intact: {1:N1} MB)" -f ($TotalBytes / 1MB), ($MysqlBytes / 1MB))

# 7. Automated cold-start smoke test gate
if (-not $SkipSmokeTest) {
    Write-Host "== Running automated cold-start smoke test gate =="
    $SmokeArgs = @(
        (Join-Path $PSScriptRoot "smoke_test_pack.py"),
        $PackRoot,
        "--expect-lite",
        "--temp-parent", $WorkTemp
    )
    if ($HasDenoEjs) {
        $SmokeArgs += "--expect-deno-ejs"
    }
    if (-not [string]::IsNullOrWhiteSpace($ResolvedManifest)) {
        $SmokeArgs += "--require-local-addons-manifest"
    }
    & $StagedPython @SmokeArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Smoke test failed with exit code $LASTEXITCODE"
    }
}

# 8. Archive (.zip + optional .7z) and SHA256SUMS.txt
if (-not $SkipArchive) {
    Write-Host "== Archiving release package =="
    $ZipPath = Join-Path $ResolvedOutputDir "$PackName.zip"
    $PyArchiveCode = @'
import os, sys, zipfile
from pathlib import Path
pack_root = Path(sys.argv[1])
zip_path = Path(sys.argv[2])
if zip_path.exists():
    zip_path.unlink()
count = 0
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(pack_root):
        dirs.sort()
        files.sort()
        for fname in files:
            full = Path(root) / fname
            rel = full.relative_to(pack_root.parent).as_posix()
            zf.write(full, rel)
            count += 1
if count == 0:
    raise RuntimeError(f'No files found to archive under {pack_root}')
print(f'ZIP_FILES={count}')
'@
    & $StagedPython -c $PyArchiveCode $PackRoot $ZipPath
    if ($LASTEXITCODE -ne 0) {
        throw "Zip archiving failed ($LASTEXITCODE)"
    }
    $ZipHash = Get-Sha256 $ZipPath
    $ZipItem = Get-Item -LiteralPath $ZipPath
    Write-Host ("ZIP:        {0} ({1:N1} MB)" -f $ZipItem.FullName, ($ZipItem.Length / 1MB))
    Write-Host ("SHA256:     {0}" -f $ZipHash)

    $SumLines = New-Object System.Collections.Generic.List[string]
    $SumLines.Add("$ZipHash  $($ZipItem.Name)")

    $SevenZip = Get-Command 7z -ErrorAction SilentlyContinue
    if ($null -ne $SevenZip) {
        $SevenZipPath = Join-Path $ResolvedOutputDir "$PackName.7z"
        if (Test-Path -LiteralPath $SevenZipPath) {
            Remove-Item -LiteralPath $SevenZipPath -Force
        }
        Push-Location $ResolvedOutputDir
        try {
            & $SevenZip.Source a -t7z -mx=5 -m0=lzma2 "$SevenZipPath" "$PackName" | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "7z archiving failed ($LASTEXITCODE)"
            }
        }
        finally {
            Pop-Location
        }
        $SevenZipHash = Get-Sha256 $SevenZipPath
        $SevenZipItem = Get-Item -LiteralPath $SevenZipPath
        Write-Host ("7Z:         {0} ({1:N1} MB)" -f $SevenZipItem.FullName, ($SevenZipItem.Length / 1MB))
        Write-Host ("SHA256:     {0}" -f $SevenZipHash)
        $SumLines.Add("$SevenZipHash  $($SevenZipItem.Name)")
    }

    $SumsPath = Join-Path $ResolvedOutputDir "$PackName.SHA256SUMS.txt"
    [System.IO.File]::WriteAllText($SumsPath, (($SumLines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("Checksums:  {0}" -f $SumsPath)
}

Write-Host "BUILD_LITE_BASE_DONE"
