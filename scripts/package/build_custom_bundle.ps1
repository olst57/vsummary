<#
.SYNOPSIS
Assembles a self-contained offline VSummary desktop bundle from a Cloud-Lite base
package plus a selected set of runtime add-ons (Phase 4 Custom Offline Bundle Builder).

.DESCRIPTION
- Reuses a single Cloud-Lite base package and the pre-built runtime add-on archives
  (rag-cpu, rag-gpu-cu12, asr-cpu, asr-gpu-cu12) with zero duplicate Python environment
  maintenance.
- Extracts selected add-ons (with mandatory SHA256 verification) into
  `<bundle>/runtime/addons/<python_abi>/<addon_id>/` and writes `installed.json`,
  so `bootstrap_runtime_addons()` mounts them automatically on first launch even when
  completely offline or when the user's data root lives outside the app folder.
- Automatically tunes `config/settings.toml` to match the selected profile (e.g.
  `asr.provider = "faster_whisper"`, `device = "gpu"/"cpu"`, `embedding_device = "gpu"/"cpu"`).
- Runs `scripts/package/smoke_test_pack.py` with `--expect-bundled-addons` before archiving.
- Supports `.zip`, `.7z` (when `7z.exe` is available), or `both`, and generates `SHA256SUMS.txt`.

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package/build_custom_bundle.ps1 `
  -Profile gpu-full -Version v0.7.0 `
  -LitePackDir temp/packs/vsummary-lite-cloud-v0.7.0-lite.6 `
  -AddonsDir temp/packs/addons

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package/build_custom_bundle.ps1 `
  -Profile custom -Addons rag-cpu,asr-gpu-cu12 -Version v0.7.0 `
  -LitePackDir temp/packs/vsummary-lite-cloud-v0.7.0-lite.6 `
  -AddonsDir temp/packs/addons
#>

param(
    [ValidateSet("cloud-lite", "cpu-full", "gpu-full", "custom")]
    [string]$Profile = "gpu-full",
    [string[]]$Addons = @(),
    [string]$Version = "v0.7.0",
    [string]$LitePackDir = "",
    [string]$LitePackZip = "",
    [string]$AddonsDir = "temp/packs/addons",
    [string]$OutputDir = "temp/packs/bundles",
    [ValidateSet("zip", "7z", "both")]
    [string]$Format = "zip",
    [switch]$SkipSmokeTest,
    [switch]$SkipArchive,
    [switch]$KeepUnpacked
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

# Normalize comma-separated -Addons values (PowerShell CLI convenience)
$RequestedAddons = New-Object System.Collections.Generic.List[string]
foreach ($item in $Addons) {
    if ([string]::IsNullOrWhiteSpace($item)) { continue }
    foreach ($piece in ($item -split ",")) {
        $trimmed = $piece.Trim()
        if ($trimmed -and -not $RequestedAddons.Contains($trimmed)) {
            $RequestedAddons.Add($trimmed)
        }
    }
}

$SelectedAddons = switch ($Profile) {
    "cloud-lite" { @() }
    "cpu-full"   { @("rag-cpu", "asr-cpu") }
    "gpu-full"   { @("rag-gpu-cu12", "asr-gpu-cu12") }
    "custom" {
        if ($RequestedAddons.Count -eq 0) {
            throw "-Profile custom requires -Addons (e.g. -Addons rag-cpu,asr-gpu-cu12)"
        }
        @($RequestedAddons)
    }
}
if ($Profile -ne "custom" -and $RequestedAddons.Count -gt 0) {
    $SelectedAddons = @($RequestedAddons)
}

# Resolve Cloud-Lite base source
$ResolvedAddonsDir = Resolve-RepoPath $AddonsDir
$ManifestPath = Join-Path $ResolvedAddonsDir "runtime-addons-manifest.json"
if ($SelectedAddons.Count -gt 0 -and -not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "Add-on manifest not found: $ManifestPath (run build_runtime_addons.ps1 first)"
}

$ResolvedOutputDir = Resolve-RepoPath $OutputDir
New-Item -ItemType Directory -Force -Path $ResolvedOutputDir | Out-Null

$BundleName = "vsummary-$Profile-$Version"
$BundleRoot = Join-Path $ResolvedOutputDir $BundleName
if (Test-Path -LiteralPath $BundleRoot) {
    Remove-Item -LiteralPath $BundleRoot -Recurse -Force
}

$TempExtractDir = $null
try {
    # 1. Stage base Cloud-Lite directory
    if (-not [string]::IsNullOrWhiteSpace($LitePackDir)) {
        $ResolvedLiteDir = Resolve-RepoPath $LitePackDir
        if (-not (Test-Path -LiteralPath (Join-Path $ResolvedLiteDir "runtime\python.exe") -PathType Leaf)) {
            throw "Invalid LitePackDir (missing runtime\python.exe): $ResolvedLiteDir"
        }
        Write-Host "== Copying Cloud-Lite base pack from $ResolvedLiteDir =="
        New-Item -ItemType Directory -Force -Path $BundleRoot | Out-Null
        & robocopy $ResolvedLiteDir $BundleRoot /E /MT:16 /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XD ".vsummary" "__pycache__" | Out-Null
        if ($LASTEXITCODE -ge 8) {
            throw "robocopy LitePackDir failed ($LASTEXITCODE)"
        }
    }
    elseif (-not [string]::IsNullOrWhiteSpace($LitePackZip)) {
        $ResolvedLiteZip = Resolve-RepoPath $LitePackZip
        if (-not (Test-Path -LiteralPath $ResolvedLiteZip -PathType Leaf)) {
            throw "LitePackZip not found: $ResolvedLiteZip"
        }
        Write-Host "== Extracting Cloud-Lite base archive $ResolvedLiteZip =="
        $TempExtractDir = Join-Path $ResolvedOutputDir ".extract-lite-$([System.Guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Force -Path $TempExtractDir | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($ResolvedLiteZip, $TempExtractDir)
        $children = @(Get-ChildItem -LiteralPath $TempExtractDir -Directory)
        if ($children.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $children[0].FullName "runtime\python.exe") -PathType Leaf)) {
            Move-Item -LiteralPath $children[0].FullName -Destination $BundleRoot
        }
        elseif (Test-Path -LiteralPath (Join-Path $TempExtractDir "runtime\python.exe") -PathType Leaf) {
            Move-Item -LiteralPath $TempExtractDir -Destination $BundleRoot
            $TempExtractDir = $null
        }
        else {
            throw "Unexpected LitePackZip structure (missing runtime\python.exe)"
        }
    }
    else {
        throw "Specify either -LitePackDir or -LitePackZip to identify the Cloud-Lite base package."
    }

    $BundlePython = Join-Path $BundleRoot "runtime\python.exe"
    $AbiCode = "import sys, sysconfig; print('cp%d%d-%s' % (sys.version_info.major, sys.version_info.minor, sysconfig.get_platform().replace('-', '_').lower()))"
    $PythonAbi = (& $BundlePython -c $AbiCode).Trim()
    if ([string]::IsNullOrWhiteSpace($PythonAbi)) {
        throw "Could not determine Python ABI from $BundlePython"
    }

    # 2. Validate, SHA256-verify, and extract selected add-ons into runtime/addons/<abi>/
    $BundledMeta = [ordered]@{}
    $BundledRecords = New-Object System.Collections.Generic.List[hashtable]

    if ($SelectedAddons.Count -gt 0) {
        $Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($Manifest.python_abi -and $Manifest.python_abi -ne $PythonAbi) {
            throw "Manifest python_abi ($($Manifest.python_abi)) does not match base runtime ABI ($PythonAbi)"
        }
        $SpecsById = @{}
        foreach ($spec in $Manifest.addons) {
            $SpecsById[$spec.id] = $spec
        }

        # Validate existence and mutual exclusivity
        foreach ($aid in $SelectedAddons) {
            if (-not $SpecsById.ContainsKey($aid)) {
                throw "Unknown add-on ID '$aid'. Available: $($SpecsById.Keys -join ', ')"
            }
        }
        foreach ($aid in $SelectedAddons) {
            $spec = $SpecsById[$aid]
            foreach ($conflict in @($spec.conflicts)) {
                if ($SelectedAddons -contains $conflict) {
                    throw "Conflicting add-ons selected together: '$aid' conflicts with '$conflict'"
                }
            }
        }

        $BundledAbiDir = Join-Path $BundleRoot "runtime\addons\$PythonAbi"
        New-Item -ItemType Directory -Force -Path $BundledAbiDir | Out-Null

        foreach ($aid in $SelectedAddons) {
            $spec = $SpecsById[$aid]
            $zipName = "vsummary-addon-$aid-$PythonAbi-v$($spec.version).zip"
            $zipPath = Join-Path $ResolvedAddonsDir $zipName
            if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) {
                throw "Add-on archive missing: $zipPath"
            }

            Write-Host "== Verifying & pre-installing add-on: $aid (v$($spec.version)) =="
            $actualSha = Get-Sha256 $zipPath
            if ($actualSha -ne $spec.sha256.ToLowerInvariant()) {
                throw "SHA256 mismatch for '$zipPath': expected $($spec.sha256), got $actualSha"
            }

            $targetAddonDir = Join-Path $BundledAbiDir $aid
            if (Test-Path -LiteralPath $targetAddonDir) {
                Remove-Item -LiteralPath $targetAddonDir -Recurse -Force
            }
            New-Item -ItemType Directory -Force -Path $targetAddonDir | Out-Null

            $extractCode = @'
import sys, zipfile
from pathlib import Path
zip_path = Path(sys.argv[1])
target_dir = Path(sys.argv[2])
with zipfile.ZipFile(zip_path) as zf:
    zf.extractall(target_dir)
assert (target_dir / 'site-packages').is_dir(), 'missing site-packages'
'@
            & $BundlePython -c $extractCode $zipPath $targetAddonDir
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to extract add-on '$aid' from $zipPath"
            }

            $BundledMeta[$aid] = [ordered]@{
                id = $spec.id
                name = $spec.name
                version = $spec.version
                accelerator = $spec.accelerator
                provides = @($spec.provides)
                conflicts = @($spec.conflicts)
                sha256 = $actualSha
                size_bytes = [int64]$spec.size_bytes
                bundled_at = (Get-Date).ToUniversalTime().ToString("o")
            }
            $BundledRecords.Add([ordered]@{
                id = $spec.id
                version = $spec.version
                sha256 = $actualSha
                archive = $zipName
            })
        }

        $InstalledState = [ordered]@{
            schema_version = 1
            python_abi = $PythonAbi
            addons = $BundledMeta
            pending_delete = @()
        }
        $InstalledJsonPath = Join-Path $BundledAbiDir "installed.json"
        [System.IO.File]::WriteAllText(
            $InstalledJsonPath,
            (($InstalledState | ConvertTo-Json -Depth 6) + "`n"),
            (New-Object System.Text.UTF8Encoding($false))
        )
        Write-Host "[OK] Pre-installed $($SelectedAddons.Count) add-on(s) into $BundledAbiDir"
    }

    # 3. Tailor config/settings.toml for the selected offline bundle profile
    $SettingsPath = Join-Path $BundleRoot "config\settings.toml"
    if (Test-Path -LiteralPath $SettingsPath -PathType Leaf) {
        $tuneCode = @"
from dataclasses import replace
from pathlib import Path
import sys

bundle_root = Path(sys.argv[1])
selected = set(item for item in sys.argv[2].split(',') if item)
sys.path.insert(0, str(bundle_root / 'src'))

from backend.video_summary.infrastructure.config.settings import (
    DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL,
    load_settings,
    save_settings,
)

cfg_path = bundle_root / 'config' / 'settings.toml'
cfg = load_settings(cfg_path, bundle_root)

asr_provider = cfg.asr.provider
fw_device = cfg.asr.faster_whisper.device
fw_compute = cfg.asr.faster_whisper.compute_type
if 'asr-gpu-cu12' in selected:
    asr_provider = 'faster_whisper'
    fw_device = 'gpu'
    fw_compute = 'float16'
elif 'asr-cpu' in selected:
    asr_provider = 'faster_whisper'
    fw_device = 'cpu'
    fw_compute = 'int8'

rag_provider = cfg.agent_retrieval.embedding_provider
rag_model = cfg.agent_retrieval.embedding_model
rag_device = cfg.agent_retrieval.embedding_device
if 'rag-gpu-cu12' in selected:
    rag_provider = 'fastembed'
    rag_model = DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL
    rag_device = 'gpu'
elif 'rag-cpu' in selected:
    rag_provider = 'fastembed'
    rag_model = DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL
    rag_device = 'cpu'

updated = replace(
    cfg,
    asr=replace(
        cfg.asr,
        provider=asr_provider,
        faster_whisper=replace(cfg.asr.faster_whisper, device=fw_device, compute_type=fw_compute),
    ),
    agent_retrieval=replace(
        cfg.agent_retrieval,
        embedding_provider=rag_provider,
        embedding_model=rag_model,
        embedding_device=rag_device,
    ),
)
save_settings(cfg_path, updated)
print(f'[OK] Tuned settings.toml: asr={asr_provider}({fw_device}/{fw_compute}), rag={rag_provider}({rag_device})')
"@
        & $BundlePython -c $tuneCode $BundleRoot ($SelectedAddons -join ",")
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to tailor settings.toml for profile '$Profile'"
        }
    }

    # 4. Write VERSION, BUNDLE_PROFILE.json, and refresh updater/app-files.json
    [System.IO.File]::WriteAllText((Join-Path $BundleRoot "VERSION"), "$Version`n", (New-Object System.Text.UTF8Encoding($false)))
    $ProfileMeta = [ordered]@{
        schema_version = 1
        profile = $Profile
        version = $Version
        python_abi = $PythonAbi
        bundled_addons = @($BundledRecords)
        built_at = (Get-Date).ToUniversalTime().ToString("o")
    }
    [System.IO.File]::WriteAllText(
        (Join-Path $BundleRoot "BUNDLE_PROFILE.json"),
        (($ProfileMeta | ConvertTo-Json -Depth 6) + "`n"),
        (New-Object System.Text.UTF8Encoding($false))
    )

    $AppFilesCode = @"
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
version = sys.argv[2]
entries = []
for name in ('VSummary.exe', 'VERSION', 'BUNDLE_PROFILE.json', 'start.bat', 'update.bat', 'README.md', 'LICENSE', '.env.example'):
    if (root / name).is_file():
        entries.append(name)
for sub in ('src', 'assets', 'extensions', 'updater', 'config'):
    sub_dir = root / sub
    if sub_dir.is_dir():
        for p in sorted(sub_dir.rglob('*')):
            if p.is_file():
                rel = p.relative_to(root).as_posix()
                if rel != 'updater/app-files.json':
                    entries.append(rel)
payload = {'version': version, 'files': sorted(set(entries))}
(root / 'updater' / 'app-files.json').write_text(json.dumps(payload, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
"@
    & $BundlePython -c $AppFilesCode $BundleRoot $Version
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to regenerate updater/app-files.json"
    }

    $unpackedMb = (Get-ChildItem -LiteralPath $BundleRoot -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB
    Write-Host ("Assembled:  {0}" -f $BundleRoot)
    Write-Host ("Unpacked:   {0:N1} MB  (profile={1}, addons=[{2}])" -f $unpackedMb, $Profile, ($SelectedAddons -join ", "))

    # 5. Automated cold-start smoke test gate
    if (-not $SkipSmokeTest) {
        Write-Host "== Running automated cold-start smoke test gate =="
        $SmokeScript = Join-Path $PSScriptRoot "smoke_test_pack.py"
        $SmokeArgs = @($SmokeScript, $BundleRoot, "--expect-lite", "--temp-parent", $ResolvedOutputDir)
        if ($SelectedAddons.Count -gt 0) {
            $SmokeArgs += @("--expect-bundled-addons", ($SelectedAddons -join ","))
        }
        if (Test-Path -LiteralPath (Join-Path $BundleRoot "updater\runtime-addons-manifest.json") -PathType Leaf) {
            $SmokeArgs += "--require-local-addons-manifest"
        }
        & $BundlePython @SmokeArgs
        if ($LASTEXITCODE -ne 0) {
            throw "Bundle smoke test gate FAILED for profile '$Profile' (exit $LASTEXITCODE)"
        }
    }

    # 6. Archive into .zip / .7z + SHA256SUMS.txt
    if (-not $SkipArchive) {
        $SumLines = New-Object System.Collections.Generic.List[string]
        if ($Format -in @("zip", "both")) {
            $ZipPath = Join-Path $ResolvedOutputDir "$BundleName.zip"
            Write-Host "== Archiving $ZipPath =="
            $ZipCode = @'
import os, sys, zipfile
from pathlib import Path
root = Path(sys.argv[1])
zip_path = Path(sys.argv[2])
if zip_path.exists():
    zip_path.unlink()
prefix = root.name
count = 0
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for r, dirs, files in os.walk(root):
        dirs.sort()
        files.sort()
        for fname in files:
            full = Path(r) / fname
            arc = prefix + '/' + full.relative_to(root).as_posix()
            zf.write(full, arc)
            count += 1
if count == 0:
    raise RuntimeError(f'No files found to archive under {root}')
print(f'BUNDLE_ZIP_FILES={count}')
'@
            & $BundlePython -c $ZipCode $BundleRoot $ZipPath
            if ($LASTEXITCODE -ne 0) { throw "Failed to create bundle zip archive" }
            $zipItem = Get-Item -LiteralPath $ZipPath
            $zipSha = Get-Sha256 $ZipPath
            $SumLines.Add("$zipSha  $($zipItem.Name)")
            Write-Host ("ZIP:        {0} ({1:N1} MB)  sha256={2}" -f $ZipPath, ($zipItem.Length / 1MB), $zipSha)
        }

        if ($Format -in @("7z", "both")) {
            $SevenZipExe = $null
            $cmd = Get-Command 7z -ErrorAction SilentlyContinue
            if ($cmd) {
                $SevenZipExe = $cmd.Source
            }
            else {
                $fallback7z = "C:\Program Files\7-Zip\7z.exe"
                if (Test-Path -LiteralPath $fallback7z -PathType Leaf) {
                    $SevenZipExe = $fallback7z
                }
            }
            if (-not $SevenZipExe) {
                Write-Warning "7z.exe not found in PATH or Program Files; skipping .7z archive."
            }
            else {
                $SevenZipPath = Join-Path $ResolvedOutputDir "$BundleName.7z"
                if (Test-Path -LiteralPath $SevenZipPath) {
                    Remove-Item -LiteralPath $SevenZipPath -Force
                }
                Write-Host "== Archiving $SevenZipPath =="
                Push-Location $ResolvedOutputDir
                try {
                    & $SevenZipExe a -t7z -mx=5 -mmt=on $SevenZipPath $BundleName | Out-Null
                    if ($LASTEXITCODE -ne 0) { throw "7z archive failed ($LASTEXITCODE)" }
                }
                finally {
                    Pop-Location
                }
                $szItem = Get-Item -LiteralPath $SevenZipPath
                $szSha = Get-Sha256 $SevenZipPath
                $SumLines.Add("$szSha  $($szItem.Name)")
                Write-Host ("7Z:         {0} ({1:N1} MB)  sha256={2}" -f $SevenZipPath, ($szItem.Length / 1MB), $szSha)
            }
        }

        if ($SumLines.Count -gt 0) {
            $SumsPath = Join-Path $ResolvedOutputDir "$BundleName.SHA256SUMS.txt"
            [System.IO.File]::WriteAllText(
                $SumsPath,
                (($SumLines -join "`n") + "`n"),
                (New-Object System.Text.UTF8Encoding($false))
            )
            Write-Host ("Checksums:  {0}" -f $SumsPath)
        }
    }
}
finally {
    if ($TempExtractDir -and (Test-Path -LiteralPath $TempExtractDir)) {
        Remove-Item -LiteralPath $TempExtractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if (-not $KeepUnpacked -and -not $SkipArchive -and (Test-Path -LiteralPath $BundleRoot)) {
    Write-Host "== Cleaning unpacked staging directory (pass -KeepUnpacked to keep it) =="
    Remove-Item -LiteralPath $BundleRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "BUILD_CUSTOM_BUNDLE_DONE"
